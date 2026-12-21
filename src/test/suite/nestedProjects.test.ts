/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from "assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { CancellationTokenSource, Uri } from "vscode";
import { appendDefaultSource } from "../../build/cmakeConfigure";
import { isKnownError } from "../../common/error/knownError";
import { resolveKnownErrorDescriptor } from "../../common/error/resolve";
import { ErrorCode } from "../../common/error/types";
import {
  chooseWorkspaceFile,
  findProjectFolders,
} from "../../configuration/createWorkspace";
import { saveProjectWorkspace } from "../../configuration/nestedProjects";

suite("Nested ESP-IDF projects", () => {
  let root: string;
  let source: CancellationTokenSource;

  setup(async () => {
    root = await mkdtemp(join(tmpdir(), "idf-projects-"));
    source = new CancellationTokenSource();
  });

  teardown(async () => {
    source.dispose();
    await rm(root, { recursive: true, force: true });
  });

  test("finds nested projects but not components, unrelated CMake projects or build files", async () => {
    const include = "include($ENV{IDF_PATH}/tools/cmake/project.cmake)";
    for (const [dir, content] of [
      ["apps/a", include],
      ["apps/b", 'include( "$ENV{IDF_PATH}/tools/cmake/project.cmake" )'],
      ["apps/a/main", "idf_component_register(SRCS main.c)"],
      ["tools", `# ${include}\nproject(other)`],
      ["apps/a/build/generated", include],
      ["managed_components/example", include],
    ]) {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, "CMakeLists.txt"), content);
    }
    const projects = await findProjectFolders(Uri.file(root), source.token);
    assert.deepStrictEqual(projects, [
      join(root, "apps/a"),
      join(root, "apps/b"),
    ]);
  });

  test("saves paths relative to the workspace and never replaces an existing file", async () => {
    const file = join(root, "apps.code-workspace");
    await saveProjectWorkspace(file, [root, join(root, "apps", "my app")]);
    await assert.rejects(saveProjectWorkspace(file, []), { code: "EEXIST" });
    assert.deepStrictEqual(JSON.parse(await readFile(file, "utf8")), {
      folders: [{ path: "." }, { path: "apps/my app" }],
    });
  });

  test("opens the existing workspace without prompting to overwrite it", async () => {
    const file = Uri.file(join(root, "apps.code-workspace"));
    await writeFile(file.fsPath, "original");
    const result = await chooseWorkspaceFile(file, [root], {
      showSaveDialog: async () => assert.fail("unexpected save dialog"),
      showWarningMessage: async (_, __, open) => open,
    });
    assert.deepStrictEqual(result, { file, existing: true });
    assert.strictEqual(await readFile(file.fsPath, "utf8"), "original");
  });

  test("Save As retries an existing selection with a free name", async () => {
    const file = Uri.file(join(root, "apps.code-workspace"));
    const existing = join(root, "other.code-workspace");
    await writeFile(existing, "original");
    await writeFile(join(root, "other-2.code-workspace"), "taken");
    let attempts = 0;
    const result = await chooseWorkspaceFile(file, [root], {
      showSaveDialog: async ({ defaultUri }) =>
        ++attempts === 1 ? Uri.file(existing) : defaultUri,
      showWarningMessage: async (_, __, ___, saveAs) => saveAs,
    });
    assert.strictEqual(result.existing, false);
    assert.strictEqual(
      result.file.fsPath,
      join(root, "other-3.code-workspace")
    );
    assert.strictEqual(await readFile(existing, "utf8"), "original");
    assert.strictEqual(attempts, 2);
  });

  test("cancelling a conflict leaves the workspace untouched", async () => {
    const file = Uri.file(join(root, "apps.code-workspace"));
    await writeFile(file.fsPath, "original");
    const result = await chooseWorkspaceFile(file, [root], {
      showSaveDialog: async () => assert.fail("unexpected save dialog"),
      showWarningMessage: async () => undefined,
    });
    assert.strictEqual(result, undefined);
    assert.strictEqual(await readFile(file.fsPath, "utf8"), "original");
  });

  test("missing default source offers workspace creation", async () => {
    await assert.rejects(appendDefaultSource([], root), (error) => {
      assert.ok(isKnownError(error));
      assert.strictEqual(error.code, ErrorCode.FILE_NOT_FOUND);
      assert.strictEqual(error.metadata.filePath, join(root, "CMakeLists.txt"));
      const descriptor = resolveKnownErrorDescriptor(error);
      assert.ok(descriptor.userMessage.includes("CMakeLists.txt"));
      assert.ok(!descriptor.userMessage.includes(root));
      assert.ok(descriptor.actions[0].execute);
      return true;
    });
  });

  test("uses the workspace by default and respects both forms of -S", async () => {
    for (const args of [["-S", "custom"], ["-Scustom"]]) {
      const original = [...args];
      await appendDefaultSource(args, root);
      assert.deepStrictEqual(args, original);
    }
    await writeFile(join(root, "CMakeLists.txt"), "");
    const args: string[] = [];
    await appendDefaultSource(args, root);
    assert.deepStrictEqual(args, ["-S", root]);
  });
});
