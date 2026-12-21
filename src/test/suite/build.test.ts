/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

import * as assert from "assert";
import { BuildSession } from "../../build/buildSession";
import {
  replaceBuildDirArg,
} from "../../build/buildHelpers";
import { isKnownError } from "../../common/error/knownError";
import { ErrorCode } from "../../common/error/types";

suite("Build", () => {
  teardown(() => {
    BuildSession.endActiveForTests();
  });

  suite("build slot reservation", () => {
    test("acquire rejects second caller", () => {
      BuildSession.acquire();
      assert.strictEqual(BuildSession.isActive, true);
      assert.throws(
        () => BuildSession.acquire(),
        (e: unknown) => isKnownError(e) && e.code === ErrorCode.AlreadyBuilding
      );
    });

    test("end allows a new acquire", () => {
      const session = BuildSession.acquire();
      session.end();
      assert.strictEqual(BuildSession.isActive, false);
      assert.doesNotThrow(() => BuildSession.acquire());
    });
  });

  suite("buildHelpers", () => {
    suite("replaceBuildDirArg", () => {
      test("appends -B when absent", () => {
        const args = ["-G", "Ninja"];
        replaceBuildDirArg(args, "/tmp/build");
        assert.deepStrictEqual(args, ["-G", "Ninja", "-B", "/tmp/build"]);
      });

      test("replaces existing -B and path", () => {
        const args = ["-G", "Ninja", "-B", "/old", "-S", "."];
        replaceBuildDirArg(args, "/new");
        assert.deepStrictEqual(args, ["-G", "Ninja", "-S", ".", "-B", "/new"]);
      });

      test("second call updates build dir only", () => {
        const args = ["-G", "Ninja"];
        replaceBuildDirArg(args, "/first");
        replaceBuildDirArg(args, "/second");
        assert.deepStrictEqual(args, ["-G", "Ninja", "-B", "/second"]);
      });
    });
  });
});
