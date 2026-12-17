import { expect, type Page } from "@playwright/test";

/**
 * Opens WebSASM with a clean slate and waits until the Monaco editor is mounted.
 */
export async function openWebSasm(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForSelector(".monaco-editor", { timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const m = (window as any).monaco;
      return Boolean(m?.editor?.getModels?.().length > 0);
    },
    { timeout: 30_000 }
  );
}

/**
 * Replaces the active Monaco editor model's text (the active tab is the last
 * focused / matching model; pass `tabId` like "editor-2" when multiple tabs exist).
 */
export async function setEditorCode(
  page: Page,
  code: string,
  tabId?: string
): Promise<void> {
  await page.evaluate(
    ({ nextCode, targetTabId }) => {
      const m = (window as any).monaco;
      const models = m.editor.getModels() as any[];
      const target = targetTabId
        ? models.find((mod) => String(mod.uri?.path ?? "").endsWith(`/${targetTabId}`))
        : models[models.length - 1];
      if (!target) {
        throw new Error(`No Monaco model found (targetTabId=${targetTabId ?? "active"})`);
      }
      target.setValue(nextCode);
    },
    { nextCode: code, targetTabId: tabId }
  );
}

export async function getEditorCode(page: Page, tabId?: string): Promise<string> {
  return page.evaluate((targetTabId) => {
    const m = (window as any).monaco;
    const models = m.editor.getModels() as any[];
    const target = targetTabId
      ? models.find((mod) => String(mod.uri?.path ?? "").endsWith(`/${targetTabId}`))
      : models[models.length - 1];
    return target ? target.getValue() : "";
  }, tabId);
}

export async function setStdin(page: Page, text: string): Promise<void> {
  const box = page.getByPlaceholder("Enter stdin values here (e.g. 15)...");
  await box.fill(text);
}

export function stdoutLocator(page: Page) {
  return page.locator("pre").first();
}

export async function expectBuildLogContains(
  page: Page,
  text: string | RegExp
): Promise<void> {
  // Build Log is the panel containing the "Clear" button with title "Clear Build Log"
  const logPanel = page.locator("div", {
    has: page.locator('button[title="Clear Build Log"]'),
  }).last();
  await expect(logPanel).toContainText(text);
}

export async function toggleBreakpointAtLine(
  page: Page,
  lineNumber: number
): Promise<void> {
  const lineEl = page
    .locator(".monaco-editor .line-numbers")
    .filter({ hasText: new RegExp(`^${lineNumber}$`) })
    .first();
  await lineEl.click();
}
