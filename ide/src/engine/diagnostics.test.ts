import assert from "node:assert/strict";
import test from "node:test";
import {
  formatCpuFault,
  parseUnicornError,
  resolveFaultLine,
} from "./diagnostics.ts";

test("parseUnicornError extracts fault kind and detail from Unicorn strings and Errors", () => {
  assert.deepEqual(
    parseUnicornError(
      "Unicorn.js: Function uc_emu_start failed with code 6:\nInvalid memory read (UC_ERR_READ_UNMAPPED)"
    ),
    {
      kind: "READ_UNMAPPED",
      detail: "Invalid memory read (UC_ERR_READ_UNMAPPED)",
    }
  );

  assert.deepEqual(
    parseUnicornError(
      "Unicorn.js: Function uc_emu_start failed with code 10:\nInvalid instruction (UC_ERR_INSN_INVALID)"
    ),
    {
      kind: "INVALID_INSTRUCTION",
      detail: "Invalid instruction (UC_ERR_INSN_INVALID)",
    }
  );

  assert.deepEqual(parseUnicornError(new Error("boom")), {
    kind: "UNKNOWN",
    detail: "boom",
  });
});

test("formatCpuFault produces friendly messages with line, address fallback, and hints", () => {
  const divMsg = formatCpuFault(
    { kind: "DIVIDE_ERROR", pc: 0x100003 },
    7
  );
  assert.ok(divMsg.startsWith("Runtime error at line 7: Division error"));
  assert.ok(divMsg.includes("xor rdx, rdx"));

  const nullReadMsg = formatCpuFault(
    { kind: "READ_UNMAPPED", pc: 0x100000, memAddr: 0x10, memSize: 8 },
    4
  );
  assert.ok(nullReadMsg.includes("NULL pointer"));

  const noLineMsg = formatCpuFault(
    { kind: "DIVIDE_ERROR", pc: 0x100003 },
    null
  );
  assert.ok(noLineMsg.includes("Runtime error at address 0x100003"));

  const recMsg = formatCpuFault(
    {
      kind: "INSTRUCTION_LIMIT",
      pc: 0x100010,
      instructionLimit: 10000,
      stackGrowthBytes: 80000,
    },
    12
  );
  assert.ok(recMsg.includes("infinite recursion"));

  const missingRetMsg = formatCpuFault(
    { kind: "MISSING_RET", pc: 0x100000 },
    8
  );
  assert.ok(missingRetMsg.startsWith("Runtime error at line 8: Missing `ret`"));
  assert.ok(missingRetMsg.includes("xor rax, rax"));
});

test("resolveFaultLine picks the last instruction line in the basic block for FETCH and MISSING_RET faults", () => {
  const addressToLine = {
    0x100000: 3,
    0x100004: 4,
    0x100008: 5,
    0x100010: 6,
  };

  const line = resolveFaultLine(
    {
      kind: "FETCH_UNMAPPED",
      pc: 0x100000,
      memAddr: 0,
      blockStart: 0x100000,
      blockEnd: 0x10000a,
    },
    addressToLine
  );
  assert.equal(line, 5);

  const missingRetLine = resolveFaultLine(
    {
      kind: "MISSING_RET",
      pc: 0x100000,
      blockStart: 0x100000,
      blockEnd: 0x10000a,
    },
    addressToLine
  );
  assert.equal(missingRetLine, 5);
});
