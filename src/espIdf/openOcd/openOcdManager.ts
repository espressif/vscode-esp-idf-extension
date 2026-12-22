/*
 * Project: ESP-IDF VSCode Extension
 * File Created: Friday, 12th July 2019 5:59:07 pm
 * Copyright 2019 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { ChildProcess, spawn } from "child_process";
import { EventEmitter } from "events";
import { accessSync, constants, statSync } from "fs";
import * as vscode from "vscode";
import { readParameter } from "../../configuration/idf";
import { Logger } from "../../common/logger";
import { OutputChannel } from "../../common/outputChannel";
import { handleError } from "../../common/error/handler";
import {
  openOcdAdapterNotConnected,
  openOcdAdapterSerialNotFound,
  openOcdProcessExited,
  openOcdStartFailed,
} from "../../common/error/knownError";
import { appendBoundedFromEnd } from "../../common/error/openTaskFailedChat";
import { isBinInPath, spawn as sspawn } from "../../utils";
import { ESP } from "../../config";
import {
  areConfiguredStatusBarsSuppressed,
  statusBarItems,
  updateOpenOcdAdapterStatusBarItem,
} from "../../statusBar";
import { commandDictionary, CommandKeys } from "../../cmdTreeView/cmdStore";
import {
  parseAdapterSerialFromLog,
  storeAdapterSerial,
  getStoredAdapterSerial,
  supportsAdapterUsbLocationCommand,
  supportsSerialFromDetectConfig,
  outputIndicatesAdapterSerialNotFound,
} from "./adapterSerial";
import {
  resolveAdapterBindingForLaunch,
  storeAdapterLocation,
} from "./adapterBinding";
import { buildOpenOcdLaunch } from "./openOcdArgs";
import { getCurrentIdfConfiguration } from "../../configuration/env";
import { validateOpenOcdStartPrerequisites, requireOpenOcdWorkspace } from "./validation";
import { ensureOpenOcdServerRunning } from "./openOcdLaunch";

export interface IOpenOCDConfig {
  workspace: vscode.Uri;
}

export class OpenOCDManager extends EventEmitter {
  public static async getOpenOcdPath(
    workspace: vscode.Uri,
    modifiedEnv: { [Key: string]: string }
  ): Promise<string> {
    const customOpenOcdPath = (readParameter(
      "idf.customOpenOCDPath",
      workspace
    ) as string)?.trim();
    if (customOpenOcdPath) {
      try {
        if (statSync(customOpenOcdPath).isFile()) {
          accessSync(customOpenOcdPath, constants.X_OK);
          return customOpenOcdPath;
        }
      } catch (_error) {
        // Fall through to PATH lookup when the configured file is invalid.
      }
    }
    const openOcdPath = await isBinInPath("openocd", modifiedEnv, [
      "openocd-esp32",
    ]);
    return openOcdPath;
  }
  public static init(): OpenOCDManager {
    if (!OpenOCDManager.instance) {
      OpenOCDManager.instance = new OpenOCDManager();
    }
    return OpenOCDManager.instance;
  }
  private static instance: OpenOCDManager;
  private server: ChildProcess | undefined;
  private chan: Buffer = Buffer.alloc(0);
  private statusBar: vscode.StatusBarItem | undefined;
  private workspace: vscode.Uri | undefined;
  private encounteredErrors: boolean = false;
  private launchedByDebug: boolean = false;
  private startFailureNotified: boolean = false;
  private stdoutAccumulator: string = "";
  private stderrAccumulator: string = "";
  private starting: Promise<void> | undefined;
  private startCancelled: boolean = false;

  private constructor() {
    super();
    this.configureServerWithDefaultParam();
  }

  public async version(silent: boolean = false): Promise<string> {
    if (!this.workspace) {
      return "no+workspace";
    }
    const modifiedEnv = getCurrentIdfConfiguration();
    const openOcdPath = await OpenOCDManager.getOpenOcdPath(
      this.workspace,
      modifiedEnv
    );
    if (!openOcdPath) {
      return "";
    }
    const resp = await sspawn(openOcdPath, ["--version"], {
      cwd: this.workspace.fsPath,
      env: modifiedEnv,
      silent,
    });
    const versionString = resp.toString();
    const match = versionString.match(/v\d+\.\d+\.\d+\-\S*/gi);
    if (!match) {
      return "failed+to+match+version";
    }
    return match[0].replace("-dirty", "");
  }

  public statusBarItem(): vscode.StatusBarItem {
    if (!this.statusBar) {
      this.registerOpenOCDStatusBarItem();
    }
    return this.statusBar as vscode.StatusBarItem;
  }

  public updateStatusText(text: string) {
    if (this.statusBar) {
      this.statusBar.text = text;
      if (!areConfiguredStatusBarsSuppressed()) {
        this.statusBar.show();
      }
    }
  }

  public async commandHandler() {
    const openOCDCommandSelectionPick = [];
    if (OpenOCDManager.instance.isRunning()) {
      openOCDCommandSelectionPick.push({
        label: "Stop OpenOCD",
        description: "Running",
      });
    } else if (OpenOCDManager.instance.isStarting()) {
      openOCDCommandSelectionPick.push({
        label: "Stop OpenOCD",
        description: "Starting",
      });
    } else {
      openOCDCommandSelectionPick.push({
        label: "Start OpenOCD",
        description: "",
      });
    }
    const pick = await vscode.window.showQuickPick(openOCDCommandSelectionPick);
    if (!pick) {
      return false;
    }
    switch (pick.label) {
      case "Start OpenOCD":
        await OpenOCDManager.instance.start();
        break;
      case "Stop OpenOCD":
        OpenOCDManager.instance.stop();
        break;
      default:
        break;
    }
    return true;
  }

  public configureServer(config: IOpenOCDConfig) {
    if (config.workspace) {
      this.workspace = config.workspace;
    }
  }

  public isRunning(): boolean {
    return typeof this.server !== "undefined" && !this.server.killed;
  }

  public isLaunchedByDebug(): boolean {
    return this.launchedByDebug;
  }
  
  public async promptUserToLaunchOpenOCDServer(): Promise<void> {
    const workspace = requireOpenOcdWorkspace(this.workspace);
    await ensureOpenOcdServerRunning(workspace);
  }

  public async start(options?: { launchedByDebug?: boolean }) {
    if (this.isRunning()) {
      return;
    }
    if (this.starting) {
      if (!this.startCancelled) {
        return this.starting;
      }
      await this.waitForStart();
      return this.start(options);
    }
    this.startCancelled = false;
    this.starting = this.launch(options).finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  public isStarting(): boolean {
    return this.starting !== undefined && !this.startCancelled;
  }

  public async waitForStart(): Promise<void> {
    try {
      await this.starting;
    } catch (_error) {
      return;
    }
  }

  private async launch(options?: { launchedByDebug?: boolean }) {
    this.startFailureNotified = false;
    this.resetProcessOutput();
    const modifiedEnv = getCurrentIdfConfiguration();
    const workspace = requireOpenOcdWorkspace(this.workspace);
    this.workspace = workspace;
    const openOcdPath = await OpenOCDManager.getOpenOcdPath(workspace, modifiedEnv);
    await validateOpenOcdStartPrerequisites(workspace, openOcdPath, modifiedEnv);

    const versionString = await this.version(true);
    const useLocationCommand = supportsAdapterUsbLocationCommand(versionString);
    const useDetectConfigSerial = supportsSerialFromDetectConfig(versionString);
    const openOcdLaunchArgs = readParameter(
      "idf.openOcdLaunchArgs",
      this.workspace
    ) as string[];
    const hasLaunchArgs =
      Array.isArray(openOcdLaunchArgs) && openOcdLaunchArgs.length > 0;
    let storedSerial = getStoredAdapterSerial(this.workspace);
    let adapterLocation = modifiedEnv["OPENOCD_USB_ADAPTER_LOCATION"];
    let locationToStore: string | undefined;
    const binding =
      useDetectConfigSerial && storedSerial
        ? await resolveAdapterBindingForLaunch(
            this.workspace,
            { serial: storedSerial, location: adapterLocation },
            { openOCDVersion: versionString }
          )
        : undefined;
    if (this.startCancelled) {
      return;
    }
    if (binding) {
      if (binding.stale) {
        if (!hasLaunchArgs) {
          void handleError(
            "espIdf.openOCDCommand",
            openOcdAdapterNotConnected(storedSerial),
            undefined,
            { outputChannel: "OpenOCD" }
          );
        }
        storedSerial = binding.serial;
      } else if (binding.location && binding.location !== adapterLocation) {
        locationToStore = binding.location;
      }
      adapterLocation = binding.location;
    }

    const { args: openOcdArgs, envAdapterLocation } = buildOpenOcdLaunch({
      launchArgs: openOcdLaunchArgs,
      configFiles: readParameter("idf.openOcdConfigs", this.workspace),
      debugLevel: readParameter("idf.openOcdDebugLevel", this.workspace),
      storedSerial,
      adapterLocation,
      useLocationCommand,
      useDetectConfigSerial,
    });
    if (envAdapterLocation) {
      modifiedEnv["OPENOCD_USB_ADAPTER_LOCATION"] = envAdapterLocation;
    } else {
      delete modifiedEnv["OPENOCD_USB_ADAPTER_LOCATION"];
    }

    this.server = spawn(openOcdPath, openOcdArgs, {
      cwd: this.workspace.fsPath,
      env: modifiedEnv,
    });
    this.launchedByDebug = !!options?.launchedByDebug;
    this.server.stderr?.on("data", (data) => {
      this.encounteredErrors = true;
      data = typeof data === "string" ? Buffer.from(data) : data;
      this.sendToOutputChannel(data);
      this.stderrAccumulator = appendBoundedFromEnd(
        this.stderrAccumulator,
        data.toString()
      );

      if (!useDetectConfigSerial) {
        const serialNumber = parseAdapterSerialFromLog(data);
        if (serialNumber && this.workspace) {
          storeAdapterSerial(this.workspace, serialNumber);
          updateOpenOcdAdapterStatusBarItem(this.workspace);
        }
      }

      const regex = /Error:.*/i;
      const errStr = data.toString();
      const matchArr = errStr.match(regex);
      if (!matchArr) {
        this.emit("data", this.chan);
      } else {
        const errorMsg = `OpenOCD server failed to start because of ${matchArr.join(
          " "
        )}`;
        const err = new Error(errorMsg);
        Logger.error(
          errorMsg + `\n❌ ${errStr}`,
          err,
          "OpenOCDManager stderr",
          undefined,
          false
        );
        OutputChannel.appendLine(`❌ ${errStr}`, "OpenOCD");
        this.emit("error", err, this.chan);
        if (!this.startFailureNotified) {
          this.startFailureNotified = true;
          void handleError(
            "espIdf.openOCDCommand",
            this.adapterSerialNotFoundError(storedSerial) ||
              openOcdStartFailed(
                matchArr.join(" "),
                this.capturedProcessOutput()
              ),
            undefined,
            { outputChannel: "OpenOCD" }
          );
        }
      }
      OutputChannel.appendLine(errStr, "OpenOCD");
      Logger.info(errStr);
    });
    this.server.stdout?.on("data", (data) => {
      data = typeof data === "string" ? Buffer.from(data) : data;
      this.sendToOutputChannel(data);
      this.stdoutAccumulator = appendBoundedFromEnd(
        this.stdoutAccumulator,
        data.toString()
      );

      if (!useDetectConfigSerial) {
        const serialNumber = parseAdapterSerialFromLog(data);
        if (serialNumber && this.workspace) {
          storeAdapterSerial(this.workspace, serialNumber);
          updateOpenOcdAdapterStatusBarItem(this.workspace);
        }
      }

      this.emit("data", this.chan);
    });
    this.server.on("error", (error) => {
      this.emit("error", error, this.chan);
      if (!this.startFailureNotified) {
        this.startFailureNotified = true;
        void handleError(
          "espIdf.openOCDCommand",
          openOcdStartFailed(error.message, this.capturedProcessOutput()),
          undefined,
          { outputChannel: "OpenOCD" }
        );
      }
      this.stop();
    });
    this.server.on("close", (code: number, signal: string) => {
      if (this.encounteredErrors) {
        OutputChannel.appendLine(
          `For assistance with OpenOCD errors, please refer to our Troubleshooting FAQ: ${ESP.URL.OpenOcdTroubleshootingFaq}`,
          "OpenOCD"
        );
      }
      this.encounteredErrors = false;
      if (!signal && code && code !== 0) {
        Logger.error(
          `OpenOCD Exit with non-zero error code ${code}`,
          new Error("Spawn exit with non-zero" + code),
          "OpenOCDManager close",
          undefined,
          false
        );
        OutputChannel.appendLine(
          `OpenOCD Exit with non-zero error code ${code}`,
          "OpenOCD"
        );
        if (!this.startFailureNotified) {
          this.startFailureNotified = true;
          void handleError(
            "espIdf.openOCDCommand",
            this.adapterSerialNotFoundError(storedSerial, code) ||
              openOcdProcessExited(code, this.capturedProcessOutput()),
            undefined,
            { outputChannel: "OpenOCD" }
          );
        }
      }
      this.stop();
      this.emit("close", { code, signal });

      const session = vscode.debug.activeDebugSession;
      if (
        !session ||
        session.type !== "gdbtarget" ||
        session.configuration.sessionID === "core-dump.debug.session.ws" ||
        session.configuration.sessionID === "gdbstub.debug.session.ws" ||
        session.configuration.sessionID === "qemu.debug.session" ||
        session.configuration.runOpenOCD === false
      ) {
        return;
      }
      vscode.window.showWarningMessage(
        "OpenOCD has stopped. Ending the debug session."
      );
      void vscode.debug.stopDebugging(session);
    });
    this.updateStatusText(`❇️ ${vscode.l10n.t("OpenOCD Server (Running)")}`);
    OutputChannel.show();

    const workspaceFolder = vscode.workspace.getWorkspaceFolder(workspace);
    if (locationToStore && workspaceFolder) {
      storeAdapterLocation(workspaceFolder, locationToStore).catch((error) => {
        Logger.error(
          `Failed to store OpenOCD adapter USB location ${locationToStore}`,
          error,
          "OpenOCDManager storeAdapterLocation",
          undefined,
          false
        );
      });
    }
  }

  public stop() {
    if (this.server && !this.server.killed) {
      this.server.kill("SIGKILL");
      this.server = undefined;
      this.launchedByDebug = false;
      this.updateStatusText(`❌ ${vscode.l10n.t("OpenOCD Server (Stopped)")}`);
      this.startFailureNotified = false;
      this.resetProcessOutput();
      const endMsg = "[Stopped] : OpenOCD Server";
      OutputChannel.appendLine(endMsg, "OpenOCD");
      Logger.info(endMsg);
    } else if (this.starting && !this.startCancelled) {
      this.startCancelled = true;
      const endMsg = "[Stopped] : OpenOCD Server start cancelled";
      OutputChannel.appendLine(endMsg, "OpenOCD");
      Logger.info(endMsg);
    }
  }

  public showOutputChannel(preserveFocus?: boolean) {
    preserveFocus ? OutputChannel.show() : null;
  }

  private registerOpenOCDStatusBarItem() {
    this.statusBar = vscode.window.createStatusBarItem(
      CommandKeys.OpenOCD,
      vscode.StatusBarAlignment.Left,
      1
    );
    this.statusBar.name = this.statusBar.text = vscode.l10n.t("OpenOCD Server");
    this.statusBar.tooltip = commandDictionary[CommandKeys.OpenOCD].tooltip;
    this.statusBar.command = CommandKeys.OpenOCD;
    if (
      !areConfiguredStatusBarsSuppressed() &&
      commandDictionary[CommandKeys.OpenOCD].checkboxState ===
        vscode.TreeItemCheckboxState.Checked
    ) {
      this.statusBar.show();
    }

    statusBarItems["openOCD"] = this.statusBar;
  }

  private configureServerWithDefaultParam() {
    if (
      vscode.workspace.workspaceFolders &&
      vscode.workspace.workspaceFolders[0].uri
    ) {
      this.workspace = vscode.workspace.workspaceFolders[0].uri;
    }
    this.chan = Buffer.alloc(0);
    OutputChannel.init();
    if (vscode.env.uiKind !== vscode.UIKind.Web) {
      this.registerOpenOCDStatusBarItem();
    }
  }

  private sendToOutputChannel(data: Buffer) {
    this.chan = Buffer.concat([this.chan, data]);
  }

  private adapterSerialNotFoundError(
    serial: string | undefined,
    exitCode?: number
  ) {
    if (!serial) {
      return undefined;
    }
    const output = this.capturedProcessOutput();
    if (
      !outputIndicatesAdapterSerialNotFound(
        `${output.stdout}\n${output.stderr}`
      )
    ) {
      return undefined;
    }
    return openOcdAdapterSerialNotFound(serial, { ...output, exitCode });
  }

  private capturedProcessOutput() {
    return {
      stdout: this.stdoutAccumulator,
      stderr: this.stderrAccumulator,
    };
  }

  private resetProcessOutput() {
    this.stdoutAccumulator = "";
    this.stderrAccumulator = "";
  }
}
