import { expect, test, type Page } from "@playwright/test";
import {
  expectBuildLogContains,
  getEditorCode,
  openWebSasm,
  setEditorCode,
} from "./helpers";

const GDB_PROGRAM = [
  '%include "io64.inc"',
  "section .data",
  '    msg db "HelloGDB", 0',
  "section .text",
  "global CMAIN",
  "CMAIN:",
  "    mov rbp, rsp",
  "    mov rax, 42",
  "    nop",
  "    xor rax, rax",
  "    ret",
].join("\n");

const GDB_RET_LINE =
  GDB_PROGRAM.split("\n").findIndex((line) => line.trim() === "ret") + 1;

const CUSTOM_TAB_CODE = [
  '%include "io64.inc"',
  "section .text",
  "global CMAIN",
  "CMAIN:",
  "    mov rax, 0x1337",
  "    ret",
].join("\n");

async function waitForEditorModel(page: Page, tabId: string): Promise<void> {
  await page.waitForFunction(
    (targetTabId) => {
      const m = (window as any).monaco;
      return Boolean(
        m?.editor
          ?.getModels?.()
          .some((mod: any) =>
            String(mod.uri?.path ?? "").endsWith(`/${targetTabId}`)
          )
      );
    },
    tabId,
    { timeout: 30_000 }
  );
}

async function runGdbCommand(page: Page, command: string) {
  const gdbOutput = page
    .locator("div", {
      has: page.locator('button[title="Clear GDB Console"]'),
    })
    .last();
  const gdbInput = page.getByPlaceholder(/i r \| x\/4gx/);

  await expect(gdbInput).toBeEnabled();
  const prevCount = await gdbOutput.locator("pre").count();

  await gdbInput.fill(command);
  await gdbInput.press("Enter");

  await expect(gdbOutput.locator("pre")).toHaveCount(prevCount + 1);
  await expect(gdbInput).toBeEnabled();
  return gdbOutput.locator("pre").last();
}

test("Debug Console (GDB) runs inspection, examine memory, register set, breakpoint sync, and stepping", async ({
  page,
}) => {
  await openWebSasm(page);
  await setEditorCode(page, GDB_PROGRAM, "editor-1");
  await expect(page.locator(".monaco-editor")).toContainText("HelloGDB");

  // Start debug session
  await page.locator('button[aria-label="Debug"]').click();

  // Activate the Debug Console (GDB) Dockview tab
  const gdbTab = page.locator(".dv-tab", { hasText: "Debug Console (GDB)" });
  await expect(gdbTab).toBeVisible();
  await gdbTab.click();

  // Wait until NASM + Unicorn finish loading the debug session
  const gdbInput = page.getByPlaceholder(/i r \| x\/4gx/);
  await expect(gdbInput).toBeVisible({ timeout: 30_000 });
  await expect(gdbInput).toBeEnabled({ timeout: 30_000 });

  // Step past `mov rbp, rsp` and `mov rax, 42`
  await runGdbCommand(page, "ni");
  await runGdbCommand(page, "ni");

  // Print RAX in hex
  const printOut = await runGdbCommand(page, "p/x $rax");
  await expect(printOut).toContainText("0x2a");

  // Examine null-terminated string symbol in .data
  const examineOut = await runGdbCommand(page, "x/s msg");
  await expect(examineOut).toContainText('"HelloGDB"');

  // Modify RAX via GDB and verify both GDB output and Registers panel update
  const setOut = await runGdbCommand(page, "set $rax = 0x64");
  await expect(setOut).toContainText("$rax = 0x64 (100)");

  const raxRow = page
    .locator("table")
    .filter({ hasText: "Hex" })
    .locator("tbody tr")
    .filter({ has: page.locator("td", { hasText: /^RAX$/ }) })
    .first();
  await expect(raxRow).toContainText("0x0000000000000064");

  // Unmapped memory read reports an error cleanly without closing debug panels
  const errOut = await runGdbCommand(page, "x/4gx 0x0");
  await expect(errOut).toContainText("Cannot access memory");
  await expect(gdbInput).toBeEnabled();
  await expect(raxRow).toBeVisible();

  // Setting a breakpoint via GDB syncs with the editor gutter glyph
  const bpOut = await runGdbCommand(page, `b ${GDB_RET_LINE}`);
  await expect(bpOut).toContainText(`Breakpoint set at line ${GDB_RET_LINE}`);
  await expect(page.locator(".monaco-editor .breakpoint-glyph")).toHaveCount(1);
});

test("Multi-tab workspace creates tabs, supports double-click rename, and auto-saves across reload", async ({
  page,
}) => {
  await openWebSasm(page);

  // Create a second tab
  await page.locator('button[aria-label="New"]').click();

  const newTabHeader = page.locator('[title="Double-click to rename"]', {
    hasText: "untitled-2.asm",
  });
  await expect(newTabHeader).toBeVisible();

  // Double-click tab title to rename to demo.asm
  await newTabHeader.locator("span", { hasText: "untitled-2.asm" }).dblclick();
  const renameInput = page.locator('[title="Double-click to rename"] input');
  await expect(renameInput).toBeVisible();
  await renameInput.fill("demo.asm");
  await renameInput.press("Enter");

  const demoTabHeader = page.locator('[title="Double-click to rename"]', {
    hasText: "demo.asm",
  });
  await expect(demoTabHeader).toBeVisible();
  await expect(
    page.locator('[title="Double-click to rename"]', {
      hasText: "untitled-2.asm",
    })
  ).toHaveCount(0);

  // Set custom code in the renamed tab and allow React/localStorage persistence to flush
  await waitForEditorModel(page, "editor-2");
  await setEditorCode(page, CUSTOM_TAB_CODE, "editor-2");
  await expect(page.locator(".monaco-editor:visible")).toContainText("0x1337");
  await page.waitForTimeout(300);

  // Reload and verify tab title and custom code are restored
  await page.reload();
  await page.waitForSelector(".monaco-editor", { timeout: 30_000 });
  await waitForEditorModel(page, "editor-2");

  await expect(
    page.locator('[title="Double-click to rename"]', { hasText: "demo.asm" })
  ).toBeVisible();
  await expect(
    page.locator('[title="Double-click to rename"]', { hasText: "main.asm" })
  ).toBeVisible();
  await expect(page.locator(".monaco-editor:visible")).toContainText("0x1337");
  await expect.poll(() => getEditorCode(page, "editor-2")).toBe(CUSTOM_TAB_CODE);
});

test("Theme toggle switches Light -> Dark and unlocks Hot Dog Stand after 7 rapid clicks", async ({
  page,
}) => {
  await openWebSasm(page);

  const html = page.locator("html");
  const toggleBtn = page.locator('button[aria-label="Toggle theme"]');

  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(toggleBtn).toContainText("Light");

  // 1st click: Light -> Dark
  await toggleBtn.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toggleBtn).toContainText("Dark");

  // 6 more rapid clicks (7 total within 3.5s): unlocks Hot Dog Stand
  for (let i = 0; i < 6; i++) {
    await toggleBtn.click();
  }
  await expect(html).toHaveAttribute("data-theme", "hotdog");
  await expect(toggleBtn).toContainText("Hot Dog");
  await expectBuildLogContains(page, "Hot Dog Stand");

  // One more click escapes Hot Dog Stand back to Light
  await toggleBtn.click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(toggleBtn).toContainText("Light");
});
