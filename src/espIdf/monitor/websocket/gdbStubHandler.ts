/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 */

import { join } from "path";
import { debug, workspace, WorkspaceFolder } from "vscode";
import { registerWsMonitorDebugCleanup } from "./monitorDebugCleanup";
import { GDBStubResponse } from "../../communications/ws";
import { getIdfBuildPath } from "../../../configuration/workspace";
import { IdfMonitorWebSocketServer } from ".";
import { IDFMonitor } from "../terminal";
import { handleError } from "../../../common/error/handler";
import { monitorDebugLaunchFailed } from "../../../common/error/knownError";
import { isSafeGdbRemotePort, resolveProgInsideBuildDir } from "./gdbStubInput";

const GDB_STUB_SESSION_ID = "gdbstub.debug.session.ws";
const LAUNCH_WS_MONITOR_COMMAND = "espIdf.launchWSServerAndMonitor";

export interface WsGdbStubHandlerContext {
  wsFolder: WorkspaceFolder;
  gdbPath: string;
}

export async function handleWsGdbStubDetected(
  ctx: WsGdbStubHandlerContext,
  resp: GDBStubResponse
): Promise<void> {
  const { wsFolder, gdbPath } = ctx;
  try {
    const prog = resolveProgInsideBuildDir(
      wsFolder.uri.fsPath,
      getIdfBuildPath(wsFolder),
      resp.prog
    );
    if (!isSafeGdbRemotePort(resp.port) || !prog) {
      await handleError(
        LAUNCH_WS_MONITOR_COMMAND,
        monitorDebugLaunchFailed(
          "gdb_stub",
          "Rejected GDB stub target from the monitor WebSocket"
        )
      );
      return;
    }
    const workspaceFolder = workspace.getWorkspaceFolder(wsFolder.uri);
    await debug.startDebugging(workspaceFolder, {
      name: "GDB Stub Debug",
      type: "gdbtarget",
      request: "attach",
      sessionID: GDB_STUB_SESSION_ID,
      gdb: gdbPath,
      program: prog,
      logFile: `${join(wsFolder.uri.fsPath, "gdbstub.log")}`,
      target: {
        connectCommands: [`target remote ${resp.port}`],
      },
    });
    registerWsMonitorDebugCleanup(GDB_STUB_SESSION_ID, () => {
      IdfMonitorWebSocketServer.done();
      IDFMonitor.dispose();
      IdfMonitorWebSocketServer.close();
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await handleError(
      LAUNCH_WS_MONITOR_COMMAND,
      monitorDebugLaunchFailed("gdb_stub", detail)
    );
  }
}
