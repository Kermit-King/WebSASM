import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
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
  const code = new Uint8Array([
    0x48, 0xc7, 0xc1, 0x03, 0x00, 0x00, 0x00,
    0x48, 0xff, 0xc0,
    0x48, 0xff, 0xc9,
    0x75, 0xf8,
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
