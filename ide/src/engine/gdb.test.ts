import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
import { CpuEmulator } from "./emulator.ts";
import { executeGdbCommand } from "./gdb.ts";

test("GDB command engine supports inspection, examine memory, breakpoints, set, and stepping", async () => {
  // 0x00: mov rax, 42       (48 c7 c0 2a 00 00 00) -> line 5
  // 0x07: mov rbx, 10       (48 c7 c3 0a 00 00 00) -> line 6
  // 0x0e: add rax, rbx      (48 01 d8)             -> line 7
  // 0x11: ret               (c3)                   -> line 8
  // 0x12: "Hi!\0" (data at 0x100012)
  const code = new Uint8Array([
    0x48, 0xc7, 0xc0, 0x2a, 0x00, 0x00, 0x00,
    0x48, 0xc7, 0xc3, 0x0a, 0x00, 0x00, 0x00,
    0x48, 0x01, 0xd8,
    0xc3,
    0x48, 0x69, 0x21, 0x00,
  ]);
  const addrToLine = {
    [CODE_ADDR + 0x0]: 5,
    [CODE_ADDR + 0x7]: 6,
    [CODE_ADDR + 0xe]: 7,
    [CODE_ADDR + 0x11]: 8,
  };
  const lineToAddr: Record<number, number> = {
    5: CODE_ADDR + 0x0,
    6: CODE_ADDR + 0x7,
    7: CODE_ADDR + 0xe,
    8: CODE_ADDR + 0x11,
  };
  const symbolMap: Record<string, number> = {
    main: CODE_ADDR + 0x0,
    msg: CODE_ADDR + 0x12,
  };

  let bpLines: number[] = [];
  const emu = new CpuEmulator();
  const makeCtx = () => ({
    emulator: emu,
    addressToLine: addrToLine,
    lineToAddr,
    symbolMap,
    breakpointLines: bpLines,
    setBreakpointLines: (next: number[]) => {
      bpLines = next;
    },
    resolveBreakpointAddresses: () =>
      new Set(bpLines.map((l) => lineToAddr[l]).filter((a): a is number => a !== undefined)),
  });

  try {
    await emu.load(code, { codeEndAddr: CODE_ADDR + 0x12 });

    // help
    assert.ok(executeGdbCommand("help", makeCtx()).output.includes("x/[N]"));

    // single instruction step (`ni`)
    const rNi = executeGdbCommand("ni", makeCtx());
    assert.equal(rNi.stateChanged, true);
    assert.ok(rNi.output.includes("line 6"));

    // print register (`p` and `p/x`)
    assert.equal(executeGdbCommand("p $rax", makeCtx()).output, "$rax = 42");
    assert.equal(executeGdbCommand("p/x $rax", makeCtx()).output, "$rax = 0x2a");

    // info registers, vector, float
    assert.ok(executeGdbCommand("i r rax rbx", makeCtx()).output.includes("RAX"));
    assert.ok(executeGdbCommand("i v", makeCtx()).output.includes("XMM0"));
    assert.ok(executeGdbCommand("i f", makeCtx()).output.includes("ST0"));

    // set register
    const rSet = executeGdbCommand("set $rax = 0x64", makeCtx());
    assert.equal(rSet.stateChanged, true);
    assert.equal(BigInt(emu.getRegisters().RAX!), 100n);

    // examine string & hex memory
    const rXs = executeGdbCommand("x/s msg", makeCtx());
    assert.ok(rXs.output.includes('"Hi!"'));
    const rXg = executeGdbCommand("x/2gx $rsp", makeCtx());
    assert.ok(rXg.output.includes("0x"));

    // breakpoints (`b`, `i b`, `c`, `d`)
    const rB = executeGdbCommand("b 8", makeCtx());
    assert.deepEqual(rB.breakpoints, [8]);
    assert.ok(executeGdbCommand("i b", makeCtx()).output.includes("line 8"));

    const rC = executeGdbCommand("c", makeCtx());
    assert.equal(rC.hitBreakpoint, true);
    assert.equal(rC.done, false);
    // RAX was set to 100, then RBX=10 added -> 110
    assert.equal(BigInt(emu.getRegisters().RAX!), 110n);

    const rD = executeGdbCommand("d 8", makeCtx());
    assert.deepEqual(rD.breakpoints, []);

    const rC2 = executeGdbCommand("c", makeCtx());
    assert.equal(rC2.done, true);

    // unknown command returns error
    assert.equal(executeGdbCommand("foobar", makeCtx()).isError, true);

    // unmapped memory reads return clean errors without throwing
    assert.equal(executeGdbCommand("x/4gx 0x0", makeCtx()).isError, true);
    assert.equal(executeGdbCommand("p/s 0x0", makeCtx()).isError, true);

    // p/s on literal hex address reads C string
    assert.ok(executeGdbCommand(`p/s 0x${(CODE_ADDR + 0x12).toString(16)}`, makeCtx()).output.includes('"Hi!"'));

    // 32-bit sub-registers and case-insensitive `b cmain` work in x64 mode
    assert.ok(executeGdbCommand("i r eax", makeCtx()).output.includes("EAX"));
    assert.ok(executeGdbCommand("p $eax", makeCtx()).output.includes("110"));
    assert.ok(executeGdbCommand("x/2wx $esp", makeCtx()).output.includes("0x"));
    assert.deepEqual(executeGdbCommand("b cmain", makeCtx()).breakpoints, [5]);
  } finally {
    emu.dispose();
  }
});
