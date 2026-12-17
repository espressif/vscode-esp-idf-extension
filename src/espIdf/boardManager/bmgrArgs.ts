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

/** `python <idf.py> -C <project> bmgr ...` without build-directory flags. */
export function buildBmgrInvocationArgs(
  idfPyPath: string,
  projectDir: string,
  bmgrArgs: string[]
): string[] {
  return [idfPyPath, "-C", projectDir, "bmgr", ...bmgrArgs];
}

/** `-c path1;path2` for `idf.py bmgr`. Empty when no path is set. */
export function customBoardPathArgs(paths: readonly string[]): string[] {
  const cleaned = paths
    .map((path) => path.trim())
    .filter((path) => path.length > 0);
  if (cleaned.length === 0) {
    return [];
  }
  return ["-c", cleaned.join(";")];
}
