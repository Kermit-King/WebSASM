import { useCallback, useEffect, useRef, useState } from "react";
import { DockviewReact, type DockviewReadyEvent } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { ConsolePanel } from "./components/ConsolePanel";
import { EditorPanel } from "./components/EditorPanel";
import { EditorTabHeader } from "./components/EditorTabHeader";
import { GdbPanel } from "./components/GdbPanel";
import { LogPanel } from "./components/LogPanel";
import { MemoryPanel } from "./components/MemoryPanel";
import { RegistersPanel } from "./components/RegistersPanel";
import { Toolbar } from "./components/Toolbar";
import {
  CpuContext,
  ensureDebugPrologue,
  formatTimestamp,
  getNewFileTemplate,
  loadInitialArch,
  loadInitialTabs,
  loadInitialTheme,
  readStorage,
  STORAGE_KEYS,
  writeStorage,
  type EditorTab,
  type GdbLogEntry,
  type LogEntry,
} from "./context/CpuContext";
import type { AppTheme } from "./editor/nasmLanguage";
import type {
  ArchMode,
  FpuState,
  WorkerCommand,
  WorkerResponse,
  XmmRegisterEntry,
} from "./engine/constants";
import type {
  WatchFormat,
  WatchRequest,
  WatchSize,
  WatchValue,
} from "./engine/memory";

const dockviewComponents = {
  editorPanel: EditorPanel,
  registersPanel: RegistersPanel,
  memoryPanel: MemoryPanel,
  logPanel: LogPanel,
  gdbPanel: GdbPanel,
  consolePanel: ConsolePanel,
};

const dockviewTabComponents = {
  editorTab: EditorTabHeader,
};

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const dockviewApiRef = useRef<DockviewReadyEvent["api"] | null>(null);
  const editorsMapRef = useRef<Map<string, any>>(new Map());
  const activeDecorationsMapRef = useRef<Map<string, any>>(new Map());
  const bpDecorationsMapRef = useRef<Map<string, any>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const initialTabsRef = useRef<EditorTab[] | null>(null);
  if (initialTabsRef.current === null) {
    initialTabsRef.current = loadInitialTabs();
  }
  const initialTabs = initialTabsRef.current;

  const logIdRef = useRef(1);
  const gdbLogIdRef = useRef(1);
  const watchIdRef = useRef(1);
  const themeClicksRef = useRef<number[]>([]);
  const nextTabNumRef = useRef(
    Math.max(
      1,
      ...initialTabs.map((t) => parseInt(t.id.replace("editor-", ""), 10) || 1)
    ) + 1
  );

  const [theme, setTheme] = useState<AppTheme>(loadInitialTheme);
  const [arch, setArch] = useState<ArchMode>(loadInitialArch);
  const [tabs, setTabs] = useState<EditorTab[]>(initialTabs);
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    const savedActive = readStorage(STORAGE_KEYS.activeTabId, "");
    return initialTabs.some((t) => t.id === savedActive)
      ? savedActive
      : (initialTabs[0]?.id ?? "editor-1");
  });
  const [debugTabId, setDebugTabId] = useState<string | null>(null);
  const [stdin, setStdin] = useState(() =>
    readStorage(STORAGE_KEYS.stdin, "")
  );
  const [stdout, setStdout] = useState("");
  const [registers, setRegisters] = useState<Record<string, string>>({});
  const [xmmRegisters, setXmmRegisters] = useState<XmmRegisterEntry[]>([]);
  const [fpuState, setFpuState] = useState<FpuState | null>(null);
  const [watches, setWatches] = useState<WatchRequest[]>([]);
  const [watchValues, setWatchValues] = useState<WatchValue[]>([]);
  const [currentLine, setCurrentLine] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>(() => [
    {
      id: 0,
      time: formatTimestamp(),
      message: "Click 'Build & Run' or 'Debug' to start.",
      isError: false,
    },
  ]);
  const [gdbLogs, setGdbLogs] = useState<GdbLogEntry[]>([]);
  const [isDone, setIsDone] = useState(true);
  const [isRunning, setIsRunning] = useState(false);

  const debugTabIdRef = useRef<string | null>(debugTabId);
  debugTabIdRef.current = debugTabId;

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const updateTabCode = useCallback((tabId: string, nextCode: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, code: nextCode } : t))
    );
  }, []);

  const renameTab = useCallback((tabId: string, newName: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, fileName: newName } : t))
    );
  }, []);

  const appendLog = useCallback((message: string, isError = false) => {
    const id = logIdRef.current++;
    const time = formatTimestamp();
    setLogs((prev) => [...prev, { id, time, message, isError }]);
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const clearGdbLogs = useCallback(() => {
    setGdbLogs([]);
  }, []);

  const runGdbCommand = useCallback((command: string) => {
    const cmdHead = command.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (
      cmdHead === "c" ||
      cmdHead === "cont" ||
      cmdHead === "continue" ||
      cmdHead === "n" ||
      cmdHead === "next" ||
      cmdHead === "s" ||
      cmdHead === "step" ||
      cmdHead === "ni" ||
      cmdHead === "nexti" ||
      cmdHead === "si" ||
      cmdHead === "stepi"
    ) {
      setIsRunning(true);
    }
    workerRef.current?.postMessage({
      type: "GDB_COMMAND",
      command,
    } satisfies WorkerCommand);
  }, []);

  const addWatch = useCallback(
    (
      expr: string,
      size: WatchSize,
      format: WatchFormat,
      arraySize = 1,
      isAddress = false
    ) => {
      const id = `w-${watchIdRef.current++}`;
      setWatches((prev) => [
        ...prev,
        { id, expr, size, format, arraySize, isAddress },
      ]);
    },
    []
  );

  const updateWatch = useCallback(
    (
      id: string,
      patch: Partial<Pick<WatchRequest, "size" | "format" | "arraySize" | "isAddress">>
    ) => {
      setWatches((prev) =>
        prev.map((w) => (w.id === id ? { ...w, ...patch } : w))
      );
    },
    []
  );

  const removeWatch = useCallback((id: string) => {
    setWatches((prev) => prev.filter((w) => w.id !== id));
  }, []);

  const hideDebugPanels = useCallback(() => {
    const api = dockviewApiRef.current;
    if (!api) return;
    for (const id of ["memory", "registers", "gdb"]) {
      const panel = api.getPanel(id);
      if (panel) {
        api.removePanel(panel);
      }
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
        setXmmRegisters(msg.xmmRegisters);
        setFpuState(msg.fpuState);
        setWatchValues(msg.watchValues);
        setCurrentLine(msg.currentLine);
        setIsDone(msg.done);
        if (msg.done) {
          hideDebugPanels();
          appendLog("Execution finished.");
        } else if (msg.hitBreakpoint && msg.currentLine !== null) {
          appendLog(`Hit breakpoint at line ${msg.currentLine}.`);
        }
      } else if (msg.type === "GDB_OUTPUT") {
        const id = gdbLogIdRef.current++;
        setGdbLogs((prev) => [
          ...prev,
          {
            id,
            command: msg.command,
            output: msg.output,
            isError: Boolean(msg.isError),
          },
        ]);
        if (msg.breakpoints !== undefined) {
          const targetId = debugTabIdRef.current;
          if (targetId) {
            setTabs((prev) =>
              prev.map((t) =>
                t.id === targetId ? { ...t, breakpoints: msg.breakpoints! } : t
              )
            );
          }
        }
      } else if (msg.type === "ERROR") {
        setIsDone(true);
        hideDebugPanels();
        appendLog(msg.message, true);
      }
    };

    worker.onerror = (err) => {
      setIsRunning(false);
      setIsDone(true);
      hideDebugPanels();
      appendLog(`Worker error: ${err.message}`, true);
    };

    workerRef.current = worker;
    return worker;
  }, [appendLog, hideDebugPanels]);

  useEffect(() => {
    const worker = spawnWorker();
    return () => {
      worker.terminate();
    };
  }, [spawnWorker]);

  // Highlight the current executing line in the tab currently being debugged
  useEffect(() => {
    for (const [tabId, editor] of editorsMapRef.current.entries()) {
      let collection = activeDecorationsMapRef.current.get(tabId);
      if (!collection) {
        collection = editor.createDecorationsCollection([]);
        activeDecorationsMapRef.current.set(tabId, collection);
      }

      if (tabId === debugTabId && currentLine && !isDone) {
        collection.set([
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
        collection.clear();
      }
    }
  }, [currentLine, isDone, debugTabId]);

  const renderTabBreakpoints = useCallback((tabId: string, lines: number[]) => {
    const editor = editorsMapRef.current.get(tabId);
    if (!editor) return;

    let collection = bpDecorationsMapRef.current.get(tabId);
    if (!collection) {
      collection = editor.createDecorationsCollection([]);
      bpDecorationsMapRef.current.set(tabId, collection);
    }

    collection.set(
      lines.map((line) => ({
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
  }, []);

  useEffect(() => {
    for (const tab of tabs) {
      renderTabBreakpoints(tab.id, tab.breakpoints);
    }

    const targetTabId = !isDone && debugTabId ? debugTabId : activeTab?.id;
    const targetTab = tabs.find((t) => t.id === targetTabId);
    workerRef.current?.postMessage({
      type: "SET_BREAKPOINTS",
      lines: targetTab?.breakpoints ?? [],
    } satisfies WorkerCommand);
  }, [tabs, activeTab?.id, debugTabId, isDone, renderTabBreakpoints]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "SET_WATCHES",
      watches,
    } satisfies WorkerCommand);
  }, [watches]);

  // Sync document root theme attribute and persist theme & arch in localStorage
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writeStorage(STORAGE_KEYS.theme, theme);
  }, [theme]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.arch, arch);
  }, [arch]);

  const handleChangeArch = (nextArch: ArchMode) => {
    setArch(nextArch);
    appendLog(
      `Switched target architecture to ${nextArch === "x86" ? "x86 (32-bit, io.inc)" : "x64 (64-bit, io64.inc)"}.`
    );
  };

  const handleToggleTheme = () => {
    if (theme === "hotdog") {
      themeClicksRef.current = [];
      setTheme("light");
      return;
    }

    const now = Date.now();
    const recent = [
      ...themeClicksRef.current.filter((t) => now - t < 3500),
      now,
    ];
    themeClicksRef.current = recent;

    if (recent.length >= 7) {
      themeClicksRef.current = [];
      setTheme("hotdog");
      appendLog("🌭 Hot Dog Stand theme unlocked! Click theme toggle to escape.");
      return;
    }

    setTheme((prev) => (prev === "light" ? "dark" : "light"));
  };

  // Auto-save tabs, activeTabId, and stdin to localStorage
  useEffect(() => {
    writeStorage(STORAGE_KEYS.tabs, JSON.stringify(tabs));
  }, [tabs]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.activeTabId, activeTabId);
  }, [activeTabId]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.stdin, stdin);
  }, [stdin]);

  // Keep every editor tab title in sync with its fileName
  useEffect(() => {
    const api = dockviewApiRef.current;
    if (!api) return;
    for (const tab of tabs) {
      const panel = api.getPanel(tab.id);
      if (panel) {
        panel.api.setTitle(tab.fileName);
      }
    }
  }, [tabs]);

  const showDebugPanels = () => {
    const api = dockviewApiRef.current;
    if (!api) return;

    const debugWidth = Math.max(480, Math.round(api.width * 0.38));

    let registersPanel = api.getPanel("registers");
    if (!registersPanel) {
      registersPanel = api.addPanel({
        id: "registers",
        component: "registersPanel",
        title: "Registers",
        position: { direction: "right" },
        initialWidth: debugWidth,
      });
    }
    if (!api.getPanel("memory")) {
      api.addPanel({
        id: "memory",
        component: "memoryPanel",
        title: "Memory & Watch",
        position: { referencePanel: "registers", direction: "below" },
      });
    }
    if (!api.getPanel("gdb")) {
      const logsPanel = api.getPanel("logs");
      api.addPanel({
        id: "gdb",
        component: "gdbPanel",
        title: "Debug Console (GDB)",
        ...(logsPanel
          ? { position: { referencePanel: "logs", direction: "within" as const } }
          : { position: { referencePanel: "memory", direction: "below" as const } }),
      });
      logsPanel?.api.setActive();
    }
    registersPanel.group.api.setSize({ width: debugWidth });
  };

  const sendCommand = (
    type: Exclude<
      WorkerCommand["type"],
      "SET_BREAKPOINTS" | "SET_WATCHES" | "GDB_COMMAND"
    >
  ) => {
    if (type === "BUILD") {
      if (!activeTab) return;
      appendLog(`Building ${activeTab.fileName} (${arch})...`);
      workerRef.current?.postMessage({
        type: "BUILD",
        source: activeTab.code,
        arch,
      } satisfies WorkerCommand);
      return;
    }
    if (type === "BUILD_AND_RUN") {
      if (!activeTab) return;
      hideDebugPanels();
      setStdout("");
      setCurrentLine(null);
      setDebugTabId(null);
      setIsRunning(true);
      appendLog(`Building & running ${activeTab.fileName} (${arch})...`);
      workerRef.current?.postMessage({
        type: "BUILD_AND_RUN",
        source: activeTab.code,
        stdin,
        arch,
      } satisfies WorkerCommand);
      return;
    }
    if (type === "LOAD") {
      if (!activeTab) return;
      const prepared = ensureDebugPrologue(
        activeTab.code,
        activeTab.breakpoints,
        arch
      );
      if (prepared.inserted) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === activeTab.id
              ? { ...t, code: prepared.source, breakpoints: prepared.breakpoints }
              : t
          )
        );
      }
      setDebugTabId(activeTab.id);
      setRegisters({});
      setXmmRegisters([]);
      setFpuState(null);
      setGdbLogs([]);
      showDebugPanels();
      setStdout("");
      appendLog(`Starting debug session (${activeTab.fileName}, ${arch})...`);
      workerRef.current?.postMessage({
        type: "LOAD",
        source: prepared.source,
        stdin,
        arch,
        breakpoints: prepared.breakpoints,
        watches,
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

  const openEditorTabInDockview = (tab: EditorTab) => {
    const api = dockviewApiRef.current;
    if (!api) return;

    const existingEditorPanel =
      api.getPanel(activeTabId) ??
      tabsRef.current.map((t) => api.getPanel(t.id)).find((p) => p !== undefined);

    if (existingEditorPanel) {
      api.addPanel({
        id: tab.id,
        component: "editorPanel",
        tabComponent: "editorTab",
        title: tab.fileName,
        params: { tabId: tab.id },
        position: { referencePanel: existingEditorPanel, direction: "within" },
      });
      return;
    }

    const consolePanel = api.getPanel("console");
    const logsPanel = api.getPanel("logs");
    api.addPanel({
      id: tab.id,
      component: "editorPanel",
      tabComponent: "editorTab",
      title: tab.fileName,
      params: { tabId: tab.id },
      ...(consolePanel
        ? { position: { referencePanel: consolePanel, direction: "left" as const } }
        : logsPanel
          ? { position: { referencePanel: logsPanel, direction: "above" as const } }
          : {}),
    });
  };

  const handleStop = () => {
    spawnWorker();
    hideDebugPanels();
    setIsRunning(false);
    setIsDone(true);
    setCurrentLine(null);
    setDebugTabId(null);
    appendLog("Execution stopped.");
  };

  const handleNewFile = () => {
    const num = nextTabNumRef.current++;
    const existingNames = new Set(tabs.map((t) => t.fileName));
    const newName = existingNames.has("main.asm") ? `untitled-${num}.asm` : "main.asm";
    const newTab: EditorTab = {
      id: `editor-${num}`,
      fileName: newName,
      code: getNewFileTemplate(arch),
      breakpoints: [],
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
    openEditorTabInDockview(newTab);
    appendLog(`Opened new tab (${newName}).`);
  };

  const handleOpenFileClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const num = nextTabNumRef.current++;
      const newTab: EditorTab = {
        id: `editor-${num}`,
        fileName: file.name,
        code: text,
        breakpoints: [],
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      openEditorTabInDockview(newTab);
      appendLog(`Opened "${file.name}" in new tab.`);
    } catch {
      appendLog(`Failed to open "${file.name}".`, true);
    }
  };

  const handleExportFile = () => {
    if (!activeTab) return;
    const exportName = activeTab.fileName.trim() || "main.asm";
    const blob = new Blob([activeTab.code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    appendLog(`Exported "${exportName}".`);
  };

  // SASM keyboard shortcuts (Ctrl+S, F5, F9, F10, F11)
  const shortcutHandlersRef = useRef({
    exportFile: handleExportFile,
    debugOrContinue: () => sendCommand(isDone ? "LOAD" : "CONTINUE"),
    buildAndRun: () => sendCommand("BUILD_AND_RUN"),
    stepOver: () => sendCommand("STEP_OVER"),
    stepInto: () => sendCommand("STEP_INTO"),
    isDone,
    isRunning,
  });
  shortcutHandlersRef.current = {
    exportFile: handleExportFile,
    debugOrContinue: () => sendCommand(isDone ? "LOAD" : "CONTINUE"),
    buildAndRun: () => sendCommand("BUILD_AND_RUN"),
    stepOver: () => sendCommand("STEP_OVER"),
    stepInto: () => sendCommand("STEP_INTO"),
    isDone,
    isRunning,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const h = shortcutHandlersRef.current;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        h.exportFile();
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        if (!h.isRunning) h.debugOrContinue();
      } else if (e.key === "F9") {
        e.preventDefault();
        if (!h.isRunning) h.buildAndRun();
      } else if (e.key === "F10") {
        e.preventDefault();
        if (!h.isDone && !h.isRunning) h.stepOver();
      } else if (e.key === "F11") {
        e.preventDefault();
        if (!h.isDone && !h.isRunning) h.stepInto();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const registerTabEditor = useCallback(
    (tabId: string, editor: any, monaco: any) => {
      editorsMapRef.current.set(tabId, editor);
      const { GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS } =
        monaco.editor.MouseTargetType;

      editor.onMouseDown((e: any) => {
        if (
          (e.target.type === GUTTER_GLYPH_MARGIN ||
            e.target.type === GUTTER_LINE_NUMBERS ||
            e.target.type === GUTTER_LINE_DECORATIONS) &&
          e.target.position?.lineNumber
        ) {
          const line = e.target.position.lineNumber;
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tabId
                ? {
                    ...t,
                    breakpoints: t.breakpoints.includes(line)
                      ? t.breakpoints.filter((l) => l !== line)
                      : [...t.breakpoints, line].sort((a, b) => a - b),
                  }
                : t
            )
          );
        }
      });

      const currentTab = tabsRef.current.find((t) => t.id === tabId);
      if (currentTab) {
        renderTabBreakpoints(tabId, currentTab.breakpoints);
      }
    },
    [renderTabBreakpoints]
  );

  const getActiveEditor = () =>
    activeTab ? editorsMapRef.current.get(activeTab.id) : null;

  const handleUndo = () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    editor.trigger("toolbar", "undo", null);
  };

  const handleRedo = () => {
    const editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    editor.trigger("toolbar", "redo", null);
  };

  const handleCopy = async () => {
    const editor = getActiveEditor();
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
    const editor = getActiveEditor();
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
    const editor = getActiveEditor();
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

    const firstTab = tabs[0]!;
    event.api.addPanel({
      id: firstTab.id,
      component: "editorPanel",
      tabComponent: "editorTab",
      title: firstTab.fileName,
      params: { tabId: firstTab.id },
    });

    for (let i = 1; i < tabs.length; i++) {
      const tab = tabs[i]!;
      event.api.addPanel({
        id: tab.id,
        component: "editorPanel",
        tabComponent: "editorTab",
        title: tab.fileName,
        params: { tabId: tab.id },
        position: { referencePanel: firstTab.id, direction: "within" },
      });
    }

    // Add Build Log below editor first so it spans the full bottom width
    event.api.addPanel({
      id: "logs",
      component: "logPanel",
      title: "Build Log",
      position: { referencePanel: firstTab.id, direction: "below" },
    });
    // Then split only the top row to put Input / Output on the top right
    event.api.addPanel({
      id: "console",
      component: "consolePanel",
      title: "Input / Output",
      position: { referencePanel: firstTab.id, direction: "right" },
    });

    event.api.getPanel(activeTabId)?.api.setActive();

    event.api.onDidActivePanelChange((e) => {
      if (e.panel && e.panel.id.startsWith("editor-")) {
        setActiveTabId(e.panel.id);
      }
    });

    event.api.onDidRemovePanel((panel) => {
      if (!panel.id.startsWith("editor-")) return;
      editorsMapRef.current.delete(panel.id);
      activeDecorationsMapRef.current.delete(panel.id);
      bpDecorationsMapRef.current.delete(panel.id);
      setDebugTabId((curr) => (curr === panel.id ? null : curr));
      setTabs((prev) => {
        const remaining = prev.filter((t) => t.id !== panel.id);
        setActiveTabId((curr) =>
          curr === panel.id ? (remaining[0]?.id ?? "") : curr
        );
        return remaining;
      });
    });
  };

  const dockviewThemeClass =
    theme === "dark"
      ? "dockview-theme-abyss"
      : theme === "hotdog"
        ? "dockview-theme-light theme-hotdog"
        : "dockview-theme-light";

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-app)" }}>
      <Toolbar
        fileInputRef={fileInputRef}
        theme={theme}
        arch={arch}
        isDone={isDone}
        isRunning={isRunning}
        onToggleTheme={handleToggleTheme}
        onChangeArch={handleChangeArch}
        onNewFile={handleNewFile}
        onOpenFileClick={handleOpenFileClick}
        onFileSelected={handleFileSelected}
        onExportFile={handleExportFile}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onCut={handleCut}
        onCopy={handleCopy}
        onPaste={handlePaste}
        onBuild={() => sendCommand("BUILD")}
        onBuildAndRun={() => sendCommand("BUILD_AND_RUN")}
        onDebugOrContinue={() => sendCommand(isDone ? "LOAD" : "CONTINUE")}
        onStepOver={() => sendCommand("STEP_OVER")}
        onStepInto={() => sendCommand("STEP_INTO")}
        onStop={handleStop}
      />

      <div style={{ flex: 1, minHeight: 0 }}>
        <CpuContext.Provider
          value={{
            theme,
            tabs,
            updateTabCode,
            renameTab,
            registerTabEditor,
            registers,
            xmmRegisters,
            fpuState,
            watches,
            watchValues,
            addWatch,
            updateWatch,
            removeWatch,
            logs,
            clearLogs,
            gdbLogs,
            runGdbCommand,
            clearGdbLogs,
            isDone,
            isRunning,
            stdin,
            setStdin,
            stdout,
          }}
        >
          <DockviewReact
            className={dockviewThemeClass}
            components={dockviewComponents}
            tabComponents={dockviewTabComponents}
            onReady={onReady}
          />
        </CpuContext.Provider>
      </div>
    </div>
  );
}
