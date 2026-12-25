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

import { existsSync, lstatSync, realpathSync } from "fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "path";
import { Logger } from "../../../common/logger";

const CONTROL_CHARS = /[\r\n\0]/;
const REJECTED_PORT_CHARS = /[|\s"'`\r\n\0]/;
const HOST_PORT = /^(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\]):(\d{1,5})$/;
const SERIAL_PORT = /^(?:COM\d+|\\\\\.[\\/]COM\d+|\/dev\/[A-Za-z0-9._/-]+)$/i;
const PREFIXED_PORT = /^(?:socket|rfc2217):\/\/(.+)$/;

export function isSafeGdbRemotePort(port: string): boolean {
  if (!port || REJECTED_PORT_CHARS.test(port) || port.includes("..")) {
    return false;
  }
  if (SERIAL_PORT.test(port)) {
    return true;
  }
  if (isHostPort(port)) {
    return true;
  }
  const prefixed = PREFIXED_PORT.exec(port);
  return prefixed !== null && isHostPort(prefixed[1]);
}

export function resolveProgInsideBuildDir(
  workspaceFsPath: string,
  buildDir: string,
  prog: string
): string | undefined {
  if (
    !prog ||
    !workspaceFsPath ||
    !buildDir ||
    CONTROL_CHARS.test(prog) ||
    CONTROL_CHARS.test(workspaceFsPath) ||
    CONTROL_CHARS.test(buildDir) ||
    !existsSync(buildDir)
  ) {
    return undefined;
  }

  let realBuild: string;
  try {
    realBuild = realpathSync(buildDir);
  } catch (error) {
    logResolveError(error);
    return undefined;
  }

  const resolved = resolve(workspaceFsPath, prog);
  let realProg: string;
  try {
    if (existsSync(resolved)) {
      realProg = realpathSync(resolved);
    } else {
      try {
        if (lstatSync(resolved).isSymbolicLink()) {
          return undefined;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
      const parent = resolve(resolved, "..");
      if (!existsSync(parent)) {
        return undefined;
      }
      realProg = join(realpathSync(parent), basename(resolved));
    }
  } catch (error) {
    logResolveError(error);
    return undefined;
  }

  if (CONTROL_CHARS.test(realProg)) {
    return undefined;
  }
  const rel = relative(realBuild, realProg);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    return undefined;
  }
  return realProg;
}

function logResolveError(error: unknown): void {
  const logged = error instanceof Error ? error : new Error(String(error));
  try {
    Logger.error(
      "Failed to resolve GDB stub program path",
      logged,
      "resolveProgInsideBuildDir"
    );
  } catch {
    // Logger.init may not have run yet, for example in unit tests.
  }
}

function isHostPort(value: string): boolean {
  const match = HOST_PORT.exec(value);
  if (!match) {
    return false;
  }
  const port = Number(match[1]);
  return port >= 1 && port <= 65535;
}
