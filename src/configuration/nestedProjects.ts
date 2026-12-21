/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

import { writeFile } from "fs/promises";
import { dirname, relative, sep } from "path";

export function includesIdfProject(content: string): boolean {
  return /^\s*include\s*\(\s*"?\$ENV\{IDF_PATH\}\/tools\/cmake\/project\.cmake"?\s*\)/im.test(
    content
  );
}

export async function saveProjectWorkspace(file: string, projects: string[]) {
  const folders = projects.map((project) => ({
    path: relative(dirname(file), project).split(sep).join("/") || ".",
  }));
  // Never replace an existing workspace: it may contain settings and tasks.
  await writeFile(file, JSON.stringify({ folders }, null, 2) + "\n", {
    flag: "wx",
  });
}
