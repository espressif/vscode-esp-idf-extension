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

import * as assert from "assert";
import { childProcessFailed } from "../../common/error/knownError";
import { shouldRetryCreateProjectWithoutLocalStorage } from "../../component-manager/utils";

const localStorageEnv = {
  IDF_COMPONENT_LOCAL_STORAGE_URL: "file:///Users/me/.espressif/tools",
};

suite("shouldRetryCreateProjectWithoutLocalStorage", () => {
  test("retries when requests cannot read a file URL and local storage is set", () => {
    const error = childProcessFailed({
      stderr:
        "requests.exceptions.InvalidSchema: No connection adapters were found for 'file:///Users/me/.espressif/tools/examples/example.tgz'",
      exitCode: 1,
    });
    assert.strictEqual(
      shouldRetryCreateProjectWithoutLocalStorage(error, localStorageEnv),
      true
    );
  });

  test("does not retry a normal component manager error", () => {
    const error = childProcessFailed({
      stderr: 'Cannot find example "missing" for "espressif/led_strip"',
      exitCode: 2,
    });
    assert.strictEqual(
      shouldRetryCreateProjectWithoutLocalStorage(error, localStorageEnv),
      false
    );
  });

  test("does not retry when local storage is not set", () => {
    const error = childProcessFailed({
      stderr:
        "requests.exceptions.InvalidSchema: No connection adapters were found for 'file:///tmp/example.tgz'",
      exitCode: 1,
    });
    assert.strictEqual(
      shouldRetryCreateProjectWithoutLocalStorage(error, {}),
      false
    );
  });
});
