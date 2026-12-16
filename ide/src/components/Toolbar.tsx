import type { ChangeEvent, RefObject } from "react";
import buildIcon from "../assets/icons/build.png";
import buildRunIcon from "../assets/icons/build_run.png";
import continueIcon from "../assets/icons/continue.png";
import copyIcon from "../assets/icons/copy.png";
import cutIcon from "../assets/icons/cut.png";
import debugIcon from "../assets/icons/debug.png";
import exportIcon from "../assets/icons/export.png";
import fileIcon from "../assets/icons/file.png";
import openIcon from "../assets/icons/open.png";
import pasteIcon from "../assets/icons/paste.png";
import redoIcon from "../assets/icons/redo.png";
import stepIntoIcon from "../assets/icons/step_in.png";
import stepOverIcon from "../assets/icons/step_on.png";
import stopIcon from "../assets/icons/stop.png";
import undoIcon from "../assets/icons/undo.png";
import type { AppTheme } from "../editor/nasmLanguage";
import type { ArchMode } from "../engine/constants";

export interface ToolbarProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  theme: AppTheme;
  arch: ArchMode;
  isDone: boolean;
  isRunning: boolean;
  onToggleTheme: () => void;
  onChangeArch: (arch: ArchMode) => void;
  onNewFile: () => void;
  onOpenFileClick: () => void;
  onFileSelected: (e: ChangeEvent<HTMLInputElement>) => void;
  onExportFile: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onBuild: () => void;
  onBuildAndRun: () => void;
  onDebugOrContinue: () => void;
  onStepOver: () => void;
  onStepInto: () => void;
  onStop: () => void;
}

const dividerStyle = {
  width: "1px",
  height: "20px",
  background: "var(--border-color)",
  margin: "0 6px",
};

export function Toolbar({
  fileInputRef,
  theme,
  arch,
  isDone,
  isRunning,
  onToggleTheme,
  onChangeArch,
  onNewFile,
  onOpenFileClick,
  onFileSelected,
  onExportFile,
  onUndo,
  onRedo,
  onCut,
  onCopy,
  onPaste,
  onBuild,
  onBuildAndRun,
  onDebugOrContinue,
  onStepOver,
  onStepInto,
  onStop,
}: ToolbarProps) {
  const themeLabel =
    theme === "hotdog" ? "🌭 Hot Dog" : theme === "dark" ? "🌙 Dark" : "☀️ Light";

  return (
    <div
      style={{
        padding: "6px 14px",
        display: "flex",
        gap: "4px",
        alignItems: "center",
        background: "var(--bg-toolbar)",
        borderBottom: "1px solid var(--border-color)",
      }}
    >
      <strong
        className="toolbar-brand"
        style={{ color: "var(--text-primary)", marginRight: "12px", fontFamily: "monospace" }}
      >
        WebSASM
      </strong>
      <input
        ref={fileInputRef}
        type="file"
        accept=".asm,.inc,.s,.txt"
        onChange={onFileSelected}
        style={{ display: "none" }}
      />
      <button className="toolbar-btn" onClick={onNewFile} title="New assembly tab" aria-label="New">
        <img src={fileIcon} alt="New" />
      </button>
      <button className="toolbar-btn" onClick={onOpenFileClick} title="Open .asm file" aria-label="Open">
        <img src={openIcon} alt="Open" />
      </button>
      <button className="toolbar-btn" onClick={onExportFile} title="Export .asm file (Ctrl+S)" aria-label="Export">
        <img src={exportIcon} alt="Export" />
      </button>

      <span style={dividerStyle} />

      <button className="toolbar-btn" onClick={onUndo} title="Undo (Ctrl+Z)" aria-label="Undo">
        <img src={undoIcon} alt="Undo" />
      </button>
      <button className="toolbar-btn" onClick={onRedo} title="Redo (Ctrl+Y)" aria-label="Redo">
        <img src={redoIcon} alt="Redo" />
      </button>
      <button className="toolbar-btn" onClick={onCut} title="Cut (Ctrl+X)" aria-label="Cut">
        <img src={cutIcon} alt="Cut" />
      </button>
      <button className="toolbar-btn" onClick={onCopy} title="Copy (Ctrl+C)" aria-label="Copy">
        <img src={copyIcon} alt="Copy" />
      </button>
      <button className="toolbar-btn" onClick={onPaste} title="Paste (Ctrl+V)" aria-label="Paste">
        <img src={pasteIcon} alt="Paste" />
      </button>

      <span style={dividerStyle} />

      <button className="toolbar-btn" onClick={onBuild} disabled={isRunning} title="Build (assemble only)" aria-label="Build">
        <img src={buildIcon} alt="Build" />
      </button>
      <button className="toolbar-btn" onClick={onBuildAndRun} disabled={isRunning} title="Build & Run (F9)" aria-label="Build and Run">
        <img src={buildRunIcon} alt="Build & Run" />
      </button>
      <button className="toolbar-btn" onClick={onStop} disabled={!isRunning} title="Stop running program" aria-label="Stop Run">
        <img src={stopIcon} alt="Stop" />
      </button>

      <span style={dividerStyle} />

      <button
        className="toolbar-btn"
        onClick={onDebugOrContinue}
        disabled={isRunning}
        title={isDone ? "Debug (F5)" : "Continue until next breakpoint (F5)"}
        aria-label={isDone ? "Debug" : "Continue"}
      >
        {isDone ? <img src={debugIcon} alt="Debug" /> : <img src={continueIcon} alt="Continue" />}
      </button>
      <button className="toolbar-btn" onClick={onStepOver} disabled={isDone || isRunning} title="Step Over (F10)" aria-label="Step Over">
        <img src={stepOverIcon} alt="Step Over" />
      </button>
      <button className="toolbar-btn" onClick={onStepInto} disabled={isDone || isRunning} title="Step Into (F11)" aria-label="Step Into">
        <img src={stepIntoIcon} alt="Step Into" />
      </button>
      <button className="toolbar-btn" onClick={onStop} disabled={isDone && !isRunning} title="Stop debug session" aria-label="Stop Debug">
        <img src={stopIcon} alt="Stop" />
      </button>

      <div
        style={{
          marginLeft: "auto",
          display: "flex",
          alignItems: "center",
          gap: "6px",
        }}
      >
        <select
          className="ui-select"
          value={arch}
          disabled={!isDone || isRunning}
          onChange={(e) => onChangeArch(e.target.value as ArchMode)}
          title="Target architecture: x64 (64-bit, io64.inc) or x86 (32-bit, io.inc)"
          aria-label="Target architecture"
          style={{
            padding: "4px 8px",
            fontSize: "12px",
            fontFamily: "monospace",
            fontWeight: 600,
          }}
        >
          <option value="x64">x64 (64-bit)</option>
          <option value="x86">x86 (32-bit)</option>
        </select>

        <button
          className="toolbar-btn"
          onClick={onToggleTheme}
          style={{ padding: "4px 10px", fontWeight: 500 }}
          title="Toggle Light / Dark mode"
          aria-label="Toggle theme"
        >
          {themeLabel}
        </button>
      </div>
    </div>
  );
}
