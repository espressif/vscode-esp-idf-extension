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
  ConfigurationTarget,
  ExtensionContext,
  QuickPickItem,
  Uri,
  WorkspaceFolder,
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
import { PreCheck, openFolderCheck } from "../../common/PreCheck";
import { registerIDFCommand } from "../../common/registerCommand";
import { withProgressWrapper } from "../../common/withProgressWrapper";
import { addDependency } from "../../component-manager/utils";
import {
  getCurrentIdfConfiguration,
  getVirtualEnvPythonPath,
} from "../../configuration/env";
import { readParameter, writeParameter } from "../../configuration/idf";
import { getIdfConfigurationSource } from "../../configuration/idfConfigurationSource";
import { getIdfTargetFromSdkconfig } from "../../configuration/workspace";
import { updateCurrentProfileIdfTarget } from "../../project-conf";
import { statusBarItems, updateBoardStatusBarItem } from "../../statusBar";
import { tryGetPythonPackageVersion } from "../../python/packageVersion";
import { spawn } from "../../utils";
import { buildBmgrInvocationArgs, customBoardPathArgs } from "./bmgrArgs";
import {
  ESP_BOARD_MANAGER_DEPENDENCY,
  projectProvidesBoardManager,
} from "./manifest";
import { readBoardManagerDefaultsValue } from "./defaults";
import { cmakeDefinesReplacingTarget } from "./cmakeTarget";
import {
  boardPickDescription,
  BoardListEntry,
  parseBoardList,
} from "./parseBoardList";

const ESP_BMGR_ASSIST_PACKAGE = "esp-bmgr-assist";
const CUSTOM_BOARD_PATHS_SETTING = "idf.boardManagerCustomBoardPaths";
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
    "espIdf.boardManager.selectCustomPaths",
    () => PreCheck.perform([openFolderCheck], () => selectCustomBoardPaths()),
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
      const context = captureBoardManagerContext();
      if (!(await ensureBoardManagerReady())) {
        return;
      }
      await runBmgr(
        context.project,
        boardManagerArgs(context.customPaths, ["-l"]),
        cancelToken
      );
      OutputChannel.show();
      Logger.infoNotify(
        l10n.t("Listed ESP Board Manager boards in the output channel.")
      );
    }
  );
}

async function selectBoard() {
  let listing: string | undefined;
  let context: BoardManagerContext | undefined;
  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Select ESP Board Manager board"),
    async (_progress, cancelToken) => {
      context = captureBoardManagerContext();
      if (!(await ensureBoardManagerReady())) {
        return;
      }
      listing = await runBmgr(
        context.project,
        boardManagerArgs(context.customPaths, ["-l"]),
        cancelToken
      );
      OutputChannel.show();
    }
  );
  if (listing === undefined || !context) {
    return;
  }

  const selector = await pickBoard(parseBoardList(listing));
  if (!selector) {
    return;
  }
  if (boardManagerContextChanged(context)) {
    Logger.warnNotify(
      l10n.t(
        "ESP Board Manager selection was canceled because the project or board paths changed."
      )
    );
    return;
  }

  const captured = context;
  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Select ESP Board Manager board"),
    async (_progress, cancelToken) => {
      if (boardManagerContextChanged(captured)) {
        Logger.warnNotify(
          l10n.t(
            "ESP Board Manager selection was canceled because the project or board paths changed."
          )
        );
        return;
      }
      await runBmgr(
        captured.project,
        boardManagerArgs(captured.customPaths, ["-b", selector]),
        cancelToken
      );
      await syncSelectedBoardTarget(captured);
      if (selectedFolderMatches(captured)) {
        await getIdfTargetFromSdkconfig(
          captured.project,
          statusBarItems["target"]
        );
        updateBoardStatusBarItem(captured.project);
      }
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
  const context = captureBoardManagerContext();
  const cleanLabel = l10n.t("Clean");
  const confirmed = await window.showWarningMessage(
    l10n.t(
      "Clean generated ESP Board Manager code in {folder}? This deletes generated sources under components/gen_bmgr_codes and removes board_manager.defaults.",
      { folder: context.folder.name }
    ),
    { modal: true },
    cleanLabel
  );
  if (confirmed !== cleanLabel) {
    return;
  }
  if (boardManagerContextChanged(context)) {
    Logger.warnNotify(
      l10n.t(
        "ESP Board Manager clean was canceled because the project or board paths changed."
      )
    );
    return;
  }

  await withProgressWrapper(
    [openFolderCheck],
    l10n.t("ESP-IDF: Clean ESP Board Manager generated code"),
    async (_progress, cancelToken) => {
      if (!(await ensureBoardManagerReady())) {
        return;
      }
      await runBmgr(context.project, ["-x"], cancelToken);
      if (selectedFolderMatches(context)) {
        updateBoardStatusBarItem(context.project);
      }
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
      const componentProvided = projectProvidesBoardManager(project.fsPath);
      if (assistInstalled && componentProvided) {
        Logger.infoNotify(
          l10n.t("ESP Board Manager is already configured for this project.")
        );
        return;
      }

      if (!assistInstalled) {
        await installAssistPackage(project, cancelToken);
      }
      if (!componentProvided) {
        await addDependency(
          project,
          ESP_BOARD_MANAGER_DEPENDENCY,
          "main",
          cancelToken
        );
      }

      Logger.infoNotify(
        configureResultMessage(assistInstalled, componentProvided)
      );
    }
  );
}

function configureResultMessage(
  assistWasInstalled: boolean,
  componentWasProvided: boolean
): string {
  if (!assistWasInstalled && !componentWasProvided) {
    return l10n.t(
      "Installed esp-bmgr-assist and added espressif/esp_board_manager."
    );
  }
  if (!assistWasInstalled) {
    return l10n.t("Installed esp-bmgr-assist.");
  }
  return l10n.t("Added espressif/esp_board_manager to the project.");
}

async function ensureBoardManagerReady(): Promise<boolean> {
  if (await assistPackageInstalled()) {
    return true;
  }

  await showNotificationWithMultipleActions(
    l10n.t(
      "esp-bmgr-assist is not installed in the ESP-IDF Python environment."
    ),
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

interface BoardManagerContext {
  folder: WorkspaceFolder;
  project: Uri;
  customPaths: string[];
  selectedPreset: string | undefined;
}

function selectedProject(): Uri {
  return selectedWorkspaceFolder().uri;
}

function selectedWorkspaceFolder(): WorkspaceFolder {
  return ESP.GlobalConfiguration.store.getSelectedWorkspaceFolder();
}

function captureBoardManagerContext(): BoardManagerContext {
  const folder = selectedWorkspaceFolder();
  return {
    folder,
    project: folder.uri,
    customPaths: customBoardPaths(folder.uri),
    selectedPreset: ESP.ProjectConfiguration.store?.get<string>(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    ),
  };
}

function selectedFolderMatches(context: BoardManagerContext): boolean {
  try {
    return selectedWorkspaceFolder().uri.fsPath === context.folder.uri.fsPath;
  } catch {
    return false;
  }
}

function boardManagerContextChanged(context: BoardManagerContext): boolean {
  let folder: WorkspaceFolder;
  try {
    folder = selectedWorkspaceFolder();
  } catch {
    return true;
  }
  if (folder.uri.fsPath !== context.folder.uri.fsPath) {
    return true;
  }
  const paths = customBoardPaths(folder.uri);
  if (
    paths.length !== context.customPaths.length ||
    paths.some((path, index) => path !== context.customPaths[index])
  ) {
    return true;
  }
  const preset = ESP.ProjectConfiguration.store?.get<string>(
    ESP.ProjectConfiguration.SELECTED_CONFIG
  );
  return preset !== context.selectedPreset;
}

function boardManagerArgs(customPaths: string[], bmgrArgs: string[]): string[] {
  return [...customBoardPathArgs(customPaths), ...bmgrArgs];
}

function customBoardPaths(project: Uri): string[] {
  const value = readParameter(CUSTOM_BOARD_PATHS_SETTING, project);
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

interface CustomPathAction extends QuickPickItem {
  action: "choose" | "clear";
}

async function selectCustomBoardPaths() {
  const folder = selectedWorkspaceFolder();
  const current = customBoardPaths(folder.uri);
  if (current.length > 0) {
    const choice = await window.showQuickPick<CustomPathAction>(
      [
        { label: l10n.t("Choose Folders"), action: "choose" },
        { label: l10n.t("Clear"), action: "clear" },
      ],
      {
        placeHolder: l10n.t("Select custom ESP Board Manager board paths"),
        ignoreFocusOut: true,
      }
    );
    if (!choice) {
      return;
    }
    if (choice.action === "clear") {
      await writeCustomBoardPaths(folder, []);
      Logger.infoNotify(
        l10n.t("Cleared custom ESP Board Manager board paths.")
      );
      return;
    }
  }

  const picked = await window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: true,
    defaultUri: folder.uri,
    openLabel: l10n.t("Select Board Paths"),
  });
  if (!picked || picked.length === 0) {
    return;
  }
  const paths = picked.map((item) => item.fsPath);
  await writeCustomBoardPaths(folder, paths);
  Logger.infoNotify(
    l10n.t("Custom ESP Board Manager board paths set to {paths}.", {
      paths: paths.join("; "),
    })
  );
}

function folderCustomExtraVars(
  folder: WorkspaceFolder
): {
  [key: string]: string;
} {
  const inspected = getIdfConfigurationSource().inspectScoped?.(
    folder,
    "idf.customExtraVars"
  );
  const value = inspected?.workspaceFolderValue;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as { [key: string]: string }) };
  }
  return {};
}

async function writeCustomBoardPaths(folder: WorkspaceFolder, paths: string[]) {
  await writeParameter(
    CUSTOM_BOARD_PATHS_SETTING,
    paths,
    ConfigurationTarget.WorkspaceFolder,
    folder
  );
}

async function syncSelectedBoardTarget(context: BoardManagerContext) {
  const chip = readBoardManagerDefaultsValue(
    context.project.fsPath,
    "CONFIG_IDF_TARGET"
  );
  if (!chip) {
    return;
  }
  const customExtraVars = folderCustomExtraVars(context.folder);
  if (customExtraVars["IDF_TARGET"] !== chip) {
    customExtraVars["IDF_TARGET"] = chip;
    await writeParameter(
      "idf.customExtraVars",
      customExtraVars,
      ConfigurationTarget.WorkspaceFolder,
      context.folder
    );
  }
  if (!context.selectedPreset) {
    await syncCmakeDefineTarget(context, chip);
    return;
  }
  const committed = await updateCurrentProfileIdfTarget(
    chip,
    context.project,
    context.selectedPreset
  );
  if (!committed) {
    throw new Error(
      l10n.t(
        "Generated board code, but the selected preset IDF_TARGET was not updated."
      )
    );
  }
}

function nearestCmakeDefines(
  folder: WorkspaceFolder
):
  | {
      defines: { [key: string]: unknown };
      target: ConfigurationTarget;
    }
  | undefined {
  const inspected = getIdfConfigurationSource().inspectScoped?.(
    folder,
    "idf.cmakeDefines"
  );
  if (!inspected) {
    return undefined;
  }
  const candidates: Array<{
    value: unknown;
    target: ConfigurationTarget;
  }> = [
    {
      value: inspected.workspaceFolderValue,
      target: ConfigurationTarget.WorkspaceFolder,
    },
    {
      value: inspected.workspaceValue,
      target: ConfigurationTarget.Workspace,
    },
    {
      value: inspected.globalValue,
      target: ConfigurationTarget.Global,
    },
  ];
  for (const candidate of candidates) {
    if (candidate.value === undefined) {
      continue;
    }
    if (
      candidate.value &&
      typeof candidate.value === "object" &&
      !Array.isArray(candidate.value)
    ) {
      return {
        defines: candidate.value as { [key: string]: unknown },
        target: candidate.target,
      };
    }
    return undefined;
  }
  return undefined;
}

async function syncCmakeDefineTarget(
  context: BoardManagerContext,
  chip: string
) {
  const nearest = nearestCmakeDefines(context.folder);
  if (!nearest) {
    return;
  }
  const next = cmakeDefinesReplacingTarget(nearest.defines, chip);
  if (!next) {
    return;
  }
  await writeParameter(
    "idf.cmakeDefines",
    next,
    nearest.target,
    nearest.target === ConfigurationTarget.WorkspaceFolder
      ? context.folder
      : undefined
  );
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
      description: boardPickDescription(board),
      selector: board.selector,
    })),
    {
      placeHolder: l10n.t("Select an ESP Board Manager board"),
      ignoreFocusOut: true,
    }
  );
  return picked?.selector;
}
