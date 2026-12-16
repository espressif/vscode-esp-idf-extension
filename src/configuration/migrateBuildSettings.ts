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

async function migrateScope(scope: ScopeConfig): Promise<void> {
  const config = getConfigurationForScope(scope);
  const sdkconfigFilePath = explicitValue(
    config,
    "idf.sdkconfigFilePath",
    scope.property
  );
  const sdkconfigDefaults = explicitValue(
    config,
    "idf.sdkconfigDefaults",
    scope.property
  );
  const cmakeCompilerArgs = explicitValue(
    config,
    "idf.cmakeCompilerArgs",
    scope.property
  );
  const ninjaArgs = explicitValue(config, "idf.ninjaArgs", scope.property);
  const hasLegacyDefines =
    sdkconfigFilePath !== undefined ||
    sdkconfigDefaults !== undefined ||
    cmakeCompilerArgs !== undefined;

  if (hasLegacyDefines) {
    const defines = legacySettingsToCmakeDefines({
      sdkconfigFilePath,
      sdkconfigDefaults,
      cmakeCompilerArgs,
    });
    const existingDefines = explicitValue(
      config,
      "idf.cmakeDefines",
      scope.property
    );
    if (existingDefines === undefined && Object.keys(defines).length) {
      await config.update("idf.cmakeDefines", defines, scope.target);
      Logger.info(
        `Migrated sdkconfig and compiler arguments to idf.cmakeDefines at ${scope.property}`,
        "migrateBuildSettings"
      );
    } else if (existingDefines !== undefined && Object.keys(defines).length) {
      Logger.info(
        `Removed legacy cmake settings; idf.cmakeDefines already set at ${scope.property}`,
        "migrateBuildSettings"
      );
    }
    for (const key of LEGACY_DEFINE_KEYS) {
      await clearExplicit(config, key, scope);
    }
  }

  if (ninjaArgs !== undefined) {
    const parsed = jobCountFromNinjaArgs(
      Array.isArray(ninjaArgs)
        ? ninjaArgs.filter((arg): arg is string => typeof arg === "string")
        : undefined
    );
    const existingJobs = explicitValue(config, "idf.buildJobs", scope.property);
    if (existingJobs === undefined && parsed.jobs) {
      await config.update("idf.buildJobs", parsed.jobs, scope.target);
      Logger.info(
        `Migrated idf.ninjaArgs to idf.buildJobs ${parsed.jobs} at ${scope.property}`,
        "migrateBuildSettings"
      );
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
  for (const scope of getScopeConfigs()) {
    try {
      await migrateScope(scope);
    } catch (error) {
      Logger.error(
        `Failed to migrate build settings at ${scope.property}`,
        error as Error,
        "migrateBuildSettings"
      );
    }
  }
}
