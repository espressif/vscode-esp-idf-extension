/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

import * as assert from "assert";
import { resolve } from "path";
import {
  ConfigurationTarget,
  ExtensionContext,
  WorkspaceConfiguration,
  workspace,
} from "vscode";
import { jobCountFromNinjaArgs } from "../../build/buildJobs";
import { legacySettingsToCmakeDefines } from "../../build/cmakeDefineModel";
import {
  applySdkconfigEnv,
  readCMakeDefines,
} from "../../build/readCmakeDefines";
import { Logger } from "../../common/logger";
import {
  resetIdfConfigurationSource,
  setIdfConfigurationSource,
} from "../../configuration/idfConfigurationSource";
import { migrateLegacyBuildSettings } from "../../configuration/migrateBuildSettings";
import { createMockMemento } from "../mockUtils";

type InspectResult = {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
};

type ConfigUpdate = {
  key: string;
  value: unknown;
  target?: ConfigurationTarget;
};

function createMockContext(): ExtensionContext {
  return {
    globalState: createMockMemento(),
    workspaceState: createMockMemento(),
  } as ExtensionContext;
}

function createMockConfiguration(
  inspectData: Record<string, InspectResult>,
  updates: ConfigUpdate[],
  failUpdate?: (update: ConfigUpdate) => boolean
): WorkspaceConfiguration {
  return ({
    inspect: (key: string) => ({ key, ...inspectData[key] }),
    update: async (
      key: string,
      value: unknown,
      target?: ConfigurationTarget
    ) => {
      const update = { key, value, target };
      if (failUpdate?.(update)) {
        throw new Error(`Failed to update ${key}`);
      }
      updates.push(update);
      const entry = inspectData[key] ?? (inspectData[key] = {});
      if (target === ConfigurationTarget.Global) {
        if (value === undefined) {
          delete entry.globalValue;
        } else {
          entry.globalValue = value;
        }
      } else if (target === ConfigurationTarget.Workspace) {
        if (value === undefined) {
          delete entry.workspaceValue;
        } else {
          entry.workspaceValue = value;
        }
      } else if (target === ConfigurationTarget.WorkspaceFolder) {
        if (value === undefined) {
          delete entry.workspaceFolderValue;
        } else {
          entry.workspaceFolderValue = value;
        }
      }
    },
    get: () => undefined,
    has: () => false,
  } as unknown) as WorkspaceConfiguration;
}

suite("legacy build setting values", () => {
  test("copies sdkconfig settings and user -D entries", () => {
    assert.deepStrictEqual(
      legacySettingsToCmakeDefines({
        sdkconfigFilePath: "${workspaceFolder}/sdkconfig.prod",
        sdkconfigDefaults: ["sdkconfig.defaults", "sdkconfig.prod"],
        cmakeCompilerArgs: [
          "-G",
          "Ninja",
          "-DPYTHON_DEPS_CHECKED=1",
          "-DESP_PLATFORM=1",
          "-DCCACHE_ENABLE=1",
          "-DFOO=bar",
        ],
      }),
      {
        SDKCONFIG: "${workspaceFolder}/sdkconfig.prod",
        SDKCONFIG_DEFAULTS: "sdkconfig.defaults;sdkconfig.prod",
        FOO: "bar",
      }
    );
  });

  test("compiler sdkconfig definitions replace dedicated settings", () => {
    assert.deepStrictEqual(
      legacySettingsToCmakeDefines({
        sdkconfigFilePath: "sdkconfig.prod",
        sdkconfigDefaults: ["sdkconfig.defaults"],
        cmakeCompilerArgs: [
          "-DSDKCONFIG=from-args",
          "-DSDKCONFIG_DEFAULTS=",
          "-DFOO=bar",
        ],
      }),
      {
        SDKCONFIG: "from-args",
        SDKCONFIG_DEFAULTS: "",
        FOO: "bar",
      }
    );
  });

  test("omits explicitly empty sdkconfig settings", () => {
    assert.deepStrictEqual(
      legacySettingsToCmakeDefines({
        sdkconfigFilePath: "",
        sdkconfigDefaults: [],
      }),
      {}
    );
    assert.deepStrictEqual(legacySettingsToCmakeDefines({}), {});
  });

  test("typed compiler definitions keep their type in the migrated map", () => {
    assert.deepStrictEqual(
      legacySettingsToCmakeDefines({
        cmakeCompilerArgs: ["-DFOO=1", "-DFOO:BOOL=OFF"],
      }),
      {
        FOO: { value: "OFF", type: "BOOL" },
      }
    );
  });

  test("empty sdkconfig defines are applied to the environment", () => {
    const env: NodeJS.ProcessEnv = {
      SDKCONFIG: "inherited",
      SDKCONFIG_DEFAULTS: "inherited.defaults",
    };
    applySdkconfigEnv(env, [
      { key: "SDKCONFIG", value: "" },
      { key: "SDKCONFIG_DEFAULTS", value: "" },
    ]);
    assert.strictEqual(env.SDKCONFIG, "");
    assert.strictEqual(env.SDKCONFIG_DEFAULTS, "");
  });

  test("reads -j, -jN, and --jobs and drops other ninja flags", () => {
    assert.deepStrictEqual(jobCountFromNinjaArgs(["-j", "8", "-v"]), {
      jobs: 8,
      ignored: ["-v"],
    });
    assert.strictEqual(jobCountFromNinjaArgs(["-j4"]).jobs, 4);
    assert.strictEqual(jobCountFromNinjaArgs(["--jobs", "3"]).jobs, 3);
    assert.strictEqual(jobCountFromNinjaArgs(["-v"]).jobs, undefined);
    assert.deepStrictEqual(jobCountFromNinjaArgs(["-j", "0"]), {
      jobs: undefined,
      ignored: ["-j", "0"],
    });
    assert.deepStrictEqual(jobCountFromNinjaArgs(["-j0"]), {
      jobs: undefined,
      ignored: ["-j0"],
    });
    assert.deepStrictEqual(jobCountFromNinjaArgs(["--jobs=0"]), {
      jobs: undefined,
      ignored: ["--jobs=0"],
    });
  });
});

suite("migrateLegacyBuildSettings", () => {
  const originalGetConfiguration = workspace.getConfiguration;
  const originalWorkspaceFolders = workspace.workspaceFolders;

  suiteSetup(() => {
    Logger.init({
      extensionPath: resolve(__dirname, "..", "..", ".."),
      asAbsolutePath: (filename: string) =>
        resolve(__dirname, "..", "..", "..", filename),
      workspaceState: createMockMemento(),
      globalState: createMockMemento(),
    } as ExtensionContext);
  });

  teardown(() => {
    workspace.getConfiguration = originalGetConfiguration;
    Object.defineProperty(workspace, "workspaceFolders", {
      configurable: true,
      get: () => originalWorkspaceFolders,
    });
  });

  function runWith(
    inspectData: Record<string, InspectResult>,
    folders?: { uri: { fsPath: string }; name: string; index: number }[],
    options?: {
      context?: ExtensionContext;
      failUpdate?: (update: ConfigUpdate) => boolean;
    }
  ): Promise<ConfigUpdate[]> {
    const updates: ConfigUpdate[] = [];
    workspace.getConfiguration = () =>
      createMockConfiguration(inspectData, updates, options?.failUpdate);
    Object.defineProperty(workspace, "workspaceFolders", {
      configurable: true,
      get: () => folders,
    });
    return migrateLegacyBuildSettings(
      options?.context ?? createMockContext()
    ).then(() => updates);
  }

  test("writes cmake defines and keeps the old keys", async () => {
    const updates = await runWith({
      "idf.sdkconfigFilePath": {
        globalValue: "${workspaceFolder}/sdkconfig.prod",
      },
      "idf.sdkconfigDefaults": {
        globalValue: ["sdkconfig.defaults", "sdkconfig.prod"],
      },
      "idf.cmakeCompilerArgs": {
        globalValue: ["-G", "Ninja", "-DFOO=bar"],
      },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.cmakeDefines",
        value: {
          SDKCONFIG: "${workspaceFolder}/sdkconfig.prod",
          SDKCONFIG_DEFAULTS: "sdkconfig.defaults;sdkconfig.prod",
          FOO: "bar",
        },
        target: ConfigurationTarget.Global,
      },
    ]);
  });

  test("does not overwrite an existing idf.cmakeDefines", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": { globalValue: { SDKCONFIG: "keep" } },
      "idf.sdkconfigFilePath": { globalValue: "other" },
    });

    assert.deepStrictEqual(updates, []);
  });

  test("keeps compiler args that contribute no cache entries", async () => {
    const updates = await runWith({
      "idf.cmakeCompilerArgs": {
        globalValue: ["-G", "Ninja", "-DESP_PLATFORM=1", "-DCCACHE_ENABLE=1"],
      },
    });

    assert.deepStrictEqual(updates, []);
  });

  test("writes the job count and keeps idf.ninjaArgs", async () => {
    const updates = await runWith({
      "idf.ninjaArgs": { globalValue: ["-j", "8", "-v"] },
      "idf.buildJobs": { defaultValue: 0 },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.buildJobs",
        value: 8,
        target: ConfigurationTarget.Global,
      },
    ]);
  });

  test("keeps ninja args that have no job count", async () => {
    const updates = await runWith({
      "idf.ninjaArgs": { globalValue: ["-v"] },
    });

    assert.deepStrictEqual(updates, []);
  });

  test("does not overwrite an existing idf.buildJobs", async () => {
    const updates = await runWith({
      "idf.buildJobs": { globalValue: 4 },
      "idf.ninjaArgs": { globalValue: ["-j", "8"] },
    });

    assert.deepStrictEqual(updates, []);
  });

  test("migrates ninja jobs over an explicit buildJobs of zero", async () => {
    const updates = await runWith({
      "idf.buildJobs": { globalValue: 0 },
      "idf.ninjaArgs": { globalValue: ["-j", "8"] },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.buildJobs",
        value: 8,
        target: ConfigurationTarget.Global,
      },
    ]);
  });

  test("workspace ninja args without a job count suppress an inherited count", async () => {
    const updates = await runWith({
      "idf.ninjaArgs": {
        globalValue: ["-j", "8"],
        workspaceValue: [],
      },
    });

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.buildJobs"),
      [
        {
          key: "idf.buildJobs",
          value: 8,
          target: ConfigurationTarget.Global,
        },
        {
          key: "idf.buildJobs",
          value: 0,
          target: ConfigurationTarget.Workspace,
        },
      ]
    );
  });

  test("folder ninja args without a job count suppress an inherited count", async () => {
    const updates = await runWith(
      {
        "idf.ninjaArgs": {
          globalValue: ["-j", "8"],
          workspaceFolderValue: ["-v"],
        },
      },
      [{ uri: { fsPath: "/ws" }, name: "ws", index: 0 }]
    );

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.buildJobs"),
      [
        {
          key: "idf.buildJobs",
          value: 8,
          target: ConfigurationTarget.Global,
        },
        {
          key: "idf.buildJobs",
          value: 0,
          target: ConfigurationTarget.WorkspaceFolder,
        },
      ]
    );
  });

  test("workspace ninja args without a job count keep an inherited buildJobs", async () => {
    const updates = await runWith({
      "idf.buildJobs": { globalValue: 4 },
      "idf.ninjaArgs": { workspaceValue: ["-v"] },
    });

    assert.deepStrictEqual(updates, []);
  });

  test("folder ninja args keep an inherited buildJobs when a nearer ninja count would replace it", async () => {
    const updates = await runWith(
      {
        "idf.buildJobs": { globalValue: 4 },
        "idf.ninjaArgs": {
          workspaceValue: ["-j", "8"],
          workspaceFolderValue: ["-v"],
        },
      },
      [{ uri: { fsPath: "/ws" }, name: "ws", index: 0 }]
    );

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.buildJobs"),
      [
        {
          key: "idf.buildJobs",
          value: 8,
          target: ConfigurationTarget.Workspace,
        },
        {
          key: "idf.buildJobs",
          value: 4,
          target: ConfigurationTarget.WorkspaceFolder,
        },
      ]
    );
  });

  test("workspace ninja args without a job count still suppress a count migrated from ninja", async () => {
    const updates = await runWith({
      "idf.buildJobs": { globalValue: 0 },
      "idf.ninjaArgs": {
        globalValue: ["-j", "8"],
        workspaceValue: [],
      },
    });

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.buildJobs"),
      [
        {
          key: "idf.buildJobs",
          value: 8,
          target: ConfigurationTarget.Global,
        },
        {
          key: "idf.buildJobs",
          value: 0,
          target: ConfigurationTarget.Workspace,
        },
      ]
    );
  });

  test("workspace ninja args without a job count do not invent a zero buildJobs", async () => {
    const updates = await runWith({
      "idf.ninjaArgs": { workspaceValue: ["-v"] },
    });

    assert.deepStrictEqual(updates, []);
  });

  test("retries a failed child override after a parent ninja count was migrated", async () => {
    const inspectData: Record<string, InspectResult> = {
      "idf.ninjaArgs": {
        globalValue: ["-j", "8"],
        workspaceValue: [],
      },
    };
    const context = createMockContext();
    let failChildJobs = true;

    await runWith(inspectData, undefined, {
      context,
      failUpdate: (update) =>
        failChildJobs &&
        update.key === "idf.buildJobs" &&
        update.target === ConfigurationTarget.Workspace,
    });

    assert.deepStrictEqual(inspectData["idf.buildJobs"], { globalValue: 8 });
    assert.deepStrictEqual(inspectData["idf.ninjaArgs"], {
      globalValue: ["-j", "8"],
      workspaceValue: [],
    });

    failChildJobs = false;
    const updates = await runWith(inspectData, undefined, { context });

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.buildJobs"),
      [
        {
          key: "idf.buildJobs",
          value: 0,
          target: ConfigurationTarget.Workspace,
        },
      ]
    );
    assert.strictEqual(
      (inspectData["idf.buildJobs"] as InspectResult).workspaceValue,
      0
    );
    assert.deepStrictEqual(
      (inspectData["idf.ninjaArgs"] as InspectResult).workspaceValue,
      []
    );
  });

  test("resumes a child override after the parent count was written", async () => {
    const inspectData: Record<string, InspectResult> = {
      "idf.ninjaArgs": {
        globalValue: ["-j", "8"],
        workspaceValue: [],
      },
    };
    const context = createMockContext();
    let failAfterParentJobs = true;

    await runWith(inspectData, undefined, {
      context,
      failUpdate: (update) =>
        failAfterParentJobs &&
        update.key === "idf.buildJobs" &&
        update.target === ConfigurationTarget.Workspace,
    });

    assert.strictEqual(
      (inspectData["idf.buildJobs"] as InspectResult).globalValue,
      8
    );
    assert.deepStrictEqual(inspectData["idf.ninjaArgs"], {
      globalValue: ["-j", "8"],
      workspaceValue: [],
    });

    failAfterParentJobs = false;
    const updates = await runWith(inspectData, undefined, { context });

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.buildJobs"),
      [
        {
          key: "idf.buildJobs",
          value: 0,
          target: ConfigurationTarget.Workspace,
        },
      ]
    );
  });

  test("keeps a genuine parent buildJobs when child ninja args have no job count", async () => {
    const inspectData: Record<string, InspectResult> = {
      "idf.buildJobs": { globalValue: 4 },
      "idf.ninjaArgs": { workspaceValue: ["-v"] },
    };
    const context = createMockContext();

    const updates = await runWith(inspectData, undefined, { context });

    assert.deepStrictEqual(updates, []);
    assert.deepStrictEqual(inspectData["idf.buildJobs"], { globalValue: 4 });
    assert.deepStrictEqual(inspectData["idf.ninjaArgs"], {
      workspaceValue: ["-v"],
    });
  });

  test("workspace sdkconfig keeps inherited compiler arguments", async () => {
    const updates = await runWith({
      "idf.cmakeCompilerArgs": { globalValue: ["-DFOO=bar"] },
      "idf.sdkconfigFilePath": { workspaceValue: "sdkconfig.ws" },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.cmakeDefines",
        value: { FOO: "bar" },
        target: ConfigurationTarget.Global,
      },
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "sdkconfig.ws", FOO: "bar" },
        target: ConfigurationTarget.Workspace,
      },
    ]);
  });

  test("workspace sdkconfig path keeps inherited defaults", async () => {
    const updates = await runWith({
      "idf.sdkconfigDefaults": {
        globalValue: ["sdkconfig.defaults"],
      },
      "idf.sdkconfigFilePath": {
        globalValue: "sdkconfig.user",
        workspaceValue: "sdkconfig.ws",
      },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: {
          SDKCONFIG: "sdkconfig.ws",
          SDKCONFIG_DEFAULTS: "sdkconfig.defaults",
        },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("workspace compiler args keep inherited sdkconfig defaults", async () => {
    const updates = await runWith({
      "idf.sdkconfigDefaults": {
        globalValue: ["sdkconfig.defaults"],
      },
      "idf.cmakeCompilerArgs": {
        workspaceValue: ["-DFOO=bar"],
      },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: {
          SDKCONFIG_DEFAULTS: "sdkconfig.defaults",
          FOO: "bar",
        },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("explicit empty sdkconfig defaults do not inherit", async () => {
    const updates = await runWith({
      "idf.sdkconfigDefaults": {
        globalValue: ["sdkconfig.defaults"],
        workspaceValue: [],
      },
      "idf.sdkconfigFilePath": { workspaceValue: "sdkconfig.ws" },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "sdkconfig.ws" },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("explicit empty compiler args suppress inherited ones", async () => {
    const updates = await runWith({
      "idf.cmakeCompilerArgs": {
        globalValue: ["-DFOO=bar"],
        workspaceValue: [],
      },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.cmakeDefines",
        value: { FOO: "bar" },
        target: ConfigurationTarget.Global,
      },
      {
        key: "idf.cmakeDefines",
        value: {},
        target: ConfigurationTarget.Workspace,
      },
    ]);
  });

  test("workspace empty sdkconfig suppresses an inherited sdkconfig path", async () => {
    const updates = await runWith({
      "idf.sdkconfigFilePath": {
        globalValue: "sdkconfig.user",
        workspaceValue: "",
      },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "sdkconfig.user" },
        target: ConfigurationTarget.Global,
      },
      {
        key: "idf.cmakeDefines",
        value: {},
        target: ConfigurationTarget.Workspace,
      },
    ]);
  });

  test("absent workspace sdkconfig still inherits the parent path", async () => {
    const updates = await runWith({
      "idf.sdkconfigFilePath": { globalValue: "sdkconfig.user" },
    });

    assert.deepStrictEqual(updates, [
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "sdkconfig.user" },
        target: ConfigurationTarget.Global,
      },
    ]);
  });

  test("workspace compiler args keep a parent cmakeDefines sdkconfig path", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": { globalValue: { SDKCONFIG: "new" } },
      "idf.sdkconfigFilePath": { globalValue: "old" },
      "idf.cmakeCompilerArgs": { workspaceValue: ["-DFOO=1"] },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "new", FOO: "1" },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("workspace compiler args keep parent cmakeDefines sdkconfig defaults", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": {
        globalValue: { SDKCONFIG_DEFAULTS: "new.defaults" },
      },
      "idf.sdkconfigDefaults": { globalValue: ["old.defaults"] },
      "idf.cmakeCompilerArgs": { workspaceValue: ["-DFOO=1"] },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG_DEFAULTS: "new.defaults", FOO: "1" },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("workspace compiler args do not inherit a legacy path omitted by parent cmakeDefines", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": { globalValue: { FOO: "keep" } },
      "idf.sdkconfigFilePath": { globalValue: "old" },
      "idf.cmakeCompilerArgs": { workspaceValue: ["-DBAR=1"] },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: { BAR: "1" },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("folder compiler args keep a workspace cmakeDefines sdkconfig path", async () => {
    const updates = await runWith(
      {
        "idf.cmakeDefines": { workspaceValue: { SDKCONFIG: "new" } },
        "idf.sdkconfigFilePath": { workspaceValue: "old" },
        "idf.cmakeCompilerArgs": { workspaceFolderValue: ["-DFOO=1"] },
      },
      [{ uri: { fsPath: "/ws" }, name: "ws", index: 0 }]
    );

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.WorkspaceFolder
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "new", FOO: "1" },
        target: ConfigurationTarget.WorkspaceFolder,
      }
    );
  });

  test("folder compiler args keep a legacy path when a nearer cmakeDefines map is empty", async () => {
    const updates = await runWith(
      {
        "idf.cmakeDefines": {
          globalValue: { SDKCONFIG: "new" },
          workspaceValue: {},
        },
        "idf.sdkconfigFilePath": { globalValue: "old" },
        "idf.cmakeCompilerArgs": { workspaceFolderValue: ["-DFOO=1"] },
      },
      [{ uri: { fsPath: "/ws" }, name: "ws", index: 0 }]
    );

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.WorkspaceFolder
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "old", FOO: "1" },
        target: ConfigurationTarget.WorkspaceFolder,
      }
    );
  });

  test("folder compiler args keep legacy defaults when a nearer cmakeDefines map is empty", async () => {
    const updates = await runWith(
      {
        "idf.cmakeDefines": {
          globalValue: { SDKCONFIG_DEFAULTS: "new.defaults" },
          workspaceValue: {},
        },
        "idf.sdkconfigDefaults": { globalValue: ["old.defaults"] },
        "idf.cmakeCompilerArgs": { workspaceFolderValue: ["-DFOO=1"] },
      },
      [{ uri: { fsPath: "/ws" }, name: "ws", index: 0 }]
    );

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.WorkspaceFolder
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG_DEFAULTS: "old.defaults", FOO: "1" },
        target: ConfigurationTarget.WorkspaceFolder,
      }
    );
  });

  test("empty parent cmakeDefines still inherits the legacy sdkconfig path", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": { globalValue: {} },
      "idf.sdkconfigFilePath": { globalValue: "sdkconfig.user" },
      "idf.cmakeCompilerArgs": { workspaceValue: ["-DFOO=1"] },
    });

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.Workspace
      ),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "sdkconfig.user", FOO: "1" },
        target: ConfigurationTarget.Workspace,
      }
    );
  });

  test("workspace compiler args replace the inherited array", async () => {
    const updates = await runWith({
      "idf.cmakeCompilerArgs": {
        globalValue: ["-DBAR=1"],
        workspaceValue: ["-DFOO=2"],
      },
    });

    assert.deepStrictEqual(
      updates.filter((update) => update.key === "idf.cmakeDefines"),
      [
        {
          key: "idf.cmakeDefines",
          value: { BAR: "1" },
          target: ConfigurationTarget.Global,
        },
        {
          key: "idf.cmakeDefines",
          value: { FOO: "2" },
          target: ConfigurationTarget.Workspace,
        },
      ]
    );
  });

  test("folder empty compiler args suppress inherited ones", async () => {
    const updates = await runWith(
      {
        "idf.cmakeCompilerArgs": {
          globalValue: ["-DFOO=bar"],
          workspaceFolderValue: [],
        },
      },
      [{ uri: { fsPath: "/ws" }, name: "ws", index: 0 }]
    );

    assert.deepStrictEqual(
      updates.find(
        (update) =>
          update.key === "idf.cmakeDefines" &&
          update.target === ConfigurationTarget.WorkspaceFolder
      ),
      {
        key: "idf.cmakeDefines",
        value: {},
        target: ConfigurationTarget.WorkspaceFolder,
      }
    );
  });

  test("no-ops when the legacy keys are absent", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": { defaultValue: {} },
      "idf.buildJobs": { defaultValue: 0 },
    });
    assert.deepStrictEqual(updates, []);
  });

  test("empty idf.cmakeDefines still receives converted legacy values", async () => {
    const updates = await runWith({
      "idf.cmakeDefines": { globalValue: {} },
      "idf.sdkconfigFilePath": { globalValue: "sdkconfig.prod" },
    });

    assert.deepStrictEqual(
      updates.find((update) => update.key === "idf.cmakeDefines"),
      {
        key: "idf.cmakeDefines",
        value: { SDKCONFIG: "sdkconfig.prod" },
        target: ConfigurationTarget.Global,
      }
    );
  });

  test("backup failure skips migration without rejecting", async () => {
    const context = createMockContext();
    context.globalState.update = async () => {
      throw new Error("backup failed");
    };
    const updates = await runWith(
      {
        "idf.sdkconfigFilePath": { globalValue: "sdkconfig.prod" },
      },
      undefined,
      { context }
    );

    assert.deepStrictEqual(updates, []);
  });

  test("snapshots legacy values before migrating them", async () => {
    const context = createMockContext();
    await runWith(
      {
        "idf.cmakeCompilerArgs": { globalValue: ["-G", "Ninja", "-DFOO=bar"] },
        "idf.ninjaArgs": { globalValue: ["-j", "4", "-v"] },
      },
      undefined,
      { context }
    );

    assert.deepStrictEqual(
      context.globalState.get("idf.legacyBuildSettingsBackup"),
      {
        global: {
          "idf.cmakeCompilerArgs": ["-G", "Ninja", "-DFOO=bar"],
          "idf.ninjaArgs": ["-j", "4", "-v"],
        },
      }
    );
  });

  test("effective cmake defines keep workspace replacement after migration", async () => {
    const inspectData: Record<string, InspectResult> = {
      "idf.cmakeCompilerArgs": {
        globalValue: ["-DBAR=1"],
        workspaceValue: ["-DFOO=2"],
      },
    };
    await runWith(inspectData);

    setIdfConfigurationSource({
      getScoped(_section, _scope, key) {
        if (key !== "idf.cmakeDefines") {
          return undefined;
        }
        return {
          ...(inspectData["idf.cmakeDefines"]?.globalValue as object),
          ...(inspectData["idf.cmakeDefines"]?.workspaceValue as object),
        };
      },
      inspectGlobal() {
        return undefined;
      },
      inspectScoped() {
        return inspectData["idf.cmakeDefines"];
      },
      updateScoped: async () => undefined,
      updateGlobal: async () => undefined,
      refreshConfiguration() {
        return undefined;
      },
    });
    try {
      assert.deepStrictEqual(
        readCMakeDefines().map((define) => ({
          key: define.key,
          value: define.value,
        })),
        [{ key: "FOO", value: "2" }]
      );
    } finally {
      resetIdfConfigurationSource();
    }
  });
});
