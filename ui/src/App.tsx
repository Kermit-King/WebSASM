import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import {
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import type { WorkerCommand, WorkerResponse } from "./engine/constants";
import type {
  WatchFormat,
  WatchRequest,
  WatchSize,
  WatchValue,
} from "./engine/memory";
import {
  NASM_LANGUAGE_ID,
  registerNasmLanguage,
  WEBSASM_THEME_ID,
} from "./editor/nasmLanguage";
import fileIcon from "./assets/icons/file.png";
import openIcon from "./assets/icons/open.png";
import exportIcon from "./assets/icons/export.png";
import undoIcon from "./assets/icons/undo.png";
import redoIcon from "./assets/icons/redo.png";
import cutIcon from "./assets/icons/cut.png";
import copyIcon from "./assets/icons/copy.png";
import pasteIcon from "./assets/icons/paste.png";
import buildIcon from "./assets/icons/build.png";
import buildRunIcon from "./assets/icons/build_run.png";
import debugIcon from "./assets/icons/debug.png";
import continueIcon from "./assets/icons/continue.png";
import stepOverIcon from "./assets/icons/step_on.png";
import stepIntoIcon from "./assets/icons/step_in.png";
import stopIcon from "./assets/icons/stop.png";

const NEW_FILE_TEMPLATE = `%include "io64.inc"

section .text
global CMAIN
CMAIN:
    ; start coding here
    xor rax, rax
    ret
`;

interface EditorTab {
  id: string;
  fileName: string;
  code: string;
  breakpoints: number[];
}

const STORAGE_KEYS = {
  tabs: "websasm.tabs",
  activeTabId: "websasm.activeTabId",
  fileName: "websasm.fileName",
  code: "websasm.code",
  stdin: "websasm.stdin",
} as const;

function readStorage(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function loadInitialTabs(): EditorTab[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.tabs);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((t: any, idx: number) => ({
          id: typeof t.id === "string" && t.id.startsWith("editor-") ? t.id : `editor-${idx + 1}`,
          fileName: typeof t.fileName === "string" ? t.fileName : `main-${idx + 1}.asm`,
          code: typeof t.code === "string" ? t.code : NEW_FILE_TEMPLATE,
          breakpoints: Array.isArray(t.breakpoints) ? t.breakpoints.filter((n: unknown) => typeof n === "number") : [],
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

const STARTER_CODE = `%include "io64.inc"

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

interface LogEntry {
  id: number;
  time: string;
  message: string;
  isError: boolean;
}

function formatTimestamp(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function ensureDebugPrologue(
  source: string,
  breakpoints: number[]
): { source: string; breakpoints: number[]; inserted: boolean } {
  const lines = source.split("\n");
  const cmainIdx = lines.findIndex((line) => /^\s*(?:CMAIN|main)\s*:/i.test(line));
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

interface CpuContextValue {
  tabs: EditorTab[];
  updateTabCode: (tabId: string, code: string) => void;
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

const CpuContext = createContext<CpuContextValue | null>(null);

function useCpuContext(): CpuContextValue {
  const ctx = useContext(CpuContext);
  if (!ctx) throw new Error("CpuContext must be used within CpuContext.Provider");
  return ctx;
}

function EditorPanel(props: IDockviewPanelProps<{ tabId?: string }>) {
  const { tabs, updateTabCode, registerTabEditor } = useCpuContext();
  const tabId = props.params?.tabId ?? props.api.id;
  const tab = tabs.find((t) => t.id === tabId);

  if (!tab) return null;

  return (
    <Editor
      height="100%"
      path={tab.id}
      defaultLanguage={NASM_LANGUAGE_ID}
      theme={WEBSASM_THEME_ID}
      beforeMount={registerNasmLanguage}
      value={tab.code}
      onMount={(editor, monaco) => registerTabEditor(tab.id, editor, monaco)}
      onChange={(val) => updateTabCode(tab.id, val ?? "")}
      options={{
        minimap: { enabled: false },
        fontSize: 14,
        glyphMargin: false,
        folding: false,
        showFoldingControls: "never",
        lineDecorationsWidth: 20,
        lineNumbersMinChars: 3,
      }}
    />
  );
}

function RegistersPanel(_props: IDockviewPanelProps) {
  const { registers } = useCpuContext();
  const prevRegsRef = useRef<Record<string, string>>({});
  const prevRegs = prevRegsRef.current;

  useEffect(() => {
    prevRegsRef.current = registers;
  }, [registers]);

  return (
    <div style={{ padding: "12px", fontFamily: "monospace", color: "#e5e7eb", overflowY: "auto", height: "100%", boxSizing: "border-box" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
        <thead>
          <tr style={{ borderBottom: "1px solid #374151", textAlign: "left", color: "#9ca3af" }}>
            <th style={{ paddingBottom: "6px" }}>Reg</th>
            <th style={{ paddingBottom: "6px" }}>Hex</th>
            <th style={{ paddingBottom: "6px" }}>Dec</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(registers).map(([name, hexVal]) => {
            const changed = prevRegs[name] !== undefined && prevRegs[name] !== hexVal;
            return (
              <tr
                key={name}
                style={{
                  borderBottom: "1px solid #1f2937",
                  color: changed ? "#fde047" : undefined,
                }}
              >
                <td style={{ padding: "4px 6px 4px 0", fontWeight: "bold", color: changed ? "#fde047" : "#60a5fa" }}>
                  {name}
                </td>
                <td style={{ paddingRight: "8px" }}>{hexVal}</td>
                <td>{BigInt(hexVal).toString(10)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LogPanel() {
  const { logs, clearLogs } = useCpuContext();
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [logs]);

  return (
    <div
      style={{
        position: "relative",
        height: "100%",
        overflowY: "auto",
        padding: "10px 12px",
        boxSizing: "border-box",
        fontFamily: "monospace",
        fontSize: "13px",
      }}
    >
      <button
        onClick={clearLogs}
        style={{
          position: "sticky",
          top: 0,
          float: "right",
          fontSize: "11px",
          padding: "2px 8px",
          opacity: 0.8,
        }}
        title="Clear Build Log"
      >
        Clear
      </button>
      {logs.map((entry) => (
        <div
          key={entry.id}
          style={{
            marginBottom: "4px",
            whiteSpace: "pre-wrap",
            color: entry.isError ? "#f87171" : "#34d399",
          }}
        >
          <span style={{ color: "#64748b", marginRight: "8px" }}>[{entry.time}]</span>
          {entry.message}
        </div>
      ))}
      <div ref={bottomRef} />
    </div>
  );
}

function ConsolePanel() {
  const { stdin, setStdin, stdout } = useCpuContext();
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        padding: "10px 12px",
        gap: "10px",
        boxSizing: "border-box",
        fontFamily: "monospace",
        fontSize: "13px",
        color: "#e5e7eb",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <label style={{ color: "#9ca3af", marginBottom: "4px", fontSize: "12px" }}>
          Input (stdin — loaded on Build &amp; Reset)
        </label>
        <textarea
          value={stdin}
          onChange={(e) => setStdin(e.target.value)}
          placeholder="Enter stdin values here (e.g. 15)..."
          style={{
            flex: 1,
            resize: "none",
            background: "#0b1120",
            color: "#e5e7eb",
            border: "1px solid #334155",
            borderRadius: "4px",
            padding: "8px",
            fontFamily: "monospace",
            fontSize: "13px",
          }}
        />
      </div>
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <div style={{ color: "#9ca3af", marginBottom: "4px", fontSize: "12px" }}>
          Output (stdout)
        </div>
        <pre
          style={{
            flex: 1,
            margin: 0,
            padding: "8px",
            overflowY: "auto",
            background: "#0b1120",
            border: "1px solid #334155",
            borderRadius: "4px",
            color: stdout ? "#f8fafc" : "#64748b",
            whiteSpace: "pre-wrap",
          }}
        >
          {stdout || "(no output yet)"}
        </pre>
      </div>
    </div>
  );
}

function MemoryPanel() {
  const {
    watches,
    watchValues,
    addWatch,
    updateWatch,
    removeWatch,
  } = useCpuContext();
  const [exprInput, setExprInput] = useState("");
  const [sizeInput, setSizeInput] = useState<WatchSize>(4);
  const [formatInput, setFormatInput] = useState<WatchFormat>("smart");
  const [arraySizeInput, setArraySizeInput] = useState<string>("");
  const [isAddressInput, setIsAddressInput] = useState<boolean>(false);

  const prevWatchRef = useRef<Record<string, string>>({});
  const prevWatchMap = prevWatchRef.current;
  useEffect(() => {
    const next: Record<string, string> = {};
    for (const w of watchValues) next[w.id] = w.value;
    prevWatchRef.current = next;
  }, [watchValues]);

  const watchValueById = new Map(watchValues.map((w) => [w.id, w]));

  const handleAdd = () => {
    const trimmed = exprInput.trim();
    if (!trimmed) return;
    const parsedArraySize = Math.max(1, parseInt(arraySizeInput, 10) || 1);
    addWatch(trimmed, sizeInput, formatInput, parsedArraySize, isAddressInput);
    setExprInput("");
    setArraySizeInput("");
  };

  return (
    <div
      style={{
        padding: "10px 12px",
        fontFamily: "monospace",
        fontSize: "12px",
        color: "#e5e7eb",
        overflowY: "auto",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "4px",
            marginBottom: "8px",
            fontSize: "11px",
            color: "#9ca3af",
          }}
        >
          <input
            type="text"
            value={exprInput}
            onChange={(e) => setExprInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAdd();
            }}
            placeholder="Variable or expression"
            style={{
              flex: "1 1 120px",
              minWidth: "100px",
              background: "#0b1120",
              color: "#e5e7eb",
              border: "1px solid #334155",
              borderRadius: "4px",
              padding: "3px 6px",
              fontFamily: "monospace",
              fontSize: "12px",
            }}
          />
          <select
            value={formatInput}
            onChange={(e) => setFormatInput(e.target.value as WatchFormat)}
            title="Kind"
            style={{
              background: "#0b1120",
              color: "#e5e7eb",
              border: "1px solid #334155",
              borderRadius: "4px",
              padding: "2px 4px",
              fontSize: "11px",
            }}
          >
            <option value="smart">Smart</option>
            <option value="hex">Hex</option>
            <option value="bin">Bin</option>
            <option value="char">Char</option>
            <option value="int">Int</option>
            <option value="uint">UInt</option>
            <option value="float">Float</option>
          </select>
          <select
            value={sizeInput}
            onChange={(e) => setSizeInput(Number(e.target.value) as WatchSize)}
            title="Size"
            style={{
              background: "#0b1120",
              color: "#e5e7eb",
              border: "1px solid #334155",
              borderRadius: "4px",
              padding: "2px 4px",
              fontSize: "11px",
            }}
          >
            <option value={4}>d</option>
            <option value={2}>w</option>
            <option value={1}>b</option>
            <option value={8}>q</option>
          </select>
          <input
            type="text"
            inputMode="numeric"
            value={arraySizeInput}
            onChange={(e) => setArraySizeInput(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAdd();
            }}
            placeholder="Array size"
            title="Array size"
            style={{
              width: "72px",
              background: "#0b1120",
              color: "#e5e7eb",
              border: "1px solid #334155",
              borderRadius: "4px",
              padding: "2px 4px",
              fontSize: "11px",
            }}
          />
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: "2px", cursor: "pointer" }}
            title="Check to dereference expression as a memory address"
          >
            <input
              type="checkbox"
              checked={isAddressInput}
              onChange={(e) => setIsAddressInput(e.target.checked)}
            />
            Addr
          </label>
          <button onClick={handleAdd} style={{ padding: "2px 8px", fontSize: "11px" }}>
            Add
          </button>
        </div>

        {watches.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #374151", textAlign: "left", color: "#9ca3af" }}>
                <th style={{ paddingBottom: "4px", paddingRight: "6px" }}>Variable / Expr</th>
                <th style={{ paddingBottom: "4px", paddingRight: "6px" }}>Value</th>
                <th style={{ paddingBottom: "4px" }}>Type</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {watches.map((req) => {
                const res = watchValueById.get(req.id);
                const changed =
                  res !== undefined &&
                  !res.error &&
                  prevWatchMap[req.id] !== undefined &&
                  prevWatchMap[req.id] !== res.value;
                return (
                  <tr
                    key={req.id}
                    style={{
                      borderBottom: "1px solid #1f2937",
                      verticalAlign: "top",
                      color: changed ? "#fde047" : undefined,
                    }}
                  >
                    <td
                      style={{ padding: "5px 6px 5px 0", fontWeight: "bold", color: "#60a5fa" }}
                      title={res?.address ?? undefined}
                    >
                      {req.expr}
                    </td>
                    <td style={{ padding: "5px 6px 5px 0", wordBreak: "break-all" }}>
                      {res?.error ? (
                        <span style={{ color: "#f87171" }}>{res.error}</span>
                      ) : (
                        res?.value ?? "—"
                      )}
                    </td>
                    <td style={{ padding: "4px 4px 4px 0" }}>
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px" }}>
                        <select
                          value={req.format}
                          onChange={(e) =>
                            updateWatch(req.id, { format: e.target.value as WatchFormat })
                          }
                          title="Kind"
                          style={{
                            background: "#0b1120",
                            color: "#cbd5e1",
                            border: "1px solid #334155",
                            borderRadius: "3px",
                            fontSize: "11px",
                            padding: "1px 2px",
                          }}
                        >
                          <option value="smart">Smart</option>
                          <option value="hex">Hex</option>
                          <option value="bin">Bin</option>
                          <option value="char">Char</option>
                          <option value="int">Int</option>
                          <option value="uint">UInt</option>
                          <option value="float">Float</option>
                        </select>
                        <select
                          value={req.size}
                          onChange={(e) =>
                            updateWatch(req.id, { size: Number(e.target.value) as WatchSize })
                          }
                          title="Size"
                          style={{
                            background: "#0b1120",
                            color: "#cbd5e1",
                            border: "1px solid #334155",
                            borderRadius: "3px",
                            fontSize: "11px",
                            padding: "1px 2px",
                          }}
                        >
                          <option value={4}>d</option>
                          <option value={2}>w</option>
                          <option value={1}>b</option>
                          <option value={8}>q</option>
                        </select>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={req.arraySize > 1 ? String(req.arraySize) : ""}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, "");
                            updateWatch(req.id, {
                              arraySize: Math.max(1, parseInt(digits, 10) || 1),
                            });
                          }}
                          placeholder="Array size"
                          title="Array size"
                          style={{
                            width: "68px",
                            background: "#0b1120",
                            color: "#cbd5e1",
                            border: "1px solid #334155",
                            borderRadius: "3px",
                            fontSize: "11px",
                            padding: "1px 3px",
                          }}
                        />
                        <label
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "2px",
                            fontSize: "11px",
                            color: "#9ca3af",
                            cursor: "pointer",
                          }}
                          title="Treat expression as memory address"
                        >
                          <input
                            type="checkbox"
                            checked={req.isAddress}
                            onChange={(e) =>
                              updateWatch(req.id, { isAddress: e.target.checked })
                            }
                          />
                          Addr
                        </label>
                      </div>
                    </td>
                    <td style={{ textAlign: "right", paddingTop: "4px" }}>
                      <button
                        onClick={() => removeWatch(req.id)}
                        title="Remove watch"
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "#94a3b8",
                          cursor: "pointer",
                          padding: "0 4px",
                        }}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const dockviewComponents = {
  editorPanel: EditorPanel,
  registersPanel: RegistersPanel,
  memoryPanel: MemoryPanel,
  logPanel: LogPanel,
  consolePanel: ConsolePanel,
};

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const dockviewApiRef = useRef<DockviewReadyEvent["api"] | null>(null);
  const editorsMapRef = useRef<Map<string, any>>(new Map());
  const activeDecorationsMapRef = useRef<Map<string, any>>(new Map());
  const bpDecorationsMapRef = useRef<Map<string, any>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const initialTabsRef = useRef<EditorTab[] | null>(null);
  if (initialTabsRef.current === null) {
    initialTabsRef.current = loadInitialTabs();
  }
  const initialTabs = initialTabsRef.current;

  const logIdRef = useRef(1);
  const watchIdRef = useRef(1);
  const nextTabNumRef = useRef(
    Math.max(
      1,
      ...initialTabs.map((t) => parseInt(t.id.replace("editor-", ""), 10) || 1)
    ) + 1
  );

  const [tabs, setTabs] = useState<EditorTab[]>(initialTabs);
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    const savedActive = readStorage(STORAGE_KEYS.activeTabId, "");
    return initialTabs.some((t) => t.id === savedActive)
      ? savedActive
      : (initialTabs[0]?.id ?? "editor-1");
  });
  const [debugTabId, setDebugTabId] = useState<string | null>(null);
  const [stdin, setStdin] = useState(() =>
    readStorage(STORAGE_KEYS.stdin, "15\n")
  );
  const [stdout, setStdout] = useState("");
  const [registers, setRegisters] = useState<Record<string, string>>({});
  const [watches, setWatches] = useState<WatchRequest[]>([]);
  const [watchValues, setWatchValues] = useState<WatchValue[]>([]);
  const [currentLine, setCurrentLine] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>(() => [
    {
      id: 0,
      time: formatTimestamp(),
      message: "Click 'Build & Run' or 'Debug' to start.",
      isError: false,
    },
  ]);
  const [isDone, setIsDone] = useState(true);
  const [isRunning, setIsRunning] = useState(false);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const updateTabCode = useCallback((tabId: string, nextCode: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, code: nextCode } : t))
    );
  }, []);

  const appendLog = useCallback((message: string, isError = false) => {
    const id = logIdRef.current++;
    const time = formatTimestamp();
    setLogs((prev) => [...prev, { id, time, message, isError }]);
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const addWatch = useCallback(
    (
      expr: string,
      size: WatchSize,
      format: WatchFormat,
      arraySize = 1,
      isAddress = false
    ) => {
      const id = `w-${watchIdRef.current++}`;
      setWatches((prev) => [
        ...prev,
        { id, expr, size, format, arraySize, isAddress },
      ]);
    },
    []
  );

  const updateWatch = useCallback(
    (
      id: string,
      patch: Partial<Pick<WatchRequest, "size" | "format" | "arraySize" | "isAddress">>
    ) => {
      setWatches((prev) =>
        prev.map((w) => (w.id === id ? { ...w, ...patch } : w))
      );
    },
    []
  );

  const removeWatch = useCallback((id: string) => {
    setWatches((prev) => prev.filter((w) => w.id !== id));
  }, []);

  const hideDebugPanels = useCallback(() => {
    const api = dockviewApiRef.current;
    if (!api) return;
    for (const id of ["memory", "registers"]) {
      const panel = api.getPanel(id);
      if (panel) {
        api.removePanel(panel);
      }
    }
  }, []);

  const spawnWorker = useCallback(() => {
    workerRef.current?.terminate();

    const worker = new Worker(
      new URL("./worker/cpu.worker.ts", import.meta.url),
      { type: "module" }
    );

    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.type === "OUTPUT") {
        setStdout((prev) => prev + msg.text);
        return;
      }

      setIsRunning(false);
      if (msg.type === "BUILT") {
        appendLog(`Build succeeded (${msg.byteCount} bytes).`);
      } else if (msg.type === "STATE") {
        setRegisters(msg.registers);
        setWatchValues(msg.watchValues);
        setCurrentLine(msg.currentLine);
        setIsDone(msg.done);
        if (msg.done) {
          hideDebugPanels();
          appendLog("Execution finished.");
        } else if (msg.hitBreakpoint && msg.currentLine !== null) {
          appendLog(`Hit breakpoint at line ${msg.currentLine}.`);
        }
      } else if (msg.type === "ERROR") {
        setIsDone(true);
        hideDebugPanels();
        appendLog(msg.message, true);
      }
    };

    worker.onerror = (err) => {
      setIsRunning(false);
      setIsDone(true);
      hideDebugPanels();
      appendLog(`Worker error: ${err.message}`, true);
    };

    workerRef.current = worker;
    return worker;
  }, [appendLog, hideDebugPanels]);

  useEffect(() => {
    const worker = spawnWorker();
    return () => {
      worker.terminate();
    };
  }, [spawnWorker]);

  // Highlight the current executing line in the tab currently being debugged
  useEffect(() => {
    for (const [tabId, editor] of editorsMapRef.current.entries()) {
      let collection = activeDecorationsMapRef.current.get(tabId);
      if (!collection) {
        collection = editor.createDecorationsCollection([]);
        activeDecorationsMapRef.current.set(tabId, collection);
      }

      if (tabId === debugTabId && currentLine && !isDone) {
        collection.set([
          {
            range: {
              startLineNumber: currentLine,
              startColumn: 1,
              endLineNumber: currentLine,
              endColumn: 1,
            },
            options: {
              isWholeLine: true,
              className: "active-instruction-line",
            },
          },
        ]);
      } else {
        collection.clear();
      }
    }
  }, [currentLine, isDone, debugTabId]);

  // Render per-tab breakpoint dots and sync active/debug tab's breakpoints with worker
  const renderTabBreakpoints = useCallback((tabId: string, lines: number[]) => {
    const editor = editorsMapRef.current.get(tabId);
    if (!editor) return;

    let collection = bpDecorationsMapRef.current.get(tabId);
    if (!collection) {
      collection = editor.createDecorationsCollection([]);
      bpDecorationsMapRef.current.set(tabId, collection);
    }

    collection.set(
      lines.map((line) => ({
        range: {
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn: 1,
        },
        options: {
          isWholeLine: false,
          linesDecorationsClassName: "breakpoint-glyph",
          linesDecorationsTooltip: "Breakpoint (click to remove)",
        },
      }))
    );
  }, []);

  useEffect(() => {
    for (const tab of tabs) {
      renderTabBreakpoints(tab.id, tab.breakpoints);
    }

    const targetTabId = !isDone && debugTabId ? debugTabId : activeTab?.id;
    const targetTab = tabs.find((t) => t.id === targetTabId);
    workerRef.current?.postMessage({
      type: "SET_BREAKPOINTS",
      lines: targetTab?.breakpoints ?? [],
    } satisfies WorkerCommand);
  }, [tabs, activeTab?.id, debugTabId, isDone, renderTabBreakpoints]);

  // Sync watch list with worker so additions/format changes evaluate immediately
  useEffect(() => {
    workerRef.current?.postMessage({
      type: "SET_WATCHES",
      watches,
    } satisfies WorkerCommand);
  }, [watches]);

  const showDebugPanels = () => {
    const api = dockviewApiRef.current;
    if (!api) return;

    const debugWidth = Math.max(480, Math.round(api.width * 0.38));

    let registersPanel = api.getPanel("registers");
    if (!registersPanel) {
      registersPanel = api.addPanel({
        id: "registers",
        component: "registersPanel",
        title: "Registers",
        position: { direction: "right" },
        initialWidth: debugWidth,
      });
    }
    if (!api.getPanel("memory")) {
      api.addPanel({
        id: "memory",
        component: "memoryPanel",
        title: "Memory & Watch",
        position: { referencePanel: "registers", direction: "below" },
      });
    }
    registersPanel.group.api.setSize({ width: debugWidth });
  };

  const sendCommand = (
    type: Exclude<WorkerCommand["type"], "SET_BREAKPOINTS" | "SET_WATCHES">
  ) => {
    if (type === "BUILD") {
      if (!activeTab) return;
      appendLog(`Building ${activeTab.fileName}...`);
      workerRef.current?.postMessage({
        type: "BUILD",
        source: activeTab.code,
      } satisfies WorkerCommand);
      return;
    }
    if (type === "BUILD_AND_RUN") {
      if (!activeTab) return;
      hideDebugPanels();
      setStdout("");
      setCurrentLine(null);
      setDebugTabId(null);
      setIsRunning(true);
      appendLog(`Building & running ${activeTab.fileName}...`);
      workerRef.current?.postMessage({
        type: "BUILD_AND_RUN",
        source: activeTab.code,
        stdin,
      } satisfies WorkerCommand);
      return;
    }
    if (type === "LOAD") {
      if (!activeTab) return;
      const prepared = ensureDebugPrologue(activeTab.code, activeTab.breakpoints);
      if (prepared.inserted) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === activeTab.id
              ? { ...t, code: prepared.source, breakpoints: prepared.breakpoints }
              : t
          )
        );
      }
      setDebugTabId(activeTab.id);
      showDebugPanels();
      setStdout("");
      appendLog(`Starting debug session (${activeTab.fileName})...`);
      workerRef.current?.postMessage({
        type: "LOAD",
        source: prepared.source,
        stdin,
        breakpoints: prepared.breakpoints,
        watches,
      } satisfies WorkerCommand);
      return;
    }
    if (type === "CONTINUE") {
      setIsRunning(true);
      appendLog("Continuing...");
      workerRef.current?.postMessage({ type: "CONTINUE" } satisfies WorkerCommand);
      return;
    }
    if (type === "RUN") {
      setIsRunning(true);
      appendLog("Running...");
    }
    workerRef.current?.postMessage({ type } satisfies WorkerCommand);
  };

  // Auto-save tabs, activeTabId, and stdin to localStorage
  useEffect(() => {
    writeStorage(STORAGE_KEYS.tabs, JSON.stringify(tabs));
  }, [tabs]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.activeTabId, activeTabId);
  }, [activeTabId]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.stdin, stdin);
  }, [stdin]);

  // Keep every editor tab title in sync with its fileName
  useEffect(() => {
    const api = dockviewApiRef.current;
    if (!api) return;
    for (const tab of tabs) {
      const panel = api.getPanel(tab.id);
      if (panel) {
        panel.api.setTitle(tab.fileName);
      }
    }
  }, [tabs]);

  const openEditorTabInDockview = (tab: EditorTab) => {
    const api = dockviewApiRef.current;
    if (!api) return;

    const existingEditorPanel =
      api.getPanel(activeTabId) ??
      tabsRef.current.map((t) => api.getPanel(t.id)).find((p) => p !== undefined);

    if (existingEditorPanel) {
      api.addPanel({
        id: tab.id,
        component: "editorPanel",
        title: tab.fileName,
        params: { tabId: tab.id },
        position: { referencePanel: existingEditorPanel, direction: "within" },
      });
      return;
    }

    const consolePanel = api.getPanel("console");
    const logsPanel = api.getPanel("logs");
    api.addPanel({
      id: tab.id,
      component: "editorPanel",
      title: tab.fileName,
      params: { tabId: tab.id },
      ...(consolePanel
        ? { position: { referencePanel: consolePanel, direction: "left" as const } }
        : logsPanel
          ? { position: { referencePanel: logsPanel, direction: "above" as const } }
          : {}),
    });
  };

  const handleStop = () => {
    spawnWorker();
    hideDebugPanels();
    setIsRunning(false);
    setIsDone(true);
    setCurrentLine(null);
    setDebugTabId(null);
    appendLog("Execution stopped.");
  };

  const handleNewFile = () => {
    const num = nextTabNumRef.current++;
    const existingNames = new Set(tabs.map((t) => t.fileName));
    const newName = existingNames.has("main.asm") ? `untitled-${num}.asm` : "main.asm";
    const newTab: EditorTab = {
      id: `editor-${num}`,
      fileName: newName,
      code: NEW_FILE_TEMPLATE,
      breakpoints: [],
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
    openEditorTabInDockview(newTab);
    appendLog(`Opened new tab (${newName}).`);
  };

  const handleOpenFileClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const num = nextTabNumRef.current++;
      const newTab: EditorTab = {
        id: `editor-${num}`,
        fileName: file.name,
        code: text,
        breakpoints: [],
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      openEditorTabInDockview(newTab);
      appendLog(`Opened "${file.name}" in new tab.`);
    } catch {
      appendLog(`Failed to open "${file.name}".`, true);
    }
  };

  const handleSaveFile = () => {
    if (!activeTab) return;
    const exportName = activeTab.fileName.trim() || "main.asm";
    const blob = new Blob([activeTab.code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    appendLog(`Exported "${exportName}".`);
  };

  // SASM keyboard shortcuts (Ctrl+S, F5, F9, F10, F11)
  const shortcutHandlersRef = useRef({
    save: handleSaveFile,
    debugOrContinue: () => sendCommand(isDone ? "LOAD" : "CONTINUE"),
    buildAndRun: () => sendCommand("BUILD_AND_RUN"),
    stepOver: () => sendCommand("STEP_OVER"),
    stepInto: () => sendCommand("STEP_INTO"),
    isDone,
    isRunning,
  });
  shortcutHandlersRef.current = {
    save: handleSaveFile,
    debugOrContinue: () => sendCommand(isDone ? "LOAD" : "CONTINUE"),
    buildAndRun: () => sendCommand("BUILD_AND_RUN"),
    stepOver: () => sendCommand("STEP_OVER"),
    stepInto: () => sendCommand("STEP_INTO"),
    isDone,
    isRunning,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const h = shortcutHandlersRef.current;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        h.save();
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        if (!h.isRunning) h.debugOrContinue();
      } else if (e.key === "F9") {
        e.preventDefault();
        if (!h.isRunning) h.buildAndRun();
      } else if (e.key === "F10") {
        e.preventDefault();
        if (!h.isDone && !h.isRunning) h.stepOver();
      } else if (e.key === "F11") {
        e.preventDefault();
        if (!h.isDone && !h.isRunning) h.stepInto();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const registerTabEditor = useCallback(
    (tabId: string, editor: any, monaco: any) => {
      editorsMapRef.current.set(tabId, editor);
      const { GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS } =
        monaco.editor.MouseTargetType;

      editor.onMouseDown((e: any) => {
        if (
          (e.target.type === GUTTER_GLYPH_MARGIN ||
            e.target.type === GUTTER_LINE_NUMBERS ||
            e.target.type === GUTTER_LINE_DECORATIONS) &&
          e.target.position?.lineNumber
        ) {
          const line = e.target.position.lineNumber;
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tabId
                ? {
                    ...t,
                    breakpoints: t.breakpoints.includes(line)
                      ? t.breakpoints.filter((l) => l !== line)
                      : [...t.breakpoints, line].sort((a, b) => a - b),
                  }
                : t
            )
          );
        }
      });

      const currentTab = tabsRef.current.find((t) => t.id === tabId);
      if (currentTab) {
        renderTabBreakpoints(tabId, currentTab.breakpoints);
      }
    },
    [renderTabBreakpoints]
  );

  const getActiveEditor = () =>
    activeTab ? editorsMapRef.current.get(activeTab.id) : null;

  const handleUndo = () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    editor.trigger("toolbar", "undo", null);
  };

  const handleRedo = () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    editor.trigger("toolbar", "redo", null);
  };

  const handleCopy = async () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    const selection = editor.getSelection();
    const model = editor.getModel();
    if (!selection || !model || selection.isEmpty()) return;
    try {
      await navigator.clipboard.writeText(model.getValueInRange(selection));
    } catch {
      editor.getAction("editor.action.clipboardCopyAction")?.run();
    }
  };

  const handleCut = async () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    const selection = editor.getSelection();
    const model = editor.getModel();
    if (!selection || !model || selection.isEmpty()) return;
    try {
      await navigator.clipboard.writeText(model.getValueInRange(selection));
      editor.executeEdits("toolbar", [
        { range: selection, text: "", forceMoveMarkers: true },
      ]);
      editor.pushUndoStop();
    } catch {
      editor.getAction("editor.action.clipboardCutAction")?.run();
    }
  };

  const handlePaste = async () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    const selection = editor.getSelection();
    if (!selection) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      editor.executeEdits("toolbar", [
        { range: selection, text, forceMoveMarkers: true },
      ]);
      editor.pushUndoStop();
    } catch {
      appendLog("Clipboard paste was blocked by the browser. Use Ctrl+V / Cmd+V.", true);
    }
  };

  const onReady = (event: DockviewReadyEvent) => {
    dockviewApiRef.current = event.api;

    const firstTab = tabs[0]!;
    event.api.addPanel({
      id: firstTab.id,
      component: "editorPanel",
      title: firstTab.fileName,
      params: { tabId: firstTab.id },
    });

    for (let i = 1; i < tabs.length; i++) {
      const tab = tabs[i]!;
      event.api.addPanel({
        id: tab.id,
        component: "editorPanel",
        title: tab.fileName,
        params: { tabId: tab.id },
        position: { referencePanel: firstTab.id, direction: "within" },
      });
    }

    // Add Build Log below editor first so it spans the full bottom width
    event.api.addPanel({
      id: "logs",
      component: "logPanel",
      title: "Build Log",
      position: { referencePanel: firstTab.id, direction: "below" },
    });
    // Then split only the top row to put Input / Output on the top right
    event.api.addPanel({
      id: "console",
      component: "consolePanel",
      title: "Input / Output",
      position: { referencePanel: firstTab.id, direction: "right" },
    });

    event.api.getPanel(activeTabId)?.api.setActive();

    event.api.onDidActivePanelChange((e) => {
      if (e.panel && e.panel.id.startsWith("editor-")) {
        setActiveTabId(e.panel.id);
      }
    });

    event.api.onDidRemovePanel((panel) => {
      if (!panel.id.startsWith("editor-")) return;
      editorsMapRef.current.delete(panel.id);
      activeDecorationsMapRef.current.delete(panel.id);
      bpDecorationsMapRef.current.delete(panel.id);
      setTabs((prev) => {
        const remaining = prev.filter((t) => t.id !== panel.id);
        setActiveTabId((curr) =>
          curr === panel.id ? (remaining[0]?.id ?? "") : curr
        );
        return remaining;
      });
    });
  };

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#0f172a" }}>
      <div
        style={{
          padding: "6px 14px",
          display: "flex",
          gap: "4px",
          alignItems: "center",
          background: "#1e293b",
          borderBottom: "1px solid #334155",
        }}
      >
        <strong style={{ color: "#f8fafc", marginRight: "12px", fontFamily: "monospace" }}>
          WebSASM
        </strong>
        <input
          ref={fileInputRef}
          type="file"
          accept=".asm,.inc,.s,.txt"
          onChange={handleFileSelected}
          style={{ display: "none" }}
        />
        <button className="toolbar-btn" onClick={handleNewFile} title="New assembly tab" aria-label="New">
          <img src={fileIcon} alt="New" />
        </button>
        <button className="toolbar-btn" onClick={handleOpenFileClick} title="Open .asm file" aria-label="Open">
          <img src={openIcon} alt="Open" />
        </button>
        <button className="toolbar-btn" onClick={handleSaveFile} title="Export .asm file (Ctrl+S)" aria-label="Export">
          <img src={exportIcon} alt="Export" />
        </button>
        <span style={{ width: "1px", height: "20px", background: "#334155", margin: "0 6px" }} />
        <button className="toolbar-btn" onClick={handleUndo} title="Undo (Ctrl+Z)" aria-label="Undo">
          <img src={undoIcon} alt="Undo" />
        </button>
        <button className="toolbar-btn" onClick={handleRedo} title="Redo (Ctrl+Y)" aria-label="Redo">
          <img src={redoIcon} alt="Redo" />
        </button>
        <button className="toolbar-btn" onClick={handleCut} title="Cut (Ctrl+X)" aria-label="Cut">
          <img src={cutIcon} alt="Cut" />
        </button>
        <button className="toolbar-btn" onClick={handleCopy} title="Copy (Ctrl+C)" aria-label="Copy">
          <img src={copyIcon} alt="Copy" />
        </button>
        <button className="toolbar-btn" onClick={handlePaste} title="Paste (Ctrl+V)" aria-label="Paste">
          <img src={pasteIcon} alt="Paste" />
        </button>
        <span style={{ width: "1px", height: "20px", background: "#334155", margin: "0 6px" }} />
        <button className="toolbar-btn" onClick={() => sendCommand("BUILD")} disabled={isRunning} title="Build (assemble only)" aria-label="Build">
          <img src={buildIcon} alt="Build" />
        </button>
        <button className="toolbar-btn" onClick={() => sendCommand("BUILD_AND_RUN")} disabled={isRunning} title="Build & Run (F9)" aria-label="Build and Run">
          <img src={buildRunIcon} alt="Build & Run" />
        </button>
        <button className="toolbar-btn" onClick={handleStop} disabled={!isRunning} title="Stop running program" aria-label="Stop Run">
          <img src={stopIcon} alt="Stop" />
        </button>
        <span style={{ width: "1px", height: "20px", background: "#334155", margin: "0 6px" }} />
        <button
          className="toolbar-btn"
          onClick={() => sendCommand(isDone ? "LOAD" : "CONTINUE")}
          disabled={isRunning}
          title={isDone ? "Debug (F5)" : "Continue until next breakpoint (F5)"}
          aria-label={isDone ? "Debug" : "Continue"}
        >
          {isDone ? <img src={debugIcon} alt="Debug" /> : <img src={continueIcon} alt="Continue" />}
        </button>
        <button className="toolbar-btn" onClick={() => sendCommand("STEP_OVER")} disabled={isDone || isRunning} title="Step Over (F10)" aria-label="Step Over">
          <img src={stepOverIcon} alt="Step Over" />
        </button>
        <button className="toolbar-btn" onClick={() => sendCommand("STEP_INTO")} disabled={isDone || isRunning} title="Step Into (F11)" aria-label="Step Into">
          <img src={stepIntoIcon} alt="Step Into" />
        </button>
        <button className="toolbar-btn" onClick={handleStop} disabled={isDone && !isRunning} title="Stop debug session" aria-label="Stop Debug">
          <img src={stopIcon} alt="Stop" />
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        <CpuContext.Provider
          value={{
            tabs,
            updateTabCode,
            registerTabEditor,
            registers,
            watches,
            watchValues,
            addWatch,
            updateWatch,
            removeWatch,
            logs,
            clearLogs,
            stdin,
            setStdin,
            stdout,
          }}
        >
          <DockviewReact
            className="dockview-theme-abyss"
            components={dockviewComponents}
            onReady={onReady}
          />
        </CpuContext.Provider>
      </div>
    </div>
  );
}