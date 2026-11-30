/*********************************************************************
 * Copyright (c) 2018 QNX Software Systems and others
 *
 * This program and the accompanying materials are made
 * available under the terms of the Eclipse Public License 2.0
 * which is available at https://www.eclipse.org/legal/epl-2.0/
 *
 * SPDX-License-Identifier: EPL-2.0
 *********************************************************************/
import * as os from "os";
import * as path from "path";
import * as fs from "fs";
import {
  DebugSession,
  Handles,
  InitializedEvent,
  InvalidatedEvent,
  Logger,
  logger,
  LoggingDebugSession,
  OutputEvent,
  Response,
  Scope,
  Source,
  StackFrame,
  TerminatedEvent,
} from "@vscode/debugadapter";
import { DebugProtocol } from "@vscode/debugprotocol";
import { GDBBackend } from "./GDBBackend";
import * as mi from "./mi";
import { sendDataReadMemoryBytes, sendDataWriteMemoryBytes } from "./mi/data";
import { StoppedEvent } from "./stoppedEvent";
import { VarObjType } from "./varManager";
import { getGdbCwd } from "./util";
import { calculateMemoryOffset } from "./util/calculateMemoryOffset";
import {
  getInstructions,
  clearInsertedFunctionsCache,
} from "./util/disassembly";
import { invalidConfiguration } from "../../common/error/knownError";
import {
  callInstructionAt,
  directCallNear,
  isStubCpuTrampoline,
  isWindowExceptionFrame,
  stepIntoCall,
  StubStepIntoCall,
} from "./gdbstubStep";
import {
  isProjectSource,
  StubStopFrame,
  StubThreadFrames,
} from "./gdbstubStop";
import { resolveDapErrorMessage } from "../dapError";

type RuntimeStubStartupAction =
  | { kind: "stay"; threadId: number }
  | { kind: "continue"; threadId: number }
  | {
      kind: "next";
      threadId: number;
      frameId: number;
      file?: string;
      line?: number;
    };

export interface RequestArguments extends DebugProtocol.LaunchRequestArguments {
  gdb?: string;
  gdbArguments?: string[];
  gdbAsync?: boolean;
  gdbNonStop?: boolean;
  // defaults to the environment of the process of the adapter
  environment?: Record<string, string | null>;
  program: string;
  // defaults to dirname of the program, if present or the cwd of the process of the adapter
  cwd?: string;
  verbose?: boolean;
  logFile?: string;
  openGdbConsole?: boolean;
  initCommands?: string[];
  hardwareBreakpoint?: boolean;
  sessionID?: string;
}

export interface LaunchRequestArguments extends RequestArguments {
  arguments?: string;
}

export interface AttachRequestArguments extends RequestArguments {
  processId: string;
}

export interface FrameReference {
  threadId: number;
  frameId: number;
}

export interface FrameVariableReference {
  type: "frame";
  frameHandle: number;
}

export interface ObjectVariableReference {
  type: "object";
  frameHandle: number;
  varobjName: string;
}

export interface RegisterVariableReference {
  type: "registers";
  frameHandle: number;
  regname?: string;
}

export type VariableReference =
  | FrameVariableReference
  | ObjectVariableReference
  | RegisterVariableReference;

export interface MemoryRequestArguments {
  address: string;
  length: number;
  offset?: number;
}

/**
 * Response for our custom 'cdt-gdb-adapter/Memory' request.
 */
export interface MemoryContents {
  /* Hex-encoded string of bytes.  */
  data: string;
  address: string;
}

export interface MemoryResponse extends Response {
  body: MemoryContents;
}

export interface CDTDisassembleArguments
  extends DebugProtocol.DisassembleArguments {
  /**
   * Memory reference to the end location containing the instructions to disassemble. When this
   * optional setting is provided, the minimum number of lines needed to get to the endMemoryReference
   * is used.
   */
  endMemoryReference: string;
}

class ThreadWithStatus implements DebugProtocol.Thread {
  id: number;
  name: string;
  running: boolean;
  constructor(id: number, name: string, running: boolean) {
    this.id = id;
    this.name = name;
    this.running = running;
  }
}

// Allow a single number for ignore count or the form '> [number]'
const ignoreCountRegex = /\s|>/g;
const arrayRegex = /.*\[[\d]+\].*/;
const arrayChildRegex = /[\d]+/;
const numberRegex = /^-?\d+(?:\.\d*)?$/; // match only numbers (integers and floats)
const cNumberTypeRegex = /\b(?:char|short|int|long|float|double)$/; // match C number types
const cBoolRegex = /\bbool$/; // match boolean

export function hexToBase64(hex: string): string {
  // The buffer will ignore incomplete bytes (unpaired digits), so we need to catch that early
  if (hex.length % 2 !== 0) {
    throw invalidConfiguration("memory.encoding");
  }
  const base64 = Buffer.from(hex, "hex").toString("base64");
  // If the hex input includes characters that are not hex digits, Buffer.from() will return an empty buffer, and the base64 string will be empty.
  if (base64.length === 0 && hex.length !== 0) {
    throw invalidConfiguration("memory.encoding");
  }
  return base64;
}

export function base64ToHex(base64: string): string {
  const buffer = Buffer.from(base64, "base64");
  // The caller likely passed in a value that left dangling bits that couldn't be assigned to a full byte and so
  // were ignored by Buffer. We can't be sure what the client thought they wanted to do with those extra bits, so fail here.
  if (buffer.length === 0 || !buffer.toString("base64").startsWith(base64)) {
    throw invalidConfiguration("memory.encoding");
  }
  return buffer.toString("hex");
}

export function raceTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export class GDBDebugSession extends LoggingDebugSession {
  /**
   * Initial (aka default) configuration for launch/attach request
   * typically supplied with the --config command line argument.
   */
  protected static defaultRequestArguments?: any;

  /**
   * Frozen configuration for launch/attach request
   * typically supplied with the --config-frozen command line argument.
   */
  protected static frozenRequestArguments?: { request?: string };

  protected gdb: GDBBackend = this.createBackend();
  protected isAttach = false;
  // isRunning === true means there are no threads stopped.
  protected isRunning = false;

  protected supportsRunInTerminalRequest = false;
  protected supportsGdbConsole = false;

  protected isPostMortem = false;
  // Target is already halted (e.g. UART GDB Stub). Do not auto-continue on attach.
  protected isHaltedOnAttach = false;
  // The editor draws the current line only after configurationDone is answered.
  // Stops that arrive earlier are kept here and published once that is true.
  protected gdbStubUiReady = false;
  protected stubHoldStops = false;
  protected queuedStubStop: any;
  /** Thread GDB marks with * in `info threads` for this stop. */
  protected stubCurrentThreadId = 0;
  /** Task selected in Call Stack; used by the next stepping request. */
  protected stubSelectedThreadId = 0;
  /** Last stopped line in the project, kept while a step falls into a CPU vector. */
  protected stubApplicationFrame?: { file: string; line: number };
  /** Source line a stub Step Over is trying to reach. */
  protected stubStepResume?: { file: string; line: number };
  /**
   * Breakpoints on the line being stepped, disabled for the duration of the
   * step. Left in place, GDB single-steps off them inside the stub interrupt.
   */
  protected stubDisabledBreakpoints: string[] = [];
  /** Temporary address breakpoints for one stub Step Over. */
  protected stubStepTempBreakpoints: string[] = [];
  protected stubTrampolineResumeStarted = false;
  /**
   * UART Step Into must not present the Xtensa window-spill handler.
   * `call4/8/12` runs that handler before the callee, and a source step
   * stops there because the assembly file has line numbers.
   */
  protected stubStepInto = false;
  /** `callx` instruction the step is waiting on, before it executes. */
  protected stubStepIntoCallSite?: number;
  protected stubStepIntoRegister?: string;
  /** Leave a spill handler one instruction at a time when its target is unknown. */
  protected stubStepIntoUnwind = false;
  protected stubTrampolineHops = 0;
  /** Times a retried windowed call was resumed after RFWO. */
  protected stubStepIntoRetries = 0;
  protected stubStoppedFrame?: {
    file?: string;
    fullname?: string;
    line?: string;
    func?: string;
    addr?: string;
    level?: string;
  };
  /** Empty when the launch config disables the entry breakpoint. */
  protected stubEntrySymbol?: string;
  protected stubProjectDirectory = "";

  /* A reference to the logger to be used by subclasses */
  protected logger: Logger.Logger;

  protected frameHandles = new Handles<FrameReference>();
  protected variableHandles = new Handles<VariableReference>();
  protected dataBreakpoints: string[] = [];
  protected functionBreakpoints: string[] = [];
  protected logPointMessages: { [key: string]: string } = {};

  protected threads: ThreadWithStatus[] = [];

  // promise that resolves once the target stops so breakpoints can be inserted
  protected waitPaused?: (value?: void | PromiseLike<void>) => void;
  // the thread id that we were waiting for
  protected waitPausedThreadId = 0;
  // set to true if the target was interrupted where inteneded, and should
  // therefore be resumed after breakpoints are inserted.
  protected waitPausedNeeded = false;
  protected isInitialized = false;

  constructor() {
    super();
    this.logger = logger;
  }

  /**
   * Main entry point
   */
  public static run(debugSession: typeof GDBDebugSession) {
    GDBDebugSession.processArgv(process.argv.slice(2));
    DebugSession.run(debugSession);
  }

  /**
   * Parse an optional config file which is a JSON string of launch/attach request arguments.
   * The config can be a response file by starting with an @.
   */
  public static processArgv(args: string[]) {
    args.forEach(function (val, _index, _array) {
      const configMatch = /^--config(-frozen)?=(.*)$/.exec(val);
      if (configMatch) {
        let configJson;
        const configStr = configMatch[2];
        if (configStr.startsWith("@")) {
          const configFile = configStr.slice(1);
          configJson = JSON.parse(fs.readFileSync(configFile).toString("utf8"));
        } else {
          configJson = JSON.parse(configStr);
        }
        if (configMatch[1]) {
          GDBDebugSession.frozenRequestArguments = configJson;
        } else {
          GDBDebugSession.defaultRequestArguments = configJson;
        }
      }
    });
  }

  /**
   * Apply the initial and frozen launch/attach request arguments.
   * @param request the default request type to return if request type is not frozen
   * @param args the arguments from the user to apply initial and frozen arguments to.
   * @returns resolved request type and the resolved arguments
   */
  protected applyRequestArguments(
    request: "launch" | "attach",
    args: LaunchRequestArguments | AttachRequestArguments
  ): ["launch" | "attach", LaunchRequestArguments | AttachRequestArguments] {
    const frozenRequest = GDBDebugSession.frozenRequestArguments?.request;
    if (frozenRequest === "launch" || frozenRequest === "attach") {
      request = frozenRequest;
    }

    return [
      request,
      {
        ...GDBDebugSession.defaultRequestArguments,
        ...args,
        ...GDBDebugSession.frozenRequestArguments,
      },
    ];
  }

  protected createBackend(): GDBBackend {
    return new GDBBackend();
  }

  /**
   * Handle requests not defined in the debug adapter protocol.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected customRequest(
    command: string,
    response: DebugProtocol.Response,
    args: any
  ): void {
    if (command === "cdt-gdb-adapter/Memory") {
      this.memoryRequest(response as MemoryResponse, args);
      // This custom request exists to allow tests in this repository to run arbitrary commands
      // Use at your own risk!
    } else if (command === "cdt-gdb-tests/executeCommand") {
      const consoleOutput: string[] = [];
      const consoleOutputListener = (line: string) => consoleOutput.push(line);
      // Listens the console output for test and controls purpose during the
      // test command execution. Boundry of the console output not guaranteed.
      this.gdb.addListener("consoleStreamOutput", consoleOutputListener);
      this.gdb
        .sendCommand(args.command)
        .then((result) => {
          response.body = {
            status: "Ok",
            result,
            console: consoleOutput,
          };
          this.sendResponse(response);
        })
        .catch((e) => {
          const message =
            e instanceof Error
              ? e.message
              : `Encountered a problem executing ${args.command}`;
          this.sendErrorResponse(response, 1, message);
        })
        .finally(() => {
          this.gdb.removeListener("consoleStreamOutput", consoleOutputListener);
        });
    } else {
      return super.customRequest(command, response, args);
    }
  }

  protected initializeRequest(
    response: DebugProtocol.InitializeResponse,
    args: DebugProtocol.InitializeRequestArguments
  ): void {
    this.supportsRunInTerminalRequest =
      args.supportsRunInTerminalRequest === true;
    this.supportsGdbConsole =
      os.platform() === "linux" && this.supportsRunInTerminalRequest;
    response.body = response.body || {};
    response.body.supportsConfigurationDoneRequest = true;
    response.body.supportsEvaluateForHovers = true;
    response.body.supportsDataBreakpoints = true;
    response.body.supportsSetVariable = true;
    response.body.supportsConditionalBreakpoints = true;
    response.body.supportsHitConditionalBreakpoints = true;
    response.body.supportsLogPoints = true;
    response.body.supportsFunctionBreakpoints = true;
    response.body.supportsDisassembleRequest = true;
    response.body.supportsReadMemoryRequest = true;
    response.body.supportsWriteMemoryRequest = true;
    response.body.supportsSteppingGranularity = true;
    this.sendResponse(response);
  }

  protected async attachOrLaunchRequest(
    response: DebugProtocol.Response,
    request: "launch" | "attach",
    args: LaunchRequestArguments | AttachRequestArguments
  ) {
    logger.setup(
      args.verbose ? Logger.LogLevel.Verbose : Logger.LogLevel.Warn,
      args.logFile || false
    );

    this.gdb.on("consoleStreamOutput", (output, category) => {
      this.sendEvent(new OutputEvent(output, category));
    });

    this.gdb.on("execAsync", (resultClass, resultData) =>
      this.handleGDBAsync(resultClass, resultData)
    );
    this.gdb.on("notifyAsync", (resultClass, resultData) =>
      this.handleGDBNotify(resultClass, resultData)
    );

    await this.spawn(args);
    if (!args.program) {
      this.sendErrorResponse(
        response,
        1,
        "The program must be specified in the request arguments"
      );
      return;
    }
    await this.gdb.sendFileExecAndSymbols(args.program);
    await this.gdb.sendEnablePrettyPrint();

    if (request === "attach") {
      this.isAttach = true;
      const attachArgs = args as AttachRequestArguments;
      await mi.sendTargetAttachRequest(this.gdb, {
        pid: attachArgs.processId,
      });
      this.sendEvent(
        new OutputEvent(`attached to process ${attachArgs.processId}`)
      );
    }

    await this.gdb.sendCommands(args.initCommands);

    if (request === "launch") {
      const launchArgs = args as LaunchRequestArguments;
      if (launchArgs.arguments) {
        await mi.sendExecArguments(this.gdb, {
          arguments: launchArgs.arguments,
        });
      }
    }
    this.sendEvent(new InitializedEvent());
    this.sendResponse(response);
    this.isInitialized = true;
  }

  protected async attachRequest(
    response: DebugProtocol.AttachResponse,
    args: AttachRequestArguments
  ): Promise<void> {
    try {
      const [request, resolvedArgs] = this.applyRequestArguments(
        "attach",
        args
      );
      await this.attachOrLaunchRequest(response, request, resolvedArgs);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: LaunchRequestArguments
  ): Promise<void> {
    try {
      const [request, resolvedArgs] = this.applyRequestArguments(
        "launch",
        args
      );
      await this.attachOrLaunchRequest(response, request, resolvedArgs);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async spawn(args: LaunchRequestArguments | AttachRequestArguments) {
    if (args.openGdbConsole) {
      if (!this.supportsGdbConsole) {
        logger.warn(
          "cdt-gdb-adapter: openGdbConsole is not supported on this platform"
        );
      } else if (
        !(await this.gdb.supportsNewUi(
          args.gdb,
          getGdbCwd(args),
          args.environment
        ))
      ) {
        logger.warn(
          `cdt-gdb-adapter: new-ui command not detected (${args.gdb || "gdb"})`
        );
      } else {
        logger.warn(
          "cdt-gdb-adapter: spawning gdb console in client terminal is not supported"
        );
      }
    }
    return this.gdb.spawn(args);
  }

  protected dataBreakpointInfoRequest(
    response: DebugProtocol.DataBreakpointInfoResponse,
    args: DebugProtocol.DataBreakpointInfoArguments
  ): void {
    response.body = {
      dataId: null,
      description: "cannot break on data access",
      accessTypes: undefined,
      canPersist: false,
    };
    if (args.variablesReference) {
      const ref = this.variableHandles.get(args.variablesReference);
      const parentVarname = ref.type === "object" ? ref.varobjName : "";
      const varname =
        parentVarname +
        (parentVarname === "" ? "" : ".") +
        args.name.replace(/^\[(\d+)\]/, "$1");
      response.body.dataId = varname;
      response.body.description = varname;
      response.body.accessTypes = ["read", "write", "readWrite"];
    }

    this.sendResponse(response);
  }

  protected async setDataBreakpointsRequest(
    response: DebugProtocol.SetDataBreakpointsResponse,
    args: DebugProtocol.SetDataBreakpointsArguments
  ): Promise<void> {
    this.waitPausedNeeded = this.isRunning;
    if (this.waitPausedNeeded) {
      // Need to pause first
      const waitPromise = new Promise<void>((resolve) => {
        this.waitPaused = resolve;
      });
      if (this.gdb.isNonStopMode()) {
        const threadInfo = await mi.sendThreadInfoRequest(this.gdb, {});
        this.waitPausedThreadId = parseInt(threadInfo["current-thread-id"], 10);
        this.gdb.pause(this.waitPausedThreadId);
      } else {
        this.gdb.pause();
      }
      await waitPromise;
    }

    try {
      const result = await mi.sendBreakList(this.gdb);
      const gdbbps = result.BreakpointTable.body.filter((gdbbp) => {
        // Only data breakpoints
        return this.dataBreakpoints.indexOf(gdbbp.number) > -1;
      });

      const { resolved, deletes } = this.resolveBreakpoints(
        args.breakpoints,
        gdbbps,
        (vsbp, gdbbp) => {
          // Ensure we can compare undefined and empty strings
          const vsbpCond = vsbp.condition || undefined;
          const gdbbpCond = gdbbp.cond || undefined;

          return (
            gdbbp["original-location"] === vsbp.dataId && vsbpCond === gdbbpCond
          );
        }
      );

      // Delete before insert to avoid breakpoint clashes in gdb
      if (deletes.length > 0) {
        await mi.sendBreakDelete(this.gdb, { breakpoints: deletes });
        this.dataBreakpoints = this.dataBreakpoints.filter(
          (dbp) => deletes.indexOf(dbp) === -1
        );
      }

      const actual: DebugProtocol.Breakpoint[] = [];

      for (const bp of resolved) {
        if (bp.gdbbp) {
          actual.push({
            id: parseInt(bp.gdbbp.number, 10),
            verified: true,
          });
          continue;
        }

        try {
          const bpNum = await mi.sendBreakWatch(this.gdb, bp.vsbp);
          this.dataBreakpoints.push(bpNum.toString());
          actual.push({
            id: parseInt(bpNum, 10),
            verified: true,
          });
        } catch (err) {
          actual.push({
            verified: false,
            message: resolveDapErrorMessage(err),
          } as DebugProtocol.Breakpoint);
        }
      }

      response.body = {
        breakpoints: actual,
      };

      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }

    if (this.waitPausedNeeded) {
      if (this.gdb.isNonStopMode()) {
        mi.sendExecContinue(this.gdb, this.waitPausedThreadId);
      } else {
        mi.sendExecContinue(this.gdb);
      }
    }
  }

  protected async setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments
  ): Promise<void> {
    this.waitPausedNeeded = this.isRunning;
    if (this.waitPausedNeeded) {
      // Need to pause first
      const waitPromise = new Promise<void>((resolve) => {
        this.waitPaused = resolve;
      });
      if (this.gdb.isNonStopMode()) {
        const threadInfo = await mi.sendThreadInfoRequest(this.gdb, {});

        this.waitPausedThreadId = parseInt(threadInfo["current-thread-id"], 10);
        this.gdb.pause(this.waitPausedThreadId);
      } else {
        this.gdb.pause();
      }
      await waitPromise;
    }

    try {
      // Need to get the list of current breakpoints in the file and then make sure
      // that we end up with the requested set of breakpoints for that file
      // deleting ones not requested and inserting new ones.

      const result = await mi.sendBreakList(this.gdb);
      const file = args.source.path as string;
      const gdbOriginalLocationPrefix = await mi.sourceBreakpointLocation(
        this.gdb,
        file
      );
      const gdbbps = result.BreakpointTable.body.filter((gdbbp) => {
        // Ignore "children" breakpoint of <MULTIPLE> entries
        if (gdbbp.number.includes(".")) {
          return false;
        }

        // Ignore other files
        if (!gdbbp["original-location"]) {
          return false;
        }
        if (!gdbbp["original-location"].startsWith(gdbOriginalLocationPrefix)) {
          return false;
        }

        // Ignore function breakpoints
        return this.functionBreakpoints.indexOf(gdbbp.number) === -1;
      });

      const { resolved, deletes } = this.resolveBreakpoints(
        args.breakpoints || [],
        gdbbps,
        (vsbp, gdbbp) => {
          // Always invalidate hit conditions as they have a one-way mapping to gdb ignore and temporary
          if (vsbp.hitCondition) {
            return false;
          }

          // Ensure we can compare undefined and empty strings
          const vsbpCond = vsbp.condition || undefined;
          const gdbbpCond = gdbbp.cond || undefined;

          // Check with original-location so that relocated breakpoints are properly matched
          const gdbOriginalLocation = `${gdbOriginalLocationPrefix}${vsbp.line}`;
          return !!(
            gdbbp["original-location"] === gdbOriginalLocation &&
            vsbpCond === gdbbpCond
          );
        }
      );

      // Delete before insert to avoid breakpoint clashes in gdb
      if (deletes.length > 0) {
        await mi.sendBreakDelete(this.gdb, { breakpoints: deletes });
        deletes.forEach(
          (breakpoint) => delete this.logPointMessages[breakpoint]
        );
      }

      // Reset logPoints
      this.logPointMessages = {};

      // Set up logpoint messages and return a formatted breakpoint for the response body
      const createState = (
        vsbp: DebugProtocol.SourceBreakpoint,
        gdbbp: mi.MIBreakpointInfo
      ): DebugProtocol.Breakpoint => {
        if (vsbp.logMessage) {
          this.logPointMessages[gdbbp.number] = vsbp.logMessage;
        }

        let line = 0;
        if (gdbbp.line) {
          line = parseInt(gdbbp.line, 10);
        } else if (vsbp.line) {
          line = vsbp.line;
        }

        return {
          id: parseInt(gdbbp.number, 10),
          line,
          verified: true,
        };
      };

      const actual: DebugProtocol.Breakpoint[] = [];

      for (const bp of resolved) {
        if (bp.gdbbp) {
          actual.push(createState(bp.vsbp, bp.gdbbp));
          continue;
        }

        let temporary = false;
        let ignoreCount: number | undefined;
        const vsbp = bp.vsbp;
        if (vsbp.hitCondition !== undefined) {
          ignoreCount = parseInt(
            vsbp.hitCondition.replace(ignoreCountRegex, ""),
            10
          );
          if (isNaN(ignoreCount)) {
            this.sendEvent(
              new OutputEvent(
                `Unable to decode expression: ${vsbp.hitCondition}`
              )
            );
            continue;
          }

          // Allow hit condition continuously above the count
          temporary = !vsbp.hitCondition.startsWith(">");
          if (temporary) {
            // The expression is not 'greater than', decrease ignoreCount to match
            ignoreCount--;
          }
        }

        try {
          const line = vsbp.line.toString();
          const options = await this.gdb.getBreakpointOptions(
            {
              locationType: "source",
              source: file,
              line,
            },
            {
              condition: vsbp.condition,
              temporary,
              ignoreCount,
              hardware: this.gdb.isUseHWBreakpoint(),
            }
          );
          const gdbbp = await mi.sendSourceBreakpointInsert(
            this.gdb,
            file,
            line,
            options
          );
          actual.push(createState(vsbp, gdbbp.bkpt));
        } catch (err) {
          actual.push({
            verified: false,
            message: resolveDapErrorMessage(err),
          } as DebugProtocol.Breakpoint);
        }
      }

      response.body = {
        breakpoints: actual,
      };

      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }

    if (this.waitPausedNeeded) {
      if (this.gdb.isNonStopMode()) {
        mi.sendExecContinue(this.gdb, this.waitPausedThreadId);
      } else {
        mi.sendExecContinue(this.gdb);
      }
    }
  }

  protected async setFunctionBreakPointsRequest(
    response: DebugProtocol.SetFunctionBreakpointsResponse,
    args: DebugProtocol.SetFunctionBreakpointsArguments
  ) {
    this.waitPausedNeeded = this.isRunning;
    if (this.waitPausedNeeded) {
      // Need to pause first
      const waitPromise = new Promise<void>((resolve) => {
        this.waitPaused = resolve;
      });
      if (this.gdb.isNonStopMode()) {
        const threadInfo = await mi.sendThreadInfoRequest(this.gdb, {});

        this.waitPausedThreadId = parseInt(threadInfo["current-thread-id"], 10);
        this.gdb.pause(this.waitPausedThreadId);
      } else {
        this.gdb.pause();
      }
      await waitPromise;
    }

    try {
      const result = await mi.sendBreakList(this.gdb);
      const gdbbps = result.BreakpointTable.body.filter((gdbbp) => {
        // Only function breakpoints
        return this.functionBreakpoints.indexOf(gdbbp.number) > -1;
      });

      const { resolved, deletes } = this.resolveBreakpoints(
        args.breakpoints,
        gdbbps,
        (vsbp, gdbbp) => {
          // Always invalidate hit conditions as they have a one-way mapping to gdb ignore and temporary
          if (vsbp.hitCondition) {
            return false;
          }

          // Ensure we can compare undefined and empty strings
          const vsbpCond = vsbp.condition || undefined;
          const gdbbpCond = gdbbp.cond || undefined;

          const originalLocation = mi.functionBreakpointLocation(
            this.gdb,
            vsbp.name
          );
          return !!(
            gdbbp["original-location"] === originalLocation &&
            vsbpCond === gdbbpCond
          );
        }
      );

      // Delete before insert to avoid breakpoint clashes in gdb
      if (deletes.length > 0) {
        await mi.sendBreakDelete(this.gdb, { breakpoints: deletes });
        this.functionBreakpoints = this.functionBreakpoints.filter(
          (fnbp) => deletes.indexOf(fnbp) === -1
        );
      }

      const createActual = (
        breakpoint: mi.MIBreakpointInfo
      ): DebugProtocol.Breakpoint => ({
        id: parseInt(breakpoint.number, 10),
        verified: true,
        line: breakpoint.line ? parseInt(breakpoint.line, 10) : undefined,
        source: {
          name: breakpoint.file,
          path: breakpoint.fullname,
        } as DebugProtocol.Source,
      });

      const actual: DebugProtocol.Breakpoint[] = [];

      for (const bp of resolved) {
        if (bp.gdbbp) {
          actual.push(createActual(bp.gdbbp));
          continue;
        }

        try {
          const options = await this.gdb.getBreakpointOptions(
            {
              locationType: "function",
              fn: bp.vsbp.name,
            },
            {
              hardware: this.gdb.isUseHWBreakpoint(),
            }
          );
          const gdbbp = await mi.sendFunctionBreakpointInsert(
            this.gdb,
            bp.vsbp.name,
            options
          );
          this.functionBreakpoints.push(gdbbp.bkpt.number);
          actual.push(createActual(gdbbp.bkpt));
        } catch (err) {
          actual.push({
            verified: false,
            message: resolveDapErrorMessage(err),
          } as DebugProtocol.Breakpoint);
        }
      }

      response.body = {
        breakpoints: actual,
      };

      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }

    if (this.waitPausedNeeded) {
      if (this.gdb.isNonStopMode()) {
        mi.sendExecContinue(this.gdb, this.waitPausedThreadId);
      } else {
        mi.sendExecContinue(this.gdb);
      }
    }
  }

  /**
   * Resolved which VS breakpoints needs to be installed, which
   * GDB breakpoints need to be deleted and which VS breakpoints
   * are already installed with which matching GDB breakpoint.
   * @param vsbps VS DAP breakpoints
   * @param gdbbps GDB breakpoints
   * @param matchFn matcher to compare VS and GDB breakpoints
   * @returns resolved -> array maintaining order of vsbps that identifies whether
   * VS breakpoint has a cooresponding GDB breakpoint (gdbbp field set) or needs to be
   * inserted (gdbbp field empty)
   * deletes -> GDB bps ids that should be deleted because they don't match vsbps
   */
  protected resolveBreakpoints<T>(
    vsbps: T[],
    gdbbps: mi.MIBreakpointInfo[],
    matchFn: (vsbp: T, gdbbp: mi.MIBreakpointInfo) => boolean
  ): {
    resolved: Array<{ vsbp: T; gdbbp?: mi.MIBreakpointInfo }>;
    deletes: string[];
  } {
    const resolved: Array<{ vsbp: T; gdbbp?: mi.MIBreakpointInfo }> = vsbps.map(
      (vsbp) => {
        return {
          vsbp,
          gdbbp: gdbbps.find((gdbbp) => matchFn(vsbp, gdbbp)),
        };
      }
    );

    const deletes = gdbbps
      .filter((gdbbp) => {
        return !vsbps.find((vsbp) => matchFn(vsbp, gdbbp));
      })
      .map((gdbbp) => gdbbp.number);

    return { resolved, deletes };
  }

  protected async configurationDoneRequest(
    response: DebugProtocol.ConfigurationDoneResponse,
    _args: DebugProtocol.ConfigurationDoneArguments
  ): Promise<void> {
    try {
      this.sendEvent(
        new OutputEvent(
          "\n" +
            "In the Debug Console view you can interact directly with GDB.\n" +
            "To display the value of an expression, type that expression which can reference\n" +
            "variables that are in scope. For example type '2 + 3' or the name of a variable.\n" +
            "Arbitrary commands can be sent to GDB by prefixing the input with a '>',\n" +
            "for example type '>show version' or '>help'.\n" +
            "\n",
          "console"
        )
      );
      if (this.isPostMortem) {
        this.sendResponse(response);
        this.sendEvent(new StoppedEvent("exception", 1, true));
        return;
      }
      if (this.isHaltedOnAttach) {
        this.stubHoldStops = true;
        const stop = await this.prepareRuntimeStubStop();
        this.sendResponse(response);
        // configurationDone's response has to be applied before a stopped
        // event, or the editor never focuses a source line.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (stop.kind === "stay") {
          this.stubHoldStops = false;
          this.gdbStubUiReady = true;
          this.publishStubStop(this.queuedStubStop);
          this.queuedStubStop = undefined;
          return;
        }
        this.queuedStubStop = undefined;
        try {
          if (stop.kind === "next" && this.stubApplicationFrame) {
            // `next` from this halt single-steps: on RISC-V the stub reports
            // each instruction as SIGTRAP, and esp_cpu_wait_for_intr returns
            // immediately while a debugger is attached, so the step never
            // leaves cpu.c. A breakpoint at the application line plus a
            // continue from the halted thread is what reaches main.
            this.sendEvent(
              new OutputEvent("Continuing to the application line\n")
            );
            await this.continueToStubLine(
              this.stubApplicationFrame.file,
              this.stubApplicationFrame.line
            );
          } else if (stop.kind === "next") {
            await mi.sendExecNext(this.gdb);
          } else {
            await mi.sendExecContinue(this.gdb);
          }
        } catch (err) {
          this.sendEvent(
            new OutputEvent(
              `Could not leave the idle task: ${
                err instanceof Error ? err.message : String(err)
              }\n`,
              "stderr"
            )
          );
          this.stubHoldStops = false;
          this.gdbStubUiReady = true;
          this.publishStubStop(this.queuedStubStop);
          this.queuedStubStop = undefined;
          return;
        }
        this.stubHoldStops = false;
        this.gdbStubUiReady = true;
        if (this.queuedStubStop) {
          this.publishStubStop(this.queuedStubStop);
          this.queuedStubStop = undefined;
        }
        return;
      }
      if (this.isAttach) {
        await mi.sendExecContinue(this.gdb);
      } else {
        await mi.sendExecRun(this.gdb);
      }
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        100,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected convertThread(thread: mi.MIThreadInfo, likeInfoThreads = false) {
    const targetId =
      thread.targetId ||
      (thread as mi.MIThreadInfo & { "target-id"?: string })["target-id"];
    let name = likeInfoThreads
      ? targetId || thread.name || thread.id
      : thread.name || thread.id;

    if (thread.details) {
      name += ` (${thread.details})`;
    }

    const running = thread.state === "running";

    return new ThreadWithStatus(parseInt(thread.id, 10), name, running);
  }

  protected async threadsRequest(
    response: DebugProtocol.ThreadsResponse
  ): Promise<void> {
    try {
      if (this.isHaltedOnAttach) {
        await this.refreshStubThreads();
        response.body = { threads: this.threads };
        this.sendResponse(response);
        return;
      }
      if (!this.isRunning) {
        const result = await mi.sendThreadInfoRequest(this.gdb, {});
        this.threads = result.threads
          .map((thread) => this.convertThread(thread))
          .sort((a, b) => a.id - b.id);
      }

      response.body = {
        threads: this.threads,
      };

      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  /**
   * The UART stub unwinds slowly once ROM symbols are loaded. A short
   * `-stack-info-depth` walk used to time out and the adapter published an
   * empty call stack. Ask only for the frames the client wants.
   */
  protected async respondHaltedStack(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments
  ): Promise<void> {
    const levels =
      args.levels && args.levels > 0 ? Math.min(args.levels, 50) : 20;
    const lowFrame = args.startFrame || 0;
    const highFrame = lowFrame + levels - 1;
    const threadId = this.stubStackThreadId(args.threadId);
    try {
      const listResult = await raceTimeout(
        mi.sendStackListFramesRequest(this.gdb, {
          lowFrame,
          highFrame,
          threadId,
        }),
        10000,
        "stack-list-frames timed out"
      );
      if (threadId !== undefined) {
        this.stubSelectedThreadId = threadId;
      }
      let frames = listResult.stack || [];
      if (
        lowFrame === 0 &&
        frames.length === 0 &&
        this.stubStoppedFrame
      ) {
        frames = [{ ...this.stubStoppedFrame, level: "0" }];
      }
      const stack = frames.map((frame) => {
        const line = this.stubFrameLine(frame.line);
        const frameHandle = this.frameHandles.create({
          threadId: args.threadId,
          frameId: parseInt(frame.level, 10),
        });
        const sf = new StackFrame(
          frameHandle,
          frame.func || frame.fullname || frame.file || "",
          this.stubFrameSource(frame.file, frame.fullname),
          line,
          line ? 1 : undefined
        ) as DebugProtocol.StackFrame;
        sf.instructionPointerReference = frame.addr;
        return sf;
      });
      response.body = {
        stackFrames: stack,
        totalFrames:
          frames.length < levels ? lowFrame + frames.length : highFrame + 2,
      };
      this.sendResponse(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`Halted stack trace failed: ${message}`);
      const fallback = this.stubStoppedFrame;
      if (fallback && (args.startFrame || 0) === 0) {
        const line = this.stubFrameLine(fallback.line);
        const frameHandle = this.frameHandles.create({
          threadId: args.threadId,
          frameId: 0,
        });
        const sf = new StackFrame(
          frameHandle,
          fallback.func || fallback.fullname || fallback.file || "",
          this.stubFrameSource(fallback.file, fallback.fullname),
          line,
          line ? 1 : undefined
        ) as DebugProtocol.StackFrame;
        sf.instructionPointerReference = fallback.addr;
        response.body = { stackFrames: [sf], totalFrames: 1 };
        this.sendResponse(response);
        return;
      }
      response.body = { stackFrames: [], totalFrames: 0 };
      this.sendResponse(response);
    }
  }

  protected stubFrameLine(line: string | undefined): number | undefined {
    const parsed = line ? parseInt(line, 10) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }

  protected stubFrameSource(
    file: string | undefined,
    fullname: string | undefined
  ): Source | undefined {
    const reported = (fullname || "").trim();
    if (reported) {
      const normalized = path.normalize(reported);
      return new Source(path.basename(normalized), normalized);
    }
    const relative = (file || "").trim();
    if (!relative) {
      return undefined;
    }
    if (path.isAbsolute(relative)) {
      const normalized = path.normalize(relative);
      return new Source(path.basename(normalized), normalized);
    }
    if (!this.stubProjectDirectory) {
      return undefined;
    }
    const rooted = path.join(this.stubProjectDirectory, relative);
    if (!fs.existsSync(rooted)) {
      return undefined;
    }
    return new Source(path.basename(rooted), rooted);
  }

  protected stubStopReason(result: any): string {
    if (result?.reason === "breakpoint-hit") {
      return this.functionBreakpoints.indexOf(result.bkptno) > -1
        ? "function breakpoint"
        : "breakpoint";
    }
    if (
      result?.reason === "end-stepping-range" ||
      result?.reason === "function-finished"
    ) {
      return "step";
    }
    if (result?.reason === "signal-received") {
      return result["signal-name"] || "signal";
    }
    return "pause";
  }

  protected noteStubStop(result: any): void {
    if (!result) {
      return;
    }
    const parsed = parseInt(result["thread-id"], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      this.stubCurrentThreadId = parsed;
    }
    if (result.frame) {
      this.stubStoppedFrame = result.frame;
      const source = this.stubFrameSource(
        result.frame.file,
        result.frame.fullname
      );
      const line = this.stubFrameLine(result.frame.line);
      if (
        source?.path &&
        line &&
        isProjectSource(source.path, this.stubProjectDirectory)
      ) {
        this.stubApplicationFrame = { file: source.path, line };
      }
    }
  }

  protected isStubTrampolineFrame(frame: {
    file?: string;
    fullname?: string;
    func?: string;
  } | undefined): boolean {
    return isStubCpuTrampoline(frame);
  }

  protected async continueToStubLine(file: string, line: number): Promise<void> {
    await mi.sendBreakpointInsert(
      this.gdb,
      mi.sourceBreakpointLocation(this.gdb, file, String(line), true),
      { temporary: true }
    );
    await mi.sendExecContinue(this.gdb);
  }

  protected stubStepLanded(frame: {
    file?: string;
    fullname?: string;
  } | undefined): boolean {
    const target = this.stubStepResume;
    if (!target || !frame) {
      return false;
    }
    const source = this.stubFrameSource(frame.file, frame.fullname);
    if (!source?.path) {
      return false;
    }
    return (
      path.normalize(source.path).toLowerCase() ===
      path.normalize(target.file).toLowerCase()
    );
  }

  protected async continuePastStubTrampoline(): Promise<void> {
    const target = this.stubStepResume;
    if (!target) {
      return;
    }
    try {
      await this.continueToStubLine(target.file, target.line);
    } catch (err) {
      logger.warn(
        `Could not leave the CPU vector: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      this.stubStepResume = undefined;
      this.stubTrampolineResumeStarted = false;
      this.publishStubStop({ reason: "step", frame: this.stubStoppedFrame });
    }
  }

  protected async stepOverStubSource(threadId?: number): Promise<void> {
    await this.selectStubThread(threadId);
    const frame = this.stubStoppedFrame;
    if (this.isStubTrampolineFrame(frame) && this.stubApplicationFrame) {
      this.stubStepResume = {
        file: this.stubApplicationFrame.file,
        line: this.stubApplicationFrame.line + 1,
      };
      this.stubTrampolineResumeStarted = true;
      await this.continueToStubLine(
        this.stubStepResume.file,
        this.stubStepResume.line
      );
      return;
    }
    const source = frame
      ? this.stubFrameSource(frame.file, frame.fullname)
      : undefined;
    const line = this.stubFrameLine(frame?.line);
    if (source?.path && line) {
      this.stubStepResume = { file: source.path, line };
    }
    this.stubTrampolineResumeStarted = false;
    await mi.sendStackSelectFrame(this.gdb, { framenum: 0 });
    await this.disableBreakpointsOnStubLine(source?.path, line);
    const pc = this.parseCodeAddress(frame?.addr);
    const stops =
      pc && line ? await this.stubStepStopAddresses(pc, line) : [];
    try {
      if (stops.length > 0) {
        await this.continueToStubAddresses(stops);
      } else {
        await mi.sendExecUntil(this.gdb, "+1");
      }
    } catch (err) {
      await this.clearStubStepTempBreakpoints();
      await this.restoreStubStepBreakpoints();
      throw err;
    }
  }

  protected parseCodeAddress(value: string | undefined): number | undefined {
    if (!value) {
      return undefined;
    }
    const match = value.trim().match(/^(?:0x)?([0-9a-f]+)$/i);
    if (!match) {
      return undefined;
    }
    const parsed = parseInt(match[1], 16);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  protected flattenStubDisassembly(
    decoded: mi.MIDataDisassembleResponse
  ): Array<{ addr: number; inst: string; line?: number }> {
    const rows: Array<{ addr: number; inst: string; line?: number }> = [];
    for (const group of decoded.asm_insns || []) {
      const parsed = group.line ? parseInt(group.line, 10) : NaN;
      const line = Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
      for (const insn of group.line_asm_insn || []) {
        const addr = this.parseCodeAddress(insn.address);
        if (addr === undefined) {
          continue;
        }
        rows.push({ addr, inst: insn.inst || "", line });
      }
    }
    rows.sort((left, right) => left.addr - right.addr);
    return rows;
  }

  protected insnMnemonic(inst: string): string {
    return (inst.trim().split(/\s+/)[0] || "").toLowerCase();
  }

  protected branchTargetAddress(inst: string): number | undefined {
    const tokens = inst.trim().split(/[\s,]+/);
    for (let index = tokens.length - 1; index >= 1; index--) {
      const parsed = this.parseCodeAddress(tokens[index].replace(/<.*$/, ""));
      if (parsed !== undefined && parsed > 0x1000) {
        return parsed;
      }
    }
    return undefined;
  }

  /**
   * Addresses where execution next has a different source line. Calls are
   * stepped over. At most two, which is the hardware-breakpoint budget.
   */
  protected async stubStepStopAddresses(
    pc: number,
    originLine: number
  ): Promise<number[]> {
    let decoded: mi.MIDataDisassembleResponse;
    try {
      decoded = await mi.sendDataDisassemble(
        this.gdb,
        `0x${pc.toString(16)}`,
        `0x${(pc + 0x80).toString(16)}`
      );
    } catch (err) {
      logger.warn(
        `Stub step disassembly failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return [];
    }
    const insns = this.flattenStubDisassembly(decoded);
    const indexAt = (addr: number) =>
      insns.findIndex((insn, index) => {
        const next = insns[index + 1]?.addr ?? insn.addr + 4;
        return addr >= insn.addr && addr < next;
      });
    const start = indexAt(pc);
    if (start < 0) {
      return [];
    }

    const stops: number[] = [];
    const seen = new Set<number>();
    const queue = [start];
    const enqueueOrStop = (addr: number | undefined) => {
      if (addr === undefined || stops.length > 2) {
        return;
      }
      const index = indexAt(addr);
      if (index >= 0 && (!insns[index].line || insns[index].line === originLine)) {
        queue.push(index);
        return;
      }
      stops.push(addr);
    };

    let walked = 0;
    while (queue.length > 0 && walked < 48 && stops.length <= 2) {
      const index = queue.shift();
      if (index === undefined || seen.has(index) || index >= insns.length) {
        continue;
      }
      seen.add(index);
      walked++;
      const insn = insns[index];
      const mnemonic = this.insnMnemonic(insn.inst);
      if (/^call(?:x)?(?:0|4|8|12)$/.test(mnemonic)) {
        queue.push(index + 1);
        continue;
      }
      if (/^ret(?:w)?(?:\.n)?$/.test(mnemonic)) {
        return [];
      }
      if (mnemonic === "j" || mnemonic === "jx") {
        enqueueOrStop(this.branchTargetAddress(insn.inst));
        continue;
      }
      if (mnemonic.startsWith("b") && mnemonic !== "break") {
        enqueueOrStop(this.branchTargetAddress(insn.inst));
        enqueueOrStop(insns[index + 1]?.addr);
        continue;
      }
      if (insn.line && insn.line !== originLine) {
        stops.push(insn.addr);
        continue;
      }
      queue.push(index + 1);
    }

    const unique = [...new Set(stops)];
    return unique.length > 0 && unique.length <= 2 ? unique : [];
  }

  protected async continueToStubAddresses(addresses: number[]): Promise<void> {
    for (const address of addresses) {
      try {
        const inserted = await mi.sendBreakpointInsert(
          this.gdb,
          `*0x${address.toString(16)}`,
          { temporary: true }
        );
        if (inserted.bkpt?.number) {
          this.stubStepTempBreakpoints.push(inserted.bkpt.number);
        }
      } catch (err) {
        logger.warn(
          `Stub step breakpoint at 0x${address.toString(16)} failed: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
    if (this.stubStepTempBreakpoints.length === 0) {
      throw new Error("Could not arm a stub step breakpoint");
    }
    await mi.sendExecContinue(this.gdb);
  }

  protected async clearStubStepTempBreakpoints(): Promise<void> {
    const numbers = this.stubStepTempBreakpoints;
    this.stubStepTempBreakpoints = [];
    for (const number of numbers) {
      try {
        await mi.sendBreakDelete(this.gdb, { breakpoints: [number] });
      } catch {
        // The breakpoint that was hit is already gone.
      }
    }
  }

  protected stubSourcesMatch(reported: string, target: string): boolean {
    const left = path.normalize(reported).replace(/\\/g, "/").toLowerCase();
    const right = path.normalize(target).replace(/\\/g, "/").toLowerCase();
    return (
      left === right ||
      left.endsWith(`/${right}`) ||
      right.endsWith(`/${left}`)
    );
  }

  protected breakpointCoversStubLine(
    bkpt: mi.MIBreakpointInfo,
    file: string,
    line: number
  ): boolean {
    const places = [
      { file: bkpt.fullname || bkpt.file, line: bkpt.line },
      ...(bkpt.locations ?? []).map((location) => ({
        file: location.fullname || location.file,
        line: location.line,
      })),
    ];
    return places.some((place) => {
      const parsed = place.line ? parseInt(place.line, 10) : NaN;
      return (
        parsed === line &&
        !!place.file &&
        this.stubSourcesMatch(place.file, file)
      );
    });
  }

  protected async disableBreakpointsOnStubLine(
    file: string | undefined,
    line: number | undefined
  ): Promise<void> {
    if (!file || !line) {
      return;
    }
    const listed = await mi.sendBreakList(this.gdb);
    const body = listed.BreakpointTable?.body as
      | mi.MIBreakpointInfo[]
      | mi.MIBreakpointInfo
      | undefined;
    const rows = !body ? [] : Array.isArray(body) ? body : [body];
    const numbers = rows
      .filter(
        (bkpt) =>
          bkpt.enabled !== "n" &&
          this.breakpointCoversStubLine(bkpt, file, line)
      )
      .map((bkpt) => bkpt.number);
    if (numbers.length === 0) {
      return;
    }
    await this.gdb.sendCommand(`-break-disable ${numbers.join(" ")}`);
    this.stubDisabledBreakpoints.push(...numbers);
  }

  protected async restoreStubStepBreakpoints(): Promise<void> {
    const numbers = this.stubDisabledBreakpoints;
    this.stubDisabledBreakpoints = [];
    if (numbers.length === 0) {
      return;
    }
    try {
      await this.gdb.sendCommand(`-break-enable ${numbers.join(" ")}`);
    } catch (err) {
      logger.warn(
        `Could not restore breakpoints after stub Step Over: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  protected stubStackThreadId(requested?: number): number | undefined {
    if (
      requested !== undefined &&
      this.threads.some((thread) => thread.id === requested)
    ) {
      return requested;
    }
    return this.stubCurrentThreadId > 0 ? this.stubCurrentThreadId : undefined;
  }

  protected async refreshStubThreads(): Promise<void> {
    try {
      const result = await raceTimeout(
        mi.sendThreadInfoRequest(this.gdb, {}),
        15000,
        "thread-info timed out"
      );
      if (result.threads?.length) {
        this.threads = result.threads
          .map((thread) => this.convertThread(thread, true))
          .sort((a, b) => a.id - b.id);
        if (this.stubCurrentThreadId <= 0) {
          const current = parseInt(result["current-thread-id"], 10);
          if (Number.isFinite(current) && current > 0) {
            this.stubCurrentThreadId = current;
          }
        }
      }
    } catch (err) {
      logger.warn(
        `Halted thread list failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    if (this.threads.length === 0) {
      this.threads = [
        new ThreadWithStatus(this.stubCurrentThreadId || 1, "Thread 1", false),
      ];
    }
  }

  protected async selectStubThread(threadId?: number): Promise<void> {
    const selected = threadId || this.stubSelectedThreadId;
    if (selected <= 0) {
      return;
    }
    try {
      await mi.sendThreadSelectRequest(this.gdb, {
        threadId: selected,
      });
      this.stubSelectedThreadId = selected;
    } catch (err) {
      logger.warn(
        `thread-select failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  protected publishStubStop(result?: any): void {
    const stop = result ?? { reason: "pause" };
    this.noteStubStop(stop);
    this.stubSelectedThreadId = this.stubCurrentThreadId;
    this.isRunning = false;
    this.sendStoppedEvent(
      this.stubStopReason(stop),
      this.stubCurrentThreadId || 1,
      true
    );
  }

  /**
   * The halted CPU is the idle task in cpu.c. A source step from there stays
   * in cpu.c: RISC-V returns immediately while a debugger is attached and the
   * stub reports every single-step as SIGTRAP, and selecting the application
   * task makes GDB single-step on continue. Remember the project line and
   * leave the halted thread selected so a later continue can run to it.
   */
  protected async prepareRuntimeStubStop(): Promise<{
    kind: RuntimeStubStartupAction["kind"];
    threadId: number;
  }> {
    const stay: RuntimeStubStartupAction = {
      kind: "stay",
      threadId: 1,
    };
    try {
      const action = await this.chooseRuntimeStubAction();
      if (action.kind === "stay") {
        return action;
      }
      if (action.kind === "continue") {
        this.sendEvent(new OutputEvent("Continuing to a breakpoint\n"));
        return action;
      }
      if (action.file && action.line) {
        this.stubApplicationFrame = { file: action.file, line: action.line };
      }
      return action;
    } catch (err) {
      this.sendEvent(
        new OutputEvent(
          `Stopped at the GDB Stub entry: ${
            err instanceof Error ? err.message : String(err)
          }\n`,
          "stderr"
        )
      );
      return stay;
    }
  }

  protected async chooseRuntimeStubAction(): Promise<RuntimeStubStartupAction> {
    await this.refreshStubThreads();
    const haltedThreadId = this.stubCurrentThreadId || 1;
    const candidates = await this.collectStubThreadFrames();
    // Reading another task's stack selects that thread. Continuing from it
    // single-steps, so go back to the thread that was halted in cpu.c.
    await this.selectStubThread(haltedThreadId);
    this.stubCurrentThreadId = haltedThreadId;
    try {
      await mi.sendStackSelectFrame(this.gdb, { framenum: 0 });
    } catch (err) {
      logger.warn(
        `stack-select-frame failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    const applicationFrame = this.findApplicationFrame(candidates);
    if (!applicationFrame) {
      return { kind: "stay", threadId: this.stubCurrentThreadId || 1 };
    }
    return {
      kind: "next",
      threadId: applicationFrame.threadId,
      frameId: applicationFrame.frameId,
      file: applicationFrame.file,
      line: applicationFrame.line,
    };
  }

  protected async collectStubThreadFrames(): Promise<StubThreadFrames[]> {
    const threads: StubThreadFrames[] = [];
    for (const thread of this.threads.slice(0, 16)) {
      try {
        const result = await raceTimeout(
          mi.sendStackListFramesRequest(this.gdb, {
            lowFrame: 0,
            highFrame: 12,
            threadId: thread.id,
          }),
          10000,
          "stack-list-frames timed out"
        );
        threads.push({ id: thread.id, frames: result.stack || [] });
      } catch (err) {
        logger.warn(
          `Stub task backtrace failed: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        break;
      }
    }
    return threads;
  }

  protected findApplicationFrame(
    threads: StubThreadFrames[]
  ): {
    threadId: number;
    frameId: number;
    file?: string;
    line?: number;
  } | undefined {
    let selected:
      | {
          threadId: number;
          frameId: number;
          level: number;
          file?: string;
          line?: number;
        }
      | undefined;
    for (const thread of threads) {
      for (const frame of thread.frames as StubStopFrame[]) {
        const source = this.stubFrameSource(frame.file, frame.fullname);
        if (
          !source?.path ||
          !isProjectSource(source.path, this.stubProjectDirectory)
        ) {
          continue;
        }
        const level = Number(frame.level);
        if (!Number.isFinite(level)) {
          continue;
        }
        if (!selected || level < selected.level) {
          selected = {
            threadId: thread.id,
            frameId: level,
            level,
            file: source.path,
            line: this.stubFrameLine(frame.line),
          };
        }
      }
    }
    return selected;
  }

  protected async getStackDepth(
    threadId?: number,
    maxDepth = 100
  ): Promise<number> {
    const useLimitedDepthFallback = this.isHaltedOnAttach || this.isPostMortem;
    const depthRequest = mi.sendStackInfoDepth(this.gdb, {
      maxDepth,
      ...(this.isHaltedOnAttach ? {} : { threadId }),
    });
    try {
      const depthResult = useLimitedDepthFallback
        ? await raceTimeout(depthRequest, 1500, "stack-info-depth timed out")
        : await depthRequest;
      return parseInt(depthResult.depth, 10);
    } catch (err) {
      if (useLimitedDepthFallback) {
        return Math.min(maxDepth, 8);
      }
      throw err;
    }
  }

  protected async stackTraceRequest(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments
  ): Promise<void> {
    if (this.isHaltedOnAttach) {
      await this.respondHaltedStack(response, args);
      return;
    }
    try {
      const threadId = args.threadId;
      const depth = await this.getStackDepth(threadId);
      const levels = args.levels
        ? args.levels > depth
          ? depth
          : args.levels
        : depth;
      const lowFrame = args.startFrame || 0;
      const highFrame = lowFrame + levels - 1;
      const frameRequest = mi.sendStackListFramesRequest(this.gdb, {
        lowFrame,
        highFrame,
        ...(this.isHaltedOnAttach ? {} : { threadId }),
      });
      const listResult = this.isHaltedOnAttach
        ? await raceTimeout(frameRequest, 1500, "stack-list-frames timed out")
        : await frameRequest;
      const frames = listResult.stack || [];

      const stack = frames.map((frame) => {
        let source;
        if (frame.fullname) {
          source = new Source(
            path.basename(frame.file || frame.fullname),
            frame.fullname
          );
        }
        let line;
        if (frame.line) {
          line = parseInt(frame.line, 10);
        }
        const frameHandle = this.frameHandles.create({
          threadId: args.threadId,
          frameId: parseInt(frame.level, 10),
        });
        const name = frame.func || frame.fullname || "";
        const sf = new StackFrame(
          frameHandle,
          name,
          source,
          line
        ) as DebugProtocol.StackFrame;
        sf.instructionPointerReference = frame.addr;
        return sf;
      });

      response.body = {
        stackFrames: stack,
        totalFrames: depth,
      };

      this.sendResponse(response);
    } catch (err) {
      if (this.isHaltedOnAttach) {
        response.body = { stackFrames: [], totalFrames: 0 };
        this.sendResponse(response);
        return;
      }
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected stubExecThread(threadId?: number): number | undefined {
    return this.isHaltedOnAttach ? undefined : threadId;
  }

  protected async nextRequest(
    response: DebugProtocol.NextResponse,
    args: DebugProtocol.NextArguments
  ): Promise<void> {
    try {
      if (this.isHaltedOnAttach && args.granularity !== "instruction") {
        await this.stepOverStubSource(args.threadId);
        this.sendResponse(response);
        return;
      }
      if (this.isHaltedOnAttach) {
        await this.selectStubThread(args.threadId);
      }
      const threadId = this.stubExecThread(args.threadId);
      await (args.granularity === "instruction"
        ? mi.sendExecNextInstruction(this.gdb, threadId)
        : mi.sendExecNext(this.gdb, threadId));
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected frameCodeAddress(frame?: { addr?: string }): number | undefined {
    const raw = frame?.addr?.trim();
    if (!raw) {
      return undefined;
    }
    const hex = raw.match(/0x([0-9a-f]+)/i);
    if (hex) {
      const parsed = parseInt(hex[1], 16);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    }
    return this.parseCodeAddress(raw);
  }

  protected async refreshStubTopFrame(): Promise<void> {
    try {
      const listed = await mi.sendStackListFramesRequest(this.gdb, {
        lowFrame: 0,
        highFrame: 0,
      });
      const top = listed.stack?.[0];
      if (top) {
        this.stubStoppedFrame = top;
      }
    } catch (err) {
      logger.warn(
        `Stub step into could not read the current frame: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  protected resetStubStepInto(): void {
    this.stubStepInto = false;
    this.stubStepIntoCallSite = undefined;
    this.stubStepIntoRegister = undefined;
    this.stubStepIntoUnwind = false;
    this.stubTrampolineHops = 0;
    this.stubStepIntoRetries = 0;
  }

  protected finishStubStepInto(result: any): void {
    if (!this.stubStepInto) {
      return;
    }
    void this.clearStubStepTempBreakpoints();
    void this.restoreStubStepBreakpoints();
    this.noteStubStop(result);
    this.resetStubStepInto();
    this.sendStoppedEvent("step", this.stubCurrentThreadId || 1, true);
  }

  protected async readCodeRegister(
    register: string
  ): Promise<number | undefined> {
    try {
      const result = await mi.sendDataEvaluateExpression(
        this.gdb,
        `$${register}`
      );
      const match = result.value?.match(/0x([0-9a-f]+)/i);
      if (!match) {
        return undefined;
      }
      const parsed = parseInt(match[1], 16);
      return Number.isFinite(parsed) && parsed > 0x1000 ? parsed : undefined;
    } catch (err) {
      logger.warn(
        `Stub step into could not read $${register}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return undefined;
    }
  }

  protected async lookupStubStepIntoCall(
    pc: number,
    originLine: number
  ): Promise<StubStepIntoCall | undefined> {
    try {
      const decoded = await mi.sendDataDisassemble(
        this.gdb,
        `0x${pc.toString(16)}`,
        `0x${(pc + 0x80).toString(16)}`
      );
      return stepIntoCall(
        this.flattenStubDisassembly(decoded),
        pc,
        originLine
      );
    } catch (err) {
      logger.warn(
        `Stub step into disassembly failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return undefined;
    }
  }

  /**
   * Continue to the callee when its address is known. False means the
   * caller should source-step instead.
   */
  protected async tryArmStubStepInto(
    call: StubStepIntoCall | undefined,
    pc: number | undefined
  ): Promise<boolean> {
    try {
      if (call?.kind === "direct") {
        await this.continueToStubAddresses([call.address]);
        return true;
      }
      if (call?.kind === "indirect" && pc !== undefined && call.at === pc) {
        const target = await this.readCodeRegister(call.register);
        if (target === undefined) {
          return false;
        }
        await this.continueToStubAddresses([target]);
        return true;
      }
      if (call?.kind === "indirect") {
        this.stubStepIntoCallSite = call.at;
        this.stubStepIntoRegister = call.register;
        await this.continueToStubAddresses([call.at]);
        return true;
      }
      return false;
    } catch (err) {
      logger.warn(
        `Stub step into could not arm a breakpoint: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      await this.clearStubStepTempBreakpoints();
      this.stubStepIntoCallSite = undefined;
      this.stubStepIntoRegister = undefined;
      return false;
    }
  }

  protected async calleeAddressFromStack(): Promise<number | undefined> {
    try {
      const listed = await mi.sendStackListFramesRequest(this.gdb, {
        lowFrame: 0,
        highFrame: 8,
      });
      for (const frame of listed.stack || []) {
        if (isWindowExceptionFrame(frame)) {
          continue;
        }
        const pc = this.frameCodeAddress(frame);
        if (pc === undefined) {
          continue;
        }
        const start = Math.max(0, pc - 16);
        const decoded = await mi.sendDataDisassemble(
          this.gdb,
          `0x${start.toString(16)}`,
          `0x${(pc + 8).toString(16)}`
        );
        const target = directCallNear(
          this.flattenStubDisassembly(decoded),
          pc
        );
        if (target !== undefined) {
          // The call is about to be re-executed. A breakpoint on that line
          // would stop in the caller instead of the callee.
          const source = this.stubFrameSource(frame.file, frame.fullname);
          await this.disableBreakpointsOnStubLine(
            source?.path,
            this.stubFrameLine(frame.line)
          );
          return target;
        }
      }
    } catch (err) {
      logger.warn(
        `Stub step into could not read the call: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    return undefined;
  }

  protected async stepInstructionOrFinish(): Promise<void> {
    try {
      await mi.sendExecStepInstruction(this.gdb);
    } catch (err) {
      logger.warn(
        `Stub step into instruction step failed: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      this.finishStubStepInto({
        reason: "step",
        frame: this.stubStoppedFrame,
      });
    }
  }

  protected async beginStubStepIntoUnwind(): Promise<void> {
    if (!this.stubStepIntoUnwind) {
      this.stubStepIntoUnwind = true;
      this.stubTrampolineHops = 0;
      logger.warn(
        "Stub step into is single-stepping out of the Xtensa window handler"
      );
    }
    await this.stepInstructionOrFinish();
  }

  protected async recoverStubStepIntoTarget(): Promise<void> {
    if (!this.stubStepInto) {
      return;
    }
    const target = await this.calleeAddressFromStack();
    if (target !== undefined) {
      try {
        await this.continueToStubAddresses([target]);
        return;
      } catch (err) {
        logger.warn(
          `Stub step into could not resume to the callee: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        await this.clearStubStepTempBreakpoints();
      }
    }
    await this.beginStubStepIntoUnwind();
  }

  protected async redirectStubStepInto(): Promise<void> {
    const register = this.stubStepIntoRegister;
    this.stubStepIntoCallSite = undefined;
    this.stubStepIntoRegister = undefined;
    await this.clearStubStepTempBreakpoints();
    const target = register
      ? await this.readCodeRegister(register)
      : undefined;
    if (target === undefined) {
      try {
        await mi.sendExecStep(this.gdb);
      } catch (err) {
        logger.warn(
          `Stub step into failed at an indirect call: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        this.finishStubStepInto({
          reason: "step",
          frame: this.stubStoppedFrame,
        });
      }
      return;
    }
    try {
      await this.continueToStubAddresses([target]);
    } catch (err) {
      logger.warn(
        `Stub step into could not enter an indirect call: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      await this.clearStubStepTempBreakpoints();
      await this.beginStubStepIntoUnwind();
    }
  }

  protected async abandonCallSiteAndRecover(): Promise<void> {
    this.stubStepIntoCallSite = undefined;
    this.stubStepIntoRegister = undefined;
    await this.clearStubStepTempBreakpoints();
    await this.recoverStubStepIntoTarget();
  }

  /**
   * RFWO re-executes the call that spilled. Stepping out of the handler can
   * land back on that call; run it again so Step Into still enters the callee.
   */
  protected async resumeRetriedCall(result: any): Promise<void> {
    const pc = this.frameCodeAddress(result?.frame);
    if (pc === undefined || this.stubStepIntoRetries >= 2) {
      this.finishStubStepInto(result);
      return;
    }
    let call: StubStepIntoCall | undefined;
    try {
      const decoded = await mi.sendDataDisassemble(
        this.gdb,
        `0x${pc.toString(16)}`,
        `0x${(pc + 8).toString(16)}`
      );
      call = callInstructionAt(this.flattenStubDisassembly(decoded), pc);
    } catch (err) {
      logger.warn(
        `Stub step into could not read the retried call: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    if (!call) {
      this.finishStubStepInto(result);
      return;
    }
    const frame = result?.frame;
    const source = frame
      ? this.stubFrameSource(frame.file, frame.fullname)
      : undefined;
    await this.disableBreakpointsOnStubLine(
      source?.path,
      this.stubFrameLine(frame?.line)
    );
    this.stubStepIntoRetries++;
    this.stubStepIntoUnwind = false;
    this.stubTrampolineHops = 0;
    const armed = await this.tryArmStubStepInto(call, pc);
    if (!armed) {
      this.finishStubStepInto(result);
    }
  }

  protected consumeStubStepIntoStop(result: any): void {
    const frame = result?.frame;
    const spill = isWindowExceptionFrame(frame);
    if (this.stubStepIntoUnwind) {
      if (spill && this.stubTrampolineHops < 48) {
        this.stubTrampolineHops++;
        void this.stepInstructionOrFinish();
        return;
      }
      void this.resumeRetriedCall(result);
      return;
    }
    const here = this.frameCodeAddress(frame);
    if (
      !spill &&
      this.stubStepIntoCallSite !== undefined &&
      here === this.stubStepIntoCallSite
    ) {
      void this.redirectStubStepInto();
      return;
    }
    if (spill) {
      if (this.stubStepIntoCallSite !== undefined) {
        void this.abandonCallSiteAndRecover();
        return;
      }
      if (this.stubStepTempBreakpoints.length > 0 && this.stubTrampolineHops < 3) {
        this.stubTrampolineHops++;
        void mi.sendExecContinue(this.gdb);
        return;
      }
      if (this.stubTrampolineHops < 3) {
        this.stubTrampolineHops++;
        void this.recoverStubStepIntoTarget();
        return;
      }
      void this.beginStubStepIntoUnwind();
      return;
    }
    this.finishStubStepInto(result);
  }

  /**
   * Step Into on the UART stub. A windowed call spills in xtensa_vectors.S
   * before the callee runs; continuing to the callee skips that file.
   */
  protected async stepIntoStubSource(threadId?: number): Promise<void> {
    await this.selectStubThread(threadId);
    await this.refreshStubTopFrame();
    const frame = this.stubStoppedFrame;
    this.resetStubStepInto();
    this.stubStepInto = true;
    try {
      if (isWindowExceptionFrame(frame)) {
        await this.recoverStubStepIntoTarget();
        return;
      }
      const source = frame
        ? this.stubFrameSource(frame.file, frame.fullname)
        : undefined;
      const line = this.stubFrameLine(frame?.line);
      const pc = this.frameCodeAddress(frame);
      try {
        await mi.sendStackSelectFrame(this.gdb, { framenum: 0 });
      } catch (err) {
        logger.warn(
          `stack-select-frame failed: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
      await this.disableBreakpointsOnStubLine(source?.path, line);
      const call =
        pc !== undefined && line
          ? await this.lookupStubStepIntoCall(pc, line)
          : undefined;
      const armed = await this.tryArmStubStepInto(call, pc);
      if (!armed) {
        await mi.sendExecStep(this.gdb);
      }
    } catch (err) {
      this.resetStubStepInto();
      await this.clearStubStepTempBreakpoints();
      await this.restoreStubStepBreakpoints();
      throw err;
    }
  }

  protected async stepInRequest(
    response: DebugProtocol.StepInResponse,
    args: DebugProtocol.StepInArguments
  ): Promise<void> {
    try {
      if (this.isHaltedOnAttach && args.granularity !== "instruction") {
        await this.stepIntoStubSource(args.threadId);
        this.sendResponse(response);
        return;
      }
      if (this.isHaltedOnAttach) {
        await this.selectStubThread(args.threadId);
      }
      const threadId = this.stubExecThread(args.threadId);
      await (args.granularity === "instruction"
        ? mi.sendExecStepInstruction(this.gdb, threadId)
        : mi.sendExecStep(this.gdb, threadId));
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async stepOutRequest(
    response: DebugProtocol.StepOutResponse,
    args: DebugProtocol.StepOutArguments
  ): Promise<void> {
    try {
      if (this.isHaltedOnAttach) {
        await this.selectStubThread(args.threadId);
      }
      await mi.sendExecFinish(this.gdb, this.stubExecThread(args.threadId));
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async continueRequest(
    response: DebugProtocol.ContinueResponse,
    args: DebugProtocol.ContinueArguments
  ): Promise<void> {
    try {
      if (this.isHaltedOnAttach) {
        await this.selectStubThread(args.threadId);
      }
      await mi.sendExecContinue(
        this.gdb,
        this.stubExecThread(args.threadId)
      );
      let isAllThreadsContinued;
      if (this.gdb.isNonStopMode()) {
        isAllThreadsContinued = args.threadId ? false : true;
      } else {
        isAllThreadsContinued = true;
      }
      response.body = {
        allThreadsContinued: isAllThreadsContinued,
      };
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async pauseRequest(
    response: DebugProtocol.PauseResponse,
    args: DebugProtocol.PauseArguments
  ): Promise<void> {
    try {
      this.gdb.pause(args.threadId);
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected scopesRequest(
    response: DebugProtocol.ScopesResponse,
    args: DebugProtocol.ScopesArguments
  ): void {
    const frame: FrameVariableReference = {
      type: "frame",
      frameHandle: args.frameId,
    };

    const registers: RegisterVariableReference = {
      type: "registers",
      frameHandle: args.frameId,
    };

    response.body = {
      scopes: [
        new Scope(
          "Local",
          this.variableHandles.create(frame),
          this.isHaltedOnAttach
        ),
        new Scope("Registers", this.variableHandles.create(registers), true),
      ],
    };

    this.sendResponse(response);
  }

  protected async variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments
  ): Promise<void> {
    const variables = new Array<DebugProtocol.Variable>();
    response.body = {
      variables,
    };
    try {
      const ref = this.variableHandles.get(args.variablesReference);
      if (!ref) {
        this.sendResponse(response);
        return;
      }
      if (ref.type === "registers") {
        response.body.variables = await this.handleVariableRequestRegister(ref);
      } else if (ref.type === "frame") {
        response.body.variables = await this.handleVariableRequestFrame(ref);
      } else if (ref.type === "object") {
        response.body.variables = await this.handleVariableRequestObject(ref);
      }
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async setVariableRequest(
    response: DebugProtocol.SetVariableResponse,
    args: DebugProtocol.SetVariableArguments
  ): Promise<void> {
    try {
      const ref = this.variableHandles.get(args.variablesReference);
      if (!ref) {
        this.sendResponse(response);
        return;
      }
      const frame = this.frameHandles.get(ref.frameHandle);
      if (!frame) {
        this.sendResponse(response);
        return;
      }
      const parentVarname = ref.type === "object" ? ref.varobjName : "";
      let varname =
        parentVarname +
        (parentVarname === "" ? "" : ".") +
        args.name.replace(/^\[(\d+)\]/, "$1");
      if (ref.type === "registers") {
        varname = "$" + args.name;
      }
      const depth =
        ref.type === "registers"
          ? this.getRegisterVarDepth()
          : await this.getStackDepth();
      let varobj = this.gdb.varManager.getVar(
        frame.frameId,
        frame.threadId,
        depth,
        varname,
        ref.type
      );
      if (!varobj && ref.type === "registers") {
        const varCreateResponse = await mi.sendVarCreate(this.gdb, {
          expression: "$" + args.name,
          frameId: frame.frameId,
          threadId: frame.threadId,
        });
        varobj = this.gdb.varManager.addVar(
          frame.frameId,
          frame.threadId,
          depth,
          args.name,
          false,
          false,
          varCreateResponse,
          ref.type
        );
        await mi.sendVarSetFormatToHex(this.gdb, varobj.varname);
      }
      let assign;
      if (varobj) {
        assign = await mi.sendVarAssign(this.gdb, {
          varname: varobj.varname,
          expression: args.value,
        });
      } else {
        try {
          assign = await mi.sendVarAssign(this.gdb, {
            varname,
            expression: args.value,
          });
        } catch (err) {
          if (parentVarname === "") {
            throw err; // no recovery possible
          }
          const children = await mi.sendVarListChildren(this.gdb, {
            name: parentVarname,
            printValues: mi.MIVarPrintValues.all,
          });
          for (const child of children.children) {
            if (this.isChildOfClass(child)) {
              const grandchildVarname =
                child.name + "." + args.name.replace(/^\[(\d+)\]/, "$1");
              varobj = this.gdb.varManager.getVar(
                frame.frameId,
                frame.threadId,
                depth,
                grandchildVarname
              );
              try {
                assign = await mi.sendVarAssign(this.gdb, {
                  varname: grandchildVarname,
                  expression: args.value,
                });
                break;
              } catch (err) {
                continue; // try another child
              }
            }
          }
          if (!assign) {
            throw err; // no recovery possible
          }
        }
      }
      if (ref.type === "object" && ref.varobjName) {
        const isRegisterVariable = await this.checkIfVariableIsARegister(
          frame,
          ref.frameHandle,
          ref.varobjName
        );
        if (isRegisterVariable) {
          this.sendInvalidatedEvent(
            ["variables"],
            frame.threadId,
            frame.frameId
          );
        }
      }
      response.body = {
        value: assign.value,
        type: varobj ? varobj.type : undefined,
        variablesReference:
          varobj && parseInt(varobj.numchild, 10) > 0
            ? this.variableHandles.create({
                type: "object",
                frameHandle: ref.frameHandle,
                varobjName: varobj.varname,
              })
            : 0,
      };
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
    this.sendResponse(response);
  }

  protected async evaluateRequest(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments
  ): Promise<void> {
    response.body = {
      result: "Error: could not evaluate expression",
      variablesReference: 0,
    }; // default response
    try {
      if (args.frameId === undefined) {
        throw invalidConfiguration("evaluateRequest.frameId");
      }

      const frame = this.frameHandles.get(args.frameId);
      if (!frame) {
        this.sendResponse(response);
        return;
      }

      if (args.expression.startsWith(">") && args.context === "repl") {
        if (args.expression[1] === "-") {
          await this.gdb.sendCommand(args.expression.slice(1));
        } else {
          await mi.sendInterpreterExecConsole(this.gdb, {
            threadId: frame.threadId,
            frameId: frame.frameId,
            command: args.expression.slice(1),
          });
        }
        response.body = {
          result: "\r",
          variablesReference: 0,
        };
        this.sendResponse(response);
        return;
      }

      const depth = await this.getStackDepth();
      let varobj = this.gdb.varManager.getVar(
        frame.frameId,
        frame.threadId,
        depth,
        args.expression
      );
      if (!varobj) {
        const varCreateResponse = await mi.sendVarCreate(this.gdb, {
          expression: args.expression,
          frameId: frame.frameId,
          threadId: frame.threadId,
        });
        varobj = this.gdb.varManager.addVar(
          frame.frameId,
          frame.threadId,
          depth,
          args.expression,
          false,
          false,
          varCreateResponse
        );
      } else {
        const vup = await mi.sendVarUpdate(this.gdb, {
          name: varobj.varname,
        });
        const update = vup.changelist[0];
        if (update) {
          if (update.in_scope === "true") {
            if (update.name === varobj.varname) {
              varobj.value = update.value;
            }
          } else {
            this.gdb.varManager.removeVar(
              frame.frameId,
              frame.threadId,
              depth,
              varobj.varname
            );
            await mi.sendVarDelete(this.gdb, {
              varname: varobj.varname,
            });
            const varCreateResponse = await mi.sendVarCreate(this.gdb, {
              expression: args.expression,
              frameId: frame.frameId,
              threadId: frame.threadId,
            });
            varobj = this.gdb.varManager.addVar(
              frame.frameId,
              frame.threadId,
              depth,
              args.expression,
              false,
              false,
              varCreateResponse
            );
          }
        }
      }
      if (varobj) {
        const result =
          args.context === "variables" && Number(varobj.numchild)
            ? await this.getChildElements(varobj, args.frameId)
            : varobj.value;
        response.body = {
          result,
          type: varobj.type,
          variablesReference:
            parseInt(varobj.numchild, 10) > 0
              ? this.variableHandles.create({
                  type: "object",
                  frameHandle: args.frameId,
                  varobjName: varobj.varname,
                })
              : 0,
        };
      }

      this.sendResponse(response);
    } catch (err) {
      if (args.context && args.context === "hover") {
        response.body = {
          result: "Hovered expression could not be evaluated",
          variablesReference: 0,
        };
        this.sendResponse(response);
        return;
      }
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async getChildElements(varobj: VarObjType, frameHandle: number) {
    if (Number(varobj.numchild) > 0) {
      const objRef: ObjectVariableReference = {
        type: "object",
        frameHandle: frameHandle,
        varobjName: varobj.varname,
      };
      const childVariables: DebugProtocol.Variable[] = await this.handleVariableRequestObject(
        objRef
      );
      const value = arrayChildRegex.test(varobj.type)
        ? childVariables.map<string | number | boolean>((child) =>
            this.convertValue(child)
          )
        : childVariables.reduce<Record<string, string | number | boolean>>(
            (accum, child) => (
              (accum[child.name] = this.convertValue(child)), accum
            ),
            {}
          );
      return JSON.stringify(value, null, 2);
    }
    return varobj.value;
  }

  protected convertValue(variable: DebugProtocol.Variable) {
    const varValue = variable.value;
    const varType = String(variable.type);
    if (cNumberTypeRegex.test(varType)) {
      if (numberRegex.test(varValue)) {
        return Number(varValue);
      } else {
        // probably a string/other representation
        return String(varValue);
      }
    } else if (cBoolRegex.test(varType)) {
      return Boolean(varValue);
    } else {
      return varValue;
    }
  }

  /**
   * Implement the cdt-gdb-adapter/Memory request.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async memoryRequest(response: MemoryResponse, args: any) {
    try {
      if (typeof args.address !== "string") {
        throw invalidConfiguration("memoryRequest.address");
      }

      if (typeof args.length !== "number") {
        throw invalidConfiguration("memoryRequest.length");
      }

      if (
        typeof args.offset !== "number" &&
        typeof args.offset !== "undefined"
      ) {
        throw invalidConfiguration("memoryRequest.offset");
      }

      const typedArgs = args as MemoryRequestArguments;

      const result = await sendDataReadMemoryBytes(
        this.gdb,
        typedArgs.address,
        typedArgs.length,
        typedArgs.offset
      );
      response.body = {
        data: result.memory[0].contents,
        address: result.memory[0].begin,
      };
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async disassembleRequest(
    response: DebugProtocol.DisassembleResponse,
    args: CDTDisassembleArguments
  ) {
    try {
      // Clear the inserted functions cache for each new disassembly request
      clearInsertedFunctionsCache();

      if (!args.memoryReference) {
        throw invalidConfiguration("disassembleRequest.memoryReference");
      }
      const instructionStartOffset = args.instructionOffset ?? 0;
      const instructionEndOffset =
        args.instructionCount + instructionStartOffset;
      const instructions: DebugProtocol.DisassembledInstruction[] = [];
      const memoryReference =
        args.offset === undefined
          ? args.memoryReference
          : calculateMemoryOffset(args.memoryReference, args.offset);

      if (instructionStartOffset < 0) {
        // Getting lower memory area
        const list = await getInstructions(
          this.gdb,
          memoryReference,
          instructionStartOffset
        );

        // Add them to instruction list
        instructions.push(...list);
      }

      if (instructionEndOffset > 0) {
        // Getting higher memory area
        const list = await getInstructions(
          this.gdb,
          memoryReference,
          instructionEndOffset
        );

        // Add them to instruction list
        instructions.push(...list);
      }

      response.body = {
        instructions,
      };
      this.sendResponse(response);
    } catch (err) {
      const message = resolveDapErrorMessage(err);
      this.sendEvent(new OutputEvent(`Error: ${message}`));
      this.sendErrorResponse(response, 1, message);
    }
  }

  protected async readMemoryRequest(
    response: DebugProtocol.ReadMemoryResponse,
    args: DebugProtocol.ReadMemoryArguments
  ): Promise<void> {
    try {
      if (args.count) {
        const result = await sendDataReadMemoryBytes(
          this.gdb,
          args.memoryReference,
          args.count,
          args.offset
        );
        response.body = {
          data: hexToBase64(result.memory[0].contents),
          address: result.memory[0].begin,
        };
        this.sendResponse(response);
      } else {
        this.sendResponse(response);
      }
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  /**
   * Implement the memoryWrite request.
   */
  protected async writeMemoryRequest(
    response: DebugProtocol.WriteMemoryResponse,
    args: DebugProtocol.WriteMemoryArguments
  ) {
    try {
      const { memoryReference, data } = args;
      const typeofAddress = typeof memoryReference;
      const typeofContent = typeof data;
      if (typeofAddress !== "string") {
        throw invalidConfiguration("writeMemoryRequest.address");
      }
      if (typeofContent !== "string") {
        throw invalidConfiguration("writeMemoryRequest.content");
      }
      const hexContent = base64ToHex(data);
      await sendDataWriteMemoryBytes(this.gdb, memoryReference, hexContent);
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected async disconnectRequest(
    response: DebugProtocol.DisconnectResponse,
    _args: DebugProtocol.DisconnectArguments
  ): Promise<void> {
    try {
      this.registerCompositeCache.clear();
      await this.gdb.sendGDBExit();
      this.sendResponse(response);
    } catch (err) {
      this.sendErrorResponse(
        response,
        1,
        resolveDapErrorMessage(err)
      );
    }
  }

  protected sendStoppedEvent(
    reason: string,
    threadId: number,
    allThreadsStopped?: boolean
  ) {
    // Reset frame handles and variables for new context
    this.frameHandles.reset();
    this.variableHandles.reset();
    // Send the event
    this.sendEvent(new StoppedEvent(reason, threadId, allThreadsStopped));
  }

  protected handleGDBStopped(result: any) {
    if (this.isHaltedOnAttach && this.stubStepInto) {
      if (result?.reason !== "exited" && result?.reason !== "exited-normally") {
        this.consumeStubStepIntoStop(result);
        return;
      }
      this.resetStubStepInto();
    }
    if (this.isHaltedOnAttach) {
      const trampoline = this.isStubTrampolineFrame(result?.frame);
      if (
        this.stubStepResume &&
        trampoline &&
        !this.stubTrampolineResumeStarted
      ) {
        this.stubTrampolineResumeStarted = true;
        if (this.stubStepTempBreakpoints.length > 0) {
          void mi.sendExecContinue(this.gdb);
        } else {
          void this.continuePastStubTrampoline();
        }
        return;
      }
      void this.clearStubStepTempBreakpoints();
      void this.restoreStubStepBreakpoints();
      this.noteStubStop(result);
      if (this.stubStepResume && !trampoline && this.stubStepLanded(result?.frame)) {
        this.stubStepResume = undefined;
        this.stubTrampolineResumeStarted = false;
        this.sendStoppedEvent("step", this.stubCurrentThreadId || 1, true);
        return;
      }
      this.stubStepResume = undefined;
      this.stubTrampolineResumeStarted = false;
    }
    const getThreadId = (resultData: any) => {
      if (this.isHaltedOnAttach) {
        return this.stubCurrentThreadId || 1;
      }
      const parsed = parseInt(resultData["thread-id"], 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    };
    const getAllThreadsStopped = (resultData: any) => {
      if (this.isHaltedOnAttach) {
        return true;
      }
      return (
        !!resultData["stopped-threads"] &&
        resultData["stopped-threads"] === "all"
      );
    };

    switch (result.reason) {
      case "exited":
      case "exited-normally":
        this.sendEvent(new TerminatedEvent());
        break;
      case "breakpoint-hit":
        if (this.logPointMessages[result.bkptno]) {
          this.sendEvent(new OutputEvent(this.logPointMessages[result.bkptno]));
          mi.sendExecContinue(this.gdb);
        } else {
          const reason =
            this.functionBreakpoints.indexOf(result.bkptno) > -1
              ? "function breakpoint"
              : "breakpoint";
          this.sendStoppedEvent(
            reason,
            getThreadId(result),
            getAllThreadsStopped(result)
          );
        }
        break;
      case "end-stepping-range":
      case "function-finished":
        this.sendStoppedEvent(
          "step",
          getThreadId(result),
          getAllThreadsStopped(result)
        );
        break;
      case "signal-received": {
        const name = result["signal-name"] || "signal";
        this.sendStoppedEvent(
          name,
          getThreadId(result),
          getAllThreadsStopped(result)
        );
        break;
      }
      default:
        this.sendStoppedEvent(
          "generic",
          getThreadId(result),
          getAllThreadsStopped(result)
        );
    }
  }

  protected handleGDBAsync(resultClass: string, resultData: any) {
    const updateIsRunning = () => {
      this.isRunning = this.threads.length ? true : false;
      for (const thread of this.threads) {
        if (!thread.running) {
          this.isRunning = false;
        }
      }
    };
    switch (resultClass) {
      case "running":
        if (this.gdb.isNonStopMode()) {
          const id = parseInt(resultData["thread-id"], 10);
          for (const thread of this.threads) {
            if (thread.id === id) {
              thread.running = true;
            }
          }
        } else {
          for (const thread of this.threads) {
            thread.running = true;
          }
        }
        updateIsRunning();
        break;
      case "stopped": {
        let suppressHandleGDBStopped = false;
        if (this.gdb.isNonStopMode()) {
          const id = parseInt(resultData["thread-id"], 10);
          for (const thread of this.threads) {
            if (thread.id === id) {
              thread.running = false;
            }
          }
          if (
            this.waitPaused &&
            resultData.reason === "signal-received" &&
            this.waitPausedThreadId === id
          ) {
            suppressHandleGDBStopped = true;
          }
        } else {
          for (const thread of this.threads) {
            thread.running = false;
          }
          if (this.waitPaused && resultData.reason === "signal-received") {
            suppressHandleGDBStopped = true;
          }
        }

        if (this.waitPaused) {
          if (!suppressHandleGDBStopped) {
            // if we aren't suppressing the stopped event going
            // to the client, then we also musn't resume the
            // target after inserting the breakpoints
            this.waitPausedNeeded = false;
          }
          this.waitPaused();
          this.waitPaused = undefined;
        }

        const wasRunning = this.isRunning;
        updateIsRunning();
        if (this.isHaltedOnAttach && this.stubHoldStops) {
          this.queuedStubStop = resultData;
          this.noteStubStop(resultData);
          break;
        }
        if (
          !suppressHandleGDBStopped &&
          (this.gdb.isNonStopMode() ||
            (wasRunning && !this.isRunning) ||
            (this.isHaltedOnAttach && this.gdbStubUiReady))
        ) {
          if (this.isInitialized) {
            this.handleGDBStopped(resultData);
          }
        }
        break;
      }
      default:
        logger.warn(
          `GDB unhandled async: ${resultClass}: ${JSON.stringify(resultData)}`
        );
    }
  }

  protected handleGDBNotify(notifyClass: string, notifyData: any) {
    switch (notifyClass) {
      case "thread-created":
        this.threads.push(this.convertThread(notifyData));
        break;
      case "thread-exited": {
        const thread: mi.MIThreadInfo = notifyData;
        const exitId = parseInt(thread.id, 10);
        this.threads = this.threads.filter((t) => t.id !== exitId);
        break;
      }
      case "thread-selected":
      case "thread-group-added":
      case "thread-group-started":
      case "thread-group-exited":
      case "library-loaded":
      case "breakpoint-modified":
      case "breakpoint-deleted":
      case "cmd-param-changed":
        // Known unhandled notifies
        break;
      default:
        logger.warn(
          `GDB unhandled notify: ${notifyClass}: ${JSON.stringify(notifyData)}`
        );
    }
  }

  protected async handleVariableRequestFrame(
    ref: FrameVariableReference
  ): Promise<DebugProtocol.Variable[]> {
    // initialize variables array and dereference the frame handle
    const variables: DebugProtocol.Variable[] = [];
    const frame = this.frameHandles.get(ref.frameHandle);
    if (!frame) {
      return Promise.resolve(variables);
    }

    // vars used to determine if we should call sendStackListVariables()
    let callStack = false;
    let numVars = 0;

    // stack depth necessary for differentiating between similarly named variables at different stack depths
    const depth = await this.getStackDepth();

    // array of varnames to delete. Cannot delete while iterating through the vars array below.
    const toDelete = new Array<string>();

    // get the list of vars we need to update for this frameId/threadId/depth tuple
    const vars = this.gdb.varManager.getVars(
      frame.frameId,
      frame.threadId,
      depth
    );
    if (vars) {
      for (const varobj of vars) {
        // ignore expressions and child entries
        if (varobj.isVar && !varobj.isChild) {
          // request update from GDB
          const vup = await mi.sendVarUpdate(this.gdb, {
            name: varobj.varname,
          });
          // if changelist is length 0, update is undefined
          const update = vup.changelist[0];
          let pushVar = true;
          if (update) {
            if (update.in_scope === "true") {
              numVars++;
              if (update.name === varobj.varname) {
                // don't update the parent value to a child's value
                varobj.value = update.value;
              }
            } else {
              // var is out of scope, delete it and call sendStackListVariables() later
              callStack = true;
              pushVar = false;
              toDelete.push(update.name);
            }
          } else if (varobj.value) {
            // value hasn't updated but it's still in scope
            numVars++;
          }
          // only push entries to the result that aren't being deleted
          if (pushVar) {
            let value = varobj.value;
            // if we have an array parent entry, we need to display the address.
            if (arrayRegex.test(varobj.type)) {
              value = await this.getAddr(varobj);
            }
            const hasChildren = parseInt(varobj.numchild, 10) > 0;
            const displayValue = hasChildren
              ? this.valueForVariableWithChildren(value, varobj.type)
              : value;
            variables.push({
              name: varobj.expression,
              evaluateName: varobj.expression,
              value: displayValue,
              type: varobj.type,
              memoryReference: `&(${varobj.expression})`,
              variablesReference: hasChildren
                ? this.variableHandles.create({
                    type: "object",
                    frameHandle: ref.frameHandle,
                    varobjName: varobj.varname,
                  })
                : 0,
            });
          }
        }
      }
      // clean up out of scope entries
      for (const varname of toDelete) {
        await this.gdb.varManager.removeVar(
          frame.frameId,
          frame.threadId,
          depth,
          varname
        );
      }
    }
    // if we had out of scope entries or no entries in the frameId/threadId/depth tuple, query GDB for new ones
    if (callStack === true || numVars === 0) {
      const result = await mi.sendStackListVariables(this.gdb, {
        thread: frame.threadId,
        frame: frame.frameId,
        printValues: "simple-values",
      });
      for (const variable of result.variables) {
        let varobj = this.gdb.varManager.getVar(
          frame.frameId,
          frame.threadId,
          depth,
          variable.name
        );
        if (!varobj) {
          // create var in GDB and store it in the varMgr
          const varCreateResponse = await mi.sendVarCreate(this.gdb, {
            expression: variable.name,
            frameId: frame.frameId,
            threadId: frame.threadId,
          });
          varobj = this.gdb.varManager.addVar(
            frame.frameId,
            frame.threadId,
            depth,
            variable.name,
            true,
            false,
            varCreateResponse
          );
        } else {
          // var existed as an expression before. Now it's a variable too.
          varobj = await this.gdb.varManager.updateVar(
            frame.frameId,
            frame.threadId,
            depth,
            varobj
          );
          varobj.isVar = true;
        }
        let value = varobj.value;
        // if we have an array parent entry, we need to display the address.
        if (arrayRegex.test(varobj.type)) {
          value = await this.getAddr(varobj);
        }
        const hasChildren = parseInt(varobj.numchild, 10) > 0;
        const displayValue = hasChildren
          ? this.valueForVariableWithChildren(value, varobj.type)
          : value;
        variables.push({
          name: varobj.expression,
          evaluateName: varobj.expression,
          value: displayValue,
          type: varobj.type,
          memoryReference: `&(${varobj.expression})`,
          variablesReference: hasChildren
            ? this.variableHandles.create({
                type: "object",
                frameHandle: ref.frameHandle,
                varobjName: varobj.varname,
              })
            : 0,
        });
      }
    }
    return Promise.resolve(variables);
  }

  protected async handleVariableRequestObject(
    ref: ObjectVariableReference
  ): Promise<DebugProtocol.Variable[]> {
    // initialize variables array and dereference the frame handle
    const variables: DebugProtocol.Variable[] = [];
    const frame = this.frameHandles.get(ref.frameHandle);
    if (!frame) {
      return Promise.resolve(variables);
    }

    // fetch stack depth to obtain frameId/threadId/depth tuple
    const depth = await this.getStackDepth();
    // we need to keep track of children and the parent varname in GDB
    let children;
    let parentVarname = ref.varobjName;

    // if a varobj exists, use the varname stored there
    const varobj = this.gdb.varManager.getVarByName(
      frame.frameId,
      frame.threadId,
      depth,
      ref.varobjName
    );
    if (varobj) {
      children = await mi.sendVarListChildren(this.gdb, {
        name: varobj.varname,
        printValues: mi.MIVarPrintValues.all,
      });
      parentVarname = varobj.varname;
    } else {
      // otherwise use the parent name passed in the variable reference
      children = await mi.sendVarListChildren(this.gdb, {
        name: ref.varobjName,
        printValues: mi.MIVarPrintValues.all,
      });
    }
    // Grab the full path of parent.
    const topLevelPathExpression =
      varobj?.expression ?? (await this.getFullPathExpression(parentVarname));

    // iterate through the children
    for (const child of children.children) {
      // check if we're dealing with a C++ object. If we are, we need to fetch the grandchildren instead.
      const isClass = this.isChildOfClass(child);
      if (isClass) {
        const name = `${parentVarname}.${child.exp}`;
        const objChildren = await mi.sendVarListChildren(this.gdb, {
          name,
          printValues: mi.MIVarPrintValues.all,
        });
        // Append the child path to the top level full path.
        const parentClassName = `${topLevelPathExpression}.${child.exp}`;
        for (const objChild of objChildren.children) {
          const childName = `${name}.${objChild.exp}`;
          const hasChildren = parseInt(objChild.numchild, 10) > 0;
          variables.push({
            name: objChild.exp,
            evaluateName: `${parentClassName}.${objChild.exp}`,
            value: hasChildren
              ? this.valueForVariableWithChildren(objChild.value, objChild.type)
              : objChild.value ?? objChild.type,
            type: objChild.type,
            variablesReference: hasChildren
              ? this.variableHandles.create({
                  type: "object",
                  frameHandle: ref.frameHandle,
                  varobjName: childName,
                })
              : 0,
          });
        }
      } else {
        // check if we're dealing with an array
        let name = `${ref.varobjName}.${child.exp}`;
        let varobjName = name;
        let value = child.value ? child.value : child.type;
        const isArrayParent = arrayRegex.test(child.type);
        const isArrayChild =
          varobj !== undefined
            ? arrayRegex.test(varobj.type) && arrayChildRegex.test(child.exp)
            : false;
        if (isArrayChild) {
          // update the display name for array elements to have square brackets
          name = `[${child.exp}]`;
        }
        if (isArrayParent || isArrayChild) {
          // can't use a relative varname (eg. var1.a.b.c) to create/update a new var so fetch and track these
          // vars by evaluating their path expression from GDB
          const fullPath = await this.getFullPathExpression(child.name);
          // create or update the var in GDB
          let arrobj = this.gdb.varManager.getVar(
            frame.frameId,
            frame.threadId,
            depth,
            fullPath
          );
          if (!arrobj) {
            const varCreateResponse = await mi.sendVarCreate(this.gdb, {
              expression: fullPath,
              frameId: frame.frameId,
              threadId: frame.threadId,
            });
            arrobj = this.gdb.varManager.addVar(
              frame.frameId,
              frame.threadId,
              depth,
              fullPath,
              true,
              false,
              varCreateResponse
            );
          } else {
            arrobj = await this.gdb.varManager.updateVar(
              frame.frameId,
              frame.threadId,
              depth,
              arrobj
            );
          }
          // if we have an array parent entry, we need to display the address.
          if (isArrayParent) {
            value = await this.getAddr(arrobj);
          }
          arrobj.isChild = true;
          varobjName = arrobj.varname;
        }
        const variableName = isArrayChild ? name : child.exp;
        const evaluateName =
          isArrayParent || isArrayChild
            ? await this.getFullPathExpression(child.name)
            : `${topLevelPathExpression}.${child.exp}`;
        const hasChildren = parseInt(child.numchild, 10) > 0;
        const displayValue = hasChildren
          ? this.valueForVariableWithChildren(
              typeof value === "string" ? value : String(value),
              child.type
            )
          : value;
        variables.push({
          name: variableName,
          evaluateName,
          value: displayValue,
          type: child.type,
          variablesReference: hasChildren
            ? this.variableHandles.create({
                type: "object",
                frameHandle: ref.frameHandle,
                varobjName,
              })
            : 0,
        });
      }
    }
    return Promise.resolve(variables);
  }

  /**
   * Display value for a variable that has children. When GDB returns a placeholder like "{...}"
   * or "{}", show the type instead so the user sees e.g. "struct foo" or "union { ... }".
   * For union types, when flatVal (full union expansion) is provided, extract and show the scalar
   * member (e.g. uint128 = 0x0, int64 = 0x0) from flatVal; rawValue is often "{...}" or a scalar.
   */
  private valueForVariableWithChildren(
    rawValue: string | undefined,
    type: string,
    flatVal?: string
  ): string {
    const v = (rawValue ?? "").trim();
    const isUnion = /union\s/i.test(type);
    const fullUnionStr = (flatVal ?? "").trim();
    if (
      isUnion &&
      fullUnionStr.length > 0 &&
      fullUnionStr !== "{}" &&
      fullUnionStr !== "{...}"
    ) {
      const scalarMatch = fullUnionStr.match(
        /\w+\s*=\s*(0x[0-9a-fA-F]+|\d+)\s*[,}]/
      );
      if (scalarMatch && scalarMatch.length > 1) {
        return scalarMatch[1];
      }
    }
    const isPlaceholder =
      v === "" ||
      v === "{}" ||
      v === "{...}" ||
      v === "{ … }" ||
      /^\{\s*\.\.\.\s*\}$/.test(v);
    if (isPlaceholder) {
      return type || "<expand to view>";
    }
    return v;
  }

  /** Query GDB using varXX name to get complete variable name */
  protected async getFullPathExpression(inputVarName: string) {
    const exprResponse = await mi.sendVarInfoPathExpression(
      this.gdb,
      inputVarName
    );
    // result from GDB looks like (parentName).field so remove ().
    return exprResponse.path_expr.replace(/[()]/g, "");
  }

  // Register view
  // Assume that the register name are unchanging over time, and the same across all threads
  private registerMap = new Map<string, number>();
  private registerMapReverse = new Map<number, string>();
  /** Cache: register name -> true if composite (has children), false if scalar. Avoids repeated var-create/delete for scalars. */
  private registerCompositeCache = new Map<string, boolean>();

  /** Depth key used for register varobjs in varManager (registers are not scoped by stack frame). */
  private getRegisterVarDepth(): number {
    return 0;
  }

  private async checkIfVariableIsARegister(
    frame: { frameId: number; threadId: number },
    _frameHandle: number,
    parentVarname: string
  ): Promise<boolean> {
    if (!parentVarname) return false;
    try {
      const regDepth = this.getRegisterVarDepth();
      const rootName =
        parentVarname.indexOf(".") !== -1
          ? parentVarname.split(".")[0]
          : parentVarname;
      const rootVar = this.gdb.varManager.getVarByName(
        frame.frameId,
        frame.threadId,
        regDepth,
        rootName
      );
      if (rootVar?.varType === "registers") {
        return true;
      }
    } catch {
      // ignore path/update failure
    }
    return false;
  }

  /**
   * Send the DAP invalidated event so the client (e.g. VS Code) refetches variables and updates the Variables view.
   * See https://microsoft.github.io/debug-adapter-protocol/specification#InvalidatedEvent
   * @param areas The areas to invalidate (e.g., "variables"). Possible values: 'all' | 'stacks' | 'threads' | 'variables'.
   * @param threadId The ID of the thread to invalidate.
   * @param stackFrameId The ID of the stack frame to invalidate.
   */
  private sendInvalidatedEvent(
    areas: string[] = ["variables"],
    threadId?: number,
    stackFrameId?: number
  ): void {
    const ev = new InvalidatedEvent(areas, threadId, stackFrameId);
    this.sendEvent(ev);
  }

  private static readonly REGISTER_VAROBJ_CONCURRENCY = 4;

  /** Run async tasks with a limited concurrency pool to avoid overwhelming GDB/OpenOCD. */
  private async runWithPool<T, R>(
    items: T[],
    concurrency: number,
    fn: (item: T, index: number) => Promise<R>
  ): Promise<PromiseSettledResult<R>[]> {
    const results: PromiseSettledResult<R>[] = new Array(items.length);
    let index = 0;
    const runNext = async (): Promise<void> => {
      if (index >= items.length) return;
      const i = index++;
      try {
        results[i] = {
          status: "fulfilled",
          value: await fn(items[i], i),
        };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
      await runNext();
    };
    const workers = Array.from(
      { length: Math.min(concurrency, items.length) },
      () => runNext()
    );
    await Promise.all(workers);
    return results;
  }

  /** Set hexadecimal display format for a varobj and all its descendants (so union/array elements show in hex). */
  private async setRegisterVarObjFormatToHexRecursive(
    varname: string
  ): Promise<void> {
    try {
      await mi.sendVarSetFormatToHex(this.gdb, varname);
    } catch (e) {
      logger.warn(`Failed to set hex format for varobj ${varname}: ${e}`);
    }
    try {
      const childrenResult = await mi.sendVarListChildren(this.gdb, {
        name: varname,
        printValues: mi.MIVarPrintValues.no,
      });
      if (
        childrenResult &&
        childrenResult.children &&
        childrenResult.children.length > 0
      ) {
        await this.runWithPool(
          childrenResult.children,
          GDBDebugSession.REGISTER_VAROBJ_CONCURRENCY,
          (child) => this.setRegisterVarObjFormatToHexRecursive(child.name)
        );
      }
    } catch (e) {
      // no children or list failed
      logger.warn(`Failed to list children for varobj ${varname}: ${e}`);
    }
  }

  protected async handleVariableRequestRegister(
    ref: RegisterVariableReference
  ): Promise<DebugProtocol.Variable[]> {
    const variables: DebugProtocol.Variable[] = [];
    const frame = this.frameHandles.get(ref.frameHandle);
    if (!frame) {
      return Promise.resolve(variables);
    }

    if (this.registerMap.size === 0) {
      const result_names = await mi.sendDataListRegisterNames(this.gdb, {
        frameId: frame.frameId,
        threadId: frame.threadId,
      });
      let idx = 0;
      const registerNames = result_names["register-names"];
      for (const regs of registerNames) {
        if (regs !== "") {
          this.registerMap.set(regs, idx);
          this.registerMapReverse.set(idx, regs);
        }
        idx++;
      }
    }

    const result_values = await mi.sendDataListRegisterValues(this.gdb, {
      fmt: "x",
      frameId: frame.frameId,
      threadId: frame.threadId,
    });
    const reg_values = result_values["register-values"];

    const depth = this.getRegisterVarDepth();

    const flatValuesByReg = new Map<string, string>();
    for (const n of reg_values) {
      const reg = this.registerMapReverse.get(parseInt(n.number, 10));
      if (reg) {
        flatValuesByReg.set(reg, n.value);
      }
    }

    const varCreateResults = await this.runWithPool(
      reg_values,
      GDBDebugSession.REGISTER_VAROBJ_CONCURRENCY,
      async (n) => {
        const reg = this.registerMapReverse.get(parseInt(n.number, 10));
        if (!reg) return null;
        const existingVar = this.gdb.varManager.getVar(
          frame.frameId,
          frame.threadId,
          depth,
          "$" + reg,
          "registers"
        );
        if (existingVar) {
          const existingNum = parseInt(existingVar.numchild, 10);
          if (existingNum === 0) {
            this.registerCompositeCache.set(reg, false);
            try {
              await this.gdb.varManager.removeVar(
                frame.frameId,
                frame.threadId,
                depth,
                existingVar.varname
              );
              this.registerCompositeCache.set(reg, false);
            } catch (err) {
              logger.warn(
                `Failed to remove register varobj '${existingVar.varname}' for register '${reg}': ${err}`
              );
            }
            return {
              reg,
              response: null,
              fromCache: false,
              hexValue: undefined,
            };
          }
          this.registerCompositeCache.set(reg, true);
          await this.setRegisterVarObjFormatToHexRecursive(existingVar.varname);
          const updated = await this.gdb.varManager.updateVar(
            frame.frameId,
            frame.threadId,
            depth,
            existingVar
          );
          const updatedNum = updated ? parseInt(updated.numchild, 10) : 0;
          if (updatedNum === 0) {
            this.registerCompositeCache.set(reg, false);
            if (updated?.varname) {
              try {
                await this.gdb.varManager.removeVar(
                  frame.frameId,
                  frame.threadId,
                  depth,
                  updated.varname
                );

                this.registerCompositeCache.set(reg, false);
              } catch (err) {
                logger.warn(
                  `Failed to remove updated register varobj '${updated.varname}' for register '${reg}': ${err}`
                );
              }
            }
            return {
              reg,
              response: null,
              fromCache: false,
              hexValue: undefined,
            };
          }
          if (
            updated &&
            updated.varname &&
            updated.varname !== existingVar.varname
          ) {
            await this.setRegisterVarObjFormatToHexRecursive(updated.varname);
          }
          return {
            reg,
            response: updated,
            fromCache: true,
            hexValue: undefined,
          };
        }
        if (this.registerCompositeCache.get(reg) === false) {
          return { reg, response: null, fromCache: false, hexValue: undefined };
        }
        let createdVarName: string | undefined;
        try {
          const response = await mi.sendVarCreate(this.gdb, {
            expression: "$" + reg,
            frameId: frame.frameId,
            threadId: frame.threadId,
          });
          createdVarName = response.name;
          const num = parseInt(response.numchild, 10);
          if (num > 0) {
            this.registerCompositeCache.set(reg, true);
            await this.setRegisterVarObjFormatToHexRecursive(response.name);
            const updateResult = await mi.sendVarUpdate(this.gdb, {
              name: response.name,
              printValues: mi.MIVarPrintValues.simple,
            });
            const matchingChange = updateResult.changelist?.find(
              (change) => change.name === response.name
            );
            const hexValue = matchingChange?.value ?? response.value;
            return {
              reg,
              response,
              fromCache: false,
              hexValue,
            };
          }
          this.registerCompositeCache.set(reg, false);
          try {
            await mi.sendVarDelete(this.gdb, { varname: response.name });
          } catch (e) {
            logger.warn(`Failed to delete varobj ${response.name}: ${e}`);
          }
          return { reg, response: null, fromCache: false, hexValue: undefined };
        } catch {
          if (createdVarName) {
            try {
              await mi.sendVarDelete(this.gdb, {
                varname: createdVarName,
              });
            } catch (e) {
              logger.warn(`Failed to delete varobj ${createdVarName}: ${e}`);
            }
          }
          return { reg, response: null, fromCache: false, hexValue: undefined };
        }
      }
    );

    for (let i = 0; i < reg_values.length; i++) {
      const regNum = parseInt(reg_values[i].number, 10);
      const reg = this.registerMapReverse.get(regNum);
      if (!reg) {
        // Skip registers that do not have a known name mapping
        continue;
      }
      const rawFlatVal = flatValuesByReg.get(reg) ?? reg_values[i].value;
      const flatVal =
        /^[0-9a-fA-F]+$/.test(rawFlatVal) && !rawFlatVal.startsWith("0x")
          ? "0x" + rawFlatVal
          : rawFlatVal;
      const settled = varCreateResults[i];
      if (settled.status === "rejected") {
        variables.push({
          name: reg,
          evaluateName: "$" + reg,
          value: flatVal,
          variablesReference: 0,
        });
        continue;
      }
      const result = settled.value;
      if (!result || !result.response) {
        variables.push({
          name: reg,
          evaluateName: "$" + reg,
          value: flatVal,
          variablesReference: 0,
        });
        continue;
      }
      const resp = result.response as mi.MIVarCreateResponse | VarObjType;
      const numchild =
        "numchild" in resp ? resp.numchild : (resp as VarObjType).numchild;
      const varobjValue =
        result.hexValue !== undefined
          ? result.hexValue
          : "value" in resp
          ? resp.value
          : (resp as VarObjType).value;
      const type = "type" in resp ? resp.type : (resp as VarObjType).type;
      const name =
        "name" in resp
          ? (resp as mi.MIVarCreateResponse).name
          : (resp as VarObjType).varname;
      const num = parseInt(numchild, 10);
      if (num > 0) {
        if (!result.fromCache) {
          this.gdb.varManager.addVar(
            frame.frameId,
            frame.threadId,
            depth,
            "$" + reg,
            false,
            false,
            resp as mi.MIVarCreateResponse,
            "registers"
          );
        }
        let unionFlatVal: string | undefined;
        if (/union\s/i.test(type)) {
          unionFlatVal = flatVal;
        }
        variables.push({
          name: reg,
          evaluateName: "$" + reg,
          value: this.valueForVariableWithChildren(
            varobjValue,
            type,
            unionFlatVal
          ),
          type,
          variablesReference: this.variableHandles.create({
            type: "object",
            frameHandle: ref.frameHandle,
            varobjName: name,
          }),
        });
      } else {
        if (!result.fromCache && "name" in resp) {
          try {
            await mi.sendVarDelete(this.gdb, {
              varname: (resp as mi.MIVarCreateResponse).name,
            });
          } catch (e) {
            logger.warn(`Failed to delete varobj ${resp.name}: ${e}`);
          }
        }
        variables.push({
          name: reg,
          evaluateName: "$" + reg,
          value: flatVal,
          type,
          variablesReference: 0,
        });
      }
    }

    return Promise.resolve(variables);
  }

  protected async getAddr(varobj: VarObjType) {
    const addr = await mi.sendDataEvaluateExpression(
      this.gdb,
      `&(${varobj.expression})`
    );
    return addr.value ? addr.value : varobj.value;
  }

  protected isChildOfClass(child: mi.MIVarChild): boolean {
    return (
      child.type === undefined &&
      child.value === "" &&
      (child.exp === "public" ||
        child.exp === "protected" ||
        child.exp === "private")
    );
  }
}
