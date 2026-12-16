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

import * as assert from "assert";
import {
  callInstructionAt,
  directCallNear,
  isStubCpuTrampoline,
  isWindowExceptionFrame,
  stepIntoCall,
  StubStepInsn,
} from "../../debugAdapter/adapter/gdbstubStep";

const line = 45;
const blink = 0x42008080;

function insn(addr: number, inst: string, sourceLine = line): StubStepInsn {
  return { addr, inst, line: sourceLine };
}

suite("gdbstub step into", () => {
  test("enters a direct call8 on the current line", () => {
    const call = stepIntoCall(
      [
        insn(0x42001230, "l32r a10, 0x3c001000"),
        insn(0x42001233, "call8 0x42008080 <blink_led>"),
      ],
      0x42001230,
      line
    );
    assert.deepStrictEqual(call, { kind: "direct", address: blink });
  });

  test("reads an indirect call only after the address is loaded", () => {
    const insns = [
      insn(0x42001230, "l32r a8, 0x3c001000"),
      insn(0x42001233, "callx8 a8"),
    ];
    assert.deepStrictEqual(stepIntoCall(insns, 0x42001230, line), {
      kind: "indirect",
      register: "a8",
      at: 0x42001233,
    });
    assert.deepStrictEqual(stepIntoCall(insns, 0x42001233, line), {
      kind: "indirect",
      register: "a8",
      at: 0x42001233,
    });
  });

  test("does not guess a call behind a conditional branch", () => {
    assert.strictEqual(
      stepIntoCall(
        [
          insn(0x42001230, "beq a2, a3, 0x42001240"),
          insn(0x42001233, "call8 0x42008080 <blink_led>"),
        ],
        0x42001230,
        line
      ),
      undefined
    );
  });

  test("source-steps a line that does not call", () => {
    assert.strictEqual(
      stepIntoCall([insn(0x42001230, "addi a2, a2, 1")], 0x42001230, line),
      undefined
    );
  });

  test("follows a jump that stays on the line and reaches the call", () => {
    const call = stepIntoCall(
      [
        insn(0x42001230, "j 0x42001240"),
        insn(0x42001233, "nop"),
        insn(0x42001240, "call8 0x42008080 <blink_led>"),
      ],
      0x42001230,
      line
    );
    assert.deepStrictEqual(call, { kind: "direct", address: blink });
  });

  test("only the instruction under the pc is the retried call", () => {
    const insns = [
      insn(0x42008080, "entry a1, 32"),
      insn(0x42008083, "call8 0x42008100 <gpio_set_level>"),
    ];
    assert.strictEqual(callInstructionAt(insns, 0x42008080), undefined);
    assert.deepStrictEqual(callInstructionAt(insns, 0x42001233), undefined);
    assert.deepStrictEqual(
      callInstructionAt(
        [insn(0x42001233, "call8 0x42008080 <blink_led>")],
        0x42001233
      ),
      { kind: "direct", address: blink }
    );
  });

  test("finds the call that raised the window exception", () => {
    const insns = [
      insn(0x42001230, "l32r a10, 0x3c001000"),
      insn(0x42001233, "call8 0x42008080 <blink_led>"),
      insn(0x42001236, "movi a2, 1", line + 1),
    ];
    assert.strictEqual(directCallNear(insns, 0x42001233), blink);
    assert.strictEqual(directCallNear(insns, 0x42001236), blink);
    assert.strictEqual(directCallNear(insns, 0x42001200), undefined);
  });

  test("treats the Xtensa spill handler as a window frame", () => {
    const vectors =
      "C:/esp/esp-idf/components/xtensa/xtensa_vectors.S";
    assert.strictEqual(
      isWindowExceptionFrame({ fullname: vectors, func: "_WindowOverflow8" }),
      true
    );
    assert.strictEqual(
      isWindowExceptionFrame({ func: "_WindowUnderflow4" }),
      true
    );
    assert.strictEqual(
      isWindowExceptionFrame({
        fullname: "D:/blink/main/blink.c",
        func: "blink_led",
      }),
      false
    );
    assert.strictEqual(
      isWindowExceptionFrame({
        fullname: "C:/esp/esp-idf/components/freertos/port/xtensa/portasm.S",
        func: "vPortYield",
      }),
      false
    );
    assert.strictEqual(
      isStubCpuTrampoline({
        fullname: "C:/esp/esp-idf/components/freertos/port/xtensa/portasm.S",
      }),
      true
    );
    assert.strictEqual(
      isStubCpuTrampoline({ func: "esp_cpu_wait_for_intr" }),
      true
    );
  });
});
