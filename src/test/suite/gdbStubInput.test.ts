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
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  isSafeGdbRemotePort,
  resolveProgInsideBuildDir,
} from "../../espIdf/monitor/websocket/gdbStubInput";

suite("gdb stub input", () => {
  test("accepts serial paths and host ports", () => {
    assert.strictEqual(isSafeGdbRemotePort("/dev/ttyUSB0"), true);
    assert.strictEqual(isSafeGdbRemotePort("/dev/cu.usbserial-0001"), true);
    assert.strictEqual(
      isSafeGdbRemotePort("/dev/serial/by-id/usb-device"),
      true
    );
    assert.strictEqual(isSafeGdbRemotePort("COM3"), true);
    assert.strictEqual(isSafeGdbRemotePort("\\\\.\\COM10"), true);
    assert.strictEqual(isSafeGdbRemotePort("localhost:3333"), true);
    assert.strictEqual(isSafeGdbRemotePort("127.0.0.1:3333"), true);
    assert.strictEqual(isSafeGdbRemotePort("[::1]:3333"), true);
    assert.strictEqual(isSafeGdbRemotePort("socket://127.0.0.1:5555"), true);
    assert.strictEqual(isSafeGdbRemotePort("rfc2217://localhost:4000"), true);
  });

  test("rejects command injection in the remote port", () => {
    assert.strictEqual(isSafeGdbRemotePort("localhost:1\npython"), false);
    assert.strictEqual(isSafeGdbRemotePort("|/bin/sh"), false);
    assert.strictEqual(isSafeGdbRemotePort("target remote |calc"), false);
    assert.strictEqual(isSafeGdbRemotePort("/dev/../etc/passwd"), false);
    assert.strictEqual(isSafeGdbRemotePort(""), false);
    assert.strictEqual(isSafeGdbRemotePort("localhost:0"), false);
    assert.strictEqual(isSafeGdbRemotePort("localhost:65536"), false);
    assert.strictEqual(isSafeGdbRemotePort("socket://localhost:1 |sh"), false);
  });

  suite("program path", () => {
    const root = mkdtempSync(join(tmpdir(), "idf-prog-"));
    const build = join(root, "build");

    suiteSetup(() => {
      mkdirSync(build);
      writeFileSync(join(build, "app.elf"), "elf");
      writeFileSync(join(build, "..app.elf"), "elf");
      writeFileSync(join(root, "outside.elf"), "elf");
    });

    suiteTeardown(() => {
      rmSync(root, { recursive: true, force: true });
    });

    test("accepts an elf inside the build directory", () => {
      const resolved = resolveProgInsideBuildDir(
        root,
        build,
        join(build, "app.elf")
      );
      assert.ok(resolved && resolved.endsWith("app.elf"));
      const relativeProg = resolveProgInsideBuildDir(
        root,
        build,
        join("build", "app.elf")
      );
      assert.ok(relativeProg && relativeProg.endsWith("app.elf"));
    });

    test("accepts a missing elf whose parent is inside the build directory", () => {
      const resolved = resolveProgInsideBuildDir(
        root,
        build,
        join(build, "missing.elf")
      );
      assert.ok(resolved && resolved.endsWith("missing.elf"));
    });

    test("accepts an elf whose name starts with two dots", () => {
      const resolved = resolveProgInsideBuildDir(
        root,
        build,
        join(build, "..app.elf")
      );
      assert.ok(resolved && resolved.endsWith("..app.elf"));
    });

    test("rejects paths outside the build directory and control characters", () => {
      assert.strictEqual(
        resolveProgInsideBuildDir(root, build, join(root, "outside.elf")),
        undefined
      );
      assert.strictEqual(
        resolveProgInsideBuildDir(root, build, "build/app.elf\npython"),
        undefined
      );
      assert.strictEqual(
        resolveProgInsideBuildDir(root, build, join(build, "nope", "a.elf")),
        undefined
      );
    });

    test("rejects a symlink that escapes the build directory", function () {
      const link = join(build, "link.elf");
      createSymlinkOrSkip(this, join(root, "outside.elf"), link);
      assert.strictEqual(
        resolveProgInsideBuildDir(root, build, link),
        undefined
      );
    });

    test("rejects a dangling symlink inside the build directory", function () {
      const link = join(build, "dangling.elf");
      createSymlinkOrSkip(this, join(root, "missing-outside.elf"), link);
      assert.strictEqual(
        resolveProgInsideBuildDir(root, build, link),
        undefined
      );
    });
  });
});

function createSymlinkOrSkip(
  mochaContext: Mocha.Context,
  target: string,
  path: string
): void {
  try {
    symlinkSync(target, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      mochaContext.skip();
    }
    throw error;
  }
}
