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
  WorkspaceConfiguration,
  WorkspaceFolder,
  workspace,
} from "vscode";
import { jobCountFromNinjaArgs } from "../build/buildJobs";
import { legacySettingsToCmakeDefines } from "../build/cmakeDefineModel";
import { Logger } from "../common/logger";

const LEGACY_DEFINE_KEYS = [
  "idf.sdkconfigFilePath",
  "idf.sdkconfigDefaults",
  "idf.cmakeCompilerArgs",
] as const;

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

async function clearExplicit(
  config: WorkspaceConfiguration,
  key: string,
  scope: ScopeConfig
): Promise<void> {
  if (explicitValue(config, key, scope.property) === undefined) {
    return;
  }
  await config.update(key, undefined, scope.target);
}

type LegacySnapshot = {
  scope: ScopeConfig;
  sdkconfigFilePath: unknown;
  sdkconfigDefaults: unknown;
  cmakeCompilerArgs: unknown;
  ninjaArgs: unknown;
};

function readSnapshot(scope: ScopeConfig): LegacySnapshot {
  const config = getConfigurationForScope(scope);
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
    ninjaArgs: explicitValue(config, "idf.ninjaArgs", scope.property),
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
  for (const parent of parentSnapshots(snapshot, snapshots)) {
    if (parent.cmakeCompilerArgs !== undefined) {
      return parent.cmakeCompilerArgs;
    }
  }
  return undefined;
}

async function migrateSnapshot(
  snapshot: LegacySnapshot,
  snapshots: LegacySnapshot[]
): Promise<void> {
  const scope = snapshot.scope;
  const config = getConfigurationForScope(scope);
  const hasLegacyDefines =
    snapshot.sdkconfigFilePath !== undefined ||
    snapshot.sdkconfigDefaults !== undefined ||
    snapshot.cmakeCompilerArgs !== undefined;

  if (hasLegacyDefines) {
    const defines = legacySettingsToCmakeDefines({
      sdkconfigFilePath: snapshot.sdkconfigFilePath,
      sdkconfigDefaults: snapshot.sdkconfigDefaults,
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
    const hasDefines = Object.keys(defines).length > 0;
    if (
      existingDefines === undefined &&
      (hasDefines || replacesInheritedCompilerArgs)
    ) {
      await config.update("idf.cmakeDefines", defines, scope.target);
      Logger.info(
        `Migrated sdkconfig and compiler arguments to idf.cmakeDefines at ${scope.property}`,
        "migrateBuildSettings"
      );
    } else if (
      existingDefines !== undefined &&
      (hasDefines || replacesInheritedCompilerArgs)
    ) {
      Logger.info(
        `Removed legacy cmake settings; idf.cmakeDefines already set at ${scope.property}`,
        "migrateBuildSettings"
      );
    }
    for (const key of LEGACY_DEFINE_KEYS) {
      await clearExplicit(config, key, scope);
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
      await config.update("idf.buildJobs", parsed.jobs, scope.target);
      Logger.info(
        `Migrated idf.ninjaArgs to idf.buildJobs ${parsed.jobs} at ${scope.property}`,
        "migrateBuildSettings"
      );
    } else if (
      existingJobs === undefined &&
      !parsed.jobs &&
      scope.property !== "globalValue"
    ) {
      // An explicit 0 blocks a parent job count. Clearing ninjaArgs alone would
      // expose the inherited idf.buildJobs.
      await config.update("idf.buildJobs", 0, scope.target);
    }
    if (parsed.ignored.length) {
      Logger.info(
        `idf.ninjaArgs ${parsed.ignored.join(
          " "
        )} was not copied. idf.buildJobs only stores the job count.`,
        "migrateBuildSettings"
      );
    }
    await config.update("idf.ninjaArgs", undefined, scope.target);
  }
}

/** Copies retired build settings into `idf.cmakeDefines` and `idf.buildJobs`. */
export async function migrateLegacyBuildSettings(): Promise<void> {
  const snapshots = getScopeConfigs().map(readSnapshot);
  for (const snapshot of snapshots) {
    try {
      await migrateSnapshot(snapshot, snapshots);
    } catch (error) {
      Logger.error(
        `Failed to migrate build settings at ${snapshot.scope.property}`,
        error as Error,
        "migrateBuildSettings"
      );
    }
  }
}
