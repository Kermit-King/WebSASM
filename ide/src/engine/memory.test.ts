import assert from "node:assert/strict";
import test from "node:test";
import { CpuEmulator } from "./emulator.ts";
import {
  evaluateWatchRequest,
  formatMemoryBytes,
  resolveWatchAddress,
} from "./memory.ts";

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

test("formatMemoryBytes formats Smart, Hex, Bin, Char, Int, UInt, and Float", () => {
  assert.equal(formatMemoryBytes(new Uint8Array([0xff]), 1, "int"), "-1");
  assert.equal(formatMemoryBytes(new Uint8Array([0xff]), 1, "uint"), "255");
  assert.equal(formatMemoryBytes(new Uint8Array([0xff]), 1, "hex"), "0xff");
  assert.equal(formatMemoryBytes(new Uint8Array([0x0a]), 1, "bin"), "0b00001010");
  assert.equal(formatMemoryBytes(new Uint8Array([0x41]), 1, "char"), "'A'");

  const str = new Uint8Array([0x48, 0x69, 0x21, 0x00, 0x58]);
  assert.equal(formatMemoryBytes(str, 1, "smart"), '"Hi!"');
  assert.equal(formatMemoryBytes(str, 1, "char", 3), '"Hi!"');

  // IEEE-754 float32 (3.5) and float64 (-2.25)
  const f32 = new Uint8Array(4);
  new DataView(f32.buffer).setFloat32(0, 3.5, true);
  assert.equal(formatMemoryBytes(f32, 4, "float"), "3.5");

  const f64 = new Uint8Array(8);
  new DataView(f64.buffer).setFloat64(0, -2.25, true);
  assert.equal(formatMemoryBytes(f64, 8, "float"), "-2.25");

  // Array formatting (3 consecutive 2-byte words: 10, -5, 256)
  const arr = new Uint8Array([0x0a, 0x00, 0xfb, 0xff, 0x00, 0x01]);
  assert.equal(formatMemoryBytes(arr, 2, "int", 3), "[10, -5, 256]");
  assert.equal(formatMemoryBytes(arr, 2, "hex", 3), "[0x000a, 0xfffb, 0x0100]");
});

test("evaluateWatchRequest distinguishes isAddress true vs false and errors on non-addresses", () => {
  // 0x100060 (`bonus`) holds scalar 42 (NOT an address)
  // 0x100068 (`ptr`)   holds 0x100060  (IS a valid address pointing to `bonus`)
  const bonusBytes = new Uint8Array(8);
  new DataView(bonusBytes.buffer).setBigUint64(0, 42n, true);
  const ptrBytes = new Uint8Array(8);
  new DataView(ptrBytes.buffer).setBigUint64(0, 0x100060n, true);

  const ram = new Map<number, Uint8Array>([
    [0x100060, bonusBytes],
    [0x100068, ptrBytes],
  ]);
  const readMem = (addr: number, len: number) => {
    const data = ram.get(addr);
    if (!data || data.length < len) throw new Error("unmapped");
    return data.subarray(0, len);
  };
  const symbols = { bonus: 0x100060, ptr: 0x100068 };
  const regs = { RAX: "0x0000000000100060", RBX: "0x000000000000002a" };

  // isAddress = false -> shows RAX's own value
  const regDirect = evaluateWatchRequest(
    { id: "1", expr: "rax", size: 8, format: "hex", arraySize: 1, isAddress: false },
    symbols,
    regs,
    readMem
  );
  assert.equal(regDirect.value, "0x0000000000100060");

  // isAddress = true on RAX (0x100060) -> dereferences memory at [0x100060] -> 42
  const regDeref = evaluateWatchRequest(
    { id: "2", expr: "rax", size: 4, format: "int", arraySize: 1, isAddress: true },
    symbols,
    regs,
    readMem
  );
  assert.equal(regDeref.value, "42");
  assert.equal(regDeref.address, "0x100060");

  // isAddress = true on RBX (42, not an address) -> errors out
  const badRegDeref = evaluateWatchRequest(
    { id: "3", expr: "rbx", size: 4, format: "int", arraySize: 1, isAddress: true },
    symbols,
    regs,
    readMem
  );
  assert.equal(badRegDeref.error, "Not a valid address");

  // isAddress = true on `bonus` (holds 42, not an address) -> errors out
  const badSymDeref = evaluateWatchRequest(
    { id: "4", expr: "bonus", size: 8, format: "int", arraySize: 1, isAddress: true },
    symbols,
    regs,
    readMem
  );
  assert.equal(badSymDeref.error, "Not a valid address");

  // isAddress = true on `ptr` (holds 0x100060 -> `bonus`) -> dereferences to 42
  const goodPtrDeref = evaluateWatchRequest(
    { id: "5", expr: "ptr", size: 8, format: "int", arraySize: 1, isAddress: true },
    symbols,
    regs,
    readMem
  );
  assert.equal(goodPtrDeref.value, "42");
  assert.equal(goodPtrDeref.address, "0x100060");

  // Direct XMM register watch (3.5 in low f64 lane)
  const xmmWatch = evaluateWatchRequest(
    { id: "6", expr: "xmm0", size: 8, format: "float", arraySize: 1, isAddress: false },
    symbols,
    regs,
    readMem,
    [
      {
        name: "XMM0",
        hex: "0x0000000000000000400c000000000000",
        f64: ["3.5", "0"],
        f32: ["0", "2.1875", "0", "0"],
        i32: [0, 1074528256, 0, 0],
      },
    ]
  );
  assert.equal(xmmWatch.value, "3.5");

  // x86 32-bit pointer dereference reads 4 bytes (ignores adjacent 4 bytes)
  const ptr32WithNeighbor = new Uint8Array(8);
  const dv32 = new DataView(ptr32WithNeighbor.buffer);
  dv32.setUint32(0, 0x100060, true);
  dv32.setUint32(4, 0x12345678, true);
  ram.set(0x100070, ptr32WithNeighbor);
  const ptr32Watch = evaluateWatchRequest(
    { id: "7", expr: "ptr32", size: 4, format: "int", arraySize: 1, isAddress: true },
    { ...symbols, ptr32: 0x100070 },
    regs,
    readMem,
    undefined,
    "x86"
  );
  assert.equal(ptr32Watch.value, "42");
  assert.equal(ptr32Watch.address, "0x100060");
});

test("CpuEmulator.readStack reflects pushed values live", async () => {
  // mov rax, 42; push rax
  const code = new Uint8Array([
    0x48, 0xc7, 0xc0, 0x2a, 0x00, 0x00, 0x00,
    0x50,
  ]);

  const emu = new CpuEmulator();
  try {
    await emu.load(code, { requireRet: false });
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
