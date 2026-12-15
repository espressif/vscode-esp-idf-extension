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
import {
  componentManagerOrigin,
  isSafeComponentName,
  isSafeDependencySpec,
  isSafeExampleSpec,
} from "../../component-manager/validate";

suite("component manager arguments", () => {
  test("derives an http(s) origin", () => {
    assert.strictEqual(
      componentManagerOrigin("https://components.espressif.com"),
      "https://components.espressif.com"
    );
    assert.strictEqual(
      componentManagerOrigin("https://components.espressif.com/"),
      "https://components.espressif.com"
    );
    assert.throws(() => componentManagerOrigin("javascript:alert(1)"));
    assert.throws(() => componentManagerOrigin("not a url"));
  });

  test("allowlists component names and dependency specs", () => {
    assert.strictEqual(isSafeComponentName("main"), true);
    assert.strictEqual(isSafeComponentName("my_component"), true);
    assert.strictEqual(isSafeComponentName("my-component"), true);
    assert.strictEqual(isSafeComponentName("../main"), false);
    assert.strictEqual(isSafeComponentName("--flag"), false);

    assert.strictEqual(isSafeDependencySpec("espressif/esp_jpeg"), true);
    assert.strictEqual(isSafeDependencySpec("espressif/esp_jpeg^1.0.2"), true);
    assert.strictEqual(
      isSafeDependencySpec("espressif/cjson>=1.7.15,<1.8.0"),
      true
    );
    assert.strictEqual(isSafeDependencySpec("espressif/esp-dsp~1.0.0"), true);
    assert.strictEqual(isSafeDependencySpec("namespace/name==*"), true);

    assert.strictEqual(isSafeDependencySpec("namespace/name;rm"), false);
    assert.strictEqual(isSafeDependencySpec("--component"), false);
    assert.strictEqual(isSafeDependencySpec("foo\nbar"), false);
    assert.strictEqual(isSafeDependencySpec("../evil"), false);
    assert.strictEqual(isSafeDependencySpec("http://evil.example/x"), false);
    assert.strictEqual(isSafeDependencySpec("namespace/name | calc"), false);
  });

  test("allowlists example specs", () => {
    assert.strictEqual(isSafeExampleSpec("example:hello_world"), true);
    assert.strictEqual(
      isSafeExampleSpec("idf-examples:get-started/hello_world"),
      true
    );
    assert.strictEqual(
      isSafeExampleSpec("espressif/esp-rainmaker:examples/rainmaker"),
      true
    );
    assert.strictEqual(isSafeExampleSpec("example/cmp^3.3.3:cmp_ex"), true);

    assert.strictEqual(isSafeExampleSpec("example:foo/../../etc"), false);
    assert.strictEqual(isSafeExampleSpec("example:foo --flag"), false);
    assert.strictEqual(isSafeExampleSpec("example:foo\nbar"), false);
    assert.strictEqual(isSafeExampleSpec("no-colon"), false);
  });
});
