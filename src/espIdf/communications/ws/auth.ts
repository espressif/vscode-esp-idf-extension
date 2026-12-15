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

import { createHash, randomBytes, timingSafeEqual } from "crypto";

const MAX_TOKEN_LENGTH = 128;

export function createMonitorWsToken(): string {
  return randomBytes(32).toString("base64url");
}

export function monitorWsUrl(port: number, token: string): string {
  const url = new URL(`ws://localhost:${port}/`);
  url.searchParams.set("token", token);
  return url.toString();
}

/**
 * websocket-client always sends Origin: http://localhost:<port>.
 * Python websockets sends none. Browsers send the page origin, which
 * this server never hosts, so any other value is rejected.
 */
export function isAllowedMonitorOrigin(
  origin: string | undefined,
  port: number
): boolean {
  if (origin === undefined || origin === "") {
    return true;
  }
  return origin === `http://localhost:${port}`;
}

export function tokensMatch(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function authorizeMonitorUpgrade(
  origin: string | string[] | undefined,
  requestUrl: string | undefined,
  expectedToken: string,
  port: number
): boolean {
  if (!expectedToken || Array.isArray(origin)) {
    return false;
  }
  if (!isAllowedMonitorOrigin(origin, port)) {
    return false;
  }
  const provided = tokenFromRequestUrl(requestUrl);
  if (provided === undefined || provided.length > MAX_TOKEN_LENGTH) {
    return false;
  }
  return tokensMatch(provided, expectedToken);
}

function tokenFromRequestUrl(
  requestUrl: string | undefined
): string | undefined {
  try {
    const path = requestUrl && requestUrl.length > 0 ? requestUrl : "/";
    const parsed = new URL(path, "http://localhost");
    return parsed.searchParams.get("token") ?? "";
  } catch {
    return undefined;
  }
}
