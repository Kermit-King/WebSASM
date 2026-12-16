import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { CODE_ADDR, type ArchMode } from "./constants.ts";
import { CpuFault } from "./diagnostics.ts";
import { CpuEmulator } from "./emulator.ts";
import { buildLineToAddressMap, parseListing } from "./listing.ts";
import {
  GLOBAL_MARKER,
  parseGlobalExports,
  parseMapFile,
  resolveEntryAndBounds,
} from "./mapParser.ts";

const wasmDir = path.resolve(process.cwd(), "ide/public/wasm");
const io32Inc = fs.readFileSync(
  path.resolve(process.cwd(), "ide/src/engine/macros/io.inc"),
  "utf8"
);
const io64Inc = fs.readFileSync(
  path.resolve(process.cwd(), "ide/src/engine/macros/io64.inc"),
  "utf8"
);

function getNodeNasmFactory(): any {
  const g = globalThis as any;
  if (!g.createNasm) {
    g.require = createRequire(import.meta.url);
    g.__dirname = wasmDir;
    vm.runInThisContext(
      fs.readFileSync(path.join(wasmDir, "nasm.js"), "utf8")
    );
  }
  return g.createNasm;
}

async function assembleInNode(source: string, arch: ArchMode) {
  const createNasm = getNodeNasmFactory();
  const stderr: string[] = [];
  const nasm = await createNasm({
    locateFile: (file: string) => path.join(wasmDir, file),
    printErr: (line: string) => stderr.push(line),
  });

  const prelude = [
    arch === "x86" ? "BITS 32" : "BITS 64",
    `ORG 0x${CODE_ADDR.toString(16)}`,
    "[map all /out.map]",
    "[warning -pp-macro-redef-multi]",
    "%imacro global 1+",
    "  [warning push]",
    "  [warning +user]",
    `  %warning ${GLOBAL_MARKER} %1`,
    "  [warning pop]",
    "%endmacro",
    "[warning +pp-macro-redef-multi]",
    "",
  ].join("\n");

  nasm.FS.writeFile("/prelude.inc", prelude);
  nasm.FS.writeFile("/io.inc", io32Inc);
  nasm.FS.writeFile("/io64.inc", io64Inc);
  nasm.FS.writeFile("/main.asm", source);

  const exitCode = nasm.callMain([
    "-f",
    "bin",
    "-p",
    "/prelude.inc",
    "-l",
    "/out.lst",
    "/main.asm",
    "-o",
    "/out.bin",
  ]);
  // Emscripten sets process.exitCode when callMain returns non-zero in Node
  process.exitCode = 0;
  if (exitCode !== 0) {
    throw new Error(
      stderr.filter((l) => !l.includes(GLOBAL_MARKER)).join("\n")
    );
  }

  return {
    bytes: nasm.FS.readFile("/out.bin") as Uint8Array,
    listing: nasm.FS.readFile("/out.lst", { encoding: "utf8" }) as string,
    map: nasm.FS.readFile("/out.map", { encoding: "utf8" }) as string,
    globals: parseGlobalExports(stderr),
  };
}

test("x86 32-bit mode assembles and executes all io.inc macros end-to-end", async () => {
  const src = `
%include "io.inc"

section .data
    prefix db "Val=", 0
    buf    times 16 db 0

section .text
global CMAIN
CMAIN:
    GET_DEC 4, eax
    GET_UDEC 4, ebx
    GET_HEX 4, ecx
    GET_CHAR dl
    GET_STRING buf, 16

    PRINT_STRING prefix
    PRINT_DEC 4, eax
    PRINT_CHAR ','
    PRINT_UDEC 4, ebx
    PRINT_CHAR ','
    PRINT_HEX 4, ecx
    PRINT_CHAR ','
    PRINT_CHAR dl
    PRINT_CHAR ','
    PRINT_STRING buf
    NEWLINE

    xor eax, eax
    ret
`;

  const asm = await assembleInNode(src, "x86");
  const mapInfo = parseMapFile(asm.map);
  const { entryAddr, codeEndAddr } = resolveEntryAndBounds(
    mapInfo,
    asm.bytes.length,
    CODE_ADDR,
    asm.globals
  );

  let out = "";
  const emu = new CpuEmulator();
  try {
    await emu.load(asm.bytes, {
      arch: "x86",
      stdin: "-42 300 0x1a Zhello32\n",
      entryAddr,
      codeEndAddr,
      onStdout: (chunk) => {
        out += chunk;
      },
    });

    emu.run();
    assert.equal(emu.isDone(), true);
    assert.equal(out, "Val=-42,300,1a, ,Zhello32\n");

    const regs = emu.getRegisters();
    assert.equal(regs.EAX, "0x00000000");
    assert.equal(regs.RAX, undefined);
    assert.equal(emu.getXmmRegisters().length, 8);
  } finally {
    emu.dispose();
  }
});

test("x86 32-bit mode supports stepOverLine over 32-bit call/ret, breakpoints, and MISSING_RET", async () => {
  const src = `%include "io.inc"
section .text
global CMAIN
CMAIN:
    call add_ten
    PRINT_DEC 4, eax
    ret

add_ten:
    mov eax, 10
    ret
`;
  const asm = await assembleInNode(src, "x86");
  const mapInfo = parseMapFile(asm.map);
  const { entryAddr, codeEndAddr, sectionStarts } = resolveEntryAndBounds(
    mapInfo,
    asm.bytes.length,
    CODE_ADDR,
    asm.globals
  );
  const addrToLine = parseListing(asm.listing, CODE_ADDR, sectionStarts);
  const lineToAddr = buildLineToAddressMap(addrToLine);

  let out = "";
  const emu = new CpuEmulator();
  try {
    await emu.load(asm.bytes, {
      arch: "x86",
      entryAddr,
      codeEndAddr,
      onStdout: (c) => {
        out += c;
      },
    });

    // Step Over `call add_ten` (line 5) -> lands on line 6 (`PRINT_DEC`) with EAX=10
    assert.equal(emu.stepOverLine(addrToLine), false);
    assert.equal(addrToLine[emu.getRip()], 6);
    assert.equal(BigInt(emu.getRegisters().EAX!), 10n);

    // Continue to breakpoint on line 7 (`ret`)
    const bp = new Set([lineToAddr[7]!]);
    const r = emu.continueToBreakpoint(bp);
    assert.deepEqual(r, { done: false, hitBreakpoint: true });
    assert.equal(out, "10");

    // Step Over `ret` finishes cleanly
    assert.equal(emu.stepOverLine(addrToLine), true);
  } finally {
    emu.dispose();
  }

  // Missing `ret` in 32-bit mode throws MISSING_RET
  const noRetSrc = `%include "io.inc"
section .text
global CMAIN
CMAIN:
    mov eax, 123
`;
  const noRetAsm = await assembleInNode(noRetSrc, "x86");
  const noRetMap = parseMapFile(noRetAsm.map);
  const noRetBounds = resolveEntryAndBounds(
    noRetMap,
    noRetAsm.bytes.length,
    CODE_ADDR,
    noRetAsm.globals
  );
  const emu2 = new CpuEmulator();
  try {
    await emu2.load(noRetAsm.bytes, {
      arch: "x86",
      entryAddr: noRetBounds.entryAddr,
      codeEndAddr: noRetBounds.codeEndAddr,
    });
    assert.throws(
      () => emu2.run(),
      (e: unknown) => e instanceof CpuFault && e.info.kind === "MISSING_RET"
    );
  } finally {
    emu2.dispose();
  }
});

test("io.inc and io64.inc reject mismatched target architectures", async () => {
  await assert.rejects(
    () => assembleInNode('%include "io.inc"\nsection .text\nglobal CMAIN\nCMAIN:\n  ret\n', "x64"),
    /io\.inc requires 32-bit mode/i
  );
  await assert.rejects(
    () => assembleInNode('%include "io64.inc"\nsection .text\nglobal CMAIN\nCMAIN:\n  ret\n', "x86"),
    /io64\.inc requires 64-bit mode/i
  );
});
