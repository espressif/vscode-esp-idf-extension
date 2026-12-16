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

import { join } from "path";
import {
  CancellationToken,
  ExtensionContext,
  QuickPickItem,
  Uri,
  commands,
  l10n,
  window,
} from "vscode";
import { ESP } from "../../config";
import {
  ErrorSeverity,
  showNotificationWithMultipleActions,
} from "../../common/customNotifications";
import { missingDependency } from "../../common/error/knownError";
import { Logger } from "../../common/logger";
import { OutputChannel } from "../../common/outputChannel";
import { openFolderCheck } from "../../common/PreCheck";
import { registerIDFCommand } from "../../common/registerCommand";
import { withProgressWrapper } from "../../common/withProgressWrapper";
import { addDependency } from "../../component-manager/utils";
import {
  getCurrentIdfConfiguration,
  getVirtualEnvPythonPath,
} from "../../configuration/env";
import { tryGetPythonPackageVersion } from "../../python/packageVersion";
import { spawn } from "../../utils";
import { buildBmgrInvocationArgs } from "./bmgrArgs";
import {
  ESP_BOARD_MANAGER_DEPENDENCY,
  projectDeclaresBoardManager,
} from "./manifest";
import { BoardListEntry, parseBoardList } from "./parseBoardList";

const ESP_BMGR_ASSIST_PACKAGE = "esp-bmgr-assist";
const OUTPUT_CHANNEL = "ESP Board Manager";
const COMMAND_OPTIONS = { outputChannel: OUTPUT_CHANNEL };

export function registerBoardManagerCommands(context: ExtensionContext) {
  registerIDFCommand(
    context,
    "espIdf.boardManager.list",
    () => listBoards(),
    COMMAND_OPTIONS
  );
  registerIDFCommand(
    context,
    "espIdf.boardManager.select",
    () => selectBoard(),
    COMMAND_OPTIONS
  );
  registerIDFCommand(
    context,
    "espIdf.boardManager.clean",
    () => cleanGeneratedCode(),
    COMMAND_OPTIONS
  );
  registerIDFCommand(
    context,
    "espIdf.boardManager.configure",
    () => configureProject(),
    COMMAND_OPTIONS
  );
}

async function listBoards() {
  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: List ESP Board Manager boards"),
    async (_progress, cancelToken) => {
      const project = selectedProject();
      if (!(await ensureBoardManagerReady(project.fsPath))) {
        return;
      }
      await runBmgr(project, ["-l"], cancelToken);
      OutputChannel.show();
      Logger.infoNotify(
        l10n.t("Listed ESP Board Manager boards in the output channel.")
      );
    }
  );
}

async function selectBoard() {
  let listing: string | undefined;
  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Select ESP Board Manager board"),
    async (_progress, cancelToken) => {
      const project = selectedProject();
      if (!(await ensureBoardManagerReady(project.fsPath))) {
        return;
      }
      listing = await runBmgr(project, ["-l"], cancelToken);
      OutputChannel.show();
    }
  );
  if (listing === undefined) {
    return;
  }

  const selector = await pickBoard(parseBoardList(listing));
  if (!selector) {
    return;
  }

  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Select ESP Board Manager board"),
    async (_progress, cancelToken) => {
      const project = selectedProject();
      await runBmgr(project, ["-b", selector], cancelToken);
      Logger.infoNotify(
        l10n.t(
          "Generated code for board {board} in components/gen_bmgr_codes. Switching boards clears sdkconfig.",
          { board: selector }
        )
      );
    }
  );
}

async function cleanGeneratedCode() {
  const cleanLabel = l10n.t("Clean");
  const confirmed = await window.showWarningMessage(
    l10n.t(
      "Clean generated ESP Board Manager code? This deletes generated sources under components/gen_bmgr_codes and removes board_manager.defaults."
    ),
    { modal: true },
    cleanLabel
  );
  if (confirmed !== cleanLabel) {
    return;
  }

  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Clean ESP Board Manager generated code"),
    async (_progress, cancelToken) => {
      const project = selectedProject();
      if (!(await ensureBoardManagerReady(project.fsPath))) {
        return;
      }
      await runBmgr(project, ["-x"], cancelToken);
      Logger.infoNotify(l10n.t("Cleaned ESP Board Manager generated code."));
    }
  );
}

async function configureProject() {
  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Configure current ESP-IDF project for ESP Board Manager"),
    async (_progress, cancelToken) => {
      const project = selectedProject();
      const assistInstalled = await assistPackageInstalled();
      const dependencyDeclared = projectDeclaresBoardManager(project.fsPath);
      if (assistInstalled && dependencyDeclared) {
        Logger.infoNotify(
          l10n.t("ESP Board Manager is already configured for this project.")
        );
        return;
      }

      if (!assistInstalled) {
        await installAssistPackage(project, cancelToken);
      }
      if (!dependencyDeclared) {
        await addDependency(
          project,
          ESP_BOARD_MANAGER_DEPENDENCY,
          "main",
          cancelToken
        );
      }

      Logger.infoNotify(
        configureResultMessage(assistInstalled, dependencyDeclared)
      );
    }
  );
}

function configureResultMessage(
  assistWasInstalled: boolean,
  dependencyWasDeclared: boolean
): string {
  if (!assistWasInstalled && !dependencyWasDeclared) {
    return l10n.t(
      "Installed esp-bmgr-assist and added espressif/esp_board_manager."
    );
  }
  if (!assistWasInstalled) {
    return l10n.t("Installed esp-bmgr-assist.");
  }
  return l10n.t("Added espressif/esp_board_manager to the project.");
}

async function ensureBoardManagerReady(projectDir: string): Promise<boolean> {
  const assistInstalled = await assistPackageInstalled();
  const dependencyDeclared = projectDeclaresBoardManager(projectDir);
  if (assistInstalled && dependencyDeclared) {
    return true;
  }

  await showNotificationWithMultipleActions(
    missingBoardManagerMessage(assistInstalled, dependencyDeclared),
    [
      {
        label: l10n.t("Configure Project"),
        execute: () => commands.executeCommand("espIdf.boardManager.configure"),
      },
    ],
    ErrorSeverity.Warning
  );
  return false;
}

function missingBoardManagerMessage(
  assistInstalled: boolean,
  dependencyDeclared: boolean
): string {
  if (!assistInstalled && !dependencyDeclared) {
    return l10n.t(
      "esp-bmgr-assist is not installed in the ESP-IDF Python environment, and espressif/esp_board_manager is not declared in main/idf_component.yml."
    );
  }
  if (!assistInstalled) {
    return l10n.t(
      "esp-bmgr-assist is not installed in the ESP-IDF Python environment."
    );
  }
  return l10n.t(
    "espressif/esp_board_manager is not declared in main/idf_component.yml."
  );
}

async function assistPackageInstalled(): Promise<boolean> {
  const version = await tryGetPythonPackageVersion(ESP_BMGR_ASSIST_PACKAGE);
  return version !== undefined;
}

async function installAssistPackage(
  project: Uri,
  cancelToken: CancellationToken
) {
  const pythonBinPath = requirePython();
  await spawn(
    pythonBinPath,
    ["-m", "pip", "install", ESP_BMGR_ASSIST_PACKAGE],
    {
      cwd: project.fsPath,
      env: getCurrentIdfConfiguration(),
      cancelToken,
    }
  );
}

async function runBmgr(
  project: Uri,
  bmgrArgs: string[],
  cancelToken: CancellationToken
): Promise<string> {
  const pythonBinPath = requirePython();
  const env = getCurrentIdfConfiguration();
  const idfPath = env["IDF_PATH"];
  if (!idfPath) {
    throw missingDependency("ESP-IDF");
  }
  const args = buildBmgrInvocationArgs(
    join(idfPath, "tools", "idf.py"),
    project.fsPath,
    bmgrArgs
  );
  OutputChannel.appendLineAndShow(
    `Running idf.py bmgr ${bmgrArgs.join(" ")}`,
    OUTPUT_CHANNEL
  );
  const result = await spawn(pythonBinPath, args, {
    cwd: project.fsPath,
    env,
    cancelToken,
  });
  return result.toString();
}

function selectedProject(): Uri {
  return ESP.GlobalConfiguration.store.getSelectedWorkspaceFolder().uri;
}

function requirePython(): string {
  const pythonBinPath = getVirtualEnvPythonPath();
  if (!pythonBinPath) {
    throw missingDependency("Python");
  }
  return pythonBinPath;
}

interface BoardPickItem extends QuickPickItem {
  selector: string;
}

async function pickBoard(
  boards: BoardListEntry[]
): Promise<string | undefined> {
  if (boards.length === 0) {
    const manual = await window.showInputBox({
      prompt: l10n.t("Enter an ESP Board Manager board name or index"),
      ignoreFocusOut: true,
    });
    const trimmed = manual?.trim();
    return trimmed ? trimmed : undefined;
  }

  const picked = await window.showQuickPick<BoardPickItem>(
    boards.map((board) => ({
      label: `[${board.index}] ${board.name}`,
      description: board.source,
      selector: board.selector,
    })),
    {
      placeHolder: l10n.t("Select an ESP Board Manager board"),
      ignoreFocusOut: true,
    }
  );
  return picked?.selector;
}
