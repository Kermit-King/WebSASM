import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
import { parseListing } from "./listing.ts";
import { parseMapFile, resolveEntryAndBounds } from "./mapParser.ts";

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
