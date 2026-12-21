/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

import { pathExists } from "fs-extra";
import { join } from "path";
import { commands, l10n, Uri } from "vscode";
import { fileNotFound } from "../common/error/knownError";
import { addProcessTask } from "../taskManager/taskManager";
import {
  appendSdkconfigDefaultsAndCcache,
  replaceBuildDirArg,
} from "./buildHelpers";
import { readParameter } from "../configuration/idf";

export async function appendDefaultSource(args: string[], folder: string) {
  if (args.some((arg) => arg.startsWith("-S"))) {
    return;
  }
  const file = join(folder, "CMakeLists.txt");
  if (!(await pathExists(file))) {
    throw fileNotFound(file, {
      userMessage: l10n.t(
        "No CMakeLists.txt in the selected folder. Open the project folder or create a workspace for nested projects."
      ),
      actions: [
        {
          label: l10n.t("Create Workspace from ESP-IDF Projects"),
          execute: () =>
            commands.executeCommand("espIdf.createWorkspaceFromProjects"),
        },
      ],
    });
  }
  args.push("-S", folder);
}

export async function enqueueCompileTaskIfNoCache(
  workspaceUri: Uri,
  buildDirPath: string,
  modifiedEnv: { [key: string]: string },
  cmakeBin: string
) {
  const defaultCompilerArgs: string[] = [
    "-G",
    "Ninja",
    "-DPYTHON_DEPS_CHECKED=1",
    "-DESP_PLATFORM=1",
  ];
  const configCompilerArgs = readParameter(
    "idf.cmakeCompilerArgs",
    workspaceUri
  ) as Array<string> | undefined;
  const compilerArgs: string[] =
    configCompilerArgs && configCompilerArgs.length > 0
      ? [...configCompilerArgs]
      : [...defaultCompilerArgs];
  replaceBuildDirArg(compilerArgs, buildDirPath);
  await appendDefaultSource(compilerArgs, workspaceUri.fsPath);
  appendSdkconfigDefaultsAndCcache(compilerArgs, workspaceUri);

  return addProcessTask(
    "Compile",
    workspaceUri,
    cmakeBin,
    compilerArgs,
    buildDirPath,
    modifiedEnv,
    { presentation: { clear: true } }
  );
}
