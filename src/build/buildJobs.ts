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

export interface NinjaJobCount {
  /** Parallel jobs from `-j N`, `-jN`, or `--jobs`. Absent when none is set. */
  jobs?: number;
  /** Tokens that are not a job count. idf.py does not receive them. */
  ignored: string[];
}

/** The only `idf.ninjaArgs` value idf.py build still forwards. */
export function jobCountFromNinjaArgs(
  ninjaArgs: string[] | undefined
): NinjaJobCount {
  const ignored: string[] = [];
  let jobs: number | undefined;
  const tokens = ninjaArgs ?? [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "-j" || token === "--jobs") {
      const value = tokens[index + 1];
      if (value && /^\d+$/.test(value)) {
        if (Number(value) > 0) {
          jobs = Number(value);
        } else {
          ignored.push(token, value);
        }
        index++;
        continue;
      }
      ignored.push(token);
      continue;
    }
    const attached = /^(-j|--jobs=)(\d+)$/.exec(token);
    if (attached) {
      if (Number(attached[2]) > 0) {
        jobs = Number(attached[2]);
      } else {
        ignored.push(token);
      }
      continue;
    }
    ignored.push(token);
  }
  return { jobs, ignored };
}
