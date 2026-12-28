import * as assert from "assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { CancellationTokenSource, ExtensionContext, Uri, workspace } from "vscode";
import { buildMain } from "../../build/buildMain";
import { BuildSession } from "../../build/buildSession";
import { CleanSession } from "../../clean/cleanSession";
import { isKnownError, KnownError } from "../../common/error/knownError";
import { resolveKnownErrorUserMessage } from "../../common/error/resolve";
import { ErrorCode } from "../../common/error/types";
import { Logger } from "../../common/logger";
import { ESP } from "../../config";
import {
  resetIdfConfigurationSource,
  setIdfConfigurationSource,
} from "../../configuration/idfConfigurationSource";
import { eraseFlashMain } from "../../eraseFlash/main";
import { EraseFlashSession } from "../../eraseFlash/eraseFlashSession";
import { ConfserverProcess } from "../../espIdf/menuconfig/confserver/confServerProcess";
import { loadMonitorLaunchConfig } from "../../espIdf/monitor/launchConfig";
import { monitorMain } from "../../espIdf/monitor/main";
import { IDFMonitor } from "../../espIdf/monitor/terminal";
import { addIdfReconfigureTask } from "../../espIdf/reconfigure/task";
import { createClassicMenuconfig } from "../../espIdf/menuconfig/classicTerminal";
import { saveDefSdkconfig } from "../../espIdf/menuconfig/saveDefConfig";
import { setIdfTarget } from "../../espIdf/setTarget/main";
import { setTargetInIDF } from "../../espIdf/setTarget/setTargetInIdf";
import { flashMain } from "../../flash/main";
import { setSelectFlashMethodForTests } from "../../flash/resolveFlashContext";
import { FlashSession } from "../../flash/shared/flashSession";
import { verifyCanFlash } from "../../flash/verify/canFlash";
import { ProjectConfigStore } from "../../project-conf";
import { createMockMemento } from "../mockUtils";

function isFullCleanInProgress(error: unknown): error is KnownError {
  return (
    isKnownError(error) &&
    error.code === ErrorCode.IdfTaskInProgress &&
    error.metadata?.taskName === "full clean"
  );
}

suite("CleanSession", () => {
  const workspaceUri = Uri.file("/tmp/clean-session-test");

  suiteSetup(() => {
    const extRoot = resolve(__dirname, "..", "..", "..");
    const mockContext = {
      extensionPath: extRoot,
      asAbsolutePath: (rel: string) => resolve(extRoot, rel),
      workspaceState: createMockMemento(),
      globalState: createMockMemento(),
    } as ExtensionContext;
    Logger.init(mockContext);
    ESP.ProjectConfiguration.store = ProjectConfigStore.resetForTests(
      mockContext
    );
  });

  teardown(() => {
    CleanSession.endActiveForTests();
    BuildSession.endActiveForTests();
    FlashSession.endActiveForTests();
    EraseFlashSession.endActiveForTests();
    IDFMonitor.terminal = undefined;
    ConfserverProcess.isResettingDefaults = false;
    ConfserverProcess.dispose();
    resetIdfConfigurationSource();
    setSelectFlashMethodForTests(undefined);
    ESP.ProjectConfiguration.store?.clear(
      ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION
    );
  });

  test("acquire rejects a second full clean", () => {
    CleanSession.acquire();
    assert.strictEqual(CleanSession.isActive, true);
    assert.throws(() => CleanSession.acquire(), isFullCleanInProgress);
  });

  test("end allows a new acquire", () => {
    const session = CleanSession.acquire();
    session.end();
    assert.strictEqual(CleanSession.isActive, false);
    assert.doesNotThrow(() => CleanSession.acquire());
  });

  test("end from a non-owner does not release the session", () => {
    CleanSession.acquire();
    const foreign = Object.create(CleanSession.prototype) as CleanSession;
    foreign.end();
    assert.strictEqual(CleanSession.isActive, true);
  });

  test("build is refused while a full clean holds the session", async () => {
    CleanSession.acquire();
    const tokenSource = new CancellationTokenSource();
    try {
      await assert.rejects(
        () => buildMain(workspaceUri, tokenSource.token, ESP.FlashType.UART),
        (error: unknown) =>
          isFullCleanInProgress(error) &&
          resolveKnownErrorUserMessage(error) ===
            "Wait for ESP-IDF full clean to finish before building."
      );
      assert.strictEqual(BuildSession.isActive, false);
    } finally {
      tokenSource.dispose();
    }
  });

  test("flash is refused while a full clean holds the session", async () => {
    CleanSession.acquire();
    await assert.rejects(
      () =>
        verifyCanFlash(
          "115200",
          "COM1",
          ESP.FlashType.UART,
          {},
          "/tmp/clean-session-test/build",
          workspaceUri
        ),
      isFullCleanInProgress
    );
    assert.strictEqual(FlashSession.isActive, false);
  });

  test("monitor is refused while a full clean holds the session", async () => {
    CleanSession.acquire();
    const workspaceFolder = workspace.workspaceFolders?.[0] ?? {
      uri: workspaceUri,
      name: "clean-session-test",
      index: 0,
    };
    await assert.rejects(
      () => loadMonitorLaunchConfig(workspaceFolder, false),
      (error: unknown) =>
        isFullCleanInProgress(error) &&
        resolveKnownErrorUserMessage(error) ===
          "Wait for ESP-IDF full clean to finish before starting the monitor."
    );
  });

  test("IDFMonitor.start is refused while a full clean holds the session", async () => {
    CleanSession.acquire();
    await assert.rejects(
      () => IDFMonitor.start(),
      (error: unknown) =>
        isFullCleanInProgress(error) &&
        resolveKnownErrorUserMessage(error) ===
          "Wait for ESP-IDF full clean to finish before starting the monitor."
    );
    assert.strictEqual(IDFMonitor.terminal, undefined);
  });

  test("IDFMonitor.start is refused when full clean starts after loadMonitorLaunchConfig passes", async () => {
    const root = mkdtempSync(join(tmpdir(), "monitor-clean-race-"));
    try {
      const wsDir = join(root, "project");
      const buildDir = join(wsDir, "build");
      const idfDir = join(root, "esp-idf");
      const venvDir = join(root, "venv");
      const pythonBin =
        process.platform === "win32"
          ? join(venvDir, "Scripts", "python.exe")
          : join(venvDir, "bin", "python3");

      mkdirSync(buildDir, { recursive: true });
      mkdirSync(join(idfDir, "tools", "cmake"), { recursive: true });
      mkdirSync(
        join(venvDir, process.platform === "win32" ? "Scripts" : "bin"),
        { recursive: true }
      );
      writeFileSync(pythonBin, "");
      writeFileSync(
        join(idfDir, "tools", "cmake", "version.cmake"),
        "set(IDF_VERSION_MAJOR 5)\nset(IDF_VERSION_MINOR 3)\nset(IDF_VERSION_PATCH 0)\n"
      );
      writeFileSync(join(idfDir, "tools", "idf_monitor.py"), "");
      writeFileSync(join(wsDir, "sdkconfig"), 'CONFIG_IDF_TARGET="esp32"\n');
      writeFileSync(
        join(buildDir, "project_description.json"),
        JSON.stringify({ app_elf: "app.elf" })
      );
      writeFileSync(join(buildDir, "app.elf"), "");

      setIdfConfigurationSource({
        getScoped(_section: string, _scope: unknown, key: string) {
          const values: Record<string, unknown> = {
            "idf.monitorPort": "COM1",
            "idf.buildPath": buildDir,
            "idf.customExtraVars": {},
            "idf.customTerminalExecutable": "",
            "idf.customTerminalExecutableArgs": [],
            "idf.monitorEnableTimestamps": false,
            "idf.monitorCustomTimestampFormat": "",
          };
          return values[key];
        },
        inspectGlobal: () => undefined,
        updateScoped: async () => undefined,
        updateGlobal: async () => undefined,
        refreshConfiguration: () => undefined,
      });
      ESP.ProjectConfiguration.store.set(
        ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION,
        {
          IDF_PATH: idfDir,
          IDF_PYTHON_ENV_PATH: venvDir,
        }
      );

      const wsFolder = {
        uri: Uri.file(wsDir),
        name: "project",
        index: 0,
      };
      const { config } = await loadMonitorLaunchConfig(wsFolder, false);
      IDFMonitor.updateConfiguration(config);

      CleanSession.acquire();
      await assert.rejects(() => IDFMonitor.start(), isFullCleanInProgress);
      assert.strictEqual(IDFMonitor.terminal, undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("flashMain is refused before prompting when full clean is active", async () => {
    CleanSession.acquire();
    let prompted = false;
    setSelectFlashMethodForTests(async () => {
      prompted = true;
      return ESP.FlashType.UART;
    });
    const tokenSource = new CancellationTokenSource();
    try {
      await assert.rejects(
        () => flashMain(workspaceUri, tokenSource.token, undefined, false),
        isFullCleanInProgress
      );
      assert.strictEqual(prompted, false);
      assert.strictEqual(FlashSession.isActive, false);
    } finally {
      tokenSource.dispose();
    }
  });

  test("eraseFlashMain, monitorMain, setTarget, reconfigure and menuconfig are refused during full clean", async () => {
    CleanSession.acquire();
    const wsFolder = {
      uri: workspaceUri,
      name: "clean-session-test",
      index: 0,
    };
    const tokenSource = new CancellationTokenSource();
    try {
      await assert.rejects(
        () => eraseFlashMain(wsFolder, tokenSource.token, ESP.FlashType.UART),
        isFullCleanInProgress
      );
      assert.strictEqual(EraseFlashSession.isActive, false);

      await assert.rejects(
        () => monitorMain(wsFolder, true),
        isFullCleanInProgress
      );

      await assert.rejects(
        () => setIdfTarget("Select target", wsFolder),
        (error: unknown) =>
          isFullCleanInProgress(error) &&
          resolveKnownErrorUserMessage(error) ===
            "Wait for ESP-IDF full clean to finish."
      );
      await assert.rejects(
        () =>
          setTargetInIDF(workspaceUri, {
            label: "esp32",
            target: "esp32",
            isPreview: false,
          }),
        isFullCleanInProgress
      );

      await assert.rejects(
        () => addIdfReconfigureTask(workspaceUri),
        isFullCleanInProgress
      );

      await assert.rejects(
        () => ConfserverProcess.init(workspaceUri, "/ext"),
        isFullCleanInProgress
      );
      await assert.rejects(
        () => ConfserverProcess.initWithProgress(workspaceUri, "/ext"),
        isFullCleanInProgress
      );
      await assert.rejects(
        () => createClassicMenuconfig("/ext"),
        isFullCleanInProgress
      );
      await assert.rejects(
        () => saveDefSdkconfig(workspaceUri),
        isFullCleanInProgress
      );
      await assert.rejects(
        () =>
          ConfserverProcess.setDefaultValues("/ext", {
            report: () => undefined,
          }),
        isFullCleanInProgress
      );
    } finally {
      tokenSource.dispose();
    }
  });
});
