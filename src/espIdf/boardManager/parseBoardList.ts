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
  /** Path in a `source (path):` header. The path itself is not a `-b` filter. */
  location?: string;
  /**
   * Value passed to `idf.py bmgr -b`. Duplicate names use `source/name`.
   * When that pair still matches more than one board, this is the board
   * directory path, or the index when the listing has no path.
   */
  selector: string;
}

interface ListedBoard {
  index: number;
  name: string;
  source?: string;
  location?: string;
}

/**
 * `idf.py bmgr -l` groups boards under source headers and prints ` [index] name`.
 * The same name can appear in more than one source; a bare `-b name` then fails.
 * Custom roots that share a leaf name are printed as `boards (../col1/boards):`.
 * `boards/dup_board` matches every one of them, so the selector is the board path.
 */
export function parseBoardList(output: string): BoardListEntry[] {
  const partial: ListedBoard[] = [];
  let source: string | undefined;
  let location: string | undefined;

  for (const line of output.split(/\r?\n/)) {
    const board = line.match(BOARD_LINE);
    if (board) {
      partial.push({
        index: Number(board[1]),
        name: board[2],
        source,
        location,
      });
      continue;
    }
    const header = groupSource(line);
    if (header) {
      source = header.source;
      location = header.location;
    }
  }

  const nameCounts = new Map<string, number>();
  const qualifiedCounts = new Map<string, number>();
  for (const entry of partial) {
    nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
    const qualified = qualifiedSelector(entry);
    if (qualified) {
      qualifiedCounts.set(qualified, (qualifiedCounts.get(qualified) ?? 0) + 1);
    }
  }

  return partial.map((entry) => ({
    ...entry,
    selector: boardSelector(entry, partial, nameCounts, qualifiedCounts),
  }));
}

/** Quick-pick description. Includes the header path so shared leaf names differ. */
export function boardPickDescription(
  board: BoardListEntry
): string | undefined {
  if (board.source && board.location) {
    return `${board.source} (${board.location})`;
  }
  return board.location ?? board.source;
}

function boardSelector(
  entry: ListedBoard,
  boards: ListedBoard[],
  nameCounts: Map<string, number>,
  qualifiedCounts: Map<string, number>
): string {
  const qualified = qualifiedSelector(entry);
  const nameDuplicated = (nameCounts.get(entry.name) ?? 0) > 1;
  if (!nameDuplicated || !qualified) {
    return entry.name;
  }
  const qualifiedDuplicated = (qualifiedCounts.get(qualified) ?? 0) > 1;
  if (!qualifiedDuplicated) {
    return qualified;
  }
  if (!entry.location) {
    return String(entry.index);
  }
  const sharesLocation = boards.some(
    (other) =>
      other !== entry &&
      other.location === entry.location &&
      qualifiedSelector(other) === qualified
  );
  if (sharesLocation) {
    return String(entry.index);
  }
  return (
    boardDirectorySelector(entry.location, entry.source, entry.name) ??
    String(entry.index)
  );
}

function qualifiedSelector(entry: ListedBoard): string | undefined {
  if (!entry.source) {
    return undefined;
  }
  return `${entry.source}/${entry.name}`;
}

/**
 * Customer sources are `<root-basename>` or `<root-basename>/<relative-parent>`.
 * The parenthetical location is only the root, so the relative parent is
 * inserted before the board name. A mismatch falls back to the printed index.
 */
function boardDirectorySelector(
  location: string,
  source: string | undefined,
  name: string
): string | undefined {
  const trimmed = location.trim().replace(/[\\/]+$/, "");
  const separator =
    trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
  const locationName = trimmed.split(/[\\/]/).pop();
  if (!source || !locationName) {
    return undefined;
  }
  const sourceParts = source.split("/").filter((part) => part.length > 0);
  if (sourceParts.length === 0 || sourceParts[0] !== locationName) {
    return undefined;
  }
  return [trimmed, ...sourceParts.slice(1), name].join(separator);
}

function groupSource(
  line: string
): { source: string; location?: string } | undefined {
  const text = linePayload(line).trim();
  if (!text.endsWith(":")) {
    return undefined;
  }
  const label = text.slice(0, -1).trim();
  if (!label || isSectionTitle(label)) {
    return undefined;
  }
  const located = splitLocatedHeader(label);
  if (!located) {
    return { source: label };
  }
  const source = located.source;
  const location = located.location;
  if (!source || !location || isSectionTitle(source)) {
    return undefined;
  }
  return { source, location };
}

function splitLocatedHeader(
  label: string
): { source: string; location: string } | undefined {
  if (!label.endsWith(")")) {
    return undefined;
  }
  let depth = 0;
  for (let index = label.length - 1; index >= 0; index--) {
    const character = label[index];
    if (character === ")") {
      depth++;
      continue;
    }
    if (character !== "(") {
      continue;
    }
    depth--;
    if (depth !== 0) {
      continue;
    }
    if (index === 0 || label[index - 1] !== " ") {
      return undefined;
    }
    const source = label.slice(0, index).trim();
    const location = label.slice(index + 1, -1).trim();
    if (!source || !location) {
      return undefined;
    }
    return { source, location };
  }
  return undefined;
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
