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

import { chmod, lstat, readdir, rmdir, unlink } from "fs/promises";
import { join } from "path";
import { buildDirLocked, KnownError } from "../common/error/knownError";

const MAX_ATTEMPTS = 5;
const RETRY_DELAY_MS = 200;
const LOCKED_ERRNO_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

export function toLockedPathError(
  error: unknown,
  path: string
): KnownError | undefined {
  const errno = error as NodeJS.ErrnoException | undefined;
  const code = errno?.code;
  if (typeof code === "string" && LOCKED_ERRNO_CODES.has(code)) {
    return buildDirLocked(errno?.path ?? path, code);
  }
  return undefined;
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

async function collectExistingPaths(root: string): Promise<Set<string>> {
  const collected = new Set<string>();
  const walk = async (current: string): Promise<void> => {
    let stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (isEnoent(error)) {
        return;
      }
      throw error;
    }
    collected.add(current);
    if (!stats.isDirectory()) {
      return;
    }
    let entries: string[];
    try {
      entries = await readdir(current);
    } catch (error) {
      if (isEnoent(error)) {
        return;
      }
      throw error;
    }
    for (const name of entries) {
      await walk(join(current, name));
    }
  };
  await walk(root);
  return collected;
}

/**
 * Removes a path and waits for every started child deletion to settle before
 * returning. Unlike `fs.rm({ recursive: true })`, a locked child does not leave
 * sibling deletes running after this promise rejects.
 */
async function removeEntry(
  path: string,
  allowedPaths?: Set<string>
): Promise<void> {
  if (allowedPaths && !allowedPaths.has(path)) {
    return;
  }
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (isEnoent(error)) {
      return;
    }
    throw error;
  }

  if (stats.isDirectory()) {
    let entries: string[];
    try {
      entries = await readdir(path);
    } catch (error) {
      if (isEnoent(error)) {
        return;
      }
      throw error;
    }
    const entriesToRemove = allowedPaths
      ? entries.filter((name) => allowedPaths.has(join(path, name)))
      : entries;
    const results = await Promise.allSettled(
      entriesToRemove.map((name) => removeEntry(join(path, name), allowedPaths))
    );
    const rejection = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    if (rejection) {
      throw rejection.reason;
    }
    try {
      await rmdir(path);
    } catch (error) {
      if (isEnoent(error)) {
        return;
      }
      throw error;
    }
    return;
  }

  try {
    await unlink(path);
  } catch (error) {
    if (isEnoent(error)) {
      return;
    }
    const errno = error as NodeJS.ErrnoException;
    if (process.platform === "win32" && errno.code === "EPERM") {
      try {
        await chmod(path, 0o666);
        await unlink(path);
        return;
      } catch (retryError) {
        if (isEnoent(retryError)) {
          return;
        }
        throw errno;
      }
    }
    throw error;
  }
}

export async function removePath(path: string): Promise<void> {
  const originalPaths = await collectExistingPaths(path);
  for (let attempt = 1; ; attempt++) {
    try {
      await removeEntry(path, attempt === 1 ? undefined : originalPaths);
      return;
    } catch (error) {
      const locked = toLockedPathError(error, path);
      if (!locked) {
        throw error;
      }
      if (attempt >= MAX_ATTEMPTS) {
        throw locked;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_DELAY_MS * attempt)
      );
    }
  }
}
