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
  authorizeMonitorUpgrade,
  monitorWsUrl,
} from "../../espIdf/communications/ws/auth";

const TOKEN = "session-token-value";
const PORT = 49203;

suite("monitor websocket authorization", () => {
  test("builds a tokenized websocket url", () => {
    assert.strictEqual(
      monitorWsUrl(PORT, TOKEN),
      `ws://localhost:${PORT}/?token=${TOKEN}`
    );
  });

  test("accepts a missing origin with the session token", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(undefined, `/?token=${TOKEN}`, TOKEN, PORT),
      true
    );
  });

  test("accepts the websocket-client loopback origin with the session token", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(
        `http://localhost:${PORT}`,
        `/?token=${TOKEN}`,
        TOKEN,
        PORT
      ),
      true
    );
  });

  test("rejects a browser origin even with the session token", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(
        "https://evil.example",
        `/?token=${TOKEN}`,
        TOKEN,
        PORT
      ),
      false
    );
  });

  test("rejects another localhost port", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(
        "http://localhost:8080",
        `/?token=${TOKEN}`,
        TOKEN,
        PORT
      ),
      false
    );
  });

  test("rejects a null origin", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade("null", `/?token=${TOKEN}`, TOKEN, PORT),
      false
    );
  });

  test("rejects a missing token", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(undefined, "/", TOKEN, PORT),
      false
    );
  });

  test("rejects a wrong token without throwing on length mismatch", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(undefined, "/?token=short", TOKEN, PORT),
      false
    );
    assert.strictEqual(
      authorizeMonitorUpgrade(undefined, `/?token=${TOKEN}extra`, TOKEN, PORT),
      false
    );
  });

  test("rejects an empty expected token", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(undefined, "/?token=", "", PORT),
      false
    );
  });

  test("rejects multiple origin headers", () => {
    assert.strictEqual(
      authorizeMonitorUpgrade(
        ["http://localhost:49203", "https://evil.example"],
        `/?token=${TOKEN}`,
        TOKEN,
        PORT
      ),
      false
    );
  });
});
