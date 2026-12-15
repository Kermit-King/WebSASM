import { createContext, useContext } from "react";
import type { AppTheme } from "../editor/nasmLanguage";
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

export const STARTER_CODE = `%include "io64.inc"

section .data
    msg_dec db "Result (dec): ", 0
    msg_hex db "Result (hex): 0x", 0
    bonus   dq 27

section .text
global CMAIN
CMAIN:
    GET_DEC 8, rax
    add rax, [bonus]

    PRINT_STRING msg_dec
    PRINT_DEC 8, rax
    NEWLINE

    PRINT_STRING msg_hex
    PRINT_HEX 8, rax
    NEWLINE

    xor rax, rax
    ret
`;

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

export const STORAGE_KEYS = {
  tabs: "websasm.tabs",
  activeTabId: "websasm.activeTabId",
  fileName: "websasm.fileName",
  code: "websasm.code",
  stdin: "websasm.stdin",
  theme: "websasm.theme",
} as const;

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

  const legacyCode = readStorage(STORAGE_KEYS.code, STARTER_CODE);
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
  breakpoints: number[]
): { source: string; breakpoints: number[]; inserted: boolean } {
  const lines = source.split("\n");
  const cmainIdx = lines.findIndex((line) =>
    /^\s*(?:CMAIN|main)\s*:/i.test(line)
  );
  if (cmainIdx === -1) {
    return { source, breakpoints, inserted: false };
  }

  for (let i = cmainIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith(";")) continue;
    if (/^mov\s+rbp\s*,\s*rsp\b/i.test(trimmed)) {
      return { source, breakpoints, inserted: false };
    }
    break;
  }

  const insertLineNum = cmainIdx + 2;
  lines.splice(cmainIdx + 1, 0, "    mov rbp, rsp ; for correct debugging");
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
