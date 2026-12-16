/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

import * as assert from "assert";
import { childProcessFailed } from "../../common/error/knownError";
import { Logger } from "../../common/logger";
import {
  PYTHON_PACKAGE_VERSION_SNIPPETS,
  PythonPackageSnippetRunner,
  clearPythonPackageVersionCache,
  getPythonPackageVersion,
  normalizePythonPackageVersion,
  tryGetPythonPackageVersion,
} from "../../python/packageVersion";
import { sanitizeSpawnInvocation } from "../../utils";

function withoutErrorLog(run: () => Promise<void>): Promise<void> {
  const original = Logger.error;
  let logged = 0;
  Logger.error = (() => {
    logged += 1;
  }) as typeof Logger.error;
  return run()
    .then(() => {
      assert.strictEqual(logged, 0);
    })
    .finally(() => {
      Logger.error = original;
    });
}

suite("python package version", () => {
  setup(() => {
    clearPythonPackageVersionCache();
  });

  suite("normalizePythonPackageVersion", () => {
    test("trims a printed version", () => {
      assert.strictEqual(normalizePythonPackageVersion("4.8.1\n"), "4.8.1");
    });

    test("drops a local version suffix", () => {
      assert.strictEqual(
        normalizePythonPackageVersion("5.0.2+esp.1\n"),
        "5.0.2"
      );
    });

    test("uses the last non-empty line", () => {
      assert.strictEqual(
        normalizePythonPackageVersion("warning from stderr\n5.1.0\n"),
        "5.1.0"
      );
    });

    test("rejects empty output", () => {
      assert.throws(() => normalizePythonPackageVersion(" \n"));
    });

    test("accepts a numeric release", () => {
      assert.strictEqual(normalizePythonPackageVersion("5.2.0\n"), "5.2.0");
    });

    test("rejects a prerelease", () => {
      assert.throws(() => normalizePythonPackageVersion("5.2.0rc1\n"));
      assert.throws(() => normalizePythonPackageVersion("5.2.0.dev0\n"));
    });
  });

  suite("version snippets", () => {
    test("are single-line arguments accepted by spawn sanitization", () => {
      for (const snippet of PYTHON_PACKAGE_VERSION_SNIPPETS) {
        assert.strictEqual(snippet.includes("\n"), false);
        assert.doesNotThrow(() =>
          sanitizeSpawnInvocation("python3", ["-c", snippet, "esptool"])
        );
      }
    });
  });

  suite("getPythonPackageVersion", () => {
    test("rejects a package name before spawning Python", async () => {
      await assert.rejects(
        () => getPythonPackageVersion("esptool;id", "/usr/bin/python3"),
        /Invalid Python package name/
      );
    });

    test("rejects an empty Python path before reading a package", async () => {
      await assert.rejects(() => getPythonPackageVersion("esptool", ""));
    });
  });

  suite("tryGetPythonPackageVersion", () => {
    const pythonBinPath = "/venv/bin/python";

    test("returns undefined for a missing distribution without logging", async () => {
      const missing: PythonPackageSnippetRunner = async () => {
        throw childProcessFailed({
          stderr:
            "importlib.metadata.PackageNotFoundError: No package metadata was found for esp-bmgr-assist",
          exitCode: 1,
        });
      };
      await withoutErrorLog(async () => {
        assert.strictEqual(
          await tryGetPythonPackageVersion(
            "esp-bmgr-assist",
            pythonBinPath,
            missing
          ),
          undefined
        );
      });
    });

    test("rejects an invalid package name without logging", async () => {
      await withoutErrorLog(async () => {
        await assert.rejects(
          () => tryGetPythonPackageVersion("esp-bmgr-assist;rm", pythonBinPath),
          /Invalid Python package name/
        );
      });
    });

    test("throws when the probe fails for another reason", async () => {
      const broken: PythonPackageSnippetRunner = async () => {
        throw childProcessFailed({
          stderr: "Permission denied",
          exitCode: 1,
        });
      };
      await withoutErrorLog(async () => {
        await assert.rejects(() =>
          tryGetPythonPackageVersion("esp-bmgr-assist", pythonBinPath, broken)
        );
      });
    });

    test("falls through when importlib.metadata is unavailable", async () => {
      let calls = 0;
      const runner: PythonPackageSnippetRunner = async () => {
        calls += 1;
        if (calls === 1) {
          throw childProcessFailed({
            stderr: "ModuleNotFoundError: No module named 'importlib.metadata'",
            exitCode: 1,
          });
        }
        return "0.8.4\n";
      };
      assert.strictEqual(
        await tryGetPythonPackageVersion(
          "esp-bmgr-assist",
          pythonBinPath,
          runner
        ),
        "0.8.4"
      );
      assert.strictEqual(calls, 2);
    });
  });
});
