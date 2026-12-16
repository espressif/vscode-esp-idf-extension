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

import { compareVersion } from "../../utils";
import { jobCountFromNinjaArgs } from "../../build/buildJobs";
import { CMakeDefine, cmakeDefineArgs } from "../../build/cmakeDefineModel";

/**
 * `idf.py -j` / `--jobs` and `IDF_PY_BUILD_JOBS` are on ESP-IDF 6.1 and later.
 * Older releases reject `-j` and ignore the variable.
 */
export const IDF_PY_JOBS_MIN_VERSION = "6.1";

export interface NinjaJobsForwarding {
  args: string[];
  /** Why the job count was left off the idf.py command. */
  notice?: string;
}

export function idfPyAcceptsJobs(idfVersion: string): boolean {
  return (
    /^\d+(\.\d+)*$/.test(idfVersion) &&
    compareVersion(idfVersion, IDF_PY_JOBS_MIN_VERSION) >= 0
  );
}

/** `idf.buildJobs` as `idf.py -j N` when this ESP-IDF release accepts it. */
export function idfPyJobsFromCount(
  jobs: number,
  idfVersion: string
): NinjaJobsForwarding {
  if (idfPyAcceptsJobs(idfVersion)) {
    return { args: ["-j", String(jobs)] };
  }
  return {
    args: [],
    notice: `idf.buildJobs ${jobs} is not applied. This ESP-IDF release does not accept idf.py -j or IDF_PY_BUILD_JOBS.`,
  };
}

/**
 * Leftover `idf.ninjaArgs`. Only a job count is forwarded, and only on
 * ESP-IDF 6.1 and later.
 */
export function ninjaArgsToIdfPy(
  ninjaArgs: string[] | undefined,
  idfVersion: string
): NinjaJobsForwarding {
  const { jobs, ignored } = jobCountFromNinjaArgs(ninjaArgs);
  const notices: string[] = [];
  if (ignored.length) {
    notices.push(
      `idf.ninjaArgs ${ignored.join(
        " "
      )} is not applied. idf.py does not forward those Ninja flags.`
    );
  }
  if (!jobs) {
    return { args: [], notice: joinNotices(notices) };
  }
  if (idfPyAcceptsJobs(idfVersion)) {
    return { args: ["-j", String(jobs)], notice: joinNotices(notices) };
  }
  notices.push(
    `idf.ninjaArgs -j ${jobs} is not applied. This ESP-IDF release does not accept idf.py -j or IDF_PY_BUILD_JOBS.`
  );
  return { args: [], notice: joinNotices(notices) };
}

function joinNotices(notices: string[]): string | undefined {
  return notices.length ? notices.join(" ") : undefined;
}

export interface IdfPyInvocation {
  idfPyPath: string;
  projectDir: string;
  buildDir: string;
  subcommand: string;
  /** Tokens after the subcommand, such as the chip name for set-target. */
  trailingArgs?: string[];
  /** Tokens before `-B`, such as `--preview`. */
  leadingArgs?: string[];
  defines: CMakeDefine[];
  enableCCache: boolean;
  /** `-j N` already chosen for this ESP-IDF version. */
  jobsArgs?: string[];
}

/** Flags stay in front of the subcommand so idf.py callbacks can amend `-D` entries. */
export function buildIdfPyInvocationArgs(invocation: IdfPyInvocation): string[] {
  const args = [invocation.idfPyPath];
  if (invocation.leadingArgs?.length) {
    args.push(...invocation.leadingArgs);
  }
  args.push("-B", invocation.buildDir);
  if (invocation.enableCCache) {
    args.push("--ccache");
  }
  if (invocation.jobsArgs?.length) {
    args.push(...invocation.jobsArgs);
  }
  args.push(...cmakeDefineArgs(invocation.defines));
  args.push("-C", invocation.projectDir, invocation.subcommand);
  if (invocation.trailingArgs?.length) {
    args.push(...invocation.trailingArgs);
  }
  return args;
}

/** Shell token for classic menuconfig. The value is single-quoted. */
export function shellDefineToken(define: CMakeDefine): string {
  const quoted = define.value.replace(/'/g, `'\\''`);
  return `-D${define.key}='${quoted}'`;
}
