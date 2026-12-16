/*
 * Project: ESP-IDF VSCode Extension
 * File Created: Friday, 27th September 2019 9:59:57 pm
 * Copyright 2019 Espressif Systems (Shanghai) CO LTD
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

import { ensureDir } from "fs-extra";
import { join } from "path";
import { addProcessTask } from "../taskManager/taskManager";
import { ESP } from "../config";
import type { Uri } from "vscode";
import { readParameter, readSettingsParameter } from "../configuration/idf";
import { getIdfBuildPath } from "../configuration/workspace";
import { runValidationBeforeBuild } from "./validation";
import { buildFinishFlashCmd } from "./buildFinishFlashCmd";
import {
  getCurrentIdfConfiguration,
  getVirtualEnvPythonPath,
} from "../configuration/env";
import { missingDependency } from "../common/error/knownError";
import { Logger } from "../common/logger";
import { getEspIdfFromCMake } from "../utils";
import { readCMakeDefines } from "./readCmakeDefines";
import {
  buildIdfPyInvocationArgs,
  idfPyJobsFromCount,
  ninjaArgsToIdfPy,
} from "../espIdf/common/idfPyArgs";

export class BuildTask {
  private currentWorkspace: Uri;

  constructor(workspaceUri: Uri) {
    this.currentWorkspace = workspaceUri;
  }

  /**
   * @remarks {@link BuildSession.acquire} must be called in {@link buildMain}
   * before this pipeline runs.
   */
  public async build(buildType?: ESP.PartitionType): Promise<void> {
    const modifiedEnv = getCurrentIdfConfiguration();
    const buildDirPath = getIdfBuildPath(this.currentWorkspace);
    await ensureDir(buildDirPath);
    await runValidationBeforeBuild(modifiedEnv, this.currentWorkspace);

    const pythonBinPath = getVirtualEnvPythonPath();
    if (!pythonBinPath) {
      throw missingDependency("Python");
    }
    const idfPy = join(modifiedEnv.IDF_PATH, "tools", "idf.py");
    const idfVersion = await getEspIdfFromCMake(modifiedEnv.IDF_PATH);
    const configuredJobs = readParameter(
      "idf.buildJobs",
      this.currentWorkspace
    );
    const jobCount =
      typeof configuredJobs === "number" && configuredJobs > 0
        ? configuredJobs
        : 0;
    const legacyNinjaArgs = readSettingsParameter(
      "idf.ninjaArgs",
      this.currentWorkspace
    );
    const jobs =
      jobCount > 0
        ? idfPyJobsFromCount(jobCount, idfVersion)
        : ninjaArgsToIdfPy(
            Array.isArray(legacyNinjaArgs)
              ? legacyNinjaArgs.filter(
                  (arg): arg is string => typeof arg === "string"
                )
              : undefined,
            idfVersion
          );
    if (jobs.notice) {
      Logger.warn(jobs.notice);
    }
    if (jobs.env?.IDF_PY_BUILD_JOBS) {
      modifiedEnv.IDF_PY_BUILD_JOBS = jobs.env.IDF_PY_BUILD_JOBS;
    }

    const args = buildIdfPyInvocationArgs({
      idfPyPath: idfPy,
      projectDir: this.currentWorkspace.fsPath,
      buildDir: buildDirPath,
      subcommand: buildType ?? "build",
      defines: readCMakeDefines(this.currentWorkspace),
      enableCCache: readParameter(
        "idf.enableCCache",
        this.currentWorkspace
      ) as boolean,
    });

    addProcessTask(
      "Build",
      this.currentWorkspace,
      pythonBinPath,
      args,
      this.currentWorkspace.fsPath,
      modifiedEnv,
      {
        presentation: { clear: true },
        epilogue: async () => await buildFinishFlashCmd(this.currentWorkspace),
      }
    );
  }
}
