import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
import { parseListing } from "./listing.ts";
import {
  parseGlobalExports,
  parseMapFile,
  resolveEntryAndBounds,
  validateEntryPoint,
} from "./mapParser.ts";

test("parseMapFile extracts section bounds and symbol addresses", () => {
  const sampleMap = `
-- Program origin -------------------------------------------------------------

00100000

-- Sections (summary) ---------------------------------------------------------

Vstart            Start             Stop              Length    Class     Name
          100000            100000            10005A  0000005A  progbits  .text
          10005C            10005C            10006B  0000000F  progbits  .data
          10006C            10006C            10008C  00000020  nobits    .bss

-- Sections (detailed) --------------------------------------------------------

-- Symbols --------------------------------------------------------------------

---- Section .text ------------------------------------------------------------

Real              Virtual           Name
          100000            100000  helper
          100010            100010  main

---- Section .data ------------------------------------------------------------

Real              Virtual           Name
          10005C            10005C  msg
          100063            100063  num
`;

  const info = parseMapFile(sampleMap);
  assert.equal(info.sections[".text"]?.vstart, 0x100000);
  assert.equal(info.sections[".text"]?.stop, 0x10005a);
  assert.equal(info.sections[".data"]?.vstart, 0x10005c);
  assert.equal(info.sections[".bss"]?.vstart, 0x10006c);
  assert.equal(info.symbols["helper"], 0x100000);
  assert.equal(info.symbols["main"], 0x100010);
  assert.equal(info.symbols["msg"], 0x10005c);

  const { entryAddr, codeEndAddr, sectionStarts } = resolveEntryAndBounds(
    info,
    0x6b,
    CODE_ADDR
  );
  assert.equal(entryAddr, 0x100010);
  assert.equal(codeEndAddr, 0x10005a);
  assert.equal(sectionStarts[".data"], 0x10005c);
  assert.equal(sectionStarts[".text"], 0x100000);
});

test("parseListing separates .data and .text offsets using sectionStarts", () => {
  const lst = [
    "     1                                  section .data",
    '     2 00000000 486900                      msg db "Hi", 0',
    "     3                                  section .text",
    "     4 00000000 4889E5                      mov rbp, rsp",
    "     5 00000003 C3                          ret",
  ].join("\n");

  const map = parseListing(lst, CODE_ADDR, {
    ".data": 0x10005c,
    ".text": 0x100000,
  });

  assert.equal(map[0x10005c], 2);
  assert.equal(map[0x100000], 4);
  assert.equal(map[0x100003], 5);
});

test("parseGlobalExports extracts symbols from NASM global warning lines", () => {
  const globals = parseGlobalExports([
    "/main.asm:3: warning: __WEBSASM_GLOBAL__ main [-w+user]",
    "/main.asm:4: warning: __WEBSASM_GLOBAL__ helper, worker:function hidden [-w+user]",
    "/main.asm:9: warning: unrelated user warning [-w+user]",
  ]);

  assert.deepEqual(Array.from(globals).sort(), ["helper", "main", "worker"]);
});

test("validateEntryPoint strictly requires both global main/CMAIN and label definition", () => {
  const withMain = {
    sections: {
      ".text": {
        name: ".text",
        vstart: CODE_ADDR,
        start: CODE_ADDR,
        stop: CODE_ADDR + 0x10,
        length: 0x10,
        className: "progbits",
      },
    },
    symbols: { main: CODE_ADDR + 4 },
    symbolSections: { main: ".text" },
  };
  const withoutMain = {
    ...withMain,
    symbols: { helper: CODE_ADDR },
    symbolSections: { helper: ".text" },
  };

  // Valid: both global main and main: label exist
  assert.equal(validateEntryPoint(withMain, new Set(["main"])), CODE_ADDR + 4);
  assert.equal(
    resolveEntryAndBounds(withMain, 0x10, CODE_ADDR, new Set(["main"])).entryAddr,
    CODE_ADDR + 4
  );

  // Missing global declaration
  assert.throws(
    () => validateEntryPoint(withMain, new Set()),
    /undefined reference to 'main'[\s\S]*not exported/i
  );

  // Declared global main, missing label
  assert.throws(
    () => validateEntryPoint(withoutMain, new Set(["main"])),
    /undefined reference to 'main'[\s\S]*no `CMAIN:`/i
  );

  // Used global CMAIN without %include "io64.inc"
  assert.throws(
    () => validateEntryPoint(withoutMain, new Set(["CMAIN"])),
    /undefined reference to 'main'[\s\S]*io64\.inc/i
  );

  // Used global CMAIN BEFORE %include "io64.inc" (main label exists, CMAIN unexpanded)
  assert.throws(
    () => validateEntryPoint(withMain, new Set(["CMAIN"])),
    /appeared before `%include "io64\.inc"`/i
  );

  // Defined CMAIN/main inside section .data instead of .text
  const mainInData = {
    sections: {
      ".text": withMain.sections[".text"],
      ".data": {
        name: ".data",
        vstart: CODE_ADDR + 0x10,
        start: CODE_ADDR + 0x10,
        stop: CODE_ADDR + 0x20,
        length: 0x10,
        className: "progbits",
      },
    },
    symbols: { main: CODE_ADDR + 0x10 },
    symbolSections: { main: ".data" },
  };
  assert.throws(
    () => validateEntryPoint(mainInData, new Set(["main"])),
    /must be defined in `section \.text` \(found in `section \.data`\)/i
  );

  // Empty .text (length 0) with non-empty .data must keep codeEndAddr at .text.stop
  const emptyTextWithData = {
    sections: {
      ".text": {
        name: ".text",
        vstart: CODE_ADDR,
        start: CODE_ADDR,
        stop: CODE_ADDR,
        length: 0,
        className: "progbits",
      },
      ".data": {
        name: ".data",
        vstart: CODE_ADDR,
        start: CODE_ADDR,
        stop: CODE_ADDR + 6,
        length: 6,
        className: "progbits",
      },
    },
    symbols: { main: CODE_ADDR, msg: CODE_ADDR },
    symbolSections: { main: ".text", msg: ".data" },
  };
  const emptyBounds = resolveEntryAndBounds(
    emptyTextWithData,
    6,
    CODE_ADDR,
    new Set(["main"])
  );
  assert.equal(emptyBounds.entryAddr, CODE_ADDR);
  assert.equal(emptyBounds.codeEndAddr, CODE_ADDR);

  // Neither global nor label
  assert.throws(
    () => validateEntryPoint(withoutMain, new Set()),
    /undefined reference to 'main'[\s\S]*No `global CMAIN`/i
  );
});
