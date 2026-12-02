/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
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

import * as assert from "assert";
import * as childProcess from "child_process";
import { EventEmitter } from "events";
import { mkdtemp, readFile, readJson, remove, writeJson } from "fs-extra";
import { tmpdir } from "os";
import { join, resolve } from "path";
import * as vscode from "vscode";
import {
  commandDictionary,
  initCommandDictionary,
} from "../../cmdTreeView/cmdStore";
import { Logger } from "../../common/logger";
import { ExtensionConfigStore } from "../../common/store";
import { ESP } from "../../config";
import {
  resetIdfConfigurationSource,
  setIdfConfigurationSource,
} from "../../configuration/idfConfigurationSource";
import {
  resolveAdapterBindingForLaunch,
  setAdapterBindingTestHooks,
  storeAdapterLocation,
} from "../../espIdf/openOcd/adapterBinding";
import {
  AdapterCommandQuickPickItem,
  runOpenOcdAdapterCommand,
  setAdapterCommandTestHooks,
} from "../../espIdf/openOcd/adapterCommand";
import {
  clearAdapterSerial,
  getStoredAdapterSerial,
  outputIndicatesAdapterSerialNotFound,
  parseAdapterSerialFromLog,
  storeAdapterSerial,
} from "../../espIdf/openOcd/adapterSerial";
import {
  ConnectedBoard,
  DetectConnectedBoardsOptions,
  DetectConnectedBoardsResult,
} from "../../espIdf/openOcd/detectConnectedBoards";
import { OpenOCDManager } from "../../espIdf/openOcd/openOcdManager";
import * as openOcdValidation from "../../espIdf/openOcd/validation";
import { ProjectConfigStore } from "../../project-conf/store";
import { createMockMemento } from "../mockUtils";

const fakeWorkspaceFolder = {
  uri: vscode.Uri.file("/test/workspace"),
  name: "test",
  index: 0,
} as vscode.WorkspaceFolder;

function board(overrides: Partial<ConnectedBoard>): ConnectedBoard {
  return {
    name: "ESP32-S3-DevKitC-1",
    description: "",
    target: "esp32s3",
    location: "usb://1-2",
    config_files: ["board/esp32s3-builtin.cfg"],
    ...overrides,
  };
}

function createFakeIdfSource(getValues: Record<string, unknown> = {}) {
  const writes: { key: string; value: unknown }[] = [];
  const source = {
    writes,
    getScoped(_section: string, _scope: unknown, key: string) {
      return Object.prototype.hasOwnProperty.call(getValues, key)
        ? getValues[key]
        : undefined;
    },
    inspectGlobal() {
      return undefined;
    },
    updateScoped: async (
      _section: string,
      _scope: unknown,
      key: string,
      value: unknown
    ) => {
      writes.push({ key, value });
    },
    updateGlobal: async (key: string, value: unknown) => {
      writes.push({ key, value });
    },
    refreshConfiguration: () => undefined,
  };
  return source;
}

async function withPresetFolder(
  environment: { [key: string]: string },
  run: (
    workspaceFolder: vscode.WorkspaceFolder,
    presetsPath: string
  ) => Promise<void>
) {
  const presetFolder = await mkdtemp(join(tmpdir(), "esp-idf-adapter-"));
  const presetsPath = join(
    presetFolder,
    ESP.ProjectConfiguration.PROJECT_CONFIGURATION_FILENAME
  );
  const preset = { name: "pinned", environment };
  await writeJson(presetsPath, {
    version: ESP.CMakePresets.CMAKE_PRESET_VERSION,
    configurePresets: [preset],
  });
  ESP.ProjectConfiguration.store.set(
    ESP.ProjectConfiguration.SELECTED_CONFIG,
    preset.name
  );
  ESP.ProjectConfiguration.store.set(preset.name, preset);
  try {
    await run(
      { ...fakeWorkspaceFolder, uri: vscode.Uri.file(presetFolder) },
      presetsPath
    );
  } finally {
    ESP.ProjectConfiguration.store.clear(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    );
    ESP.ProjectConfiguration.store.clear(preset.name);
    await remove(presetFolder);
  }
}

suite("OpenOCD adapter binding", () => {
  suiteSetup(() => {
    const absPath = (filename: string) =>
      resolve(__dirname, "..", "..", "..", filename);
    const mockUpContext = {
      extensionPath: resolve(__dirname, "..", "..", ".."),
      asAbsolutePath: absPath,
      workspaceState: createMockMemento(),
      globalState: createMockMemento(),
    } as vscode.ExtensionContext;
    Logger.init(mockUpContext);
    ESP.ProjectConfiguration.store = ProjectConfigStore.resetForTests(
      mockUpContext
    );
  });

  teardown(() => {
    setAdapterBindingTestHooks();
    setAdapterCommandTestHooks();
    resetIdfConfigurationSource();
    clearAdapterSerial(fakeWorkspaceFolder.uri);
  });

  suite("adapterSerial", () => {
    test("outputIndicatesAdapterSerialNotFound matches the OpenOCD line", () => {
      assert.ok(
        outputIndicatesAdapterSerialNotFound(
          "Info : esp_usb_jtag: VID set to 0x303a and PID to 0x1001\nInfo : No device matches the serial string\nError: esp_usb_jtag: could not find or open device!"
        )
      );
    });

    test("outputIndicatesAdapterSerialNotFound matches the device-not-found line printed when no board is attached", () => {
      assert.ok(
        outputIndicatesAdapterSerialNotFound(
          "Info : esp_usb_jtag: VID set to 0x303a and PID to 0x1001\nError: esp_usb_jtag: could not find or open device!"
        )
      );
    });

    test("outputIndicatesAdapterSerialNotFound ignores other failures", () => {
      assert.strictEqual(
        outputIndicatesAdapterSerialNotFound(
          "Error: libusb_open() failed with LIBUSB_ERROR_ACCESS\nError: esp_usb_jtag: could not claim interface"
        ),
        false
      );
    });

    test("parseAdapterSerialFromLog extracts the usb-jtag serial", () => {
      assert.strictEqual(
        parseAdapterSerialFromLog(
          Buffer.from("Info : esp_usb_jtag: serial (30:ED:A0:E4:22:94)")
        ),
        "30:ED:A0:E4:22:94"
      );
      assert.strictEqual(
        parseAdapterSerialFromLog("Info : Listening on port 4444"),
        undefined
      );
    });

    test("store, read and clear round trip through the project store", () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "88:56:A6:FE:35:C8");
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "88:56:A6:FE:35:C8"
      );
      clearAdapterSerial(fakeWorkspaceFolder.uri);
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
    });

    test("keeps a separate serial per workspace folder", () => {
      const otherFolder = vscode.Uri.file("/test/other-workspace");
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:AA:AA:AA:AA:AA");
      storeAdapterSerial(otherFolder, "BB:BB:BB:BB:BB:BB");
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "AA:AA:AA:AA:AA:AA"
      );
      assert.strictEqual(
        getStoredAdapterSerial(otherFolder),
        "BB:BB:BB:BB:BB:BB"
      );
      clearAdapterSerial(otherFolder);
      assert.strictEqual(getStoredAdapterSerial(otherFolder), undefined);
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "AA:AA:AA:AA:AA:AA"
      );
    });

    test("moves a serial stored before folder scoping to the folder key", () => {
      ESP.ProjectConfiguration.store.set(
        "openocd.usbAdapterSerial",
        "CC:CC:CC:CC:CC:CC"
      );
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "CC:CC:CC:CC:CC:CC"
      );
      assert.strictEqual(
        ESP.ProjectConfiguration.store.get<string>("openocd.usbAdapterSerial"),
        undefined
      );
      assert.strictEqual(
        getStoredAdapterSerial(vscode.Uri.file("/test/other-workspace")),
        undefined
      );
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "CC:CC:CC:CC:CC:CC"
      );
    });

    test("store and clear drop a serial stored before folder scoping", () => {
      ESP.ProjectConfiguration.store.set(
        "openocd.usbAdapterSerial",
        "CC:CC:CC:CC:CC:CC"
      );
      storeAdapterSerial(fakeWorkspaceFolder.uri, "DD:DD:DD:DD:DD:DD");
      clearAdapterSerial(fakeWorkspaceFolder.uri);
      assert.strictEqual(
        ESP.ProjectConfiguration.store.get<string>("openocd.usbAdapterSerial"),
        undefined
      );
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
    });

    test("clear without a prior read drops a serial stored before folder scoping", () => {
      ESP.ProjectConfiguration.store.set(
        "openocd.usbAdapterSerial",
        "CC:CC:CC:CC:CC:CC"
      );
      clearAdapterSerial(fakeWorkspaceFolder.uri);
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
    });

    test("another folder does not inherit a serial stored before folder scoping after a store", () => {
      ESP.ProjectConfiguration.store.set(
        "openocd.usbAdapterSerial",
        "CC:CC:CC:CC:CC:CC"
      );
      storeAdapterSerial(fakeWorkspaceFolder.uri, "DD:DD:DD:DD:DD:DD");
      assert.strictEqual(
        getStoredAdapterSerial(vscode.Uri.file("/test/other-workspace")),
        undefined
      );
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "DD:DD:DD:DD:DD:DD"
      );
    });
  });

  suite("resolveAdapterBindingForLaunch", () => {
    const workspaceUri =
      vscode.workspace.workspaceFolders?.[0].uri || fakeWorkspaceFolder.uri;

    function stubDetection(
      result: ConnectedBoard[] | DetectConnectedBoardsResult
    ) {
      let calls = 0;
      setAdapterBindingTestHooks({
        detectConnectedBoards: async () => {
          calls += 1;
          return Array.isArray(result) ? { boards: result } : result;
        },
      });
      return () => calls;
    }

    test("skips detection when no serial is stored", async () => {
      const calls = stubDetection([board({ serial_number: "AA:BB" })]);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        location: "1-2",
      });
      assert.deepStrictEqual(binding, { location: "1-2", stale: false });
      assert.strictEqual(calls(), 0);
    });

    test("keeps the binding when the uri is not a workspace folder", async () => {
      const calls = stubDetection([]);
      const binding = await resolveAdapterBindingForLaunch(
        vscode.Uri.file("/not/a/workspace/folder"),
        { serial: "AA:BB", location: "1-2" }
      );
      assert.deepStrictEqual(binding, {
        serial: "AA:BB",
        location: "1-2",
        stale: false,
      });
      assert.strictEqual(calls(), 0);
    });

    test("keeps the binding when detection finds no boards", async () => {
      stubDetection([]);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: "AA:BB",
        location: "1-2",
        stale: false,
      });
    });

    test("keeps the binding when the scan did not run", async () => {
      stubDetection({ boards: [], skipped: true });
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: "AA:BB",
        location: "1-2",
        stale: false,
      });
    });

    test("scans silently, during a debug session, with the known OpenOCD version", async () => {
      let seen: DetectConnectedBoardsOptions | undefined;
      setAdapterBindingTestHooks({
        detectConnectedBoards: async (_folder, options) => {
          seen = options;
          return { boards: [board({ serial_number: "AA:BB" })] };
        },
      });
      await resolveAdapterBindingForLaunch(
        workspaceUri,
        { serial: "AA:BB", location: "1-2" },
        { openOCDVersion: "v0.12.0-esp32-20260304" }
      );
      assert.deepStrictEqual(seen, {
        silent: true,
        allowWhileDebugging: true,
        openOCDVersion: "v0.12.0-esp32-20260304",
      });
    });

    test("keeps the binding when the stored serial is connected", async () => {
      stubDetection([
        board({ serial_number: "11:22", location: "usb://1-1" }),
        board({ serial_number: "aa:bb", location: "usb://1-2" }),
      ]);
      const source = createFakeIdfSource({
        "idf.customExtraVars": { OPENOCD_USB_ADAPTER_LOCATION: "1-2" },
      });
      setIdfConfigurationSource(source);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: "AA:BB",
        location: "1-2",
        stale: false,
      });
      assert.deepStrictEqual(source.writes, []);
    });

    test("adopts the detected location when the pinned board moved port without writing settings", async () => {
      stubDetection([board({ serial_number: "aa:bb", location: "usb://1-7" })]);
      const source = createFakeIdfSource({
        "idf.customExtraVars": { OPENOCD_USB_ADAPTER_LOCATION: "1-2" },
      });
      setIdfConfigurationSource(source);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: "AA:BB",
        location: "1-7",
        stale: false,
      });
      assert.deepStrictEqual(source.writes, []);
    });

    test("storeAdapterLocation writes the location to the selected preset", async () => {
      await withPresetFolder(
        { OPENOCD_USB_ADAPTER_LOCATION: "1-2", MY_VAR: "my-value" },
        async (workspaceFolder, presetsPath) => {
          const source = createFakeIdfSource({});
          setIdfConfigurationSource(source);

          await storeAdapterLocation(workspaceFolder, "1-7");

          const written = await readJson(presetsPath);
          assert.deepStrictEqual(written.configurePresets[0].environment, {
            OPENOCD_USB_ADAPTER_LOCATION: "1-7",
            MY_VAR: "my-value",
          });
          assert.deepStrictEqual(
            ESP.ProjectConfiguration.store.get<{ environment: unknown }>(
              "pinned"
            )?.environment,
            { OPENOCD_USB_ADAPTER_LOCATION: "1-7", MY_VAR: "my-value" }
          );
          assert.deepStrictEqual(source.writes, [
            {
              key: "idf.customExtraVars",
              value: { OPENOCD_USB_ADAPTER_LOCATION: "1-7" },
            },
          ]);
        }
      );
    });

    test("keeps the stored location when the pinned board reports none", async () => {
      stubDetection([board({ serial_number: "aa:bb", location: undefined })]);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: "AA:BB",
        location: "1-2",
        stale: false,
      });
    });

    test("drops the serial and keeps a location another board occupies", async () => {
      stubDetection([board({ serial_number: "11:22", location: "usb://1-2" })]);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: undefined,
        location: "1-2",
        stale: true,
      });
    });

    test("drops both when neither serial nor location is connected", async () => {
      stubDetection([board({ serial_number: "11:22", location: "usb://1-5" })]);
      const binding = await resolveAdapterBindingForLaunch(workspaceUri, {
        serial: "AA:BB",
        location: "1-2",
      });
      assert.deepStrictEqual(binding, {
        serial: undefined,
        location: undefined,
        stale: true,
      });
    });
  });

  suite("runOpenOcdAdapterCommand", () => {
    function stubQuickPick(
      pick: (
        items: AdapterCommandQuickPickItem[]
      ) => AdapterCommandQuickPickItem | undefined,
      serverRunning = false,
      options: {
        boardApplied?: boolean;
        infoChoice?: string;
        serverStarting?: boolean;
      } = {}
    ) {
      const seen: {
        items: AdapterCommandQuickPickItem[];
        placeHolder?: string;
        info?: { message: string; items: string[] };
      } = { items: [] };
      const calls: ("select" | "stop" | "start" | "wait")[] = [];
      let serverStarting = !!options.serverStarting;
      setAdapterCommandTestHooks({
        showQuickPick: async (items, quickPickOptions) => {
          seen.items = items;
          seen.placeHolder = quickPickOptions.placeHolder;
          return pick(items);
        },
        selectConnectedBoard: async () => {
          calls.push("select");
          return options.boardApplied ?? true;
        },
        showInformationMessage: async (message, ...items) => {
          seen.info = { message, items };
          return options.infoChoice;
        },
        openOcdServer: {
          isRunning: () => serverRunning,
          stop: () => {
            calls.push("stop");
            serverStarting = false;
          },
          start: async () => {
            calls.push("start");
          },
          ...(options.serverStarting
            ? {
                isStarting: () => serverStarting,
                waitForStart: async () => {
                  calls.push("wait");
                },
              }
            : {}),
        },
      });
      return {
        seen,
        calls,
        selectCalls: () => calls.filter((c) => c === "select").length,
        stopCalls: () => calls.filter((c) => c === "stop").length,
      };
    }

    test("shows the stored serial and location in the placeholder", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      setIdfConfigurationSource(
        createFakeIdfSource({
          "idf.customExtraVars": { OPENOCD_USB_ADAPTER_LOCATION: "1-2" },
        })
      );
      const { seen } = stubQuickPick(() => undefined);

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.ok(seen.placeHolder?.includes("AA:BB"));
      assert.ok(seen.placeHolder?.includes("1-2"));
      assert.deepStrictEqual(
        seen.items.map((i) => i.action),
        ["select", "clear"]
      );
    });

    test("does nothing when the quick pick is dismissed", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      const source = createFakeIdfSource({
        "idf.customExtraVars": { OPENOCD_USB_ADAPTER_LOCATION: "1-2" },
      });
      setIdfConfigurationSource(source);
      const { selectCalls } = stubQuickPick(() => undefined);

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "AA:BB"
      );
      assert.deepStrictEqual(source.writes, []);
      assert.strictEqual(selectCalls(), 0);
    });

    test("select runs the connected board flow and keeps the binding", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      const source = createFakeIdfSource({
        "idf.customExtraVars": { OPENOCD_USB_ADAPTER_LOCATION: "1-2" },
      });
      setIdfConfigurationSource(source);
      const { selectCalls, stopCalls } = stubQuickPick((items) =>
        items.find((i) => i.action === "select")
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.strictEqual(selectCalls(), 1);
      assert.strictEqual(stopCalls(), 0);
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        "AA:BB"
      );
      assert.deepStrictEqual(source.writes, []);
    });

    test("select stops a running OpenOCD server before scanning for boards", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { calls } = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        true
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop", "select"]);
    });

    test("select offers to start OpenOCD again when the board list is dismissed after stopping it", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { calls, seen } = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        true,
        { boardApplied: false, infoChoice: "Start OpenOCD" }
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop", "select", "start"]);
      assert.deepStrictEqual(seen.info?.items, ["Start OpenOCD"]);
    });

    test("select leaves OpenOCD stopped when the restart offer is dismissed", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { calls, seen } = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        true,
        { boardApplied: false }
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop", "select"]);
      assert.ok(seen.info);
    });

    test("select shows no restart offer when a board was chosen or OpenOCD was not running", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const chosen = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        true
      );
      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);
      assert.strictEqual(chosen.seen.info, undefined);

      const notRunning = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        false,
        { boardApplied: false }
      );
      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);
      assert.strictEqual(notRunning.seen.info, undefined);
    });

    test("select cancels an OpenOCD start in flight and waits for it before scanning", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { calls, seen } = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        false,
        { serverStarting: true }
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop", "wait", "select"]);
      assert.strictEqual(seen.info, undefined);
    });

    test("select offers to start OpenOCD again when the board list is dismissed after cancelling a start", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { calls, seen } = stubQuickPick(
        (items) => items.find((i) => i.action === "select"),
        false,
        {
          serverStarting: true,
          boardApplied: false,
          infoChoice: "Start OpenOCD",
        }
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop", "wait", "select", "start"]);
      assert.deepStrictEqual(seen.info?.items, ["Start OpenOCD"]);
    });

    test("select waits for the OpenOCD process to close before scanning", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const calls: string[] = [];
      let onClose: (() => void) | undefined;
      setAdapterCommandTestHooks({
        showQuickPick: async (items) =>
          items.find((i) => i.action === "select"),
        selectConnectedBoard: async () => {
          calls.push("select");
          return true;
        },
        openOcdServer: {
          isRunning: () => true,
          once: (_event, listener) => {
            onClose = listener;
          },
          stop: () => {
            calls.push("stop");
            setTimeout(() => {
              calls.push("close");
              onClose?.();
            }, 20);
          },
        },
      });

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop", "close", "select"]);
    });

    test("select does not scan when the OpenOCD process never closes and drops its close listener", async () => {
      setIdfConfigurationSource(createFakeIdfSource({}));
      const calls: string[] = [];
      let registered: (() => void) | undefined;
      let removed: (() => void) | undefined;
      setAdapterCommandTestHooks({
        showQuickPick: async (items) =>
          items.find((i) => i.action === "select"),
        selectConnectedBoard: async () => {
          calls.push("select");
          return true;
        },
        openOcdServer: {
          isRunning: () => true,
          once: (_event, listener) => {
            registered = listener;
          },
          off: (_event, listener) => {
            removed = listener;
          },
          stop: () => {
            calls.push("stop");
          },
        },
        exitTimeoutMs: 20,
      });

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.deepStrictEqual(calls, ["stop"]);
      assert.ok(registered);
      assert.strictEqual(removed, registered);
    });

    test("clear removes the serial and the location", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      const source = createFakeIdfSource({
        "idf.customExtraVars": {
          OPENOCD_USB_ADAPTER_LOCATION: "1-2",
          OPENOCD_SCRIPTS: "/opt/openocd/scripts",
        },
      });
      setIdfConfigurationSource(source);
      stubQuickPick((items) => items.find((i) => i.action === "clear"));

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
      assert.deepStrictEqual(source.writes, [
        {
          key: "idf.customExtraVars",
          value: { OPENOCD_SCRIPTS: "/opt/openocd/scripts" },
        },
      ]);
    });

    test("clear stops a running OpenOCD server", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { stopCalls } = stubQuickPick(
        (items) => items.find((i) => i.action === "clear"),
        true
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.strictEqual(stopCalls(), 1);
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
    });

    test("clear cancels an OpenOCD start in flight", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      setIdfConfigurationSource(createFakeIdfSource({}));
      const { stopCalls } = stubQuickPick(
        (items) => items.find((i) => i.action === "clear"),
        false,
        { serverStarting: true }
      );

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.strictEqual(stopCalls(), 1);
      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
    });

    test("clear removes the location from the selected preset", async () => {
      await withPresetFolder(
        { OPENOCD_USB_ADAPTER_LOCATION: "1-2", MY_VAR: "my-value" },
        async (workspaceFolder, presetsPath) => {
          storeAdapterSerial(workspaceFolder.uri, "AA:BB");
          const source = createFakeIdfSource({});
          setIdfConfigurationSource(source);
          const { seen } = stubQuickPick((items) =>
            items.find((i) => i.action === "clear")
          );

          await runOpenOcdAdapterCommand(workspaceFolder);

          assert.ok(seen.placeHolder?.includes("1-2"));
          const written = await readJson(presetsPath);
          assert.deepStrictEqual(written.configurePresets[0].environment, {
            MY_VAR: "my-value",
          });
          assert.deepStrictEqual(
            ESP.ProjectConfiguration.store.get<{ environment: unknown }>(
              "pinned"
            )?.environment,
            { MY_VAR: "my-value" }
          );
          assert.deepStrictEqual(source.writes, []);
        }
      );
    });

    test("clear leaves the presets file alone when it holds no location", async () => {
      await withPresetFolder(
        { MY_VAR: "my-value" },
        async (workspaceFolder, presetsPath) => {
          storeAdapterSerial(workspaceFolder.uri, "AA:BB");
          setIdfConfigurationSource(createFakeIdfSource({}));
          stubQuickPick((items) => items.find((i) => i.action === "clear"));
          const before = await readFile(presetsPath, "utf8");

          await runOpenOcdAdapterCommand(workspaceFolder);

          assert.strictEqual(await readFile(presetsPath, "utf8"), before);
        }
      );
    });

    test("clear does not touch settings when no location is stored", async () => {
      storeAdapterSerial(fakeWorkspaceFolder.uri, "AA:BB");
      const source = createFakeIdfSource({
        "idf.customExtraVars": { OPENOCD_SCRIPTS: "/opt/openocd/scripts" },
      });
      setIdfConfigurationSource(source);
      stubQuickPick((items) => items.find((i) => i.action === "clear"));

      await runOpenOcdAdapterCommand(fakeWorkspaceFolder);

      assert.strictEqual(
        getStoredAdapterSerial(fakeWorkspaceFolder.uri),
        undefined
      );
      assert.deepStrictEqual(source.writes, []);
    });
  });

  suite("OpenOCDManager start", () => {
    const pinnedSerial = "AA:BB:CC:DD:EE:FF";
    let manager: OpenOCDManager;
    let workspaceUri: vscode.Uri;
    let spawnCalls: number;
    let scanStarted: Promise<void>;
    let restore: (() => void)[] = [];
    let releaseScan: () => void = () => undefined;

    function patch<T extends object, K extends keyof T>(
      target: T,
      key: K,
      value: T[K]
    ) {
      const original = target[key];
      target[key] = value;
      restore.push(() => {
        target[key] = original;
      });
    }

    suiteSetup(() => {
      if (!commandDictionary) {
        ESP.GlobalConfiguration.store = ExtensionConfigStore.init({
          globalState: createMockMemento(),
          workspaceState: createMockMemento(),
        } as vscode.ExtensionContext);
        initCommandDictionary();
      }
      manager = OpenOCDManager.init();
    });

    setup(() => {
      restore = [];
      spawnCalls = 0;
      workspaceUri = vscode.workspace.workspaceFolders![0].uri;
      manager.configureServer({ workspace: workspaceUri });
      setIdfConfigurationSource(
        createFakeIdfSource({
          "idf.openOcdLaunchArgs": [],
          "idf.openOcdConfigs": ["board/esp32s3-builtin.cfg"],
          "idf.openOcdDebugLevel": 2,
        })
      );
      storeAdapterSerial(workspaceUri, pinnedSerial);

      patch(OpenOCDManager, "getOpenOcdPath", async () => "openocd");
      patch(manager, "version", async () => "v0.12.0-esp32-20260703");
      patch(
        openOcdValidation,
        "validateOpenOcdStartPrerequisites",
        async (workspace) => workspace as vscode.Uri
      );
      patch(childProcess, "spawn", ((() => {
        spawnCalls++;
        const child = new EventEmitter() as any;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = false;
        child.kill = () => {
          child.killed = true;
          return true;
        };
        return child;
      }) as unknown) as typeof childProcess.spawn);

      let signalScanStarted: () => void;
      scanStarted = new Promise<void>((resolve) => {
        signalScanStarted = resolve;
      });
      const scanReleased = new Promise<void>((resolve) => {
        releaseScan = resolve;
      });
      setAdapterBindingTestHooks({
        detectConnectedBoards: async () => {
          signalScanStarted();
          await scanReleased;
          return {
            boards: [board({ serial_number: pinnedSerial, location: "" })],
          };
        },
      });
    });

    teardown(() => {
      releaseScan();
      manager.stop();
      clearAdapterSerial(workspaceUri);
      restore.reverse().forEach((undo) => undo());
    });

    test("spawns OpenOCD once the board scan finishes", async () => {
      const started = manager.start();
      await scanStarted;
      assert.strictEqual(manager.isStarting(), true);
      assert.strictEqual(manager.isRunning(), false);

      releaseScan();
      await started;

      assert.strictEqual(spawnCalls, 1);
      assert.strictEqual(manager.isRunning(), true);
      assert.strictEqual(manager.isStarting(), false);
    });

    test("stop during the board scan keeps OpenOCD from spawning", async () => {
      const started = manager.start();
      await scanStarted;

      manager.stop();
      assert.strictEqual(manager.isStarting(), false);
      releaseScan();
      await started;

      assert.strictEqual(spawnCalls, 0);
      assert.strictEqual(manager.isRunning(), false);
    });

    test("waitForStart settles after a cancelled start without a server", async () => {
      void manager.start();
      await scanStarted;

      manager.stop();
      const settled = manager.waitForStart();
      releaseScan();
      await settled;

      assert.strictEqual(spawnCalls, 0);
      assert.strictEqual(manager.isRunning(), false);
    });

    test("start after a cancelled start launches OpenOCD again", async () => {
      const cancelled = manager.start();
      await scanStarted;
      manager.stop();

      const restarted = manager.start();
      releaseScan();
      await Promise.all([cancelled, restarted]);

      assert.strictEqual(spawnCalls, 1);
      assert.strictEqual(manager.isRunning(), true);
    });
  });
});
