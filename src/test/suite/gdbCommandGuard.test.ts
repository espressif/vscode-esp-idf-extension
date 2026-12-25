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
import { Writable } from "stream";
import { GDBBackend } from "../../debugAdapter/adapter/GDBBackend";

suite("GDB command guard", () => {
  const backend = new GDBBackend();

  test("standardEscape quotes spaces and rejects control characters", () => {
    assert.strictEqual(backend.standardEscape("a b"), '"a b"');
    assert.strictEqual(backend.standardEscape('a"b'), '"a\\"b"');
    assert.throws(() => backend.standardEscape("a\nb"));
    assert.throws(() => backend.standardEscape("a\rb"));
    assert.throws(() => backend.standardEscape("a\0b"));
  });

  test("sendCommand does not write control characters to gdb", async () => {
    const chunks: string[] = [];
    const output = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    ((backend as unknown) as { out: Writable }).out = output;
    await assert.rejects(() => backend.sendCommand("target remote x\npython"));
    await assert.rejects(() => backend.sendCommand("shell\r\nid"));
    await assert.rejects(() => backend.sendCommand("target remote x\0"));
    assert.deepStrictEqual(chunks, []);
  });
});
