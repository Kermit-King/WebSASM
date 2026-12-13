import assert from "node:assert/strict";
import test from "node:test";
import { CpuEmulator } from "./emulator.ts";
import { formatMemoryBytes, resolveWatchAddress } from "./memory.ts";

test("resolveWatchAddress resolves symbols, brackets, offsets, hex, and registers", () => {
  const symbols = { bonus: 0x100060, msg_dec: 0x100050 };
  const regs = { RSP: "0x00000000008feff8", RBP: "0x00000000008feff8" };

  assert.equal(resolveWatchAddress("bonus", symbols, regs), 0x100060);
  assert.equal(resolveWatchAddress("[bonus]", symbols, regs), 0x100060);
  assert.equal(resolveWatchAddress("msg_dec + 4", symbols, regs), 0x100054);
  assert.equal(resolveWatchAddress("bonus-8", symbols, regs), 0x100058);
  assert.equal(resolveWatchAddress("0x100070", symbols, regs), 0x100070);
  assert.equal(resolveWatchAddress("rsp", symbols, regs), 0x8feff8);
  assert.equal(resolveWatchAddress("[rsp + 8]", symbols, regs), 0x8ff000);
  assert.equal(resolveWatchAddress("nonexistent", symbols, regs), null);
});

test("formatMemoryBytes formats signed, unsigned, hex, and ASCII values", () => {
  assert.equal(formatMemoryBytes(new Uint8Array([0xff]), 1, "dec"), "-1");
  assert.equal(formatMemoryBytes(new Uint8Array([0xff]), 1, "udec"), "255");
  assert.equal(formatMemoryBytes(new Uint8Array([0xff]), 1, "hex"), "0xff");

  const u32 = new Uint8Array([0x2a, 0x00, 0x00, 0x00]);
  assert.equal(formatMemoryBytes(u32, 4, "dec"), "42");
  assert.equal(formatMemoryBytes(u32, 4, "hex"), "0x0000002a");

  const str = new Uint8Array([0x48, 0x69, 0x21, 0x00, 0x58]);
  assert.equal(formatMemoryBytes(str, 1, "ascii"), '"Hi!"');
});

test("CpuEmulator.readStack reflects pushed values live", async () => {
  // mov rax, 42; push rax
  const code = new Uint8Array([
    0x48, 0xc7, 0xc0, 0x2a, 0x00, 0x00, 0x00,
    0x50,
  ]);

  const emu = new CpuEmulator();
  try {
    await emu.load(code);
    emu.run();

    const stack = emu.readStack(4);
    assert.ok(stack.length >= 2);
    assert.equal(stack[0]!.offsetLabel, "RSP");
    assert.equal(stack[0]!.dec, "42");
    assert.equal(stack[0]!.hex, "0x000000000000002a");
    assert.equal(stack[1]!.offsetLabel, "RSP+8");
  } finally {
    emu.dispose();
  }
});
