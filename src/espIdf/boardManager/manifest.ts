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

import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { load } from "js-yaml";
import { join } from "path";

export const ESP_BOARD_MANAGER_DEPENDENCY = "espressif/esp_board_manager";

const BOARD_MANAGER_NAMES = new Set([
  ESP_BOARD_MANAGER_DEPENDENCY,
  "esp_board_manager",
]);

const MANIFEST_FILE_NAMES = ["idf_component.yml", "idf_component.yaml"];

const LOCAL_COMPONENT_DIRS = [
  ["components", "esp_board_manager"],
  ["components", "espressif__esp_board_manager"],
  ["managed_components", "espressif__esp_board_manager"],
];

export function manifestDeclaresBoardManager(manifestText: string): boolean {
  let parsed: unknown;
  try {
    parsed = load(manifestText);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const dependencies = (parsed as { dependencies?: unknown }).dependencies;
  if (
    !dependencies ||
    typeof dependencies !== "object" ||
    Array.isArray(dependencies)
  ) {
    return false;
  }
  return Object.keys(dependencies).some((name) =>
    BOARD_MANAGER_NAMES.has(name)
  );
}

/**
 * Local component directories, project manifests, and dependencies.lock.
 * A transitive dependency that is not on disk yet is left for `idf.py bmgr`.
 */
export function projectProvidesBoardManager(projectDir: string): boolean {
  return (
    localComponentDirectoryExists(projectDir) ||
    lockReferencesBoardManager(projectDir) ||
    directoryDeclaresBoardManager(projectDir) ||
    directoryDeclaresBoardManager(join(projectDir, "main")) ||
    componentManifestsDeclareBoardManager(projectDir)
  );
}

function localComponentDirectoryExists(projectDir: string): boolean {
  return LOCAL_COMPONENT_DIRS.some((parts) => {
    try {
      return statSync(join(projectDir, ...parts)).isDirectory();
    } catch {
      return false;
    }
  });
}

function lockReferencesBoardManager(projectDir: string): boolean {
  const lockPath = join(projectDir, "dependencies.lock");
  if (!existsSync(lockPath)) {
    return false;
  }
  try {
    return valueReferencesBoardManager(load(readFileSync(lockPath, "utf8")));
  } catch {
    return false;
  }
}

function valueReferencesBoardManager(
  value: unknown,
  visited: Set<object> = new Set()
): boolean {
  if (typeof value === "string") {
    return BOARD_MANAGER_NAMES.has(value);
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  if (visited.has(value)) {
    return false;
  }
  visited.add(value);
  if (Array.isArray(value)) {
    return value.some((child) => valueReferencesBoardManager(child, visited));
  }
  return Object.entries(value).some(
    ([key, child]) =>
      BOARD_MANAGER_NAMES.has(key) ||
      valueReferencesBoardManager(child, visited)
  );
}

function directoryDeclaresBoardManager(directory: string): boolean {
  for (const fileName of MANIFEST_FILE_NAMES) {
    const manifestPath = join(directory, fileName);
    if (!existsSync(manifestPath)) {
      continue;
    }
    try {
      if (manifestDeclaresBoardManager(readFileSync(manifestPath, "utf8"))) {
        return true;
      }
    } catch {
      // An unreadable manifest is not a declaration.
    }
  }
  return false;
}

function componentManifestsDeclareBoardManager(projectDir: string): boolean {
  const componentsDir = join(projectDir, "components");
  let entries;
  try {
    entries = readdirSync(componentsDir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some(
    (entry) =>
      (entry.isDirectory() || entry.isSymbolicLink()) &&
      directoryDeclaresBoardManager(join(componentsDir, entry.name))
  );
}
