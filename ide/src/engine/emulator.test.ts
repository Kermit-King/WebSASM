import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
import { CpuFault } from "./diagnostics.ts";
import { CpuEmulator } from "./emulator.ts";
import { buildLineToAddressMap } from "./listing.ts";

test("buildLineToAddressMap picks the lowest address for multi-instruction lines", () => {
  const lineToAddr = buildLineToAddressMap({
    [CODE_ADDR + 0x0]: 4,
    [CODE_ADDR + 0x1]: 4,
    [CODE_ADDR + 0x5]: 4,
    [CODE_ADDR + 0xa]: 5,
  });

  assert.deepEqual(lineToAddr, {
    4: CODE_ADDR + 0x0,
    5: CODE_ADDR + 0xa,
  });
});

test("continueToBreakpoint stops at breakpoints and re-triggers inside loops", async () => {
  // Machine code:
  //   0x00: mov rcx, 3       (48 c7 c1 03 00 00 00) -> 7 bytes
  //   0x07: inc rax          (48 ff c0)             -> 3 bytes (BREAKPOINT HERE)
  //   0x0a: dec rcx          (48 ff c9)             -> 3 bytes
  //   0x0d: jnz -8 (to 0x07) (75 f8)                -> 2 bytes
  //   0x0f: ret              (c3)                   -> 1 byte
  const code = new Uint8Array([
    0x48, 0xc7, 0xc1, 0x03, 0x00, 0x00, 0x00,
    0x48, 0xff, 0xc0,
    0x48, 0xff, 0xc9,
    0x75, 0xf8,
    0xc3,
  ]);
  const bpAddr = CODE_ADDR + 0x7;

  const emu = new CpuEmulator();
  try {
    await emu.load(code);
    const bps = new Set([bpAddr]);

    // 1st Continue: stops BEFORE `inc rax` (RAX = 0)
    const r1 = emu.continueToBreakpoint(bps);
    assert.deepEqual(r1, { done: false, hitBreakpoint: true });
    assert.equal(emu.getRip(), bpAddr);
    assert.equal(BigInt(emu.getRegisters().RAX!), 0n);

    // 2nd Continue: executes iteration 1, loops back and stops again (RAX = 1)
    const r2 = emu.continueToBreakpoint(bps);
    assert.deepEqual(r2, { done: false, hitBreakpoint: true });
    assert.equal(emu.getRip(), bpAddr);
    assert.equal(BigInt(emu.getRegisters().RAX!), 1n);

    // 3rd Continue: executes iteration 2, loops back and stops again (RAX = 2)
    const r3 = emu.continueToBreakpoint(bps);
    assert.deepEqual(r3, { done: false, hitBreakpoint: true });
    assert.equal(emu.getRip(), bpAddr);
    assert.equal(BigInt(emu.getRegisters().RAX!), 2n);

    // 4th Continue: executes final iteration and finishes cleanly (RAX = 3)
    const r4 = emu.continueToBreakpoint(bps);
    assert.deepEqual(r4, { done: true, hitBreakpoint: false });
    assert.equal(BigInt(emu.getRegisters().RAX!), 3n);
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports READ_UNMAPPED with faulting address and pc", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0x48, 0x8b, 0x04, 0x25, 0x10, 0, 0, 0]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "READ_UNMAPPED" &&
        e.info.memAddr === 0x10 &&
        e.info.pc === CODE_ADDR
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports DIVIDE_ERROR at the div instruction", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0x48, 0x31, 0xc9, 0x48, 0xf7, 0xf1, 0x90]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "DIVIDE_ERROR" &&
        e.info.pc === CODE_ADDR + 3
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports FETCH_UNMAPPED for jmp to 0 with isRet false", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0x48, 0x31, 0xc0, 0xff, 0xe0, 0x90]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "FETCH_UNMAPPED" &&
        e.info.memAddr === 0 &&
        e.info.isRet === false
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports FETCH_UNMAPPED for bad ret with isRet true", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0x6a, 0x00, 0xc3, 0x90]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "FETCH_UNMAPPED" &&
        e.info.isRet === true
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports INSTRUCTION_LIMIT for infinite loop", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0xeb, 0xfe]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "INSTRUCTION_LIMIT" &&
        e.info.instructionLimit === 10_000
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports INSTRUCTION_LIMIT with stack growth for infinite recursion", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0xe8, 0xfb, 0xff, 0xff, 0xff]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "INSTRUCTION_LIMIT" &&
        (e.info.stackGrowthBytes ?? 0) > 65536
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports HALT at the hlt instruction", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0xf4, 0x90, 0x90]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "HALT" &&
        e.info.pc === CODE_ADDR
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports SYSCALL at the syscall instruction", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0x90, 0x0f, 0x05, 0x90]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "SYSCALL" &&
        e.info.pc === CODE_ADDR + 1
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports INTERRUPT with vector number and pc", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0xcd, 0x21, 0x90]), {
      instructionLimit: 10_000,
    });
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "INTERRUPT" &&
        e.info.intno === 0x21 &&
        e.info.pc === CODE_ADDR
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports STACK_OVERFLOW when writing below stack guard", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(
      new Uint8Array([0x48, 0x81, 0xec, 0x00, 0x00, 0x20, 0x00, 0x50, 0x90]),
      { instructionLimit: 10_000 }
    );
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault && e.info.kind === "STACK_OVERFLOW"
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports IO_ERROR with pc and detail on missing stdin", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(
      new Uint8Array([
        0x48, 0xc7, 0xc0, 0x0a, 0, 0, 0,
        0x48, 0xc7, 0xc6, 0x08, 0, 0, 0,
        0xcd, 0x80,
        0x90,
      ]),
      { stdin: "", instructionLimit: 10_000 }
    );
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "IO_ERROR" &&
        e.info.pc === CODE_ADDR + 14 &&
        /end of input/i.test(e.info.detail ?? "")
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator finishes cleanly when CMAIN returns via ret", async () => {
  const emu = new CpuEmulator();
  try {
    // mov rax, 42; ret
    await emu.load(new Uint8Array([0x48, 0xc7, 0xc0, 0x2a, 0, 0, 0, 0xc3]));
    assert.equal(emu.run(), true);
    assert.equal(emu.isDone(), true);
    assert.equal(BigInt(emu.getRegisters().RAX!), 42n);
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator reports MISSING_RET when falling off .text in run() and step()", async () => {
  const emu = new CpuEmulator();
  try {
    // mov rax, 42 (no ret)
    await emu.load(new Uint8Array([0x48, 0xc7, 0xc0, 0x2a, 0, 0, 0]));
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "MISSING_RET" &&
        e.info.pc === CODE_ADDR
    );

    // Same check when single-stepping off the last instruction
    await emu.load(new Uint8Array([0x90, 0x48, 0xc7, 0xc0, 0x2a, 0, 0, 0]));
    assert.equal(emu.step(), false);
    assert.throws(
      () => emu.step(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "MISSING_RET"
    );

    // Empty .text (0 bytes) also reports MISSING_RET
    await emu.load(new Uint8Array([]));
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "MISSING_RET" &&
        e.info.pc === CODE_ADDR
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator still reports INTERRUPT for user int 0xff inside .text", async () => {
  const emu = new CpuEmulator();
  try {
    await emu.load(new Uint8Array([0xcd, 0xff, 0xc3]));
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "INTERRUPT" &&
        e.info.intno === 0xff &&
        e.info.pc === CODE_ADDR
    );
  } finally {
    emu.dispose();
  }
});
