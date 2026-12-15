import { useEffect, useRef } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useCpuContext } from "../context/CpuContext";

export function RegistersPanel(_props: IDockviewPanelProps) {
  const { registers } = useCpuContext();
  const prevRegsRef = useRef<Record<string, string>>({});
  const prevRegs = prevRegsRef.current;

  useEffect(() => {
    prevRegsRef.current = registers;
  }, [registers]);

  return (
    <div
      style={{
        padding: "12px",
        fontFamily: "monospace",
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
        overflowY: "auto",
        height: "100%",
        boxSizing: "border-box",
      }}
    >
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
    </div>
  );
}
