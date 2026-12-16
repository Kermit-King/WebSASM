import { useEffect, useRef, useState } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useCpuContext } from "../context/CpuContext";

type RegisterTab = "general" | "xmm" | "fpu";
type XmmDisplayMode = "f64" | "f32" | "i32" | "hex";

export function RegistersPanel(_props: IDockviewPanelProps) {
  const { registers, xmmRegisters, fpuState } = useCpuContext();
  const [activeTab, setActiveTab] = useState<RegisterTab>("general");
  const [xmmMode, setXmmMode] = useState<XmmDisplayMode>("f64");

  const prevRegsRef = useRef<Record<string, string>>({});
  const prevXmmRef = useRef<Record<string, string>>({});
  const prevFpuRef = useRef<Record<string, string>>({});

  const prevRegs = prevRegsRef.current;
  const prevXmm = prevXmmRef.current;
  const prevFpu = prevFpuRef.current;

  useEffect(() => {
    prevRegsRef.current = registers;
  }, [registers]);

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const entry of xmmRegisters) {
      next[entry.name] = entry.hex;
    }
    prevXmmRef.current = next;
  }, [xmmRegisters]);

  useEffect(() => {
    const next: Record<string, string> = {};
    if (fpuState) {
      for (const entry of fpuState.st) {
        next[entry.name] = entry.hex;
      }
      next.FPSW = fpuState.fpsw;
      next.FPCW = fpuState.fpcw;
      next.FPTAG = fpuState.fptag;
      next.MXCSR = fpuState.mxcsr;
    }
    prevFpuRef.current = next;
  }, [fpuState]);

  const tabBtnStyle = (selected: boolean) => ({
    padding: "2px 8px",
    fontSize: "11px",
    fontFamily: "var(--sans)",
    fontWeight: selected ? 700 : 400,
    borderRadius: "4px",
    border: selected
      ? "1px solid var(--text-primary)"
      : "1px solid var(--border-color)",
    background: selected ? "var(--bg-panel)" : "var(--bg-input)",
    color: selected ? "var(--text-accent)" : "var(--text-primary)",
    cursor: "pointer",
  });

  const pillBtnStyle = (selected: boolean) => ({
    padding: "1px 6px",
    fontSize: "10px",
    fontFamily: "monospace",
    borderRadius: "3px",
    border: "1px solid var(--border-color)",
    background: selected ? "var(--btn-active)" : "var(--bg-input)",
    color: "var(--text-primary)",
    cursor: "pointer",
    fontWeight: selected ? 700 : 400,
  });

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        fontFamily: "monospace",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "4px",
          padding: "6px 10px",
          borderBottom: "1px solid var(--border-subtle)",
          background: "var(--bg-toolbar)",
          flexShrink: 0,
        }}
      >
        <button
          style={tabBtnStyle(activeTab === "general")}
          onClick={() => setActiveTab("general")}
        >
          General
        </button>
        <button
          style={tabBtnStyle(activeTab === "xmm")}
          onClick={() => setActiveTab("xmm")}
        >
          XMM
        </button>
        <button
          style={tabBtnStyle(activeTab === "fpu")}
          onClick={() => setActiveTab("fpu")}
        >
          FPU
        </button>

        {activeTab === "xmm" && (
          <div style={{ marginLeft: "auto", display: "flex", gap: "3px" }}>
            {(["f64", "f32", "i32", "hex"] as const).map((mode) => (
              <button
                key={mode}
                style={pillBtnStyle(xmmMode === mode)}
                onClick={() => setXmmMode(mode)}
                title={`Display XMM lanes as ${mode}`}
              >
                {mode}
              </button>
            ))}
          </div>
        )}
      </div>

      <div
        style={{
          padding: "8px 12px",
          overflowY: "auto",
          flex: 1,
          minHeight: 0,
        }}
      >
        {activeTab === "general" && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--border-color)",
                  textAlign: "left",
                  color: "var(--text-muted)",
                }}
              >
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
                      borderBottom: "1px solid var(--border-subtle)",
                      color: changed ? "var(--text-changed)" : undefined,
                      background: changed ? "var(--bg-changed)" : undefined,
                    }}
                  >
                    <td
                      style={{
                        padding: "4px 6px 4px 0",
                        fontWeight: "bold",
                        color: changed ? "var(--text-changed)" : "var(--text-accent)",
                      }}
                    >
                      {name}
                    </td>
                    <td style={{ paddingRight: "8px" }}>{hexVal}</td>
                    <td>{BigInt(hexVal).toString(10)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {activeTab === "xmm" && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--border-color)",
                  textAlign: "left",
                  color: "var(--text-muted)",
                }}
              >
                <th style={{ paddingBottom: "6px", width: "64px" }}>Reg</th>
                <th style={{ paddingBottom: "6px" }}>
                  {xmmMode === "f64"
                    ? "Double [0, 1]"
                    : xmmMode === "f32"
                      ? "Float [0..3]"
                      : xmmMode === "i32"
                        ? "Int32 [0..3]"
                        : "Hex (128-bit)"}
                </th>
              </tr>
            </thead>
            <tbody>
              {xmmRegisters.map((entry) => {
                const changed =
                  prevXmm[entry.name] !== undefined &&
                  prevXmm[entry.name] !== entry.hex;
                const displayVal =
                  xmmMode === "f64"
                    ? `[${entry.f64[0]}, ${entry.f64[1]}]`
                    : xmmMode === "f32"
                      ? `[${entry.f32.join(", ")}]`
                      : xmmMode === "i32"
                        ? `[${entry.i32.join(", ")}]`
                        : entry.hex;
                return (
                  <tr
                    key={entry.name}
                    style={{
                      borderBottom: "1px solid var(--border-subtle)",
                      color: changed ? "var(--text-changed)" : undefined,
                      background: changed ? "var(--bg-changed)" : undefined,
                    }}
                  >
                    <td
                      style={{
                        padding: "4px 6px 4px 0",
                        fontWeight: "bold",
                        color: changed ? "var(--text-changed)" : "var(--text-accent)",
                      }}
                    >
                      {entry.name}
                    </td>
                    <td style={{ wordBreak: "break-all" }}>{displayVal}</td>
                  </tr>
                );
              })}
              {fpuState && (
                <tr
                  style={{
                    borderTop: "1px solid var(--border-color)",
                    color:
                      prevFpu.MXCSR !== undefined && prevFpu.MXCSR !== fpuState.mxcsr
                        ? "var(--text-changed)"
                        : undefined,
                    background:
                      prevFpu.MXCSR !== undefined && prevFpu.MXCSR !== fpuState.mxcsr
                        ? "var(--bg-changed)"
                        : undefined,
                  }}
                >
                  <td
                    style={{
                      padding: "6px 6px 4px 0",
                      fontWeight: "bold",
                      color: "var(--text-muted)",
                    }}
                  >
                    MXCSR
                  </td>
                  <td>{fpuState.mxcsr}</td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {activeTab === "fpu" && fpuState && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--border-color)",
                  textAlign: "left",
                  color: "var(--text-muted)",
                }}
              >
                <th style={{ paddingBottom: "6px", width: "54px" }}>Reg</th>
                <th style={{ paddingBottom: "6px" }}>Value</th>
                <th style={{ paddingBottom: "6px" }}>Raw (80-bit)</th>
              </tr>
            </thead>
            <tbody>
              {fpuState.st.map((entry) => {
                const changed =
                  prevFpu[entry.name] !== undefined &&
                  prevFpu[entry.name] !== entry.hex;
                return (
                  <tr
                    key={entry.name}
                    style={{
                      borderBottom: "1px solid var(--border-subtle)",
                      color: changed ? "var(--text-changed)" : undefined,
                      background: changed ? "var(--bg-changed)" : undefined,
                    }}
                  >
                    <td
                      style={{
                        padding: "4px 6px 4px 0",
                        fontWeight: "bold",
                        color: changed ? "var(--text-changed)" : "var(--text-accent)",
                      }}
                    >
                      {entry.name}
                    </td>
                    <td style={{ paddingRight: "8px" }}>{entry.value}</td>
                    <td style={{ color: "var(--text-muted)", fontSize: "11px" }}>
                      {entry.hex}
                    </td>
                  </tr>
                );
              })}
              {(
                [
                  ["FPSW", fpuState.fpsw],
                  ["FPCW", fpuState.fpcw],
                  ["FPTAG", fpuState.fptag],
                ] as const
              ).map(([name, val], idx) => {
                const changed = prevFpu[name] !== undefined && prevFpu[name] !== val;
                return (
                  <tr
                    key={name}
                    style={{
                      borderTop: idx === 0 ? "1px solid var(--border-color)" : undefined,
                      borderBottom: "1px solid var(--border-subtle)",
                      color: changed ? "var(--text-changed)" : undefined,
                      background: changed ? "var(--bg-changed)" : undefined,
                    }}
                  >
                    <td
                      style={{
                        padding: "4px 6px 4px 0",
                        fontWeight: "bold",
                        color: "var(--text-muted)",
                      }}
                    >
                      {name}
                    </td>
                    <td colSpan={2}>{val}</td>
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
