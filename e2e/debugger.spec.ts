import { expect, test, type Page } from "@playwright/test";
import {
  expectBuildLogContains,
  getEditorCode,
  openWebSasm,
  setEditorCode,
  toggleBreakpointAtLine,
} from "./helpers";

function registersPanel(page: Page) {
  return page
    .locator("div")
    .filter({ has: page.getByRole("button", { name: "General", exact: true }) })
    .filter({ has: page.getByRole("button", { name: "XMM", exact: true }) })
    .filter({ has: page.locator("table") })
    .last();
}

function registerRow(page: Page, regName: string) {
  return registersPanel(page)
    .locator("tbody tr")
    .filter({
      has: page.locator("td:first-child", {
        hasText: new RegExp(`^${regName}$`),
      }),
    });
}

function watchAddForm(page: Page) {
  return page
    .locator("div")
    .filter({ has: page.getByPlaceholder("Variable or expression") })
    .filter({ has: page.getByRole("button", { name: "Add", exact: true }) })
    .last();
}

function watchRow(page: Page, expr: string) {
  const table = page.locator("table").filter({
    has: page.locator("th", { hasText: "Variable / Expr" }),
  });
  return table.locator("tbody tr").filter({
    has: page.locator("td:first-child", {
      hasText: new RegExp(`^${expr}$`),
    }),
  });
}

async function addWatch(
  page: Page,
  opts: {
    expr: string;
    kind: "smart" | "hex" | "bin" | "char" | "int" | "uint" | "float";
    size: "1" | "2" | "4" | "8";
    arraySize?: string;
    isAddress?: boolean;
  }
): Promise<void> {
  const form = watchAddForm(page);
  await form.getByPlaceholder("Variable or expression").fill(opts.expr);
  await form.locator('select[title="Kind"]').selectOption(opts.kind);
  await form.locator('select[title="Size"]').selectOption(opts.size);
  await form.getByPlaceholder("Array size").fill(opts.arraySize ?? "");
  await form.getByLabel("Addr").setChecked(Boolean(opts.isAddress));
  await form.getByRole("button", { name: "Add", exact: true }).click();
}

test.describe("WebSASM interactive debugger", () => {
  test("Debug opens Registers and Memory panels, inserts debug prologue, steps lines, and closes panels on finish", async ({
    page,
  }) => {
    await openWebSasm(page);

    const program = [
      '%include "io64.inc"',
      "",
      "section .text",
      "global CMAIN",
      "CMAIN:",
      "    mov rax, 10",
      "    add rax, 5",
      "    ret",
    ].join("\n");

    await setEditorCode(page, program);

    // Registers and Memory panels must not be visible before debugging starts.
    await expect(page.getByText("Registers", { exact: true })).toBeHidden();
    await expect(page.getByText("Memory & Watch", { exact: true })).toBeHidden();

    await page.locator('button[aria-label="Debug"]').click();

    // Debug button turns into Continue once the debug session is active.
    await expect(page.locator('button[aria-label="Continue"]')).toBeVisible();
    await expect(page.getByText("Registers", { exact: true })).toBeVisible();
    await expect(page.getByText("Memory & Watch", { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder("Variable or expression")).toBeVisible();

    // Debug auto-inserts the SASM frame-pointer prologue in the editor.
    await expect
      .poll(() => getEditorCode(page))
      .toContain("mov rbp, rsp ; for correct debugging");

    const raxRow = registerRow(page, "RAX");
    const ripRow = registerRow(page, "RIP");
    await expect(raxRow).toBeVisible();

    // Step Over line-by-line until RAX becomes 0x000000000000000f (15).
    const stepOverBtn = page.locator('button[aria-label="Step Over"]');
    for (let i = 0; i < 6; i++) {
      const hexVal = (await raxRow.locator("td").nth(1).innerText()).trim();
      if (hexVal === "0x000000000000000f") break;
      const prevRip = (await ripRow.locator("td").nth(1).innerText()).trim();
      await stepOverBtn.click();
      await expect(ripRow.locator("td").nth(1)).not.toHaveText(prevRip);
    }

    await expect(raxRow.locator("td").nth(1)).toHaveText("0x000000000000000f");
    await expect(raxRow.locator("td").nth(2)).toHaveText("15");

    // Continue to execute `ret` and finish execution cleanly.
    await page.locator('button[aria-label="Continue"]').click();

    await expectBuildLogContains(page, "Execution finished.");
    await expect(page.getByText("Registers", { exact: true })).toBeHidden();
    await expect(page.getByText("Memory & Watch", { exact: true })).toBeHidden();
    await expect(page.locator('button[aria-label="Debug"]')).toBeVisible();
  });

  test("Gutter breakpoint pauses execution on Continue and updates XMM and FPU tabs", async ({
    page,
  }) => {
    await openWebSasm(page);

    const program = [
      '%include "io64.inc"', // 1
      "", // 2
      "section .data", // 3
      "    val dq 3.5", // 4
      "", // 5
      "section .text", // 6
      "global CMAIN", // 7
      "CMAIN:", // 8
      "    movsd xmm0, [rel val]", // 9
      "    fld1", // 10
      "    nop", // 11 (shifted to line 12 when Debug inserts `mov rbp, rsp`)
      "    xor rax, rax", // 12
      "    ret", // 13
    ].join("\n");

    await setEditorCode(page, program);

    // Place a gutter breakpoint on the `nop` line (line 11 before prologue insertion).
    await toggleBreakpointAtLine(page, 11);
    await expect(page.locator(".monaco-editor .breakpoint-glyph")).toHaveCount(1);

    await page.locator('button[aria-label="Debug"]').click();

    const continueBtn = page.locator('button[aria-label="Continue"]');
    await expect(continueBtn).toBeVisible();
    await expect(continueBtn).toBeEnabled();

    await continueBtn.click();

    await expectBuildLogContains(page, "Hit breakpoint at line");
    await expect(continueBtn).toBeEnabled();

    // Verify XMM0 shows 3.5 in the XMM tab.
    await page.getByRole("button", { name: "XMM", exact: true }).click();
    const xmm0Row = registerRow(page, "XMM0");
    await expect(xmm0Row).toContainText("3.5");

    // Verify ST0 shows 1 in the FPU tab.
    await page.getByRole("button", { name: "FPU", exact: true }).click();
    const st0Row = registerRow(page, "ST0");
    await expect(st0Row.locator("td").nth(1)).toHaveText("1");
  });

  test("Memory & Watch inspects arrays, dereferences pointers with Addr, and errors on non-address", async ({
    page,
  }) => {
    await openWebSasm(page);

    const program = [
      '%include "io64.inc"',
      "",
      "section .data",
      "    nums dq 10, 20, 30",
      "    ptr dq nums",
      "    scalar dq 42",
      "",
      "section .text",
      "global CMAIN",
      "CMAIN:",
      "    mov rbp, rsp ; for correct debugging",
      "    nop",
      "    ret",
    ].join("\n");

    await setEditorCode(page, program);

    await page.locator('button[aria-label="Debug"]').click();
    await expect(page.locator('button[aria-label="Continue"]')).toBeVisible();
    await expect(page.getByPlaceholder("Variable or expression")).toBeVisible();

    // Array watch: nums (Int, q=8, array size 3) -> [10, 20, 30]
    await addWatch(page, {
      expr: "nums",
      kind: "int",
      size: "8",
      arraySize: "3",
      isAddress: false,
    });
    await expect(watchRow(page, "nums").locator("td").nth(1)).toHaveText(
      "[10, 20, 30]"
    );

    // Pointer dereference watch: ptr (Int, q=8, Addr checked) -> 10
    await addWatch(page, {
      expr: "ptr",
      kind: "int",
      size: "8",
      isAddress: true,
    });
    await expect(watchRow(page, "ptr").locator("td").nth(1)).toHaveText("10");

    // Non-address dereference watch: scalar (Int, q=8, Addr checked) -> Not a valid address
    await addWatch(page, {
      expr: "scalar",
      kind: "int",
      size: "8",
      isAddress: true,
    });
    await expect(watchRow(page, "scalar").locator("td").nth(1)).toHaveText(
      "Not a valid address"
    );
  });
});
