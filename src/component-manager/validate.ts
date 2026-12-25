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

const COMPONENT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const DEPENDENCY_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const VERSION_SPEC = /^(?:>=|<=|==|!=|~=|~|\^|>|<)(?:\*|[0-9A-Za-z][0-9A-Za-z.*+-]*)(?:,(?:>=|<=|==|!=|~=|~|\^|>|<)(?:\*|[0-9A-Za-z][0-9A-Za-z.*+-]*))*$/;
const EXAMPLE_PATH = /^[A-Za-z0-9_.\-/]+$/;
const EXAMPLE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/;
const UNSAFE_ARGUMENT = /[\s\r\n\0"'`$;&|\\]/;

export function componentManagerOrigin(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("esp.component-manager.url is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("esp.component-manager.url must be an http(s) URL");
  }
  return parsed.origin;
}

export function isSafeComponentName(component: string): boolean {
  return COMPONENT_NAME.test(component);
}

export function isSafeDependencySpec(dependency: string): boolean {
  if (
    !dependency ||
    dependency.includes("..") ||
    UNSAFE_ARGUMENT.test(dependency)
  ) {
    return false;
  }
  const versionAt = firstVersionOperator(dependency);
  const name = versionAt === -1 ? dependency : dependency.slice(0, versionAt);
  const version = versionAt === -1 ? "" : dependency.slice(versionAt);
  if (!DEPENDENCY_NAME.test(name)) {
    return false;
  }
  return version === "" || VERSION_SPEC.test(version);
}

export function isSafeExampleSpec(example: string): boolean {
  if (!example || example.includes("..") || UNSAFE_ARGUMENT.test(example)) {
    return false;
  }
  const colon = example.indexOf(":");
  if (colon <= 0 || colon !== example.lastIndexOf(":")) {
    return false;
  }
  const spec = example.slice(0, colon);
  const examplePath = example.slice(colon + 1);
  if (!EXAMPLE_PATH.test(examplePath)) {
    return false;
  }
  const versionAt = firstVersionOperator(spec);
  const name = versionAt === -1 ? spec : spec.slice(0, versionAt);
  const version = versionAt === -1 ? "" : spec.slice(versionAt);
  if (!EXAMPLE_NAME.test(name)) {
    return false;
  }
  if (version === "") {
    return true;
  }
  return /^(?:>=|<=|==|!=|~=|~|\^|>|<)(?:\*|[0-9A-Za-z][0-9A-Za-z.*+-]*)$/.test(
    version
  );
}

function firstVersionOperator(value: string): number {
  const match = />=|<=|==|!=|~=|~|\^|>|</.exec(value);
  return match ? match.index : -1;
}
