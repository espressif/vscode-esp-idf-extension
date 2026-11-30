/*
 * Project: ESP-IDF VSCode Extension
 * File Created: Monday, 30th November 2026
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

import { Uri } from "vscode";
import { Logger } from "../../common/logger";
import { ConfserverProcess } from "../menuconfig/confserver/confServerProcess";
import { flashSizeChoiceForBytes, flashSizeSetRequest } from "./flashMetadata";

const UPDATE_FAILED =
  "Could not update CONFIG_ESPTOOLPY_FLASHSIZE because the SDK Configuration editor did not start.";
const OTHER_WORKSPACE =
  "Could not update CONFIG_ESPTOOLPY_FLASHSIZE because the SDK Configuration editor is running for another workspace.";

/**
 * Writes a standard `ESPTOOLPY_FLASHSIZE_*` choice into sdkconfig.
 * Returns false when `bytes` is not one of those choices, confserver serves
 * another workspace, or confserver does not start.
 */
export async function setSdkconfigFlashSize(
  workspace: Uri,
  extensionPath: string,
  bytes: number
): Promise<boolean> {
  const choice = flashSizeChoiceForBytes(bytes);
  if (!choice || choice.bytes !== bytes) {
    return false;
  }
  if (!ConfserverProcess.canServeWorkspace(workspace)) {
    Logger.errorNotify(
      OTHER_WORKSPACE,
      new Error("Confserver process belongs to a different workspace."),
      "partition-table setSdkconfigFlashSize",
      undefined,
      false
    );
    return false;
  }
  try {
    await ConfserverProcess.initWithProgress(workspace, extensionPath);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    Logger.errorNotify(
      UPDATE_FAILED,
      err,
      "partition-table setSdkconfigFlashSize",
      undefined,
      false
    );
    return false;
  }
  if (!ConfserverProcess.exists()) {
    Logger.errorNotify(
      UPDATE_FAILED,
      new Error("SDK Configuration editor is not running."),
      "partition-table setSdkconfigFlashSize",
      undefined,
      false
    );
    return false;
  }
  ConfserverProcess.sendUpdatedValue(flashSizeSetRequest(choice.megabytes));
  ConfserverProcess.saveGuiConfigValues();
  return true;
}
