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

import {
  ConfigurationTarget,
  ExtensionContext,
  Memento,
  WorkspaceConfiguration,
  WorkspaceFolder,
  workspace,
} from "vscode";
import { jobCountFromNinjaArgs } from "../build/buildJobs";
import { legacySettingsToCmakeDefines } from "../build/cmakeDefineModel";
import { Logger } from "../common/logger";

const MIGRATED_BUILD_JOBS_STATE = "idf.migratedNinjaBuildJobs";
const LEGACY_BUILD_SETTINGS_BACKUP = "idf.legacyBuildSettingsBackup";

type MigratedNinjaBuildJobs = {
  global?: number;
  workspace?: number;
  folders?: { [fsPath: string]: number };
};

type ScopeProperty = "globalValue" | "workspaceValue" | "workspaceFolderValue";

type ScopeConfig = {
  target: ConfigurationTarget;
  property: ScopeProperty;
  folder?: WorkspaceFolder;
};

function getScopeConfigs(): ScopeConfig[] {
  const scopes: ScopeConfig[] = [
    { target: ConfigurationTarget.Global, property: "globalValue" },
    { target: ConfigurationTarget.Workspace, property: "workspaceValue" },
  ];
  for (const folder of workspace.workspaceFolders ?? []) {
    scopes.push({
      target: ConfigurationTarget.WorkspaceFolder,
      property: "workspaceFolderValue",
      folder,
    });
  }
  return scopes;
}

function getConfigurationForScope(scope: ScopeConfig): WorkspaceConfiguration {
  return scope.folder
    ? workspace.getConfiguration("", scope.folder.uri)
    : workspace.getConfiguration();
}

function explicitValue(
  config: WorkspaceConfiguration,
  key: string,
  property: ScopeProperty
): unknown {
  return config.inspect(key)?.[property];
}

type LegacySnapshot = {
  scope: ScopeConfig;
  sdkconfigFilePath: unknown;
  sdkconfigDefaults: unknown;
  cmakeCompilerArgs: unknown;
  cmakeDefines: unknown;
  ninjaArgs: unknown;
  /**
   * Genuine explicit `idf.buildJobs` before migration.
   * A count recorded as migrated from ninja `-j` is omitted.
   */
  buildJobs: unknown;
  /**
   * Explicit `idf.buildJobs` after this scope's migration.
   * Absent when the scope still inherits.
   */
  resolvedBuildJobs?: number;
};

function provenanceStore(
  context: ExtensionContext,
  scope: ScopeConfig
): Memento {
  return scope.property === "globalValue"
    ? context.globalState
    : context.workspaceState;
}

function readMigratedBuildJobs(
  context: ExtensionContext
): MigratedNinjaBuildJobs {
  const global =
    context.globalState.get<MigratedNinjaBuildJobs>(
      MIGRATED_BUILD_JOBS_STATE
    ) ?? {};
  const workspaceRecord =
    context.workspaceState.get<MigratedNinjaBuildJobs>(
      MIGRATED_BUILD_JOBS_STATE
    ) ?? {};
  return {
    global: global.global,
    workspace: workspaceRecord.workspace,
    folders: workspaceRecord.folders,
  };
}

function recordedMigratedJobs(
  recorded: MigratedNinjaBuildJobs,
  scope: ScopeConfig
): number | undefined {
  if (scope.property === "globalValue") {
    return recorded.global;
  }
  if (scope.property === "workspaceValue") {
    return recorded.workspace;
  }
  const fsPath = scope.folder?.uri.fsPath;
  return fsPath ? recorded.folders?.[fsPath] : undefined;
}

async function recordMigratedBuildJobs(
  context: ExtensionContext,
  scope: ScopeConfig,
  jobs: number
): Promise<void> {
  const store = provenanceStore(context, scope);
  const recorded = {
    ...(store.get<MigratedNinjaBuildJobs>(MIGRATED_BUILD_JOBS_STATE) ?? {}),
  };
  if (scope.property === "globalValue") {
    recorded.global = jobs;
  } else if (scope.property === "workspaceValue") {
    recorded.workspace = jobs;
  } else if (scope.folder) {
    recorded.folders = { ...recorded.folders, [scope.folder.uri.fsPath]: jobs };
  }
  await store.update(MIGRATED_BUILD_JOBS_STATE, recorded);
}

function readSnapshot(
  scope: ScopeConfig,
  recorded: MigratedNinjaBuildJobs
): LegacySnapshot {
  const config = getConfigurationForScope(scope);
  const buildJobs = explicitValue(config, "idf.buildJobs", scope.property);
  const migratedJobs = recordedMigratedJobs(recorded, scope);
  // A later activation only sees the written count. Matching provenance means
  // that count came from ninja `-j`, not from a user-configured idf.buildJobs.
  const countWasMigrated =
    typeof buildJobs === "number" && migratedJobs === buildJobs;
  return {
    scope,
    sdkconfigFilePath: explicitValue(
      config,
      "idf.sdkconfigFilePath",
      scope.property
    ),
    sdkconfigDefaults: explicitValue(
      config,
      "idf.sdkconfigDefaults",
      scope.property
    ),
    cmakeCompilerArgs: explicitValue(
      config,
      "idf.cmakeCompilerArgs",
      scope.property
    ),
    cmakeDefines: explicitValue(config, "idf.cmakeDefines", scope.property),
    ninjaArgs: explicitValue(config, "idf.ninjaArgs", scope.property),
    buildJobs: countWasMigrated ? undefined : buildJobs,
    resolvedBuildJobs: typeof buildJobs === "number" ? buildJobs : undefined,
  };
}

/** Workspace replaces global. A folder replaces workspace, then global. */
function parentSnapshots(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[]
): LegacySnapshot[] {
  if (snapshot.scope.property === "workspaceValue") {
    return snapshots.filter((item) => item.scope.property === "globalValue");
  }
  if (snapshot.scope.property === "workspaceFolderValue") {
    return [
      ...snapshots.filter((item) => item.scope.property === "workspaceValue"),
      ...snapshots.filter((item) => item.scope.property === "globalValue"),
    ];
  }
  return [];
}

/**
 * Jobless `idf.ninjaArgs` replaced the parent list. Write 0 when the count this
 * scope would inherit exists only because a parent `-j` was migrated. A positive
 * `idf.buildJobs` already in effect before migration was not blocked by those
 * arguments; copy it only when a nearer migrated `-j` would hide it.
 */
function inheritedBuildJobsOverride(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[]
): number | undefined {
  let effective: number | undefined;
  let after: number | undefined;
  for (const parent of parentSnapshots(snapshot, snapshots)) {
    if (effective === undefined && typeof parent.buildJobs === "number") {
      effective = parent.buildJobs;
    }
    if (after === undefined && parent.resolvedBuildJobs !== undefined) {
      after = parent.resolvedBuildJobs;
    }
  }
  if (typeof effective === "number" && effective > 0) {
    return after === effective ? undefined : effective;
  }
  if (typeof after === "number" && after > 0) {
    return 0;
  }
  return undefined;
}

/**
 * An explicit value at this scope replaces the parent, including `""` and `[]`.
 * Otherwise the nearest parent value is kept. `idf.cmakeDefines` replaces the
 * parent map, so each legacy key has to be copied on its own.
 */
function settingForSnapshot(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[],
  key: "sdkconfigFilePath" | "sdkconfigDefaults" | "cmakeCompilerArgs"
): unknown {
  if (snapshot[key] !== undefined) {
    return snapshot[key];
  }
  for (const parent of parentSnapshots(snapshot, snapshots)) {
    if (parent[key] !== undefined) {
      return parent[key];
    }
  }
  return undefined;
}

/**
 * Inherited sdkconfig values follow the same precedence as the define reader:
 * the nearest explicit parent `idf.cmakeDefines` map wins, including an empty
 * map. An empty nearer map falls back to legacy keys and does not select a
 * broader map.
 */
function sdkconfigSettingForSnapshot(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[],
  key: "sdkconfigFilePath" | "sdkconfigDefaults"
): unknown {
  if (snapshot[key] !== undefined) {
    return snapshot[key];
  }
  for (const parent of parentSnapshots(snapshot, snapshots)) {
    if (parent.cmakeDefines === undefined) {
      continue;
    }
    if (isNonemptyDefinesMap(parent.cmakeDefines)) {
      return sdkconfigFromCmakeDefines(parent.cmakeDefines, key);
    }
    return settingForSnapshot(snapshot, snapshots, key);
  }
  return settingForSnapshot(snapshot, snapshots, key);
}

function isNonemptyDefinesMap(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as object).length > 0
  );
}

function sdkconfigFromCmakeDefines(
  defines: unknown,
  key: "sdkconfigFilePath" | "sdkconfigDefaults"
): unknown {
  const raw = (defines as { [name: string]: unknown })[
    key === "sdkconfigFilePath" ? "SDKCONFIG" : "SDKCONFIG_DEFAULTS"
  ];
  const value = cmakeDefineString(raw);
  if (value === undefined) {
    return undefined;
  }
  if (key === "sdkconfigFilePath") {
    return value;
  }
  return value === "" ? [] : value.split(";");
}

function cmakeDefineString(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    return raw;
  }
  if (
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as { value?: unknown }).value === "string"
  ) {
    return (raw as { value: string }).value;
  }
  return undefined;
}

/**
 * Explicit compiler args at this scope replace the inherited array, including
 * an empty array. A scope that only sets sdkconfig still keeps the inherited
 * `-D` entries, because its `idf.cmakeDefines` object replaces the parent one.
 */
function compilerArgsForSnapshot(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[]
): unknown {
  if (snapshot.cmakeCompilerArgs !== undefined) {
    return snapshot.cmakeCompilerArgs;
  }
  if (
    snapshot.sdkconfigFilePath === undefined &&
    snapshot.sdkconfigDefaults === undefined
  ) {
    return undefined;
  }
  return settingForSnapshot(snapshot, snapshots, "cmakeCompilerArgs");
}

function isExplicitEmptySdkconfig(snapshot: LegacySnapshot): boolean {
  const emptyPath =
    typeof snapshot.sdkconfigFilePath === "string" &&
    snapshot.sdkconfigFilePath === "";
  const emptyDefaults =
    Array.isArray(snapshot.sdkconfigDefaults) &&
    snapshot.sdkconfigDefaults.every(
      (file) => typeof file !== "string" || file === ""
    );
  return emptyPath || emptyDefaults;
}

async function migrateSnapshot(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[],
  context: ExtensionContext
): Promise<void> {
  const scope = snapshot.scope;
  const config = getConfigurationForScope(scope);
  const hasLegacyDefines =
    snapshot.sdkconfigFilePath !== undefined ||
    snapshot.sdkconfigDefaults !== undefined ||
    snapshot.cmakeCompilerArgs !== undefined;

  if (hasLegacyDefines) {
    const defines = legacySettingsToCmakeDefines({
      sdkconfigFilePath: sdkconfigSettingForSnapshot(
        snapshot,
        snapshots,
        "sdkconfigFilePath"
      ),
      sdkconfigDefaults: sdkconfigSettingForSnapshot(
        snapshot,
        snapshots,
        "sdkconfigDefaults"
      ),
      cmakeCompilerArgs: compilerArgsForSnapshot(snapshot, snapshots),
    });
    const existingDefines = explicitValue(
      config,
      "idf.cmakeDefines",
      scope.property
    );
    const replacesInheritedCompilerArgs =
      snapshot.cmakeCompilerArgs !== undefined &&
      scope.property !== "globalValue";
    const replacesInheritedSdkconfig =
      isExplicitEmptySdkconfig(snapshot) && scope.property !== "globalValue";
    const hasDefines = Object.keys(defines).length > 0;
    const canWriteDefines =
      existingDefines === undefined || isEmptyDefinesMap(existingDefines);
    if (
      canWriteDefines &&
      (hasDefines ||
        replacesInheritedCompilerArgs ||
        replacesInheritedSdkconfig)
    ) {
      await config.update("idf.cmakeDefines", defines, scope.target);
      Logger.info(
        `Migrated sdkconfig and compiler arguments to idf.cmakeDefines at ${scope.property}`,
        "migrateBuildSettings"
      );
    } else if (
      !canWriteDefines &&
      (hasDefines ||
        replacesInheritedCompilerArgs ||
        replacesInheritedSdkconfig)
    ) {
      Logger.info(
        `Left legacy cmake settings; idf.cmakeDefines already set at ${scope.property}`,
        "migrateBuildSettings"
      );
    }
  }

  if (snapshot.ninjaArgs !== undefined) {
    const parsed = jobCountFromNinjaArgs(
      Array.isArray(snapshot.ninjaArgs)
        ? snapshot.ninjaArgs.filter(
            (arg): arg is string => typeof arg === "string"
          )
        : undefined
    );
    const existingJobs = explicitValue(config, "idf.buildJobs", scope.property);
    const keepsExistingJobs =
      typeof existingJobs === "number" && existingJobs > 0;
    if (!keepsExistingJobs && parsed.jobs) {
      await recordMigratedBuildJobs(context, scope, parsed.jobs);
      await config.update("idf.buildJobs", parsed.jobs, scope.target);
      snapshot.resolvedBuildJobs = parsed.jobs;
      Logger.info(
        `Migrated idf.ninjaArgs to idf.buildJobs ${parsed.jobs} at ${scope.property}`,
        "migrateBuildSettings"
      );
    } else if (
      existingJobs === undefined &&
      !parsed.jobs &&
      scope.property !== "globalValue"
    ) {
      const jobs = inheritedBuildJobsOverride(snapshot, snapshots);
      if (jobs !== undefined) {
        await config.update("idf.buildJobs", jobs, scope.target);
        snapshot.resolvedBuildJobs = jobs;
      }
    }
    if (parsed.ignored.length) {
      Logger.info(
        `idf.ninjaArgs ${parsed.ignored.join(
          " "
        )} was not copied. idf.buildJobs only stores the job count.`,
        "migrateBuildSettings"
      );
    }
  }
}

function isEmptyDefinesMap(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as object).length === 0
  );
}

type LegacyBuildSettingsBackup = {
  global?: { [key: string]: unknown };
  workspace?: { [key: string]: unknown };
  folders?: { [fsPath: string]: { [key: string]: unknown } };
};

function backupBucket(
  backup: LegacyBuildSettingsBackup,
  scope: ScopeConfig
): { [key: string]: unknown } {
  if (scope.property === "globalValue") {
    backup.global = backup.global ?? {};
    return backup.global;
  }
  if (scope.property === "workspaceValue") {
    backup.workspace = backup.workspace ?? {};
    return backup.workspace;
  }
  const fsPath = scope.folder?.uri.fsPath ?? "";
  backup.folders = backup.folders ?? {};
  backup.folders[fsPath] = backup.folders[fsPath] ?? {};
  return backup.folders[fsPath];
}

async function snapshotLegacyBuildSettings(
  context: ExtensionContext,
  snapshots: LegacySnapshot[]
): Promise<void> {
  const globalBackup: LegacyBuildSettingsBackup = {
    ...(context.globalState.get<LegacyBuildSettingsBackup>(
      LEGACY_BUILD_SETTINGS_BACKUP
    ) ?? {}),
  };
  const workspaceBackup: LegacyBuildSettingsBackup = {
    ...(context.workspaceState.get<LegacyBuildSettingsBackup>(
      LEGACY_BUILD_SETTINGS_BACKUP
    ) ?? {}),
  };
  let globalChanged = false;
  let workspaceChanged = false;
  for (const snapshot of snapshots) {
    const backup =
      snapshot.scope.property === "globalValue"
        ? globalBackup
        : workspaceBackup;
    const bucket = backupBucket(backup, snapshot.scope);
    const values: { [key: string]: unknown } = {
      "idf.sdkconfigFilePath": snapshot.sdkconfigFilePath,
      "idf.sdkconfigDefaults": snapshot.sdkconfigDefaults,
      "idf.cmakeCompilerArgs": snapshot.cmakeCompilerArgs,
      "idf.ninjaArgs": snapshot.ninjaArgs,
    };
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && bucket[key] === undefined) {
        bucket[key] = value;
        if (snapshot.scope.property === "globalValue") {
          globalChanged = true;
        } else {
          workspaceChanged = true;
        }
      }
    }
  }
  if (globalChanged) {
    await context.globalState.update(LEGACY_BUILD_SETTINGS_BACKUP, {
      global: globalBackup.global,
    });
  }
  if (workspaceChanged) {
    await context.workspaceState.update(LEGACY_BUILD_SETTINGS_BACKUP, {
      workspace: workspaceBackup.workspace,
      folders: workspaceBackup.folders,
    });
  }
}

/** Copies retired build settings into `idf.cmakeDefines` and `idf.buildJobs`. */
export async function migrateLegacyBuildSettings(
  context: ExtensionContext
): Promise<void> {
  const recorded = readMigratedBuildJobs(context);
  const snapshots = getScopeConfigs().map((scope) =>
    readSnapshot(scope, recorded)
  );
  try {
    await snapshotLegacyBuildSettings(context, snapshots);
  } catch (error) {
    Logger.error(
      "Failed to back up legacy build settings",
      error as Error,
      "migrateBuildSettings"
    );
    return;
  }
  for (const snapshot of snapshots) {
    try {
      await migrateSnapshot(snapshot, snapshots, context);
    } catch (error) {
      Logger.error(
        `Failed to migrate build settings at ${snapshot.scope.property}`,
        error as Error,
        "migrateBuildSettings"
      );
    }
  }
}
