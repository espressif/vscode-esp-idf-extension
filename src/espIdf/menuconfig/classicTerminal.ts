/*
 * Project: ESP-IDF VSCode Extension
 * File Created: Wednesday, 3rd June 2026 3:36:23 pm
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

import { TerminalLocation } from "vscode";
import { openFolderCheck, PreCheck } from "../../common/PreCheck";
import { ESP } from "../../config";
import { readParameter } from "../../configuration/idf";
import { getIdfBuildPath } from "../../configuration/workspace";
import { readCMakeDefines } from "../../build/readCmakeDefines";
import { shellDefineToken } from "../common/idfPyArgs";
import { createEspIdfTerminal } from "../../terminal";

export async function createClassicMenuconfig(extensionPath: string) {
  await PreCheck.perform([openFolderCheck], async () => {
    const workspaceFolder = ESP.GlobalConfiguration.store.getSelectedWorkspaceFolder();
    // Get build directory and sdkconfig file from settings
    const buildDirPath = getIdfBuildPath(workspaceFolder);
    const defines = readCMakeDefines(workspaceFolder);
    const enableCCache = readParameter(
      "idf.enableCCache",
      workspaceFolder
    ) as boolean;

    let menuconfigCommand = "idf.py";
    if (enableCCache) {
      menuconfigCommand += " --ccache";
    }
    if (buildDirPath) {
      menuconfigCommand += ` -B "${buildDirPath}"`;
    }
    for (const define of defines) {
      menuconfigCommand += ` ${shellDefineToken(define)}`;
    }
    menuconfigCommand += ` -C '${workspaceFolder.uri.fsPath}' menuconfig`;

    const currentSelectedConfig = ESP.ProjectConfiguration.store.get<string>(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    );

    const terminalName = `ESP-IDF Menuconfig${
      currentSelectedConfig ? ` - (${currentSelectedConfig})` : ""
    }`;

    await createEspIdfTerminal(
      extensionPath,
      terminalName,
      menuconfigCommand,
      TerminalLocation.Editor
    );
  });
}
