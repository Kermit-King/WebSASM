import { useEffect, useRef, useState } from "react";
import type { IDockviewPanelHeaderProps } from "dockview-react";
import { useCpuContext } from "../context/CpuContext";

export function EditorTabHeader(
  props: IDockviewPanelHeaderProps<{ tabId?: string }>
) {
  const { tabs, renameTab } = useCpuContext();
  const tabId = props.params?.tabId ?? props.api.id;
  const tab = tabs.find((t) => t.id === tabId);
  const currentName = tab?.fileName ?? props.api.title ?? "main.asm";

  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(currentName);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      const dotIdx = draft.lastIndexOf(".");
      if (dotIdx > 0) {
        inputRef.current.setSelectionRange(0, dotIdx);
      } else {
        inputRef.current.select();
      }
    }
  }, [isEditing]);

  const startEditing = () => {
    setDraft(currentName);
    setIsEditing(true);
  };

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed) {
      const normalized = trimmed.includes(".") ? trimmed : `${trimmed}.asm`;
      if (normalized !== currentName) {
        renameTab(tabId, normalized);
      }
    }
    setIsEditing(false);
  };

  const cancel = () => {
    setDraft(currentName);
    setIsEditing(false);
  };

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        height: "100%",
        padding: "0 4px",
        fontSize: "13px",
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        startEditing();
      }}
      title="Double-click to rename"
    >
      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{
            width: `${Math.max(8, draft.length + 1)}ch`,
            maxWidth: "180px",
            background: "var(--bg-input)",
            color: "var(--text-primary)",
            border: "1px solid var(--text-accent)",
            borderRadius: "3px",
            padding: "1px 4px",
            fontFamily: "var(--mono)",
            fontSize: "12px",
            outline: "none",
          }}
        />
      ) : (
        <span style={{ userSelect: "none" }}>{currentName}</span>
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          props.api.close();
        }}
        onMouseDown={(e) => e.stopPropagation()}
        title="Close tab"
        aria-label={`Close ${currentName}`}
        style={{
          background: "transparent",
          border: "none",
          color: "inherit",
          opacity: 0.7,
          cursor: "pointer",
          padding: "0 2px",
          fontSize: "14px",
          lineHeight: 1,
        }}
      >
        ×
      </button>
    </div>
  );
}
