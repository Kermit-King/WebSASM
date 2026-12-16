import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { CODE_ADDR, HEAP_ADDR, type ArchMode } from "./constants.ts";
import { CpuEmulator } from "./emulator.ts";
import { generateLibcPrelude } from "./libc.ts";
import { parseListing } from "./listing.ts";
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

async function assembleAndRun(
  source: string,
  arch: ArchMode,
  stdin = ""
): Promise<{ stdout: string; regs: Record<string, string>; emu: CpuEmulator; addrToLine: Record<number, number> }> {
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
    generateLibcPrelude(),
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
  process.exitCode = 0;

  if (exitCode !== 0) {
    throw new Error(
      stderr.filter((l) => !l.includes(GLOBAL_MARKER)).join("\n")
    );
  }

  const bytes = nasm.FS.readFile("/out.bin") as Uint8Array;
  const listing = nasm.FS.readFile("/out.lst", { encoding: "utf8" }) as string;
  const map = nasm.FS.readFile("/out.map", { encoding: "utf8" }) as string;
  const globals = parseGlobalExports(stderr);

  const mapInfo = parseMapFile(map);
  const { entryAddr, codeEndAddr, sectionStarts } = resolveEntryAndBounds(
    mapInfo,
    bytes.length,
    CODE_ADDR,
    globals
  );
  const addrToLine = parseListing(listing, CODE_ADDR, sectionStarts);

  let stdout = "";
  const emu = new CpuEmulator();
  await emu.load(bytes, {
    arch,
    stdin,
    entryAddr,
    codeEndAddr,
    onStdout: (chunk) => {
      stdout += chunk;
    },
  });
  emu.run();
  return { stdout, regs: emu.getRegisters(), emu, addrToLine };
}

test("x64 CEXTERN printf, scanf, puts, strings, heap, and math work end-to-end", async () => {
  const src = `
%include "io64.inc"

CEXTERN printf, scanf, puts, strlen, strcmp, strcpy, malloc, realloc, free, sqrt, pow

section .data
    scan_fmt db "%d %s %lf", 0
    out_fmt  db "n=%d s=%s len=%ld cmp=%d sq=%.2f pw=%.1f stack7=%d", 10, 0
    hello    db "Hi", 0
    world    db "World", 0
    exp2     dq 3.0

section .bss
    num_in   resd 1
    str_in   resb 32
    dbl_in   resq 1

section .text
global CMAIN
CMAIN:
    ; scanf("%d %s %lf", &num_in, str_in, &dbl_in)
    lea rdi, [rel scan_fmt]
    lea rsi, [rel num_in]
    lea rdx, [rel str_in]
    lea rcx, [rel dbl_in]
    xor eax, eax
    call scanf

    ; malloc + strcpy + realloc
    mov rdi, 16
    call malloc
    mov r12, rax
    mov rdi, r12
    lea rsi, [rel world]
    call strcpy
    mov rdi, r12
    mov rsi, 64
    call realloc
    mov r12, rax

    ; strlen(r12) -> r13
    mov rdi, r12
    call strlen
    mov r13, rax

    ; strcmp(r12, "World") -> r14 (should be 0)
    mov rdi, r12
    lea rsi, [rel world]
    call strcmp
    mov r14, rax

    ; sqrt(dbl_in) -> xmm0, pow(2.0, 3.0) -> xmm1
    movsd xmm0, [rel dbl_in]
    call sqrt
    movsd xmm2, xmm0

    movsd xmm0, [rel dbl_in] ; 9.0
    movsd xmm1, [rel exp2]   ; 3.0
    ; use sqrt(9)=3.0 and pow(3.0, 3.0)=27.0
    movsd xmm0, xmm2
    call pow
    movsd xmm1, xmm0
    movsd xmm0, xmm2

    ; printf with 6 int regs + 1 stack arg + 2 xmm regs
    push qword 77
    lea rdi, [rel out_fmt]
    movsxd rsi, dword [rel num_in]
    mov rdx, r12
    mov rcx, r13
    mov r8, r14
    mov r9, 77
    ; wait: out_fmt has 5 integer args after fmt (rsi, rdx, rcx, r8, r9) + 2 floats
    mov eax, 2
    call printf
    add rsp, 8

    mov rdi, r12
    call free

    lea rdi, [rel hello]
    call puts

    xor eax, eax
    ret
`;

  const { stdout, emu } = await assembleAndRun(src, "x64", "42 WebSASM 9.0\n");
  try {
    assert.equal(
      stdout,
      "n=42 s=World len=5 cmp=0 sq=3.00 pw=27.0 stack7=77\nHi\n"
    );
  } finally {
    emu.dispose();
  }
});

test("x64 printf reads 7th+ integer arguments from stack per System V AMD64 ABI", async () => {
  const src = `
%include "io64.inc"
extern printf
section .data
    fmt db "%d,%d,%d,%d,%d,%d,%d", 0
section .text
global CMAIN
CMAIN:
    push qword 7
    push qword 6
    lea rdi, [rel fmt]
    mov rsi, 1
    mov rdx, 2
    mov rcx, 3
    mov r8, 4
    mov r9, 5
    xor eax, eax
    call printf
    add rsp, 16
    xor eax, eax
    ret
`;
  const { stdout, emu } = await assembleAndRun(src, "x64");
  try {
    assert.equal(stdout, "1,2,3,4,5,6,7");
  } finally {
    emu.dispose();
  }
});

test("x86 32-bit CEXTERN printf, scanf, malloc, sqrt, and exit work via cdecl ABI", async () => {
  const src = `
%include "io.inc"

CEXTERN printf, scanf, malloc, free, sqrt, exit

section .data
    sfmt db "%d", 0
    pfmt db "x86=%d sq=%.1f ptr_ok=%d", 10, 0
    val9 dq 9.0

section .bss
    num  resd 1
    sq   resq 1

section .text
global CMAIN
CMAIN:
    ; scanf("%d", &num)
    push num
    push sfmt
    call scanf
    add esp, 8

    ; malloc(32)
    push dword 32
    call malloc
    add esp, 4
    mov ebx, eax
    ; check ptr >= HEAP_ADDR
    cmp ebx, 0x${HEAP_ADDR.toString(16)}
    setae cl
    movzx ecx, cl

    ; sqrt(9.0) -> returns in ST0
    push dword [val9 + 4]
    push dword [val9]
    call sqrt
    add esp, 8
    fstp qword [sq]

    ; printf(pfmt, num, sq, ecx)
    push ecx
    push dword [sq + 4]
    push dword [sq]
    push dword [num]
    push pfmt
    call printf
    add esp, 20

    push ebx
    call free
    add esp, 4

    ; exit(0) exits cleanly even without ret
    push dword 0
    call exit
`;

  const { stdout, emu } = await assembleAndRun(src, "x86", "123\n");
  try {
    assert.equal(stdout, "x86=123 sq=3.0 ptr_ok=1\n");
    assert.equal(emu.isDone(), true);
  } finally {
    emu.dispose();
  }
});

test("unsupported extern symbol fails assembly with a clear linker error", async () => {
  const src = `
%include "io64.inc"
CEXTERN totally_fake_function
section .text
global CMAIN
CMAIN:
    ret
`;
  await assert.rejects(
    () => assembleAndRun(src, "x64"),
    /unsupported extern symbol totally_fake_function/i
  );
});

test("CEXTERN abs and fabs assemble and execute, and x86 math pushes onto x87 stack", async () => {
  const src64 = `
%include "io64.inc"
CEXTERN abs, fabs, printf
section .data
    fmt db "abs=%d fabs=%.1f", 0
    negv dq -12.5
section .text
global CMAIN
CMAIN:
    mov rdi, -42
    call abs
    mov rsi, rax
    movsd xmm0, [rel negv]
    call fabs
    lea rdi, [rel fmt]
    mov eax, 1
    call printf
    xor eax, eax
    ret
`;
  const r64 = await assembleAndRun(src64, "x64");
  try {
    assert.equal(r64.stdout, "abs=42 fabs=12.5");
  } finally {
    r64.emu.dispose();
  }

  // x86 math return must push onto x87 stack without clobbering live ST0
  const src32 = `
%include "io.inc"
CEXTERN sqrt, printf
section .data
    v10 dq 10.0
    v16 dq 16.0
    fmt db "%.1f", 0
section .bss
    res resq 1
section .text
global CMAIN
CMAIN:
    fld qword [v10]
    push dword [v16 + 4]
    push dword [v16]
    call sqrt
    add esp, 8
    faddp st1, st0
    fstp qword [res]
    push dword [res + 4]
    push dword [res]
    push fmt
    call printf
    add esp, 12
    xor eax, eax
    ret
`;
  const r32 = await assembleAndRun(src32, "x86");
  try {
    assert.equal(r32.stdout, "14.0");
  } finally {
    r32.emu.dispose();
  }
});

test("stepIntoLine steps cleanly through CEXTERN calls, and allocator/memcpy guard invalid sizes", async () => {
  const srcStep = `%include "io64.inc"
CEXTERN printf
section .data
    msg db "ok", 0
section .text
global CMAIN
CMAIN:
    lea rdi, [rel msg]
    xor eax, eax
    call printf
    xor eax, eax
    ret
`;
  // Verify stepIntoLine does not fail with MISSING_RET on call printf
  const createNasm = getNodeNasmFactory();
  const stderr: string[] = [];
  const nasm = await createNasm({
    locateFile: (file: string) => path.join(wasmDir, file),
    printErr: (line: string) => stderr.push(line),
  });
  const prelude = [
    "BITS 64",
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
    generateLibcPrelude(),
    "",
  ].join("\n");
  nasm.FS.writeFile("/prelude.inc", prelude);
  nasm.FS.writeFile("/io64.inc", io64Inc);
  nasm.FS.writeFile("/main.asm", srcStep);
  assert.equal(
    nasm.callMain(["-f", "bin", "-p", "/prelude.inc", "-l", "/out.lst", "/main.asm", "-o", "/out.bin"]),
    0
  );
  const bytes = nasm.FS.readFile("/out.bin") as Uint8Array;
  const listing = nasm.FS.readFile("/out.lst", { encoding: "utf8" }) as string;
  const map = nasm.FS.readFile("/out.map", { encoding: "utf8" }) as string;
  const mapInfo = parseMapFile(map);
  const { entryAddr, codeEndAddr, sectionStarts } = resolveEntryAndBounds(
    mapInfo,
    bytes.length,
    CODE_ADDR,
    parseGlobalExports(stderr)
  );
  const addrToLine = parseListing(listing, CODE_ADDR, sectionStarts);
  let out = "";
  const emu = new CpuEmulator();
  try {
    await emu.load(bytes, {
      arch: "x64",
      entryAddr,
      codeEndAddr,
      onStdout: (c) => {
        out += c;
      },
    });
    let steps = 0;
    while (!emu.isDone() && steps < 20) {
      emu.stepIntoLine(addrToLine);
      steps++;
    }
    assert.equal(emu.isDone(), true);
    assert.equal(out, "ok");
  } finally {
    emu.dispose();
  }

  // Huge malloc/calloc return NULL instead of wrapping, and non-UTF-8 strlen + %e formatting work
  const srcEdge = `
%include "io64.inc"
CEXTERN malloc, calloc, strlen, printf
section .data
    raw  db 0xff, 0x00
    fval dq 1230.0
    fmt  db "m=%ld c=%ld len=%ld exp=%.2e", 0
section .text
global CMAIN
CMAIN:
    mov rdi, 0xffffffff
    call malloc
    mov r12, rax
    mov rdi, 0x10000000
    mov rsi, 16
    call calloc
    mov r13, rax
    lea rdi, [rel raw]
    call strlen
    mov r14, rax
    lea rdi, [rel fmt]
    mov rsi, r12
    mov rdx, r13
    mov rcx, r14
    movsd xmm0, [rel fval]
    mov eax, 1
    call printf
    xor eax, eax
    ret
`;
  const rEdge = await assembleAndRun(srcEdge, "x64");
  try {
    assert.equal(rEdge.stdout, "m=0 c=0 len=1 exp=1.23e+03");
  } finally {
    rEdge.emu.dispose();
  }

  // memcpy with -1 fails cleanly instead of hanging
  const srcMemcpyNeg = `
%include "io64.inc"
CEXTERN memcpy
section .data
    buf times 8 db 0
section .text
global CMAIN
CMAIN:
    lea rdi, [rel buf]
    lea rsi, [rel buf]
    mov rdx, -1
    call memcpy
    ret
`;
  await assert.rejects(() => assembleAndRun(srcMemcpyNeg, "x64"), /invalid length/i);
});
