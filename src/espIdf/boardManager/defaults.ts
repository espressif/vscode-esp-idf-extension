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
import { join } from "path";
import { Logger } from "../../common/logger";

const BOARD_MANAGER_DEFAULTS = join(
  "components",
  "gen_bmgr_codes",
  "board_manager.defaults"
);

/**
 * Last assignment of `key` in sdkconfig-style text. Commented lines are ignored.
 * BMGR rewrites earlier duplicates as comments and keeps the last value.
 */
export function readConfigAssignment(content: string, key: string): string {
  const pattern = new RegExp(`^${key}=(?:"([^"]*)"|'([^']*)'|([^#\\s]+))\\s*$`);
  let value = "";
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const match = trimmed.match(pattern);
    if (match) {
      value = match[1] ?? match[2] ?? match[3] ?? "";
    }
  }
  return value;
}

/** `CONFIG_*` value from `components/gen_bmgr_codes/board_manager.defaults`, or `""`. */
export function readBoardManagerDefaultsValue(
  projectDir: string,
  key: string
): string {
  const defaultsPath = join(projectDir, BOARD_MANAGER_DEFAULTS);
  if (!existsSync(defaultsPath)) {
    return "";
  }
  try {
    return readConfigAssignment(readFileSync(defaultsPath, "utf8"), key);
  } catch (error) {
    Logger.error(
      `Failed to read ${defaultsPath}`,
      error as Error,
      "boardManager readBoardManagerDefaultsValue"
    );
    return "";
  }
}

/**
 * Target passed to the build. `sdkconfig` wins. When it has no target, the
 * board chip in `board_manager.defaults` wins over the extension setting,
 * which otherwise overrides that file by exporting `IDF_TARGET`.
 */
export function resolveIdfTarget(input: {
  sdkconfigTarget: string;
  boardDefaultsTarget: string;
  settingsTarget: string;
}): string {
  if (input.sdkconfigTarget) {
    return input.sdkconfigTarget;
  }
  return input.boardDefaultsTarget || input.settingsTarget || "esp32";
}
