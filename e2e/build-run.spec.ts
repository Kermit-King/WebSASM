import { expect, test } from "@playwright/test";
import {
  expectBuildLogContains,
  openWebSasm,
  setEditorCode,
  setStdin,
  stdoutLocator,
} from "./helpers";

test.describe("WebSASM Build, Run, x86 Mode, CEXTERN, and Diagnostics", () => {
  test("x64 Build & Run executes io64.inc I/O macros and prints stdout", async ({
    page,
  }) => {
    await openWebSasm(page);

    const code = `%include "io64.inc"

section .data
    prefix db "Result: ", 0

section .text
global CMAIN
CMAIN:
    GET_DEC 8, rax
    add rax, 27
    PRINT_STRING prefix
    PRINT_DEC 8, rax
    NEWLINE
    xor rax, rax
    ret
`;

    await setEditorCode(page, code);
    await setStdin(page, "15");
    await page.locator('button[aria-label="Build and Run"]').click();

    await expectBuildLogContains(page, "Execution finished.");
    await expect(stdoutLocator(page)).toContainText("Result: 42");
  });

  test("x86 32-bit mode toggle assembles and runs io.inc programs", async ({
    page,
  }) => {
    await openWebSasm(page);

    const archSelect = page.locator('select[aria-label="Target architecture"]');
    await archSelect.selectOption("x86");
    await expect(archSelect).toHaveValue("x86");

    const code = `%include "io.inc"

section .text
global CMAIN
CMAIN:
    GET_DEC 4, eax
    PRINT_DEC 4, eax
    NEWLINE
    xor eax, eax
    ret
`;

    await setEditorCode(page, code);
    await setStdin(page, "123");
    await page.locator('button[aria-label="Build and Run"]').click();

    await expectBuildLogContains(page, "Execution finished.");
    await expect(stdoutLocator(page)).toContainText("123");
  });

  test("CEXTERN printf, malloc, and sqrt execute end-to-end in the browser worker", async ({
    page,
  }) => {
    await openWebSasm(page);

    const archSelect = page.locator('select[aria-label="Target architecture"]');
    await expect(archSelect).toHaveValue("x64");

    const code = `%include "io64.inc"

CEXTERN printf, malloc, free, sqrt

section .data
    val9 dq 9.0
    fmt  db "val=%d sqrt=%.1f", 10, 0

section .text
global CMAIN
CMAIN:
    mov rdi, 16
    call malloc
    mov r12, rax
    mov dword [r12], 42

    movsd xmm0, [rel val9]
    call sqrt

    lea rdi, [rel fmt]
    movsxd rsi, dword [r12]
    mov eax, 1
    call printf

    mov rdi, r12
    call free

    xor rax, rax
    ret
`;

    await setEditorCode(page, code);
    await page.locator('button[aria-label="Build and Run"]').click();

    await expectBuildLogContains(page, "Execution finished.");
    await expect(stdoutLocator(page)).toContainText("val=42 sqrt=3.0");
  });

  test("Strict global CMAIN linker check and runtime crash diagnostics appear in Build Log", async ({
    page,
  }) => {
    await openWebSasm(page);

    const clearLogBtn = page.locator('button[title="Clear Build Log"]');
    const buildBtn = page.locator('button[aria-label="Build"]');
    const buildAndRunBtn = page.locator('button[aria-label="Build and Run"]');

    // 1. Missing `global CMAIN` triggers strict linker check on Build
    const missingGlobalCode = `%include "io64.inc"

section .text
CMAIN:
    xor rax, rax
    ret
`;
    await clearLogBtn.click();
    await setEditorCode(page, missingGlobalCode);
    await buildBtn.click();
    await expectBuildLogContains(page, "undefined reference to 'main'");

    // 2. Divide-by-zero triggers Division error diagnostic with `xor rdx, rdx` hint
    const divZeroCode = `%include "io64.inc"

section .text
global CMAIN
CMAIN:
    xor rdx, rdx
    mov rax, 10
    xor rcx, rcx
    div rcx
    ret
`;
    await clearLogBtn.click();
    await setEditorCode(page, divZeroCode);
    await buildAndRunBtn.click();
    await expectBuildLogContains(page, "Division error");
    await expectBuildLogContains(page, "xor rdx, rdx");

    // 3. Falling off the end of CMAIN without `ret` triggers Missing `ret` diagnostic
    const missingRetCode = `%include "io64.inc"

section .text
global CMAIN
CMAIN:
    mov rax, 42
`;
    await clearLogBtn.click();
    await setEditorCode(page, missingRetCode);
    await buildAndRunBtn.click();
    await expectBuildLogContains(page, "Missing `ret`");
  });
});
