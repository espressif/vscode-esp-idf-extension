// Xtensa windowed calls (call4/8/12) spill registers in xtensa_vectors.S
// before the callee runs. A source step stops in that file. These helpers
// find the call Step Into should enter, and recognize the spill frame.

export interface StubFrameIdentity {
  file?: string;
  fullname?: string;
  func?: string;
}

export interface StubStepInsn {
  addr: number;
  inst: string;
  line?: number;
}

export type StubStepIntoCall =
  | { kind: "direct"; address: number }
  | { kind: "indirect"; register: string; at: number };

const CALL = /^call(x)?(0|4|8|12)$/;
const RETURN = /^ret(w)?(\.n)?$/;

function fileBase(frame: StubFrameIdentity): string | undefined {
  return (frame.fullname || frame.file || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.toLowerCase();
}

function sorted(insns: StubStepInsn[]): StubStepInsn[] {
  return [...insns].sort((left, right) => left.addr - right.addr);
}

export function insnMnemonic(inst: string): string {
  return (inst.trim().split(/\s+/)[0] || "").toLowerCase();
}

/** Absolute code address encoded in an instruction, ignoring `<symbol>` suffixes. */
export function absoluteOperand(inst: string): number | undefined {
  const tokens = inst.trim().split(/[\s,]+/);
  for (let index = tokens.length - 1; index >= 1; index--) {
    const token = tokens[index].replace(/<.*$/, "");
    const match = token.match(/^(?:0x)?([0-9a-f]+)$/i);
    if (!match) {
      continue;
    }
    const parsed = parseInt(match[1], 16);
    if (Number.isFinite(parsed) && parsed > 0x1000) {
      return parsed;
    }
  }
  return undefined;
}

function callRegister(inst: string): string | undefined {
  const token = inst.trim().split(/[\s,]+/)[1];
  return token && /^a\d{1,2}$/i.test(token) ? token.toLowerCase() : undefined;
}

function indexAt(insns: StubStepInsn[], addr: number): number {
  return insns.findIndex((insn, index) => {
    const next = insns[index + 1]?.addr ?? insn.addr + 4;
    return addr >= insn.addr && addr < next;
  });
}

function isConditionalBranch(mnemonic: string): boolean {
  return mnemonic.startsWith("b") && !mnemonic.startsWith("break");
}

/**
 * The call Step Into executes from `pc` when every instruction up to it is
 * straight-line code on `originLine`. Undefined when there is no call, or a
 * conditional branch makes the path unknown (the caller should source-step).
 */
export function stepIntoCall(
  insns: StubStepInsn[],
  pc: number,
  originLine: number
): StubStepIntoCall | undefined {
  const ordered = sorted(insns);
  const start = indexAt(ordered, pc);
  if (start < 0) {
    return undefined;
  }

  const seen = new Set<number>();
  const queue = [start];
  let walked = 0;
  while (queue.length > 0 && walked < 48) {
    const index = queue.shift();
    if (index === undefined || seen.has(index) || index >= ordered.length) {
      continue;
    }
    seen.add(index);
    walked++;
    const insn = ordered[index];
    if (insn.line && insn.line !== originLine) {
      return undefined;
    }
    const mnemonic = insnMnemonic(insn.inst);
    const call = CALL.exec(mnemonic);
    if (call) {
      if (call[1] === "x") {
        const register = callRegister(insn.inst);
        return register
          ? { kind: "indirect", register, at: insn.addr }
          : undefined;
      }
      const address = absoluteOperand(insn.inst);
      return address !== undefined && address !== insn.addr
        ? { kind: "direct", address }
        : undefined;
    }
    if (
      RETURN.test(mnemonic) ||
      mnemonic === "rfwo" ||
      mnemonic === "rfwu" ||
      mnemonic === "rfe"
    ) {
      return undefined;
    }
    if (mnemonic === "j" || mnemonic === "jx") {
      const target = absoluteOperand(insn.inst);
      if (target === undefined) {
        return undefined;
      }
      const next = indexAt(ordered, target);
      if (
        next < 0 ||
        (ordered[next].line && ordered[next].line !== originLine)
      ) {
        return { kind: "direct", address: target };
      }
      queue.push(next);
      continue;
    }
    if (isConditionalBranch(mnemonic)) {
      return undefined;
    }
    queue.push(index + 1);
  }
  return undefined;
}

/** The call instruction at `pc`, not a call later on the same line. */
export function callInstructionAt(
  insns: StubStepInsn[],
  pc: number
): StubStepIntoCall | undefined {
  const ordered = sorted(insns);
  const index = indexAt(ordered, pc);
  if (index < 0) {
    return undefined;
  }
  const insn = ordered[index];
  const call = CALL.exec(insnMnemonic(insn.inst));
  if (!call) {
    return undefined;
  }
  if (call[1] === "x") {
    const register = callRegister(insn.inst);
    return register ? { kind: "indirect", register, at: insn.addr } : undefined;
  }
  const address = absoluteOperand(insn.inst);
  return address !== undefined && address !== insn.addr
    ? { kind: "direct", address }
    : undefined;
}

/**
 * Direct `call4/8/12` at `pc`, or the one just before it when the frame
 * points at the instruction the call returns to.
 */
export function directCallNear(
  insns: StubStepInsn[],
  pc: number
): number | undefined {
  let target: number | undefined;
  let best = -1;
  for (const insn of sorted(insns)) {
    if (insn.addr > pc || pc - insn.addr > 12) {
      continue;
    }
    const mnemonic = insnMnemonic(insn.inst);
    if (!/^call(0|4|8|12)$/.test(mnemonic)) {
      continue;
    }
    const address = absoluteOperand(insn.inst);
    if (address === undefined || address === insn.addr) {
      continue;
    }
    if (insn.addr >= best) {
      best = insn.addr;
      target = address;
    }
  }
  return target;
}

/** Spill / exception entry. Not a function the user stepped into. */
export function isWindowExceptionFrame(
  frame: StubFrameIdentity | undefined
): boolean {
  if (!frame) {
    return false;
  }
  const base = fileBase(frame);
  if (
    base === "xtensa_vectors.s" ||
    base === "xtensa_context.s" ||
    base === "vectors.s"
  ) {
    return true;
  }
  return /^(?:_?windowoverflow|_?windowunderflow|_xt_|xt_alloca|xt_syscall)/i.test(
    frame.func || ""
  );
}

/** Window spill, FreeRTOS context switch, or the idle wait. */
export function isStubCpuTrampoline(
  frame: StubFrameIdentity | undefined
): boolean {
  if (!frame) {
    return false;
  }
  if (isWindowExceptionFrame(frame)) {
    return true;
  }
  if (fileBase(frame) === "portasm.s") {
    return true;
  }
  return frame.func === "esp_cpu_wait_for_intr";
}
