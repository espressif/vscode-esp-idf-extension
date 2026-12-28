/*
 * Project: ESP-IDF VSCode Extension
 * File Created: Friday, 12th June 2026 4:11:10 pm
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

import { ExtensionContext, l10n, Uri } from "vscode";
import { registerIDFCommand } from "../common/registerCommand";
import { openFolderCheck, PreCheck } from "../common/PreCheck";
import { readParameter } from "../configuration/idf";
import { getIdfBuildPath } from "../configuration/workspace";
import { canAccessFile, dirExistPromise } from "../utils";
import { Logger } from "../common/logger";
import { ConfserverProcess } from "../espIdf/menuconfig/confserver/confServerProcess";
import { isAbsolute, join, relative, resolve } from "path";
import { constants } from "fs/promises";
import { FlashSession } from "../flash/shared/flashSession";
import { BuildSession } from "../build/buildSession";
import { EraseFlashSession } from "../eraseFlash/eraseFlashSession";
import { isSettingIDFTarget } from "../espIdf/setTarget/main";
import { pathExists } from "fs-extra";
import { ESP } from "../config";
import {
  cmakeCacheNotFound,
  idfTaskInProgress,
  IdfTaskName,
  noBuildDirToClean,
} from "../common/error/knownError";
import { IDFMonitor } from "../espIdf/monitor/terminal";
import { interruptMonitorWithDelay } from "../espIdf/monitor/interruptMonitorWithDelay";
import { removePath } from "./removePath";
import { CleanSession } from "./cleanSession";

const MONITOR_CLOSE_TIMEOUT_MS = 3000;
const CONFSERVER_CLOSE_TIMEOUT_MS = 3000;

function normalizeFsPath(fsPath: string): string {
  const resolved = resolve(fsPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSameOrChildPath(parentPath: string, candidatePath: string): boolean {
  const rel = relative(
    normalizeFsPath(parentPath),
    normalizeFsPath(candidatePath)
  );
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function shouldCloseMonitorForClean(
  workspaceUri: Uri,
  buildDir: string
): boolean {
  if (!IDFMonitor.terminal) {
    return false;
  }
  const monitorConfig = IDFMonitor.config;
  if (!monitorConfig) {
    return true;
  }
  if (
    monitorConfig.workspaceFolder &&
    normalizeFsPath(monitorConfig.workspaceFolder.uri.fsPath) ===
      normalizeFsPath(workspaceUri.fsPath)
  ) {
    return true;
  }
  if (
    monitorConfig.elfFilePath &&
    isSameOrChildPath(buildDir, monitorConfig.elfFilePath)
  ) {
    return true;
  }
  return false;
}

export function registerFullCleanCmd(context: ExtensionContext) {
  registerIDFCommand(context, "espIdf.fullClean", async () => {
    await PreCheck.perform([openFolderCheck], async () => {
      const selectWorkspaceFolder =
        ESP.GlobalConfiguration.store.getSelectedWorkspaceFolder();
      const buildDir = getIdfBuildPath(selectWorkspaceFolder);
      const buildDirExists = await dirExistPromise(buildDir);
      if (!buildDirExists) {
        throw noBuildDirToClean(buildDir);
      }
      const cmakeCacheFile = join(buildDir, "CMakeCache.txt");
      const doesCmakeCacheExists = canAccessFile(
        cmakeCacheFile,
        constants.R_OK
      );
      if (!doesCmakeCacheExists) {
        throw cmakeCacheNotFound(buildDir);
      }
      if (BuildSession.isActive) {
        throw idfTaskInProgress(IdfTaskName.Build);
      }
      if (FlashSession.isActive) {
        throw idfTaskInProgress(IdfTaskName.Flash);
      }
      if (EraseFlashSession.isActive) {
        throw idfTaskInProgress(IdfTaskName.EraseFlash);
      }
      if (isSettingIDFTarget) {
        throw idfTaskInProgress(IdfTaskName.SetTarget);
      }
      if (ConfserverProcess.isResettingDefaults) {
        throw idfTaskInProgress(IdfTaskName.ResetDefaults);
      }
      const session = CleanSession.acquire();
      try {
        if (shouldCloseMonitorForClean(selectWorkspaceFolder.uri, buildDir)) {
          Logger.info(
            l10n.t(
              "Trying to delete the build folder. Closing the ESP-IDF Monitor..."
            )
          );
          await interruptMonitorWithDelay(selectWorkspaceFolder.uri);
          const monitorClosed = await IDFMonitor.disposeAndWait(
            MONITOR_CLOSE_TIMEOUT_MS
          );
          if (!monitorClosed) {
            Logger.warn(
              "Full clean: the ESP-IDF Monitor terminal did not close in time."
            );
          }
        }
        if (
          ConfserverProcess.isRunning() &&
          ConfserverProcess.canServeWorkspace(selectWorkspaceFolder.uri)
        ) {
          const closingSDKConfigMsg = l10n.t(
            `Trying to delete the build folder. Closing existing SDK Configuration editor process...`
          );
          Logger.info(closingSDKConfigMsg);
          await ConfserverProcess.disposeAndWait(CONFSERVER_CLOSE_TIMEOUT_MS);
        }
        await removePath(buildDir);
        const extraPathsToClean = readParameter(
          "idf.extraCleanPaths",
          selectWorkspaceFolder
        ) as string[];
        if (extraPathsToClean && extraPathsToClean.length > 0) {
          for (const extraPath of extraPathsToClean) {
            const fullPath = join(selectWorkspaceFolder.uri.fsPath, extraPath);
            const doesExtraPathExist = await pathExists(fullPath);
            if (doesExtraPathExist) {
              await removePath(fullPath);
            }
          }
        }
        Logger.infoNotify(l10n.t("Build directory has been deleted."));
      } finally {
        session.end();
      }
    });
  });
}
