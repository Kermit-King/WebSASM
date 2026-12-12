import { createContext, useContext, useEffect, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import {
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

const STARTER_CODE = `BITS 64
%include "io64.inc"

mov rax, 15
ADD_VAL rax, 27
push rax
pop rbx
`;

interface CpuContextValue {
  code: string;
  setCode: (code: string) => void;
  onEditorMount: OnMount;
  registers: Record<string, string>;
  statusLog: string;
  isError: boolean;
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
      defaultLanguage="asm"
      theme="vs-dark"
      value={code}
      onMount={onEditorMount}
      onChange={(val) => setCode(val ?? "")}
      options={{
        minimap: { enabled: false },
        fontSize: 14,
        glyphMargin: true,
      }}
    />
  );
}

function RegistersPanel(_props: IDockviewPanelProps) {
  const { registers } = useCpuContext();
  return (
    <div style={{ padding: "12px", fontFamily: "monospace", color: "#e5e7eb", overflowY: "auto", height: "100%" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
        <thead>
          <tr style={{ borderBottom: "1px solid #374151", textAlign: "left", color: "#9ca3af" }}>
            <th style={{ paddingBottom: "6px" }}>Register</th>
            <th style={{ paddingBottom: "6px" }}>Hex (64-bit)</th>
            <th style={{ paddingBottom: "6px" }}>Decimal</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(registers).map(([name, hexVal]) => (
            <tr key={name} style={{ borderBottom: "1px solid #1f2937" }}>
              <td style={{ padding: "5px 0", fontWeight: "bold", color: "#60a5fa" }}>{name}</td>
              <td>{hexVal}</td>
              <td>{BigInt(hexVal).toString(10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LogPanel() {
  const { statusLog, isError } = useCpuContext();
  return (
    <pre
      style={{
        margin: 0,
        padding: "12px",
        fontFamily: "monospace",
        fontSize: "13px",
        color: isError ? "#f87171" : "#34d399",
        whiteSpace: "pre-wrap",
      }}
    >
      {statusLog}
    </pre>
  );
}

const dockviewComponents = {
  editorPanel: EditorPanel,
  registersPanel: RegistersPanel,
  logPanel: LogPanel,
};

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const editorRef = useRef<any>(null);
  const decorationsRef = useRef<any>(null);

  const [code, setCode] = useState(STARTER_CODE);
  const [registers, setRegisters] = useState<Record<string, string>>({});
  const [currentLine, setCurrentLine] = useState<number | null>(null);
  const [statusLog, setStatusLog] = useState<string>("Click 'Build & Reset' to assemble.");
  const [isError, setIsError] = useState(false);
  const [isDone, setIsDone] = useState(true);

  useEffect(() => {
    const worker = new Worker(
      new URL("./worker/cpu.worker.ts", import.meta.url),
      { type: "module" }
    );

    worker.onmessage = (e) => {
      if (e.data.type === "STATE") {
        setIsError(false);
        setRegisters(e.data.registers);
        setCurrentLine(e.data.currentLine);
        setIsDone(e.data.done);
        setStatusLog(e.data.done ? "Execution finished." : "Ready to step.");
      } else if (e.data.type === "ERROR") {
        setIsError(true);
        setIsDone(true);
        setStatusLog(e.data.message);
      }
    };

    worker.onerror = (err) => {
      setIsError(true);
      setIsDone(true);
      setStatusLog(`Worker error: ${err.message}`);
    };

    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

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

  const sendCommand = (type: "LOAD" | "STEP" | "RUN") => {
    workerRef.current?.postMessage({ type, source: code });
  };

  const handleEditorMount: OnMount = (editor) => {
    editorRef.current = editor;
  };

  const onReady = (event: DockviewReadyEvent) => {
    event.api.addPanel({
      id: "editor",
      component: "editorPanel",
      title: "main.asm",
    });
    event.api.addPanel({
      id: "registers",
      component: "registersPanel",
      title: "Registers",
      position: { referencePanel: "editor", direction: "right" },
    });
    event.api.addPanel({
      id: "logs",
      component: "logPanel",
      title: "Build Log",
      position: { referencePanel: "editor", direction: "below" },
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
        <button onClick={() => sendCommand("LOAD")}>Build &amp; Reset</button>
        <button onClick={() => sendCommand("STEP")} disabled={isDone}>
          Step Into
        </button>
        <button onClick={() => sendCommand("RUN")} disabled={isDone}>
          Run All
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        <CpuContext.Provider
          value={{
            code,
            setCode,
            onEditorMount: handleEditorMount,
            registers,
            statusLog,
            isError,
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