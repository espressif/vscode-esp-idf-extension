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

import { existsSync, readFileSync } from "fs";
import { load } from "js-yaml";
import { join } from "path";

export const ESP_BOARD_MANAGER_DEPENDENCY = "espressif/esp_board_manager";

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
  return Object.prototype.hasOwnProperty.call(
    dependencies,
    ESP_BOARD_MANAGER_DEPENDENCY
  );
}

/** `idf.py add-dependency` writes the direct dependency into main/idf_component.yml. */
export function projectDeclaresBoardManager(projectDir: string): boolean {
  const manifestPath = join(projectDir, "main", "idf_component.yml");
  if (!existsSync(manifestPath)) {
    return false;
  }
  return manifestDeclaresBoardManager(readFileSync(manifestPath, "utf8"));
}
