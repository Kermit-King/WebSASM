import { useEffect, useRef } from "react";
import { useCpuContext } from "../context/CpuContext";

export function LogPanel() {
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
        background: "var(--bg-panel)",
      }}
    >
      <button
        className="ui-btn"
        onClick={clearLogs}
        style={{
          position: "sticky",
          top: 0,
          float: "right",
          fontSize: "11px",
          padding: "2px 8px",
          opacity: 0.85,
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
            color: entry.isError ? "var(--text-log-err)" : "var(--text-log-ok)",
          }}
        >
          <span style={{ color: "var(--text-muted)", marginRight: "8px" }}>
            [{entry.time}]
          </span>
          {entry.message}
        </div>
      ))}
      <div ref={bottomRef} />
    </div>
  );
}
