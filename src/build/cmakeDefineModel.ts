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

/** One CMake cache entry passed to idf.py as `-DKEY=VALUE` or `-DKEY:TYPE=VALUE`. */
export interface CMakeDefine {
  key: string;
  value: string;
  /** Present when a preset cache entry stored a CMake type. */
  type?: string;
}

/** A preset or setting value. Typed preset entries keep `{ value, type }`. */
export type CMakeDefineMapValue = string | { value: string; type?: string };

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
    .map((define) =>
      define.type
        ? `-D${define.key}:${define.type}=${define.value}`
        : `-D${define.key}=${define.value}`
    );
}

/**
 * Preset `cacheVariables` in the same shape as `idf.cmakeDefines`.
 * An empty string is kept so an explicit preset value can override the workspace.
 * A typed entry (`{ value, type }`) keeps its type instead of becoming `"[object Object]"`.
 */
export function cacheVariablesToDefineMap(cacheVariables?: {
  [key: string]: unknown;
}): { [key: string]: CMakeDefineMapValue } {
  const defines: { [key: string]: CMakeDefineMapValue } = {};
  if (!cacheVariables) {
    return defines;
  }
  for (const [key, raw] of Object.entries(cacheVariables)) {
    if (key.trim() === "") {
      continue;
    }
    const value = cacheVariableMapValue(raw);
    if (value === undefined) {
      continue;
    }
    defines[key] = value;
  }
  return defines;
}

function cacheVariableMapValue(raw: unknown): CMakeDefineMapValue | undefined {
  if (
    typeof raw === "string" ||
    typeof raw === "boolean" ||
    typeof raw === "number"
  ) {
    return String(raw);
  }
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !("value" in raw)
  ) {
    return undefined;
  }
  const entry = raw as { value?: unknown; type?: unknown };
  if (
    typeof entry.value !== "string" &&
    typeof entry.value !== "boolean" &&
    typeof entry.value !== "number"
  ) {
    return undefined;
  }
  const value = String(entry.value);
  if (typeof entry.type === "string" && entry.type.trim() !== "") {
    return { value, type: entry.type };
  }
  return value;
}

const COMPILER_OVERRIDE_KEYS = new Set(["SDKCONFIG", "SDKCONFIG_DEFAULTS"]);

/**
 * Compiler `-D` entries fill keys that are not already set.
 * `SDKCONFIG` and `SDKCONFIG_DEFAULTS` are the exception: an explicit compiler
 * definition replaces the seeded dedicated setting.
 */
export function assignCompilerDefine(
  defines: { [key: string]: any },
  define: CMakeDefine
): void {
  if (
    COMPILER_OVERRIDE_KEYS.has(define.key) ||
    defines[define.key] === undefined
  ) {
    defines[define.key] = define.type
      ? { value: define.value, type: define.type }
      : define.value;
  }
}

/**
 * Retired sdkconfig and compiler-arg settings as an `idf.cmakeDefines` object.
 * Values are copied as stored, including `${...}` placeholders.
 */
export function legacySettingsToCmakeDefines(input: {
  sdkconfigFilePath?: unknown;
  sdkconfigDefaults?: unknown;
  cmakeCompilerArgs?: unknown;
}): { [key: string]: CMakeDefineMapValue } {
  const defines: { [key: string]: CMakeDefineMapValue } = {};
  if (
    typeof input.sdkconfigFilePath === "string" &&
    input.sdkconfigFilePath !== ""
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
    assignCompilerDefine(defines, define);
  }
  return defines;
}

/**
 * `-DKEY=VALUE` tokens from a retired `idf.cmakeCompilerArgs` list.
 * Repeated keys keep the last value before callers apply seeded precedence.
 */
export function cmakeDefinesFromCompilerArgs(args?: string[]): CMakeDefine[] {
  if (!args?.length) {
    return [];
  }
  const byKey = new Map<string, CMakeDefine>();
  for (const arg of args) {
    if (!arg.startsWith("-D")) {
      continue;
    }
    const body = arg.slice(2);
    const separator = body.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const rawKey = body.slice(0, separator);
    const typeSeparator = rawKey.indexOf(":");
    const key = typeSeparator > 0 ? rawKey.slice(0, typeSeparator) : rawKey;
    const type =
      typeSeparator > 0 ? rawKey.slice(typeSeparator + 1).trim() : undefined;
    if (!key || CMAKE_DEFINES_OWNED_BY_IDF_PY.has(key)) {
      continue;
    }
    const define: CMakeDefine = { key, value: body.slice(separator + 1) };
    if (type) {
      define.type = type;
    }
    byKey.set(key, define);
  }
  return [...byKey.values()];
}

export function cmakeDefineValue(
  defines: CMakeDefine[],
  key: string
): string | undefined {
  return defines.find((define) => define.key === key)?.value;
}
