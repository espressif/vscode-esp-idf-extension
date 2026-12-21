// Copyright 2019 Espressif Systems (Shanghai) CO LTD
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { pathExistsSync } from "fs-extra";
import { join } from "path";
import { ESP } from "../config";

export type IdfEnvMap = Record<string, string>;

export function getCurrentIdfConfiguration(): IdfEnvMap {
  return {
    ...ESP.ProjectConfiguration.store.get<IdfEnvMap>(
      ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION,
      {}
    ),
  };
}

export function getCurrentIdfEnvVar(name: string): string | undefined {
  const value = getCurrentIdfConfiguration()[name];
  if (typeof value === "string" && value !== "") {
    return value;
  }
  return undefined;
}

export function updateCurrentIdfEnvVar(name: string, value: string): void {
  const currentEnvVars = getCurrentIdfConfiguration();
  switch (name) {
    case "IDF_PATH":
    case "IDF_TOOLS_PATH":
    case "IDF_PYTHON_ENV_PATH":
      break;
    case "SDKCONFIG":
    case "SDKCONFIG_DEFAULTS":
      if (value === "") {
        delete currentEnvVars[name];
      } else {
        currentEnvVars[name] = value;
      }
      break;
    case "IDF_COMPONENT_MANAGER":
      if (value === "1") {
        currentEnvVars.IDF_COMPONENT_MANAGER = "1";
      } else {
        delete currentEnvVars.IDF_COMPONENT_MANAGER;
      }
      break;
    default:
      if (value !== "") {
        currentEnvVars[name] = value;
      }
  }
  ESP.ProjectConfiguration.store.set(
    ESP.ProjectConfiguration.CURRENT_IDF_CONFIGURATION,
    currentEnvVars
  );
}

export function getVenvPythonBinPath(venvDir: string) {
  if (process.platform === "win32") {
    return join(venvDir, "Scripts", "python.exe");
  }
  const pythonPath = join(venvDir, "bin", "python");
  if (pathExistsSync(pythonPath)) {
    return pythonPath;
  }
  return join(venvDir, "bin", "python3");
}

export function getVirtualEnvPythonPath() {
  const currentEnvVars = getCurrentIdfConfiguration();
  if (currentEnvVars["PYTHON"]) {
    return currentEnvVars["PYTHON"];
  }
  if (currentEnvVars["IDF_PYTHON_ENV_PATH"]) {
    return getVenvPythonBinPath(currentEnvVars["IDF_PYTHON_ENV_PATH"]);
  }
}
