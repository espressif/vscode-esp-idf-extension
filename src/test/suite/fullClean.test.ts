import * as assert from "assert";
import { spawn } from "child_process";
import { EventEmitter } from "events";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
} from "fs";
import { tmpdir, platform } from "os";
import { join } from "path";
import { Terminal, Uri } from "vscode";
import { CleanSession } from "../../clean/cleanSession";
import { shouldCloseMonitorForClean } from "../../clean/index";
import { isKnownError, known } from "../../common/error/knownError";
import { resolveKnownErrorDescriptor } from "../../common/error/resolve";
import { ErrorCode } from "../../common/error/types";
import {
  hasProcessExited,
  waitForProcessExit,
} from "../../common/processExit";
import { removePath, toLockedPathError } from "../../clean/removePath";
import { ConfserverProcess } from "../../espIdf/menuconfig/confserver/confServerProcess";
import { IDFMonitor } from "../../espIdf/monitor/terminal";
import { MonitorConfig } from "../../espIdf/monitor/types";

function errnoError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`${code}: test`);
  error.code = code;
  return error;
}

async function spawnDirectoryHolder(cwd: string) {
  const holder = spawn(
    process.execPath,
    ["-e", 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000);'],
    {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    }
  );
  await new Promise<void>((resolve, reject) => {
    holder.stdout.once("data", () => resolve());
    holder.once("error", reject);
    holder.once("exit", (code) =>
      reject(new Error(`holder exited early with code ${code}`))
    );
  });
  return holder;
}

suite("Full clean locked build directory", function () {
  this.timeout(30000);

  test("maps EBUSY, EPERM and ENOTEMPTY to BuildDirLocked with the path", () => {
    for (const code of ["EBUSY", "EPERM", "ENOTEMPTY"]) {
      const mapped = toLockedPathError(errnoError(code), "C:\\proj\\build");
      assert.ok(mapped && isKnownError(mapped), `${code} should map`);
      assert.strictEqual(mapped.code, ErrorCode.BuildDirLocked);
      assert.strictEqual(mapped.metadata?.path, "C:\\proj\\build");
      assert.strictEqual(mapped.metadata?.errnoCode, code);
    }
  });

  test("prefers the locked entry path reported by the error", () => {
    const error = errnoError("EBUSY");
    error.path = "C:\\proj\\build\\app.elf";
    const mapped = toLockedPathError(error, "C:\\proj\\build");
    assert.strictEqual(mapped?.metadata?.path, "C:\\proj\\build\\app.elf");
  });

  test("leaves other errors unmapped", () => {
    assert.strictEqual(toLockedPathError(errnoError("ENOENT"), "x"), undefined);
    assert.strictEqual(toLockedPathError(new Error("plain"), "x"), undefined);
    assert.strictEqual(toLockedPathError(undefined, "x"), undefined);
  });

  test("registry entry names the path and offers to show terminals", () => {
    const descriptor = resolveKnownErrorDescriptor(
      known(ErrorCode.BuildDirLocked, {
        path: "/proj/build",
        errnoCode: "EBUSY",
      })
    );
    assert.ok(descriptor);
    assert.ok(descriptor.userMessage.includes("/proj/build"));
    assert.ok(descriptor.userMessage.includes("terminal"));
    assert.ok(descriptor.userMessage.includes("manually"));
    assert.ok(!descriptor.userMessage.includes("Full Clean again"));
    assert.ok(descriptor.logMessage.includes("EBUSY"));
    assert.strictEqual(descriptor.outputChannel, "ESP-IDF");
    assert.deepStrictEqual(
      descriptor.actions.map((action) => action.label),
      ["Show Terminals"]
    );
  });

  test("removePath deletes a directory tree and tolerates a missing path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "full-clean-"));
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "file.txt"), "x");
    await removePath(dir);
    assert.strictEqual(existsSync(dir), false);
    await removePath(dir);
  });

  test("removePath waits for sibling deletes before surfacing a locked child", async function () {
    if (platform() !== "win32") {
      this.skip();
    }
    const dir = mkdtempSync(join(tmpdir(), "full-clean-siblings-"));
    const free = join(dir, "free");
    const held = join(dir, "held");
    mkdirSync(free);
    mkdirSync(held);
    writeFileSync(join(free, "file.txt"), "x");
    const holder = await spawnDirectoryHolder(held);
    try {
      await assert.rejects(
        () => removePath(dir),
        (error: unknown) =>
          isKnownError(error) && error.code === ErrorCode.BuildDirLocked
      );
      assert.strictEqual(existsSync(free), false);
      assert.strictEqual(existsSync(held), true);
    } finally {
      holder.kill();
      await waitForProcessExit(holder, 5000);
      await removePath(dir);
    }
  });

  test("removePath retries do not delete files created after the first attempt", async function () {
    if (platform() !== "win32") {
      this.skip();
    }
    const dir = mkdtempSync(join(tmpdir(), "full-clean-retry-new-"));
    const held = join(dir, "held");
    mkdirSync(held);
    const holder = await spawnDirectoryHolder(held);
    const createdDuringRetry = join(dir, "created-during-retry.txt");
    const removePromise = removePath(dir);
    try {
      await new Promise((resolve) => setTimeout(resolve, 250));
      writeFileSync(createdDuringRetry, "keep");
      await assert.rejects(
        () => removePromise,
        (error: unknown) =>
          isKnownError(error) && error.code === ErrorCode.BuildDirLocked
      );
      assert.strictEqual(existsSync(createdDuringRetry), true);
      assert.strictEqual(readFileSync(createdDuringRetry, "utf8"), "keep");
    } finally {
      holder.kill();
      await waitForProcessExit(holder, 5000);
      await removePath(dir);
    }
  });

  test("removePath reports a directory held by another process", async function () {
    if (platform() !== "win32") {
      this.skip();
    }
    const dir = mkdtempSync(join(tmpdir(), "full-clean-locked-"));
    const held = join(dir, "held");
    mkdirSync(held);
    const holder = await spawnDirectoryHolder(held);
    try {
      const started = Date.now();
      await assert.rejects(
        () => removePath(dir),
        (error: unknown) =>
          isKnownError(error) &&
          error.code === ErrorCode.BuildDirLocked &&
          typeof error.metadata?.path === "string" &&
          error.metadata.path.startsWith(dir)
      );
      assert.ok(Date.now() - started < 10000, "retries stay within budget");
    } finally {
      holder.kill();
      await waitForProcessExit(holder, 5000);
      await removePath(dir);
    }
  });

  test("shouldCloseMonitorForClean scopes shutdown to the cleaned project or build folder", () => {
    const prevTerminal = IDFMonitor.terminal;
    const prevConfig = IDFMonitor.config;
    try {
      const projectAUri = Uri.file(join(tmpdir(), "project-a"));
      const projectBUri = Uri.file(join(tmpdir(), "project-b"));
      const projectABuild = join(projectAUri.fsPath, "build");
      const projectBBuild = join(projectBUri.fsPath, "build");

      IDFMonitor.terminal = undefined;
      assert.strictEqual(
        shouldCloseMonitorForClean(projectAUri, projectABuild),
        false
      );

      IDFMonitor.terminal = ({} as unknown) as Terminal;
      IDFMonitor.config = {
        workspaceFolder: { uri: projectAUri, name: "a", index: 0 },
        elfFilePath: join(projectABuild, "a.elf"),
      } as MonitorConfig;

      assert.strictEqual(
        shouldCloseMonitorForClean(projectAUri, projectABuild),
        true
      );
      assert.strictEqual(
        shouldCloseMonitorForClean(projectBUri, projectBBuild),
        false
      );
      assert.strictEqual(
        shouldCloseMonitorForClean(projectBUri, projectABuild),
        true
      );
    } finally {
      IDFMonitor.terminal = prevTerminal;
      IDFMonitor.config = prevConfig;
    }
  });

  test("ConfserverProcess.disposeAndWait terminates the confserver process tree", async () => {
    const parent = spawn(
      process.execPath,
      [
        "-e",
        `const { spawn } = require("child_process");
         const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: process.env });
         process.stdout.write(String(child.pid) + "\\n");
         setInterval(() => {}, 1000);`,
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      }
    );

    const childPid = await new Promise<number>((resolve, reject) => {
      let buf = "";
      parent.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          resolve(Number(buf.slice(0, nl).trim()));
        }
      });
      parent.once("error", reject);
    });

    const fakeInstance = Object.assign(
      Object.create(ConfserverProcess.prototype),
      {
        confServerProcess: parent,
        emitter: new EventEmitter(),
        valuesLoadSettled: true,
        protocolErrorNotifyTimer: undefined,
        pendingProtocolErrorChunks: "",
      }
    );
    (ConfserverProcess as any).instance = fakeInstance;

    try {
      assert.strictEqual(ConfserverProcess.isRunning(), true);
      await ConfserverProcess.disposeAndWait(5000);
      assert.strictEqual(ConfserverProcess.isRunning(), false);
      assert.strictEqual(hasProcessExited(parent), true);

      const deadline = Date.now() + 3000;
      let childAlive = true;
      while (Date.now() < deadline) {
        try {
          process.kill(childPid, 0);
          await new Promise((r) => setTimeout(r, 50));
        } catch {
          childAlive = false;
          break;
        }
      }
      assert.strictEqual(childAlive, false, "descendant process should exit");
    } finally {
      ConfserverProcess.dispose();
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        // already exited
      }
      parent.kill("SIGKILL");
      await waitForProcessExit(parent, 5000);
    }
  });

  test("ConfserverProcess.dispose handles an already exited process and CleanSession pending init", async () => {
    const proc = spawn(process.execPath, ["-e", "process.exit(0)"], {
      stdio: "ignore",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    await waitForProcessExit(proc, 5000);

    const emitter = new EventEmitter();
    let rejectedError: unknown;
    emitter.once("valuesLoadFailed", (err) => {
      rejectedError = err;
    });
    const fakeInstance = Object.assign(
      Object.create(ConfserverProcess.prototype),
      {
        confServerProcess: proc,
        emitter,
        valuesLoadSettled: false,
        protocolErrorNotifyTimer: undefined,
        pendingProtocolErrorChunks: "",
      }
    );
    (ConfserverProcess as any).instance = fakeInstance;
    const session = CleanSession.acquire();
    try {
      assert.doesNotThrow(() => ConfserverProcess.dispose());
      assert.ok(
        isKnownError(rejectedError) &&
          rejectedError.code === ErrorCode.IdfTaskInProgress &&
          rejectedError.metadata?.taskName === "full clean"
      );
    } finally {
      session.end();
      ConfserverProcess.dispose();
    }
  });
});
