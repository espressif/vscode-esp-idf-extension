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

function storedCmakeDefineValue(raw: unknown): string | undefined {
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

function isTypedCmakeDefine(
  raw: unknown
): raw is { value: string; [key: string]: unknown } {
  return (
    !!raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as { value?: unknown }).value === "string"
  );
}

/**
 * Returns a copy of `defines` with `IDF_TARGET` set to `chip`, or `undefined`
 * when the map has no conflicting `IDF_TARGET`.
 */
export function cmakeDefinesReplacingTarget(
  defines: { [key: string]: unknown },
  chip: string
): { [key: string]: unknown } | undefined {
  if (!Object.prototype.hasOwnProperty.call(defines, "IDF_TARGET")) {
    return undefined;
  }
  const current = defines.IDF_TARGET;
  if (storedCmakeDefineValue(current) === chip) {
    return undefined;
  }
  const next = { ...defines };
  next.IDF_TARGET = isTypedCmakeDefine(current)
    ? { ...current, value: chip }
    : chip;
  return next;
}
