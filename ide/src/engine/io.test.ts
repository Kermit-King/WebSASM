import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import {
  attachIoHook,
  formatHex,
  formatSignedDec,
  formatUnsignedDec,
  IO_SYSCALL,
  parseHex,
  parseSignedDec,
  parseUnsignedDec,
  StdinBuffer,
} from "./io.ts";

const require = createRequire(import.meta.url);
const MUnicorn = require("@alexaltea/unicorn-js");

test("format helpers handle signed, unsigned, and hex widths", () => {
  assert.equal(formatSignedDec(0xffn, 1), "-1");
  assert.equal(formatUnsignedDec(0xffn, 1), "255");
  assert.equal(formatHex(0xdeadbeefn, 4), "deadbeef");
  assert.equal(formatHex(0x1ffn, 1), "ff");
  assert.equal(formatUnsignedDec(-1n, 8), "18446744073709551615");
});

test("parse helpers validate and sign/width-normalize inputs", () => {
  assert.equal(parseSignedDec("-42", 8), -42n);
  assert.equal(parseSignedDec("255", 1), -1n);
  assert.equal(parseUnsignedDec("255", 1), 255n);
  assert.equal(parseHex("0x2A", 4), 42n);
  assert.equal(parseHex("ff", 1), 255n);
  assert.throws(() => parseSignedDec("abc", 4));
  assert.throws(() => parseUnsignedDec("-5", 4));
  assert.throws(() => parseHex("0xZZ", 4));
});

test("StdinBuffer reads tokens, chars, and null-terminated lines", () => {
  const stdin = new StdinBuffer("  -10  0xff\nHello, world!\r\n");
  assert.equal(stdin.readToken("GET_DEC"), "-10");
  assert.equal(stdin.readToken("GET_HEX"), "0xff");
  assert.equal(stdin.readChar(), 0x0a); // '\n'

  const line = stdin.readLineBytes(6); // max 5 chars + '\0'
  assert.deepEqual(
    Array.from(line),
    [..."Hello"].map((c) => c.charCodeAt(0)).concat(0)
  );
  assert.throws(() => stdin.readToken("GET_DEC"));
});

test("attachIoHook executes PRINT_* and GET_* syscalls inside Unicorn", async () => {
  const uc = await MUnicorn();
  const emu = new uc.Unicorn(uc.ARCH_X86, uc.MODE_64);
  const CODE_ADDR = 0x100000;
  const DATA_ADDR = 0x200000;

  try {
    emu.mem_map(CODE_ADDR, 0x2000, uc.PROT_ALL);
    emu.mem_map(DATA_ADDR, 0x2000, uc.PROT_READ | uc.PROT_WRITE);

    // Write "Hi!" + '\0' at DATA_ADDR
    emu.mem_write(DATA_ADDR, new Uint8Array([0x48, 0x69, 0x21, 0x00]));

    // Single `int 0x80` instruction (0xcd 0x80) we can re-run per syscall
    emu.mem_write(CODE_ADDR, new Uint8Array([0xcd, 0x80]));

    const output: string[] = [];
    const stdin = new StdinBuffer("-123 0x2a Z\nWebSASM\n");
    attachIoHook(uc, emu, {
      onStdout: (chunk) => output.push(chunk),
      stdin,
    });

    const invoke = (opcode: number, arg1 = 0n, arg2 = 0) => {
      emu.reg_write_i64(uc.X86_REG_RAX, BigInt(opcode));
      emu.reg_write_i64(uc.X86_REG_RDI, arg1);
      emu.reg_write_i64(uc.X86_REG_RSI, BigInt(arg2));
      emu.emu_start(CODE_ADDR, CODE_ADDR + 2, 0, 1);
    };

    invoke(IO_SYSCALL.PRINT_DEC, -42n, 8);
    invoke(IO_SYSCALL.PRINT_CHAR, 32n);
    invoke(IO_SYSCALL.PRINT_UDEC, 0xffn, 1);
    invoke(IO_SYSCALL.PRINT_CHAR, 32n);
    invoke(IO_SYSCALL.PRINT_HEX, 0x2an, 4);
    invoke(IO_SYSCALL.PRINT_CHAR, 32n);
    invoke(IO_SYSCALL.PRINT_STRING, BigInt(DATA_ADDR));
    invoke(IO_SYSCALL.NEWLINE);

    assert.equal(output.join(""), "-42 255 2a Hi!\n");

    invoke(IO_SYSCALL.GET_DEC, 0n, 8);
    assert.equal(emu.reg_read_i64(uc.X86_REG_RAX), -123n);

    invoke(IO_SYSCALL.GET_HEX, 0n, 4);
    assert.equal(emu.reg_read_i64(uc.X86_REG_RAX), 42n);

    invoke(IO_SYSCALL.GET_CHAR); // reads space ' '
    assert.equal(emu.reg_read_i64(uc.X86_REG_RAX), 32n);
    invoke(IO_SYSCALL.GET_CHAR); // reads 'Z'
    assert.equal(emu.reg_read_i64(uc.X86_REG_RAX), 90n);
    invoke(IO_SYSCALL.GET_CHAR); // reads '\n'
    assert.equal(emu.reg_read_i64(uc.X86_REG_RAX), 10n);

    const BUF_ADDR = DATA_ADDR + 0x100;
    invoke(IO_SYSCALL.GET_STRING, BigInt(BUF_ADDR), 16);
    const written = emu.mem_read(BUF_ADDR, 8) as Uint8Array;
    assert.equal(new TextDecoder().decode(written.subarray(0, 7)), "WebSASM");
    assert.equal(written[7], 0);
  } finally {
    emu.close();
  }
});
