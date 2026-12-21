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
  cmakeDefineArgs,
  cmakeDefinesFromCompilerArgs,
} from "../../build/cmakeDefineModel";
import {
  buildIdfPyInvocationArgs,
  idfPyJobsFromCount,
  ninjaArgsToIdfPy,
  shellDefineToken,
} from "../../espIdf/common/idfPyArgs";

const defines = [
  { key: "SDKCONFIG", value: "/project/sdkconfig.custom" },
  {
    key: "SDKCONFIG_DEFAULTS",
    value: "defaults.a;defaults.b",
  },
];

suite("idf.py arguments", () => {
  test("reconfigure passes defines and ccache in front of the subcommand", () => {
    const args = buildIdfPyInvocationArgs({
      idfPyPath: "/idf/tools/idf.py",
      projectDir: "/project",
      buildDir: "/project/build",
      subcommand: "reconfigure",
      defines,
      enableCCache: true,
    });

    assert.deepStrictEqual(args, [
      "/idf/tools/idf.py",
      "-B",
      "/project/build",
      "--ccache",
      "-DSDKCONFIG=/project/sdkconfig.custom",
      "-DSDKCONFIG_DEFAULTS=defaults.a;defaults.b",
      "-C",
      "/project",
      "reconfigure",
    ]);
  });

  test("confserver passes --no-ccache when ccache is disabled", () => {
    const args = buildIdfPyInvocationArgs({
      idfPyPath: "/idf.py",
      projectDir: "/project",
      buildDir: "/project/build",
      subcommand: "confserver",
      defines: [],
      enableCCache: false,
    });
    assert.deepStrictEqual(args, [
      "/idf.py",
      "-B",
      "/project/build",
      "--no-ccache",
      "-C",
      "/project",
      "confserver",
    ]);
  });

  test("build subcommands and partial targets", () => {
    for (const subcommand of [
      "build",
      "app",
      "bootloader",
      "partition-table",
    ]) {
      const args = buildIdfPyInvocationArgs({
        idfPyPath: "/idf/tools/idf.py",
        projectDir: "/project",
        buildDir: "/project/build",
        subcommand,
        defines: [],
        enableCCache: false,
      });
      assert.strictEqual(args[args.length - 1], subcommand);
      assert.deepStrictEqual(args.slice(0, 6), [
        "/idf/tools/idf.py",
        "-B",
        "/project/build",
        "--no-ccache",
        "-C",
        "/project",
      ]);
    }
  });

  test("jobs are an environment variable on ESP-IDF 6.1 and dropped before that", () => {
    const current = ninjaArgsToIdfPy(["-j", "4"], "6.1.0");
    assert.deepStrictEqual(current.args, []);
    assert.deepStrictEqual(current.env, { IDF_PY_BUILD_JOBS: "4" });
    assert.strictEqual(current.notice, undefined);

    const attached = ninjaArgsToIdfPy(["-j8"], "6.2.0");
    assert.deepStrictEqual(attached.env, { IDF_PY_BUILD_JOBS: "8" });

    const fromCount = idfPyJobsFromCount(4, "6.1.0");
    assert.deepStrictEqual(fromCount.args, []);
    assert.deepStrictEqual(fromCount.env, { IDF_PY_BUILD_JOBS: "4" });

    const fractional = idfPyJobsFromCount(1.5, "6.1.0");
    assert.deepStrictEqual(fractional.args, []);
    assert.strictEqual(fractional.env, undefined);

    const older = ninjaArgsToIdfPy(["-j", "4"], "5.4.2");
    assert.deepStrictEqual(older.args, []);
    assert.strictEqual(older.env, undefined);
    assert.ok(older.notice?.includes("not applied"));

    const unknown = ninjaArgsToIdfPy(["-j", "4"], "x.x");
    assert.deepStrictEqual(unknown.args, []);
    assert.strictEqual(unknown.env, undefined);
  });

  test("other ninja flags are not forwarded", () => {
    const result = ninjaArgsToIdfPy(["-v", "-j", "2"], "6.1.0");
    assert.deepStrictEqual(result.args, []);
    assert.deepStrictEqual(result.env, { IDF_PY_BUILD_JOBS: "2" });
    assert.ok(result.notice?.includes("-v"));
  });

  test("shell quoting matches the terminal shell", () => {
    const token = shellDefineToken({ key: "MY KEY", value: "a'b" });
    const typed = shellDefineToken({ key: "FOO", value: "OFF", type: "BOOL" });
    if (process.platform === "win32") {
      assert.strictEqual(token, "'-DMY KEY=a''b'");
      assert.strictEqual(typed, "'-DFOO:BOOL=OFF'");
    } else {
      assert.strictEqual(token, "'-DMY KEY=a'\\''b'");
      assert.strictEqual(typed, "'-DFOO:BOOL=OFF'");
    }
  });

  test("set-target keeps preview and the chip after the subcommand", () => {
    const args = buildIdfPyInvocationArgs({
      idfPyPath: "/idf/tools/idf.py",
      projectDir: "/project",
      buildDir: "/project/build",
      subcommand: "set-target",
      trailingArgs: ["esp32s3"],
      leadingArgs: ["--preview"],
      defines,
      enableCCache: true,
    });
    assert.deepStrictEqual(args, [
      "/idf/tools/idf.py",
      "--preview",
      "-B",
      "/project/build",
      "--ccache",
      ...cmakeDefineArgs(defines),
      "-C",
      "/project",
      "set-target",
      "esp32s3",
    ]);
  });

  test("retired compiler args keep user -D entries and drop idf.py's own", () => {
    assert.deepStrictEqual(
      cmakeDefinesFromCompilerArgs([
        "-G",
        "Ninja",
        "-DPYTHON_DEPS_CHECKED=1",
        "-DESP_PLATFORM=1",
        "-DCCACHE_ENABLE=1",
        "-DFOO=bar",
      ]),
      [{ key: "FOO", value: "bar" }]
    );
  });

  test("repeated compiler definitions keep the last value", () => {
    assert.deepStrictEqual(
      cmakeDefinesFromCompilerArgs([
        "-DFOO=1",
        "-DBAR=a",
        "-DFOO=2",
        "-DBAR=b",
      ]),
      [
        { key: "FOO", value: "2" },
        { key: "BAR", value: "b" },
      ]
    );
  });

  test("typed and untyped compiler definitions share one key", () => {
    assert.deepStrictEqual(
      cmakeDefinesFromCompilerArgs([
        "-DFOO=1",
        "-DFOO:STRING=typed",
        "-DBAR:BOOL=OFF",
        "-DBAR=plain",
      ]),
      [
        { key: "FOO", value: "typed", type: "STRING" },
        { key: "BAR", value: "plain" },
      ]
    );
    assert.deepStrictEqual(
      cmakeDefineArgs(
        cmakeDefinesFromCompilerArgs(["-DFOO:BOOL=OFF", "-DBAR=1"])
      ),
      ["-DFOO:BOOL=OFF", "-DBAR=1"]
    );
  });
});
