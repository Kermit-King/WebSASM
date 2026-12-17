import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import Editor, { loader } from "@monaco-editor/react";
import type { IDockviewPanelProps } from "dockview-react";
import { useCpuContext } from "../context/CpuContext";
import {
  MONACO_THEME_BY_APP_THEME,
  NASM_LANGUAGE_ID,
  registerNasmLanguage,
} from "../editor/nasmLanguage";

(globalThis as unknown as { MonacoEnvironment?: { getWorker: () => Worker } }).MonacoEnvironment = {
  getWorker() {
    return new editorWorker();
  },
};
loader.config({ monaco });
(globalThis as unknown as { monaco?: typeof monaco }).monaco = monaco;

export function EditorPanel(props: IDockviewPanelProps<{ tabId?: string }>) {
  const { theme, tabs, updateTabCode, registerTabEditor } = useCpuContext();
  const tabId = props.params?.tabId ?? props.api.id;
  const tab = tabs.find((t) => t.id === tabId);

  if (!tab) return null;

  return (
    <Editor
      height="100%"
      path={tab.id}
      defaultLanguage={NASM_LANGUAGE_ID}
      theme={MONACO_THEME_BY_APP_THEME[theme]}
      beforeMount={registerNasmLanguage}
      value={tab.code}
      onMount={(editor, monaco) => registerTabEditor(tab.id, editor, monaco)}
      onChange={(val) => updateTabCode(tab.id, val ?? "")}
      options={{
        minimap: { enabled: false },
        fontSize: 14,
        glyphMargin: false,
        folding: false,
        showFoldingControls: "never",
        lineDecorationsWidth: 20,
        lineNumbersMinChars: 3,
      }}
    />
  );
}
