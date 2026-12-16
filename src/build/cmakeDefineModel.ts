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

/** One CMake cache entry passed to idf.py as `-DKEY=VALUE`. */
export interface CMakeDefine {
  key: string;
  value: string;
}

/**
 * Cache entries idf.py writes itself inside ensure_build_directory.
 * A later `-D` from idf.py overrides any copy we pass.
 */
export const CMAKE_DEFINES_OWNED_BY_IDF_PY = new Set([
  "PYTHON_DEPS_CHECKED",
  "ESP_PLATFORM",
  "CCACHE_ENABLE",
]);

export function cmakeDefineArgs(defines: CMakeDefine[]): string[] {
  return defines
    .filter((define) => define.key.trim() !== "")
    .map((define) => `-D${define.key}=${define.value}`);
}

/** Preset `cacheVariables` in the same shape as the `idf.cmakeDefines` setting. */
export function cacheVariablesToDefineMap(cacheVariables?: {
  [key: string]: unknown;
}): { [key: string]: string } {
  const defines: { [key: string]: string } = {};
  if (!cacheVariables) {
    return defines;
  }
  for (const [key, raw] of Object.entries(cacheVariables)) {
    if (raw === undefined || raw === null) {
      continue;
    }
    const value = String(raw);
    if (key.trim() === "" || value === "") {
      continue;
    }
    defines[key] = value;
  }
  return defines;
}

/**
 * Retired sdkconfig and compiler-arg settings as an `idf.cmakeDefines` object.
 * Values are copied as stored, including `${...}` placeholders.
 */
export function legacySettingsToCmakeDefines(input: {
  sdkconfigFilePath?: unknown;
  sdkconfigDefaults?: unknown;
  cmakeCompilerArgs?: unknown;
}): { [key: string]: string } {
  const defines: { [key: string]: string } = {};
  if (
    typeof input.sdkconfigFilePath === "string" &&
    input.sdkconfigFilePath.trim() !== ""
  ) {
    defines.SDKCONFIG = input.sdkconfigFilePath;
  }
  if (Array.isArray(input.sdkconfigDefaults)) {
    const files = input.sdkconfigDefaults.filter(
      (file): file is string => typeof file === "string" && file !== ""
    );
    if (files.length) {
      defines.SDKCONFIG_DEFAULTS = files.join(";");
    }
  }
  const compilerArgs = Array.isArray(input.cmakeCompilerArgs)
    ? input.cmakeCompilerArgs.filter(
        (arg): arg is string => typeof arg === "string"
      )
    : undefined;
  for (const define of cmakeDefinesFromCompilerArgs(compilerArgs)) {
    if (defines[define.key] === undefined) {
      defines[define.key] = define.value;
    }
  }
  return defines;
}

/** `-DKEY=VALUE` tokens from a retired `idf.cmakeCompilerArgs` list. */
export function cmakeDefinesFromCompilerArgs(args?: string[]): CMakeDefine[] {
  if (!args?.length) {
    return [];
  }
  const defines: CMakeDefine[] = [];
  for (const arg of args) {
    if (!arg.startsWith("-D")) {
      continue;
    }
    const body = arg.slice(2);
    const separator = body.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = body.slice(0, separator);
    if (CMAKE_DEFINES_OWNED_BY_IDF_PY.has(key)) {
      continue;
    }
    defines.push({ key, value: body.slice(separator + 1) });
  }
  return defines;
}

export function cmakeDefineValue(
  defines: CMakeDefine[],
  key: string
): string | undefined {
  return defines.find((define) => define.key === key)?.value;
}
