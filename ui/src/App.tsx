import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import {
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import type { WorkerCommand, WorkerResponse } from "./engine/constants";
import {
  NASM_LANGUAGE_ID,
  registerNasmLanguage,
  WEBSASM_THEME_ID,
} from "./editor/nasmLanguage";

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
  code: string;
  setCode: (code: string) => void;
  onEditorMount: OnMount;
  registers: Record<string, string>;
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

function EditorPanel() {
  const { code, setCode, onEditorMount } = useCpuContext();
  return (
    <Editor
      height="100%"
      defaultLanguage={NASM_LANGUAGE_ID}
      theme={WEBSASM_THEME_ID}
      beforeMount={registerNasmLanguage}
      value={code}
      onMount={onEditorMount}
      onChange={(val) => setCode(val ?? "")}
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

const dockviewComponents = {
  editorPanel: EditorPanel,
  registersPanel: RegistersPanel,
  logPanel: LogPanel,
  consolePanel: ConsolePanel,
};

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const dockviewApiRef = useRef<DockviewReadyEvent["api"] | null>(null);
  const editorRef = useRef<any>(null);
  const decorationsRef = useRef<any>(null);
  const breakpointDecorationsRef = useRef<any>(null);

  const logIdRef = useRef(1);
  const [code, setCode] = useState(STARTER_CODE);
  const [stdin, setStdin] = useState("15\n");
  const [stdout, setStdout] = useState("");
  const [registers, setRegisters] = useState<Record<string, string>>({});
  const [currentLine, setCurrentLine] = useState<number | null>(null);
  const [breakpoints, setBreakpoints] = useState<number[]>([]);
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

  const appendLog = useCallback((message: string, isError = false) => {
    const id = logIdRef.current++;
    const time = formatTimestamp();
    setLogs((prev) => [...prev, { id, time, message, isError }]);
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const hideRegistersPanel = useCallback(() => {
    const api = dockviewApiRef.current;
    const panel = api?.getPanel("registers");
    if (panel) {
      api?.removePanel(panel);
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
        setCurrentLine(msg.currentLine);
        setIsDone(msg.done);
        if (msg.done) {
          hideRegistersPanel();
          appendLog("Execution finished.");
        } else if (msg.hitBreakpoint && msg.currentLine !== null) {
          appendLog(`Hit breakpoint at line ${msg.currentLine}.`);
        }
      } else if (msg.type === "ERROR") {
        setIsDone(true);
        hideRegistersPanel();
        appendLog(msg.message, true);
      }
    };

    worker.onerror = (err) => {
      setIsRunning(false);
      setIsDone(true);
      hideRegistersPanel();
      appendLog(`Worker error: ${err.message}`, true);
    };

    workerRef.current = worker;
    return worker;
  }, [appendLog, hideRegistersPanel]);

  useEffect(() => {
    const worker = spawnWorker();
    return () => {
      worker.terminate();
    };
  }, [spawnWorker]);

  // Highlight the current executing line in Monaco Editor
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    if (!decorationsRef.current) {
      decorationsRef.current = editor.createDecorationsCollection([]);
    }

    if (currentLine && !isDone) {
      decorationsRef.current.set([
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
      decorationsRef.current.clear();
    }
  }, [currentLine, isDone]);

  // Render breakpoint dots in Monaco's glyph margin and sync with worker
  useEffect(() => {
    workerRef.current?.postMessage({
      type: "SET_BREAKPOINTS",
      lines: breakpoints,
    } satisfies WorkerCommand);

    const editor = editorRef.current;
    if (!editor) return;

    if (!breakpointDecorationsRef.current) {
      breakpointDecorationsRef.current = editor.createDecorationsCollection([]);
    }

    breakpointDecorationsRef.current.set(
      breakpoints.map((line) => ({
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
  }, [breakpoints]);

  const showRegistersPanel = () => {
    const api = dockviewApiRef.current;
    if (!api) return;
    const existing = api.getPanel("registers");
    if (existing) {
      existing.api.setActive();
      return;
    }
    api.addPanel({
      id: "registers",
      component: "registersPanel",
      title: "Registers",
      position: { direction: "right" },
      initialWidth: 340,
    });
  };

  const sendCommand = (type: Exclude<WorkerCommand["type"], "SET_BREAKPOINTS">) => {
    if (type === "BUILD") {
      appendLog("Building...");
      workerRef.current?.postMessage({ type: "BUILD", source: code } satisfies WorkerCommand);
      return;
    }
    if (type === "BUILD_AND_RUN") {
      hideRegistersPanel();
      setStdout("");
      setCurrentLine(null);
      setIsRunning(true);
      appendLog("Building & running...");
      workerRef.current?.postMessage({
        type: "BUILD_AND_RUN",
        source: code,
        stdin,
      } satisfies WorkerCommand);
      return;
    }
    if (type === "LOAD") {
      const prepared = ensureDebugPrologue(code, breakpoints);
      if (prepared.inserted) {
        setCode(prepared.source);
        setBreakpoints(prepared.breakpoints);
      }
      showRegistersPanel();
      setStdout("");
      appendLog("Starting debug session...");
      workerRef.current?.postMessage({
        type: "LOAD",
        source: prepared.source,
        stdin,
        breakpoints: prepared.breakpoints,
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

  const handleStop = () => {
    spawnWorker();
    hideRegistersPanel();
    setIsRunning(false);
    setIsDone(true);
    setCurrentLine(null);
    appendLog("Execution stopped.");
  };

  const handleEditorMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    const { GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS } =
      monaco.editor.MouseTargetType;

    editor.onMouseDown((e) => {
      if (
        (e.target.type === GUTTER_GLYPH_MARGIN ||
          e.target.type === GUTTER_LINE_NUMBERS ||
          e.target.type === GUTTER_LINE_DECORATIONS) &&
        e.target.position?.lineNumber
      ) {
        const line = e.target.position.lineNumber;
        setBreakpoints((prev) =>
          prev.includes(line)
            ? prev.filter((l) => l !== line)
            : [...prev, line].sort((a, b) => a - b)
        );
      }
    });
  };

  const handleUndo = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    editor.trigger("toolbar", "undo", null);
  };

  const handleRedo = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    editor.trigger("toolbar", "redo", null);
  };

  const handleCopy = async () => {
    const editor = editorRef.current;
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
    const editor = editorRef.current;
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
    const editor = editorRef.current;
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
    event.api.addPanel({
      id: "editor",
      component: "editorPanel",
      title: "main.asm",
    });
    // Add Build Log below editor first so it spans the full bottom width
    event.api.addPanel({
      id: "logs",
      component: "logPanel",
      title: "Build Log",
      position: { referencePanel: "editor", direction: "below" },
    });
    // Then split only the top row to put Input / Output on the top right
    event.api.addPanel({
      id: "console",
      component: "consolePanel",
      title: "Input / Output",
      position: { referencePanel: "editor", direction: "right" },
    });
  };

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#0f172a" }}>
      <div
        style={{
          padding: "8px 16px",
          display: "flex",
          gap: "10px",
          alignItems: "center",
          background: "#1e293b",
          borderBottom: "1px solid #334155",
        }}
      >
        <strong style={{ color: "#f8fafc", marginRight: "12px", fontFamily: "monospace" }}>
          WebSASM
        </strong>
        <button onClick={handleUndo} title="Undo (Ctrl+Z)">
          Undo
        </button>
        <button onClick={handleRedo} title="Redo (Ctrl+Y)">
          Redo
        </button>
        <button onClick={handleCut} title="Cut (Ctrl+X)">
          Cut
        </button>
        <button onClick={handleCopy} title="Copy (Ctrl+C)">
          Copy
        </button>
        <button onClick={handlePaste} title="Paste (Ctrl+V)">
          Paste
        </button>
        <span style={{ width: "1px", height: "20px", background: "#334155", margin: "0 4px" }} />
        <button onClick={() => sendCommand("BUILD")} disabled={isRunning} title="Assemble only">
          Build
        </button>
        <button onClick={() => sendCommand("BUILD_AND_RUN")} disabled={isRunning} title="Assemble and run to completion">
          Build &amp; Run
        </button>
        <button onClick={handleStop} disabled={!isRunning} title="Stop running program">
          Stop
        </button>
        <span style={{ width: "1px", height: "20px", background: "#334155", margin: "0 4px" }} />
        <button
          onClick={() => sendCommand(isDone ? "LOAD" : "CONTINUE")}
          disabled={isRunning}
          title={isDone ? "Start debug session" : "Continue until next breakpoint"}
        >
          {isDone ? "Debug" : "Continue"}
        </button>
        <button onClick={() => sendCommand("STEP_OVER")} disabled={isDone || isRunning} title="Step Over (skip into calls)">
          Step Over
        </button>
        <button onClick={() => sendCommand("STEP_INTO")} disabled={isDone || isRunning} title="Step Into">
          Step Into
        </button>
        <button onClick={handleStop} disabled={isDone && !isRunning} title="Stop debug session">
          Stop
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        <CpuContext.Provider
          value={{
            code,
            setCode,
            onEditorMount: handleEditorMount,
            registers,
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