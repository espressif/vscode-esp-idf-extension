/*
 * Project: ESP-IDF VSCode Extension
 * File Created: Wednesday, 6th January 2021 1:25:19 pm
 * Copyright 2021 Espressif Systems (Shanghai) CO LTD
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

import { randomBytes } from "crypto";
import { join } from "path";
import {
  Disposable,
  l10n,
  Uri,
  ViewColumn,
  WebviewPanel,
  window,
} from "vscode";
import { ESP } from "../config";
import { NotificationMode, readParameter } from "../configuration/idf";
import { Logger } from "../common/logger";
import { addDependency, createProject } from "./utils";
import {
  componentManagerOrigin,
  isSafeComponentName,
  isSafeDependencySpec,
  isSafeExampleSpec,
} from "./validate";
import * as vscode from "vscode";

interface IMessage {
  message: string;
  example?: string;
  dependency?: string;
  component?: string;
}

export class ComponentManagerUIPanel {
  private static instance: ComponentManagerUIPanel | null;

  private readonly panel: WebviewPanel;
  private readonly workspaceRoot: Uri;
  private disposable: Disposable[] = [];
  private readonly extensionPath: string;

  public static show(extensionPath: string, workspaceRoot: Uri) {
    const column = window.activeTextEditor
      ? window.activeTextEditor.viewColumn
      : undefined;
    const existingPanel = ComponentManagerUIPanel.instance;
    if (existingPanel?.workspaceRoot.fsPath === workspaceRoot.fsPath) {
      existingPanel.panel.reveal(column);
      return;
    }
    existingPanel?.dispose();
    const url = readParameter(
      "esp.component-manager.url",
      workspaceRoot
    ) as string;
    if (!url) {
      throw new Error("esp.component-manager.url is not set");
    }
    componentManagerOrigin(url);
    const panel = window.createWebviewPanel(
      ESP.Webview.ComponentManagerUI.ViewType,
      ESP.Webview.ComponentManagerUI.Title,
      column || ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        enableCommandUris: false,
      }
    );
    ComponentManagerUIPanel.instance = new ComponentManagerUIPanel(
      panel,
      workspaceRoot,
      extensionPath,
      url
    );
  }

  public dispose() {
    ComponentManagerUIPanel.instance = null;
    this.panel.dispose();
    while (this.disposable.length) {
      const d = this.disposable.pop();
      d ? d.dispose() : null;
    }
  }

  private constructor(
    panel: WebviewPanel,
    workspaceRoot: Uri,
    extensionPath: string,
    url: string
  ) {
    this.panel = panel;
    this.workspaceRoot = workspaceRoot;
    this.extensionPath = extensionPath;
    this.panel.onDidDispose(() => this.dispose(), null, this.disposable);
    this.panel.webview.onDidReceiveMessage(
      async (message) => this.onMessage(message, workspaceRoot),
      null,
      this.disposable
    );
    this.panel.iconPath = Uri.file(
      join(extensionPath, "media", "espressif_icon.png")
    );
    this.panel.webview.html = this.initWebView(url);
  }

  private async onMessage(message: IMessage, workspaceUri: Uri) {
    const notificationMode = readParameter(
      "idf.notificationMode",
      workspaceUri
    ) as string;
    const ProgressLocation =
      notificationMode === NotificationMode.All ||
      notificationMode === NotificationMode.Notifications
        ? vscode.ProgressLocation.Notification
        : vscode.ProgressLocation.Window;
    switch (message.message) {
      case "install":
        const dependency = message.dependency;
        if (!dependency) return;
        const component = message.component || "main";
        if (
          !isSafeComponentName(component) ||
          !isSafeDependencySpec(message.dependency)
        ) {
          Logger.error(
            "Rejected component manager install arguments",
            new Error("invalid dependency or component"),
            "ComponentManagerUIPanel onMessage"
          );
          void window.showErrorMessage(
            l10n.t("ESP-IDF: The component install request was rejected.")
          );
          return;
        }
        const installLabel = l10n.t("Install");
        const choice = await window.showWarningMessage(
          l10n.t("Add dependency {dependency} to component {component}?", {
            dependency: message.dependency,
            component,
          }),
          { modal: true },
          installLabel
        );
        if (choice !== installLabel) {
          return;
        }
        await vscode.window.withProgress(
          {
            cancellable: false,
            location: ProgressLocation,
            title: `ESP-IDF: Adding ${dependency} to component ${component}...`,
          },
          async (
            progress: vscode.Progress<{ message: string; increment: number }>,
            cancelToken: vscode.CancellationToken
          ) => {
            await addDependency(
              this.workspaceRoot,
              dependency,
              component,
              cancelToken
            );
          }
        );
        break;

      case "create-project-from-example":
        const example = message.example;
        if (!example) return;
        if (!isSafeExampleSpec(example)) {
          Logger.error(
            "Rejected component manager example",
            new Error("invalid example"),
            "ComponentManagerUIPanel onMessage"
          );
          return;
        }

        const selectedFolder = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
        });

        if (!selectedFolder) {
          return;
        }
        await vscode.window.withProgress(
          {
            location: ProgressLocation,
            title: "ESP-IDF: Creating project...",
            cancellable: false,
          },
          async () => {
            const projectPath = await createProject(
              selectedFolder[0],
              example,
              this.extensionPath,
              this.workspaceRoot
            );
            await vscode.commands.executeCommand(
              "vscode.openFolder",
              projectPath,
              { forceNewWindow: true }
            );
          }
        );
        break;

      default:
        break;
    }
  }

  private initWebView(url: string): string {
    const allowedOrigin = componentManagerOrigin(url);
    const nonce = randomBytes(16).toString("base64url");
    const iframeSrc = htmlEscape(url);
    return `<!DOCTYPE html>
<html lang="en">

<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${allowedOrigin}; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ESP Component Registry</title>
  <style>
    body {
      margin: 0px;
      padding: 0px;
      overflow: hidden;
    }

    iframe {
      overflow: hidden;
      overflow-x: hidden;
      overflow-y: hidden;
      height: 100%;
      width: 100%;
      position: absolute;
      top: 0px;
      left: 0px;
      right: 0px;
      bottom: 0px
    }
  </style>
</head>

<body>
  <iframe id="registry" src="${iframeSrc}" frameborder="0" width="100%" height="100%"></iframe>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const iframe = document.getElementById("registry");
    const allowedOrigin = ${JSON.stringify(allowedOrigin)};
    window.addEventListener("message", (ev) => {
      if (!iframe || ev.origin !== allowedOrigin || ev.source !== iframe.contentWindow) {
        return;
      }
      vscode.postMessage(ev.data);
    });
  </script>
</body>

</html>`;
  }
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
