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

const BOARD_LINE = /\[(\d+)\]\s+([A-Za-z0-9_.-]+)/;
const IDF_LOG_PREFIX = /^[A-Z]\s+\(\d+\)\s+[^:]+:\s?([\s\S]*)$/;
const PYTHON_LOG_PREFIX = /^(?:DEBUG|INFO|WARNING|ERROR|WARN):[^:]+:\s?([\s\S]*)$/;

export interface BoardListEntry {
  index: number;
  name: string;
  source?: string;
  /** Value passed to `idf.py bmgr -b`. Duplicate names use `source/name`. */
  selector: string;
}

/**
 * `idf.py bmgr -l` groups boards under source headers and prints ` [index] name`.
 * The same name can appear in more than one source; a bare `-b name` then fails.
 */
export function parseBoardList(output: string): BoardListEntry[] {
  const partial: Array<{ index: number; name: string; source?: string }> = [];
  let source: string | undefined;

  for (const line of output.split(/\r?\n/)) {
    const board = line.match(BOARD_LINE);
    if (board) {
      partial.push({
        index: Number(board[1]),
        name: board[2],
        source,
      });
      continue;
    }
    const header = groupSource(line);
    if (header) {
      source = header;
    }
  }

  const nameCounts = new Map<string, number>();
  for (const entry of partial) {
    nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
  }

  return partial.map((entry) => {
    const duplicated = (nameCounts.get(entry.name) ?? 0) > 1;
    const selector =
      duplicated && entry.source ? `${entry.source}/${entry.name}` : entry.name;
    return { ...entry, selector };
  });
}

function groupSource(line: string): string | undefined {
  const text = linePayload(line).trim();
  if (!text.endsWith(":")) {
    return undefined;
  }
  const label = text.slice(0, -1).trim();
  if (!label || isSectionTitle(label)) {
    return undefined;
  }
  return label.replace(/\s+\([^)]*\)\s*$/, "");
}

function linePayload(line: string): string {
  const idfLog = line.match(IDF_LOG_PREFIX);
  if (idfLog) {
    return idfLog[1];
  }
  const pythonLog = line.match(PYTHON_LOG_PREFIX);
  if (pythonLog) {
    return pythonLog[1];
  }
  return line;
}

function isSectionTitle(label: string): boolean {
  const lower = label.toLowerCase();
  return (
    lower === "board components" ||
    lower === "customer boards" ||
    /^found \d+/.test(lower)
  );
}
