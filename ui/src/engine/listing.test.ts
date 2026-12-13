import assert from "node:assert/strict";
import test from "node:test";
import { CODE_ADDR } from "./constants.ts";
import { parseListing } from "./listing.ts";

test("parseListing maps top-level instructions and macro expansions to main.asm lines", () => {
  const sampleListing = [
    "     1                                  BITS 64",
    '     2                                  %include "io64.inc"',
    "     1                              <1> ",
    "     2                              <1> %macro ADD_VAL 2",
    "     3                              <1>     add %1, %2",
    "     4                              <1> %endmacro",
    "     3                                  ",
    "     4 00000000 B80F000000              mov rax, 15",
    "     5                                  ADD_VAL rax, 27",
    "     3 00000005 4883C01B            <1>  add %1, %2",
    "     6 00000009 50                      push rax",
    "     7 0000000A 5B                      pop rbx",
  ].join("\n");

  const map = parseListing(sampleListing);

  assert.deepEqual(map, {
    [CODE_ADDR + 0x0]: 4,
    [CODE_ADDR + 0x5]: 5,
    [CODE_ADDR + 0x9]: 6,
    [CODE_ADDR + 0xa]: 7,
  });
});

test("parseListing ignores non-byte lines inside nested macro expansions (<2>)", () => {
  const nestedListing = [
    "     1                                  BITS 64",
    '     2                                  %include "io64.inc"',
    "     4                                  GET_DEC 8, rax",
    "   247                              <2>  %if %2 != 1",
    "   259                              <2> ",
    "   260 00000000 9C                  <2>  pushfq",
    "   261 00000001 50                  <2>  push rax",
    "     5                                  NEWLINE",
    "   228 00000002 9C                  <1>  pushfq",
  ].join("\n");

  const map = parseListing(nestedListing);

  assert.deepEqual(map, {
    [CODE_ADDR + 0x0]: 4,
    [CODE_ADDR + 0x1]: 4,
    [CODE_ADDR + 0x2]: 5,
  });
});

test("parseListing handles cross-section relocation bytes like (00000000) inside macros", () => {
  const lst = [
    "    15                                      PRINT_STRING msg_dec",
    "   201 00000020 9C                  <1>  pushfq",
    "   212 00000023 488D3D(00000000)    <1>  lea rdi, [rel %1]",
    "   215 0000002A B805000000          <1>  mov rax, SYS_PRINT_STRING",
  ].join("\n");

  const map = parseListing(lst);

  assert.deepEqual(map, {
    [CODE_ADDR + 0x20]: 15,
    [CODE_ADDR + 0x23]: 15,
    [CODE_ADDR + 0x2a]: 15,
  });
});

test("parseListing handles empty listing", () => {
  assert.deepEqual(parseListing(""), {});
});
