import { useEffect, useRef, useState } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useCpuContext } from "../context/CpuContext";

export function GdbPanel(_props: IDockviewPanelProps) {
  const { gdbLogs, runGdbCommand, clearGdbLogs, isDone, isRunning } =
    useCpuContext();
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [gdbLogs]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = input.trim();
    if (!cmd) return;
    if (cmd.toLowerCase() === "clear") {
      clearGdbLogs();
      setInput("");
      setHistoryIdx(-1);
      return;
    }
    setHistory((prev) => [cmd, ...prev.slice(0, 49)]);
    setHistoryIdx(-1);
    setInput("");
    runGdbCommand(cmd);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(next);
      setInput(history[next] ?? "");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput("");
      } else {
        const next = historyIdx - 1;
        setHistoryIdx(next);
        setInput(history[next] ?? "");
      }
    }
  };

  const disabled = isDone || isRunning;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        fontFamily: "monospace",
        fontSize: "12px",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "8px 12px",
        }}
      >
        <button
          className="ui-btn"
          onClick={clearGdbLogs}
          style={{
            position: "sticky",
            top: 0,
            float: "right",
            fontSize: "11px",
            padding: "2px 8px",
            opacity: 0.85,
          }}
          title="Clear GDB Console"
        >
          Clear
        </button>
        {gdbLogs.length === 0 ? (
          <div style={{ color: "var(--text-muted)" }}>
            Type a GDB command below (e.g. <code>i r</code>,{" "}
            <code>x/4gx $rsp</code>, <code>p/x $rax</code>, <code>b 8</code>,{" "}
            <code>help</code>).
          </div>
        ) : (
          gdbLogs.map((entry) => (
            <div key={entry.id} style={{ marginBottom: "6px" }}>
              <div style={{ color: "var(--text-accent)", fontWeight: 600 }}>
                (gdb) {entry.command}
              </div>
              {entry.output && (
                <pre
                  style={{
                    margin: "2px 0 0 0",
                    whiteSpace: "pre-wrap",
                    fontFamily: "monospace",
                    color: entry.isError
                      ? "var(--text-log-err)"
                      : "var(--text-primary)",
                  }}
                >
                  {entry.output}
                </pre>
              )}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleSubmit}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          padding: "6px 10px",
          borderTop: "1px solid var(--border-color)",
          background: "var(--bg-toolbar)",
          flexShrink: 0,
        }}
      >
        <span style={{ color: "var(--text-accent)", fontWeight: 700 }}>
          (gdb)
        </span>
        <input
          className="ui-input"
          type="text"
          value={input}
          disabled={disabled}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            disabled
              ? "Start Debug (F5) to run GDB commands"
              : "i r | x/4gx $rsp | p/x $rax | b 10 | set $rax = 42 | help"
          }
          style={{
            flex: 1,
            fontFamily: "monospace",
            fontSize: "12px",
            padding: "3px 6px",
          }}
        />
        <button
          className="ui-btn"
          type="submit"
          disabled={disabled || !input.trim()}
          style={{ padding: "3px 10px", fontSize: "11px" }}
        >
          Run
        </button>
      </form>
    </div>
  );
}
