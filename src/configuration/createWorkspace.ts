/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

import { readFile } from "fs/promises";
import { pathExists } from "fs-extra";
import { basename, dirname } from "path";
import {
  CancellationToken,
  commands,
  ExtensionContext,
  l10n,
  ProgressLocation,
  RelativePattern,
  SaveDialogOptions,
  Uri,
  window,
  workspace,
} from "vscode";
import { registerIDFCommand } from "../common/registerCommand";
import { includesIdfProject, saveProjectWorkspace } from "./nestedProjects";

export async function findProjectFolders(root: Uri, token: CancellationToken) {
  const candidates = await workspace.findFiles(
    new RelativePattern(root, "**/CMakeLists.txt"),
    "**/{.git,build,managed_components,node_modules}/**",
    undefined,
    token
  );
  const paths: string[] = [];
  for (const file of candidates) {
    if (token.isCancellationRequested) {
      return;
    }
    if (includesIdfProject(await readFile(file.fsPath, "utf8"))) {
      paths.push(dirname(file.fsPath));
    }
  }
  return token.isCancellationRequested ? undefined : paths.sort();
}

export async function chooseWorkspaceFile(
  defaultUri: Uri,
  projects: string[],
  ui: {
    showSaveDialog(options: SaveDialogOptions): Thenable<Uri | undefined>;
    showWarningMessage(
      message: string,
      options: { modal: boolean },
      open: string,
      saveAs: string
    ): Thenable<string | undefined>;
  } = window
): Promise<{ file: Uri; existing: boolean } | undefined> {
  const open = l10n.t("Open Existing Workspace");
  const saveAs = l10n.t("Save As…");
  let conflict = (await pathExists(defaultUri.fsPath)) ? defaultUri : undefined;
  let suffix = 2;
  while (true) {
    if (conflict) {
      const choice = await ui.showWarningMessage(
        l10n.t("Workspace {0} already exists.", basename(conflict.fsPath)),
        { modal: true },
        open,
        saveAs
      );
      if (choice === open) {
        return { file: conflict, existing: true };
      }
      if (choice !== saveAs) {
        return;
      }
      const stem = conflict.path.replace(/\.code-workspace$/i, "");
      do {
        defaultUri = conflict.with({
          path: `${stem}-${suffix++}.code-workspace`,
        });
      } while (await pathExists(defaultUri.fsPath));
    }
    const file = await ui.showSaveDialog({
      defaultUri,
      filters: { "VS Code Workspace": ["code-workspace"] },
      title: l10n.t("Save ESP-IDF Workspace"),
    });
    if (!file) {
      return;
    }
    try {
      await saveProjectWorkspace(file.fsPath, projects);
      return { file, existing: false };
    } catch (error) {
      // The user can also select another existing file in the native dialog.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      conflict = file;
    }
  }
}

export function registerCreateWorkspaceCommand(context: ExtensionContext) {
  registerIDFCommand(
    context,
    "espIdf.createWorkspaceFromProjects",
    async () => {
      const folders = workspace.workspaceFolders;
      const root =
        folders?.length === 1
          ? folders[0]
          : await window.showWorkspaceFolderPick({
              placeHolder: l10n.t(
                "Select a folder to search for ESP-IDF projects"
              ),
            });
      if (!root) {
        return;
      }

      const projects = await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: l10n.t("Finding ESP-IDF projects"),
          cancellable: true,
        },
        (_, token) => findProjectFolders(root.uri, token)
      );
      if (!projects) {
        return;
      }
      if (!projects.length) {
        return window.showInformationMessage(
          l10n.t("No ESP-IDF projects found in {0}.", root.uri.fsPath)
        );
      }

      const result = await chooseWorkspaceFile(
        Uri.joinPath(root.uri, `${root.name}.code-workspace`),
        projects
      );
      if (!result) {
        return;
      }
      if (result.existing) {
        return commands.executeCommand("vscode.openFolder", result.file);
      }
      const open = l10n.t("Open Workspace");
      const choice = await window.showInformationMessage(
        l10n.t(
          "Workspace saved. Open it and run ESP-IDF: Pick a Workspace Folder to select the active project."
        ),
        open
      );
      if (choice === open) {
        await commands.executeCommand("vscode.openFolder", result.file);
      }
    }
  );
}
