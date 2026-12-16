import { createContext, useContext } from "react";
import type { AppTheme } from "../editor/nasmLanguage";
import type { ArchMode, FpuState, XmmRegisterEntry } from "../engine/constants";
import type {
  WatchFormat,
  WatchRequest,
  WatchSize,
  WatchValue,
} from "../engine/memory";

export const NEW_FILE_TEMPLATE = `%include "io64.inc"

section .text
global CMAIN
CMAIN:
    ; start coding here
    xor rax, rax
    ret
`;

export const NEW_FILE_TEMPLATE_X86 = `%include "io.inc"

section .text
global CMAIN
CMAIN:
    ; start coding here
    xor eax, eax
    ret
`;

export function getNewFileTemplate(arch: ArchMode): string {
  return arch === "x86" ? NEW_FILE_TEMPLATE_X86 : NEW_FILE_TEMPLATE;
}

export interface EditorTab {
  id: string;
  fileName: string;
  code: string;
  breakpoints: number[];
}

export interface LogEntry {
  id: number;
  time: string;
  message: string;
  isError: boolean;
}

export interface GdbLogEntry {
  id: number;
  command: string;
  output: string;
  isError: boolean;
}

export const STORAGE_KEYS = {
  tabs: "websasm.tabs",
  activeTabId: "websasm.activeTabId",
  fileName: "websasm.fileName",
  code: "websasm.code",
  stdin: "websasm.stdin",
  theme: "websasm.theme",
  arch: "websasm.arch",
} as const;

export function loadInitialArch(): ArchMode {
  const saved = readStorage(STORAGE_KEYS.arch, "x64");
  return saved === "x86" ? "x86" : "x64";
}

export function loadInitialTheme(): AppTheme {
  const saved = readStorage(STORAGE_KEYS.theme, "light");
  if (saved === "light" || saved === "dark" || saved === "hotdog") {
    return saved;
  }
  return "light";
}

export function readStorage(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function loadInitialTabs(): EditorTab[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.tabs);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((t: any, idx: number) => ({
          id:
            typeof t.id === "string" && t.id.startsWith("editor-")
              ? t.id
              : `editor-${idx + 1}`,
          fileName:
            typeof t.fileName === "string" ? t.fileName : `main-${idx + 1}.asm`,
          code: typeof t.code === "string" ? t.code : NEW_FILE_TEMPLATE,
          breakpoints: Array.isArray(t.breakpoints)
            ? t.breakpoints.filter((n: unknown) => typeof n === "number")
            : [],
        }));
      }
    }
  } catch {
    // Fall through to legacy/default single tab
  }

  const defaultTemplate = getNewFileTemplate(loadInitialArch());
  const legacyCode = readStorage(STORAGE_KEYS.code, defaultTemplate);
  const legacyName = readStorage(STORAGE_KEYS.fileName, "main.asm");
  return [
    {
      id: "editor-1",
      fileName: legacyName,
      code: legacyCode,
      breakpoints: [],
    },
  ];
}

export function formatTimestamp(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function ensureDebugPrologue(
  source: string,
  breakpoints: number[],
  arch: ArchMode = "x64"
): { source: string; breakpoints: number[]; inserted: boolean } {
  const lines = source.split("\n");
  const cmainIdx = lines.findIndex((line) =>
    /^\s*(?:CMAIN|main)\s*:/i.test(line)
  );
  if (cmainIdx === -1) {
    return { source, breakpoints, inserted: false };
  }

  const prologueRe =
    arch === "x86"
      ? /^mov\s+ebp\s*,\s*esp\b/i
      : /^mov\s+rbp\s*,\s*rsp\b/i;
  const prologueLine =
    arch === "x86"
      ? "    mov ebp, esp ; for correct debugging"
      : "    mov rbp, rsp ; for correct debugging";

  const cmainLine = lines[cmainIdx]!;
  const labelMatch = cmainLine.match(/^(\s*(?:CMAIN|main)\s*:)(.*)$/i);
  const inlineRemainder = labelMatch?.[2]?.replace(/;.*$/, "").trim() ?? "";

  if (inlineRemainder) {
    if (prologueRe.test(inlineRemainder)) {
      return { source, breakpoints, inserted: false };
    }
    const insertLineNum = cmainIdx + 2;
    lines.splice(
      cmainIdx,
      1,
      labelMatch![1]!,
      prologueLine,
      `    ${labelMatch![2]!.trim()}`
    );
    const shiftedBreakpoints = breakpoints.map((line) =>
      line >= insertLineNum ? line + 2 : line
    );
    return {
      source: lines.join("\n"),
      breakpoints: shiftedBreakpoints,
      inserted: true,
    };
  }

  for (let i = cmainIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith(";")) continue;
    if (prologueRe.test(trimmed)) {
      return { source, breakpoints, inserted: false };
    }
    break;
  }

  const insertLineNum = cmainIdx + 2;
  lines.splice(cmainIdx + 1, 0, prologueLine);
  const shiftedBreakpoints = breakpoints.map((line) =>
    line >= insertLineNum ? line + 1 : line
  );

  return {
    source: lines.join("\n"),
    breakpoints: shiftedBreakpoints,
    inserted: true,
  };
}

export interface CpuContextValue {
  theme: AppTheme;
  tabs: EditorTab[];
  updateTabCode: (tabId: string, code: string) => void;
  renameTab: (tabId: string, newName: string) => void;
  registerTabEditor: (tabId: string, editor: any, monaco: any) => void;
  registers: Record<string, string>;
  xmmRegisters: XmmRegisterEntry[];
  fpuState: FpuState | null;
  watches: WatchRequest[];
  watchValues: WatchValue[];
  addWatch: (
    expr: string,
    size: WatchSize,
    format: WatchFormat,
    arraySize?: number,
    isAddress?: boolean
  ) => void;
  updateWatch: (
    id: string,
    patch: Partial<Pick<WatchRequest, "size" | "format" | "arraySize" | "isAddress">>
  ) => void;
  removeWatch: (id: string) => void;
  logs: LogEntry[];
  clearLogs: () => void;
  gdbLogs: GdbLogEntry[];
  runGdbCommand: (command: string) => void;
  clearGdbLogs: () => void;
  isDone: boolean;
  isRunning: boolean;
  stdin: string;
  setStdin: (stdin: string) => void;
  stdout: string;
}

export const CpuContext = createContext<CpuContextValue | null>(null);

export function useCpuContext(): CpuContextValue {
  const ctx = useContext(CpuContext);
  if (!ctx) {
    throw new Error("CpuContext must be used within CpuContext.Provider");
  }
  return ctx;
}
