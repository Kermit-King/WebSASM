import { useCpuContext } from "../context/CpuContext";

export function ConsolePanel() {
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
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <label style={{ color: "var(--text-muted)", marginBottom: "4px", fontSize: "12px" }}>
          Input (stdin — loaded on Build &amp; Run / Debug)
        </label>
        <textarea
          value={stdin}
          onChange={(e) => setStdin(e.target.value)}
          placeholder="Enter stdin values here (e.g. 15)..."
          style={{
            flex: 1,
            resize: "none",
            background: "var(--bg-input)",
            color: "var(--text-primary)",
            border: "1px solid var(--border-color)",
            borderRadius: "4px",
            padding: "8px",
            fontFamily: "monospace",
            fontSize: "13px",
          }}
        />
      </div>
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <div style={{ color: "var(--text-muted)", marginBottom: "4px", fontSize: "12px" }}>
          Output (stdout)
        </div>
        <pre
          style={{
            flex: 1,
            margin: 0,
            padding: "8px",
            overflowY: "auto",
            background: "var(--bg-input)",
            border: "1px solid var(--border-color)",
            borderRadius: "4px",
            color: stdout ? "var(--text-primary)" : "var(--text-placeholder)",
            whiteSpace: "pre-wrap",
          }}
        >
          {stdout || "(no output yet)"}
        </pre>
      </div>
    </div>
  );
}
