import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
import { CpuFault, resolveFaultLine } from "./diagnostics.ts";
import {
  CpuEmulator,
  decodeFloat80,
  encodeFloat80,
} from "./emulator.ts";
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

test("CpuEmulator distinguishes trailing hlt in multi-instruction block from immediate byte 0xf4", async () => {
  const emu = new CpuEmulator();
  try {
    // mov rax, 42; hlt -> HALT (not MISSING_RET)
    await emu.load(new Uint8Array([0x48, 0xc7, 0xc0, 0x2a, 0, 0, 0, 0xf4]));
    assert.throws(
      () => emu.run(),
      (e: unknown) =>
        e instanceof CpuFault &&
        e.info.kind === "HALT" &&
        e.info.pc === CODE_ADDR + 7
    );

    // mov eax, 0xf4000000 (last byte is 0xf4, missing ret) -> MISSING_RET (not HALT)
    await emu.load(new Uint8Array([0xb8, 0x00, 0x00, 0x00, 0xf4]));
    assert.throws(
      () => emu.run(),
      (e: unknown) => e instanceof CpuFault && e.info.kind === "MISSING_RET"
    );
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator stepOverLine catches MISSING_RET when callee forgets ret and returns cleanly when callee returns", async () => {
  const emu = new CpuEmulator();
  try {
    // 0x00: call +1 (to 0x06)  (e8 01 00 00 00) -> line 5
    // 0x05: ret                (c3)             -> line 6
    // 0x06: mov rax, 55        (48 c7 c0 37 00 00 00) -> line 8 (no ret!)
    const badCallee = new Uint8Array([
      0xe8, 0x01, 0x00, 0x00, 0x00,
      0xc3,
      0x48, 0xc7, 0xc0, 0x37, 0x00, 0x00, 0x00,
    ]);
    const addrToLine = {
      [CODE_ADDR + 0x0]: 5,
      [CODE_ADDR + 0x5]: 6,
      [CODE_ADDR + 0x6]: 8,
    };
    await emu.load(badCallee);
    assert.throws(
      () => emu.stepOverLine(addrToLine),
      (e: unknown) => e instanceof CpuFault && e.info.kind === "MISSING_RET"
    );

    // Same program with `ret` at end of callee -> stepOverLine pauses on line 6 (`ret`)
    const goodCallee = new Uint8Array([...badCallee, 0xc3]);
    await emu.load(goodCallee);
    const done1 = emu.stepOverLine(addrToLine);
    assert.equal(done1, false);
    assert.equal(emu.getRip(), CODE_ADDR + 0x5);
    assert.equal(BigInt(emu.getRegisters().RAX!), 55n);
    const done2 = emu.stepOverLine(addrToLine);
    assert.equal(done2, true);
  } finally {
    emu.dispose();
  }
});

test("CpuEmulator resolves MISSING_RET after trailing call helper to the call line in CMAIN", async () => {
  const emu = new CpuEmulator();
  try {
    // helper at 0x00: mov rax, 77; ret (8 bytes) -> lines 4, 5
    // CMAIN  at 0x08: call -13 (to 0x00) (5 bytes, no ret after!) -> line 7
    const code = new Uint8Array([
      0x48, 0xc7, 0xc0, 0x4d, 0x00, 0x00, 0x00,
      0xc3,
      0xe8, 0xf3, 0xff, 0xff, 0xff,
    ]);
    const addrToLine = {
      [CODE_ADDR + 0x0]: 4,
      [CODE_ADDR + 0x7]: 5,
      [CODE_ADDR + 0x8]: 7,
    };
    await emu.load(code, { entryAddr: CODE_ADDR + 0x8 });
    let caught: CpuFault | null = null;
    try {
      emu.run();
    } catch (e) {
      if (e instanceof CpuFault) caught = e;
    }
    assert.ok(caught !== null);
    assert.equal(caught.info.kind, "MISSING_RET");
    assert.equal(resolveFaultLine(caught.info, addrToLine), 7);
  } finally {
    emu.dispose();
  }
});

test("decodeFloat80 and encodeFloat80 round-trip standard and special float values", () => {
  for (const val of [0, -0, 1, -3.5, Math.PI, 1e-310, 1e100, Infinity, -Infinity]) {
    const encoded = encodeFloat80(val);
    const decoded = decodeFloat80(encoded);
    if (Object.is(val, -0)) {
      assert.ok(Object.is(decoded, -0));
    } else if (!Number.isFinite(val)) {
      assert.equal(decoded, val);
    } else {
      assert.ok(Math.abs(decoded - val) <= Math.abs(val) * 1e-12 + 1e-320);
    }
  }
  assert.ok(Number.isNaN(decodeFloat80(encodeFloat80(Number.NaN))));
});

test("CpuEmulator reads XMM and x87 FPU registers live and supports setRegister", async () => {
  const emu = new CpuEmulator();
  try {
    // mov rax, 0x400c000000000000 (double 3.5)
    // movq xmm0, rax
    // fld1 ; fldpi ; ret
    const code = new Uint8Array([
      0x48, 0xb8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x40,
      0x66, 0x48, 0x0f, 0x6e, 0xc0,
      0xd9, 0xe8,
      0xd9, 0xeb,
      0xc3,
    ]);
    await emu.load(code);
    emu.run();

    const xmms = emu.getXmmRegisters();
    assert.equal(xmms.length, 16);
    assert.equal(xmms[0]!.name, "XMM0");
    assert.equal(xmms[0]!.f64[0], "3.5");

    const fpu = emu.getFpuState();
    assert.equal(fpu.st.length, 8);
    assert.ok(Math.abs(Number(fpu.st[0]!.value) - Math.PI) < 1e-5);
    assert.equal(fpu.st[1]!.value, "1");

    assert.equal(emu.setRegister("$rbx", 0x1234n), true);
    assert.equal(BigInt(emu.getRegisters().RBX!), 0x1234n);
    assert.equal(emu.setRegister("nonexistent", 1n), false);
  } finally {
    emu.dispose();
  }
});
