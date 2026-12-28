/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

import * as assert from "assert";
import { join } from "path";
import {
  buildIdfMonitorMakeArgUnquoted,
  buildIdfMonitorQuotedInvokeTokens,
  buildIdfMonitorTerminalSendSequence,
  buildIdfMonitorUnquotedArgv,
  monitorShellKindFromUserShell,
  quotePathForShell,
  resolveMonitorBaudRate,
} from "../../espIdf/monitor/argsBuilder";
import { ErrorCode } from "../../common/error/types";
import {
  idfTaskInProgress,
  IdfTaskName,
  isKnownError,
} from "../../common/error/knownError";
import { resolveKnownErrorUserMessage } from "../../common/error/resolve";
import { CleanSession } from "../../clean/cleanSession";
import { ESP } from "../../config";
import { getUserShell, IDFMonitor } from "../../espIdf/monitor/terminal";
import { MonitorConfig } from "../../espIdf/monitor/types";
import { ProjectConfigStore } from "../../project-conf";
import { createMockMemento } from "../mockUtils";
import { resolve } from "path";
import { ExtensionContext, Terminal, Uri, window } from "vscode";

const baseUnquotedInput = {
  port: "COM1",
  baudRate: "115200",
  pythonBinPath: "/venv/bin/python",
  idfMonitorToolPath: "/idf/tools/idf_monitor.py",
  idfTarget: "esp32",
  idfVersion: "5.2",
  noReset: false,
  enableTimestamps: false,
  customTimestampFormat: "",
  toolchainPrefix: "xtensa-esp32-elf-",
  elfFilePath: "/proj/build/app.elf",
  idfPath: "/idf",
  isDebugSessionActive: false,
};

suite("Monitor argsBuilder", () => {
  suite("quotePathForShell", () => {
    test("powershell escapes single quotes", () => {
      assert.strictEqual(
        quotePathForShell("/a/b'c", "powershell"),
        "'/a/b''c'"
      );
    });
    test("cmd uses double quotes", () => {
      assert.strictEqual(
        quotePathForShell(`C:\\a b\\c`, "cmd"),
        `"C:\\a b\\c"`
      );
    });
    test("posix wraps in single quotes", () => {
      assert.strictEqual(quotePathForShell("/a/b", "posix"), "'/a/b'");
    });
  });

  suite("monitorShellKindFromUserShell", () => {
    test("maps known shells", () => {
      assert.strictEqual(
        monitorShellKindFromUserShell("powershell"),
        "powershell"
      );
      assert.strictEqual(monitorShellKindFromUserShell("pwsh"), "pwsh");
      assert.strictEqual(monitorShellKindFromUserShell("cmd"), "cmd");
      assert.strictEqual(monitorShellKindFromUserShell("bash"), "posix");
      assert.strictEqual(monitorShellKindFromUserShell(null), "posix");
    });
  });

  suite("resolveMonitorBaudRate", () => {
    test("prefers config then env fallbacks then default", () => {
      assert.strictEqual(resolveMonitorBaudRate("", "", ""), "115200");
      assert.strictEqual(resolveMonitorBaudRate("921600", "", ""), "921600");
      assert.strictEqual(resolveMonitorBaudRate("", "230400", ""), "230400");
      assert.strictEqual(resolveMonitorBaudRate("", "", "460800"), "460800");
    });
  });

  suite("buildIdfMonitorMakeArgUnquoted", () => {
    test("joins python and idf.py", () => {
      const make = buildIdfMonitorMakeArgUnquoted("/py", "/idf");
      assert.strictEqual(make, `/py ${join("/idf", "tools", "idf.py")}`);
    });
  });

  suite("buildIdfMonitorUnquotedArgv", () => {
    test("places --no-reset after python and script when debug active", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        isDebugSessionActive: true,
      });
      assert.strictEqual(argv[0], baseUnquotedInput.pythonBinPath);
      assert.strictEqual(argv[1], baseUnquotedInput.idfMonitorToolPath);
      assert.strictEqual(argv[2], "--no-reset");
      assert.strictEqual(argv[3], "-p");
    });

    test("inserts --no-reset for noReset on IDF 5.x", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        noReset: true,
        idfVersion: "5.0",
      });
      assert.ok(argv.includes("--no-reset"));
    });

    test("omits --no-reset for noReset on IDF 4.x", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        noReset: true,
        idfVersion: "4.4",
      });
      assert.ok(!argv.includes("--no-reset"));
    });

    test("adds --target from 4.3", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        idfVersion: "4.3",
      });
      const i = argv.indexOf("--target");
      assert.ok(i !== -1);
      assert.strictEqual(argv[i + 1], "esp32");
    });

    test("omits --target below 4.3", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        idfVersion: "4.2",
      });
      assert.ok(!argv.includes("--target"));
    });

    test("adds timestamps from 4.4", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        idfVersion: "4.4",
        enableTimestamps: true,
      });
      assert.ok(argv.includes("--timestamps"));
    });

    test("adds timestamp format when set and version ok", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        idfVersion: "4.4",
        customTimestampFormat: "%H:%M",
      });
      const i = argv.indexOf("--timestamp-format");
      assert.ok(i !== -1);
      assert.strictEqual(argv[i + 1], JSON.stringify("%H:%M"));
    });

    test("adds --ws when wsPort is set", () => {
      const argv = buildIdfMonitorUnquotedArgv({
        ...baseUnquotedInput,
        wsPort: 8080,
      });
      const i = argv.indexOf("--ws");
      assert.ok(i !== -1);
      assert.strictEqual(argv[i + 1], "ws://localhost:8080");
    });

    test("ends with elf path", () => {
      const argv = buildIdfMonitorUnquotedArgv(baseUnquotedInput);
      assert.strictEqual(argv[argv.length - 1], baseUnquotedInput.elfFilePath);
    });

    test("includes --make with unquoted flash helper", () => {
      const argv = buildIdfMonitorUnquotedArgv(baseUnquotedInput);
      const i = argv.indexOf("--make");
      assert.ok(i !== -1);
      assert.strictEqual(
        argv[i + 1],
        buildIdfMonitorMakeArgUnquoted(
          baseUnquotedInput.pythonBinPath,
          baseUnquotedInput.idfPath
        )
      );
    });
  });

  suite("buildIdfMonitorQuotedInvokeTokens", () => {
    test("quotes paths for posix shell", () => {
      const tokens = buildIdfMonitorQuotedInvokeTokens({
        ...baseUnquotedInput,
        shellKind: "posix",
      });
      assert.strictEqual(
        tokens[0],
        quotePathForShell("/venv/bin/python", "posix")
      );
      assert.ok(tokens.join(" ").includes("-p COM1"));
    });
  });

  suite("buildIdfMonitorTerminalSendSequence", () => {
    test("powershell uses two lines and delay", () => {
      const seq = buildIdfMonitorTerminalSendSequence({
        shellKind: "powershell",
        modifiedEnvIdfPath: "/idf",
        quotedInvokeJoined: "python monitor.py",
      });
      assert.strictEqual(seq.texts.length, 2);
      assert.ok(seq.texts[0].includes("$env:IDF_PATH"));
      assert.ok(seq.texts[1].startsWith(" & "));
      assert.strictEqual(seq.delayMsAfterFirstLine, 1000);
    });

    test("cmd uses set or export based on platform", () => {
      const seq = buildIdfMonitorTerminalSendSequence({
        shellKind: "cmd",
        modifiedEnvIdfPath: "C:\\idf",
        quotedInvokeJoined: "run",
      });
      const envSet = process.platform === "win32" ? "set" : "export";
      assert.strictEqual(seq.texts[0], `${envSet} IDF_PATH=C:\\idf`);
      assert.strictEqual(seq.texts[1], "run");
    });

    test("posix uses export and quoted path", () => {
      const seq = buildIdfMonitorTerminalSendSequence({
        shellKind: "posix",
        modifiedEnvIdfPath: "/esp/idf",
        quotedInvokeJoined: "cmdline",
      });
      assert.strictEqual(
        seq.texts[0],
        `export IDF_PATH=${quotePathForShell("/esp/idf", "posix")}`
      );
    });
  });
});

suite("monitor launch cross-guards", () => {
  test("idfTaskInProgress carries taskName for cross-task guards", () => {
    const error = idfTaskInProgress(IdfTaskName.Build);
    assert.strictEqual(error.metadata?.taskName, IdfTaskName.Build);
    assert.strictEqual(
      resolveKnownErrorUserMessage(error),
      "Wait for ESP-IDF build to finish."
    );
    assert.strictEqual(
      isKnownError(error) && error.code === ErrorCode.IdfTaskInProgress,
      true
    );
  });
});

suite("IDFMonitor.disposeAndWait", function () {
  this.timeout(15000);

  teardown(() => {
    IDFMonitor.terminal = undefined;
  });

  test("returns immediately when no monitor terminal exists", async () => {
    IDFMonitor.terminal = undefined;
    assert.strictEqual(await IDFMonitor.disposeAndWait(100), true);
  });

  test("clears the terminal once it has closed", async () => {
    IDFMonitor.terminal = window.createTerminal({
      name: "disposeAndWait test",
    });
    assert.strictEqual(await IDFMonitor.disposeAndWait(10000), true);
    assert.strictEqual(IDFMonitor.terminal, undefined);
  });

  test("force closes the terminal when it does not exit in time", async () => {
    const terminal = window.createTerminal({
      name: "disposeAndWait timeout test",
      shellPath: process.execPath,
      shellArgs: ["-e", "setInterval(() => {}, 1000)"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    IDFMonitor.terminal = terminal;
    let closeEventSeen = false;
    const listener = window.onDidCloseTerminal((t) => {
      if (t === terminal) {
        closeEventSeen = true;
      }
    });
    try {
      assert.strictEqual(await IDFMonitor.disposeAndWait(300, 5000), true);
      assert.strictEqual(closeEventSeen, true);
      assert.strictEqual(IDFMonitor.terminal, undefined);
    } finally {
      listener.dispose();
    }
  });

  test("reports a terminal that never closes after forced disposal", async () => {
    let disposed = false;
    IDFMonitor.terminal = ({
      sendText: () => undefined,
      dispose: () => {
        disposed = true;
      },
    } as unknown) as Terminal;
    assert.strictEqual(await IDFMonitor.disposeAndWait(100), false);
    assert.strictEqual(disposed, true);
    assert.strictEqual(IDFMonitor.terminal, undefined);
  });

  test("does not report full clean in progress when terminal closes during PowerShell startup delay", async function () {
    const shell = getUserShell();
    if (shell !== "powershell" && shell !== "pwsh") {
      this.skip();
    }
    const prevConfig = IDFMonitor.config;
    const prevStore = ESP.ProjectConfiguration.store;
    const extRoot = resolve(__dirname, "..", "..", "..");
    ESP.ProjectConfiguration.store = ProjectConfigStore.resetForTests({
      extensionPath: extRoot,
      asAbsolutePath: (rel: string) => resolve(extRoot, rel),
      workspaceState: createMockMemento(),
      globalState: createMockMemento(),
    } as ExtensionContext);
    ESP.ProjectConfiguration.store.set(
      ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION,
      { IDF_PATH: "/idf" }
    );
    const sentLines: string[] = [];
    const fakeTerminal = ({
      show: () => undefined,
      sendText: (text: string) => {
        sentLines.push(text);
        IDFMonitor.terminal = undefined;
      },
      dispose: () => undefined,
    } as unknown) as Terminal;
    IDFMonitor.terminal = fakeTerminal;
    IDFMonitor.updateConfiguration({
      port: "COM1",
      baudRate: "115200",
      pythonBinPath: "python",
      idfTarget: "esp32",
      idfMonitorToolPath: "/idf/tools/idf_monitor.py",
      idfVersion: "5.3.0",
      noReset: false,
      enableTimestamps: false,
      customTimestampFormat: "",
      elfFilePath: "/proj/build/app.elf",
      workspaceFolder: { uri: Uri.file("/proj"), name: "proj", index: 0 },
      toolchainPrefix: "xtensa-esp32-elf-",
      shellPath: "",
      shellExecutableArgs: [],
    } as MonitorConfig);

    try {
      assert.strictEqual(await IDFMonitor.start(), undefined);
      assert.strictEqual(sentLines.length, 1);
    } finally {
      CleanSession.endActiveForTests();
      IDFMonitor.terminal = undefined;
      IDFMonitor.config = prevConfig;
      ESP.ProjectConfiguration.store = prevStore;
    }
  });

  test("rejects with full clean in progress when CleanSession starts during PowerShell startup delay", async function () {
    const shell = getUserShell();
    if (shell !== "powershell" && shell !== "pwsh") {
      this.skip();
    }
    const prevConfig = IDFMonitor.config;
    const prevStore = ESP.ProjectConfiguration.store;
    const extRoot = resolve(__dirname, "..", "..", "..");
    ESP.ProjectConfiguration.store = ProjectConfigStore.resetForTests({
      extensionPath: extRoot,
      asAbsolutePath: (rel: string) => resolve(extRoot, rel),
      workspaceState: createMockMemento(),
      globalState: createMockMemento(),
    } as ExtensionContext);
    ESP.ProjectConfiguration.store.set(
      ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION,
      { IDF_PATH: "/idf" }
    );
    const sentLines: string[] = [];
    const fakeTerminal = ({
      show: () => undefined,
      sendText: (text: string) => {
        sentLines.push(text);
        CleanSession.acquire();
      },
      dispose: () => undefined,
    } as unknown) as Terminal;
    IDFMonitor.terminal = fakeTerminal;
    IDFMonitor.updateConfiguration({
      port: "COM1",
      baudRate: "115200",
      pythonBinPath: "python",
      idfTarget: "esp32",
      idfMonitorToolPath: "/idf/tools/idf_monitor.py",
      idfVersion: "5.3.0",
      noReset: false,
      enableTimestamps: false,
      customTimestampFormat: "",
      elfFilePath: "/proj/build/app.elf",
      workspaceFolder: { uri: Uri.file("/proj"), name: "proj", index: 0 },
      toolchainPrefix: "xtensa-esp32-elf-",
      shellPath: "",
      shellExecutableArgs: [],
    } as MonitorConfig);

    try {
      await assert.rejects(
        () => IDFMonitor.start(),
        (err) =>
          isKnownError(err) &&
          Boolean(resolveKnownErrorUserMessage(err)?.includes("full clean"))
      );
      assert.strictEqual(sentLines.length, 1);
    } finally {
      CleanSession.endActiveForTests();
      IDFMonitor.terminal = undefined;
      IDFMonitor.config = prevConfig;
      ESP.ProjectConfiguration.store = prevStore;
    }
  });

  test("returns cancellation when the terminal closes during PowerShell startup delay even if full clean starts", async function () {
    const shell = getUserShell();
    if (shell !== "powershell" && shell !== "pwsh") {
      this.skip();
    }
    const prevConfig = IDFMonitor.config;
    const prevStore = ESP.ProjectConfiguration.store;
    const extRoot = resolve(__dirname, "..", "..", "..");
    ESP.ProjectConfiguration.store = ProjectConfigStore.resetForTests({
      extensionPath: extRoot,
      asAbsolutePath: (rel: string) => resolve(extRoot, rel),
      workspaceState: createMockMemento(),
      globalState: createMockMemento(),
    } as ExtensionContext);
    ESP.ProjectConfiguration.store.set(
      ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION,
      { IDF_PATH: "/idf" }
    );
    const sentLines: string[] = [];
    const fakeTerminal = ({
      show: () => undefined,
      sendText: (text: string) => {
        sentLines.push(text);
        CleanSession.acquire();
        IDFMonitor.terminal = undefined;
      },
      dispose: () => undefined,
    } as unknown) as Terminal;
    IDFMonitor.terminal = fakeTerminal;
    IDFMonitor.updateConfiguration({
      port: "COM1",
      baudRate: "115200",
      pythonBinPath: "python",
      idfTarget: "esp32",
      idfMonitorToolPath: "/idf/tools/idf_monitor.py",
      idfVersion: "5.3.0",
      noReset: false,
      enableTimestamps: false,
      customTimestampFormat: "",
      elfFilePath: "/proj/build/app.elf",
      workspaceFolder: { uri: Uri.file("/proj"), name: "proj", index: 0 },
      toolchainPrefix: "xtensa-esp32-elf-",
      shellPath: "",
      shellExecutableArgs: [],
    } as MonitorConfig);

    try {
      assert.strictEqual(await IDFMonitor.start(), undefined);
      assert.strictEqual(sentLines.length, 1);
    } finally {
      CleanSession.endActiveForTests();
      IDFMonitor.terminal = undefined;
      IDFMonitor.config = prevConfig;
      ESP.ProjectConfiguration.store = prevStore;
    }
  });
});
