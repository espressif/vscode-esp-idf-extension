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

import { ConfigurationScope } from "vscode";
import {
  readParameter,
  readSettingsParameter,
  resolveVariables,
} from "../configuration/idf";
import { CMakeDefine, legacySettingsToCmakeDefines } from "./cmakeDefineModel";

function readDefineEntry(
  rawValue: unknown
): { value: string; type?: string } | undefined {
  if (typeof rawValue === "string") {
    return { value: rawValue };
  }
  if (
    !rawValue ||
    typeof rawValue !== "object" ||
    Array.isArray(rawValue) ||
    typeof (rawValue as { value?: unknown }).value !== "string"
  ) {
    return undefined;
  }
  const entry = rawValue as { value: string; type?: unknown };
  const type =
    typeof entry.type === "string" && entry.type.trim() !== ""
      ? entry.type
      : undefined;
  return type ? { value: entry.value, type } : { value: entry.value };
}

function normalizeDefines(
  raw: unknown,
  scope?: ConfigurationScope
): CMakeDefine[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return [];
  }
  const defines: CMakeDefine[] = [];
  for (const [key, rawValue] of Object.entries(raw)) {
    const name = key.trim();
    const entry = readDefineEntry(rawValue);
    if (!name || !entry) {
      continue;
    }
    defines.push({
      key: name,
      value: resolveVariables(entry.value, scope),
      type: entry.type,
    });
  }
  return defines;
}

/**
 * `idf.cmakeDefines`, or the retired sdkconfig / compiler-arg settings when
 * that map is empty. A selected preset's cacheVariables win via readParameter.
 */
export function readCMakeDefines(scope?: ConfigurationScope): CMakeDefine[] {
  const configured = normalizeDefines(
    readParameter("idf.cmakeDefines", scope),
    scope
  );
  if (configured.length) {
    return configured;
  }
  return legacyCMakeDefines(scope);
}

function legacyCMakeDefines(scope?: ConfigurationScope): CMakeDefine[] {
  const defines = legacySettingsToCmakeDefines({
    sdkconfigFilePath: readSettingsParameter("idf.sdkconfigFilePath", scope),
    sdkconfigDefaults: readSettingsParameter("idf.sdkconfigDefaults", scope),
    cmakeCompilerArgs: readSettingsParameter("idf.cmakeCompilerArgs", scope),
  });
  return Object.entries(defines).map(([key, raw]) => {
    if (typeof raw === "string") {
      return { key, value: raw };
    }
    return { key, value: raw.value, type: raw.type };
  });
}

/** SDKCONFIG and SDKCONFIG_DEFAULTS are the two cache entries idf.py also reads from the environment. */
export function applySdkconfigEnv(
  env: NodeJS.ProcessEnv,
  defines: CMakeDefine[]
): void {
  const sdkconfig = defines.find((define) => define.key === "SDKCONFIG");
  if (sdkconfig !== undefined) {
    env.SDKCONFIG = sdkconfig.value;
  }
  const defaults = defines.find(
    (define) => define.key === "SDKCONFIG_DEFAULTS"
  );
  if (defaults !== undefined) {
    env.SDKCONFIG_DEFAULTS = defaults.value;
  }
}
