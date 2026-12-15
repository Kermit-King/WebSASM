import { useEffect, useRef, useState } from "react";
import { useCpuContext } from "../context/CpuContext";
import type { WatchFormat, WatchSize } from "../engine/memory";

const inputStyle = {
  background: "var(--bg-input)",
  color: "var(--text-primary)",
  border: "1px solid var(--border-color)",
  borderRadius: "4px",
  padding: "2px 4px",
  fontSize: "11px",
};

export function MemoryPanel() {
  const { watches, watchValues, addWatch, updateWatch, removeWatch } =
    useCpuContext();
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
        background: "var(--bg-panel)",
        color: "var(--text-primary)",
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
            color: "var(--text-muted)",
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
              ...inputStyle,
              flex: "1 1 120px",
              minWidth: "100px",
              padding: "3px 6px",
              fontFamily: "monospace",
              fontSize: "12px",
            }}
          />
          <select
            value={formatInput}
            onChange={(e) => setFormatInput(e.target.value as WatchFormat)}
            title="Kind"
            style={inputStyle}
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
            style={inputStyle}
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
            style={{ ...inputStyle, width: "72px" }}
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
          <button className="ui-btn" onClick={handleAdd} style={{ padding: "2px 8px", fontSize: "11px" }}>
            Add
          </button>
        </div>

        {watches.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--border-color)",
                  textAlign: "left",
                  color: "var(--text-muted)",
                }}
              >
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
                      borderBottom: "1px solid var(--border-subtle)",
                      verticalAlign: "top",
                      color: changed ? "var(--text-changed)" : undefined,
                      background: changed ? "var(--bg-changed)" : undefined,
                    }}
                  >
                    <td
                      style={{
                        padding: "5px 6px 5px 0",
                        fontWeight: "bold",
                        color: changed ? "var(--text-changed)" : "var(--text-accent)",
                      }}
                      title={res?.address ?? undefined}
                    >
                      {req.expr}
                    </td>
                    <td style={{ padding: "5px 6px 5px 0", wordBreak: "break-all" }}>
                      {res?.error ? (
                        <span style={{ color: "var(--text-log-err)" }}>{res.error}</span>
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
                          style={{ ...inputStyle, borderRadius: "3px", padding: "1px 2px" }}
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
                          style={{ ...inputStyle, borderRadius: "3px", padding: "1px 2px" }}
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
                            ...inputStyle,
                            width: "68px",
                            borderRadius: "3px",
                            padding: "1px 3px",
                          }}
                        />
                        <label
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "2px",
                            fontSize: "11px",
                            color: "var(--text-muted)",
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
                          color: "var(--text-muted)",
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
