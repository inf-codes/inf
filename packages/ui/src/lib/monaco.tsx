import {
  editor,
  KeyCode,
  KeyMod,
  languages,
  Uri,
} from "monaco-editor/editor/editor.api";
import "monaco-editor/features/bracketMatching/register";
import "monaco-editor/features/clipboard/register";
import "monaco-editor/features/codicon/register";
import "monaco-editor/features/comment/register";
import "monaco-editor/features/contextmenu/register";
import "monaco-editor/features/cursorUndo/register";
import "monaco-editor/features/find/register";
import "monaco-editor/features/folding/register";
import "monaco-editor/features/gotoLine/register";
import "monaco-editor/features/iPadShowKeyboard/register";
import "monaco-editor/features/indentation/register";
import "monaco-editor/features/linesOperations/register";
import "monaco-editor/features/multicursor/register";
import "monaco-editor/features/tokenization/register";
import "monaco-editor/features/wordOperations/register";
import "monaco-editor/languages/definitions/register.all";
import { useLayoutEffect, useRef } from "react";
import type { CodeEditorProps } from "../components/code-editor";

declare const __INF_EDITOR_WORKER__: string;
globalThis.MonacoEnvironment = {
  getWorker() {
    const url = URL.createObjectURL(
      new Blob([__INF_EDITOR_WORKER__], { type: "text/javascript" }),
    );
    try {
      return new Worker(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  },
};

// Use syntax-only grammars. The WebView never fetches a language server,
// project dependencies or JSON schemas on the user's behalf.
languages.register({ id: "json", extensions: [".json", ".jsonc", ".jsonl"] });
languages.setMonarchTokensProvider("json", {
  tokenizer: {
    root: [
      [/\/\/.*/, "comment"],
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "key"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/[{}[\]]/, "@brackets"],
    ],
  },
});
languages.register({
  id: "nginx",
  extensions: [".nginx"],
  filenames: ["nginx.conf"],
});
languages.setLanguageConfiguration("nginx", { comments: { lineComment: "#" } });
languages.setMonarchTokensProvider("nginx", {
  tokenizer: {
    root: [
      [/#.*/, "comment"],
      [/^\s*[\w-]+/, "keyword"],
      [/\$[\w]+/, "variable"],
      [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/, "string"],
      [/\b\d+[kmghs]?\b/i, "number"],
      [/[{}]/, "@brackets"],
    ],
  },
});

function language(path: string) {
  if (/(^|\/)nginx(\/.*)?\.conf$/i.test(path)) return "nginx";
  if (/\.env(\.|$)|\.(toml|conf)$/i.test(path)) return "ini";
  return undefined;
}

function theme() {
  return document.documentElement.classList.contains("dark") ? "vs-dark" : "vs";
}

let sequence = 0;
export default function Monaco(props: CodeEditorProps) {
  const node = useRef<HTMLDivElement>(null);
  const instance = useRef<editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    instance.current?.updateOptions({ readOnly: props.readOnly });
  }, [props.readOnly]);
  useLayoutEffect(() => {
    const view = instance.current;
    if (view && view.getValue() !== props.value) view.setValue(props.value);
  }, [props.value]);
  useLayoutEffect(() => {
    if (!node.current) return;
    const { value, path, readOnly } = latest.current;
    // Let Monaco infer the syntax from a purely in-memory path. Distinct panes
    // may edit the same relative path on different workspaces or machines.
    const model = editor.createModel(
      value,
      language(path),
      Uri.from({
        scheme: "inmemory",
        path: `/editor-${++sequence}/${path}`,
      }),
    );
    const view = editor.create(node.current, {
      model,
      readOnly,
      theme: theme(),
      ariaLabel: "File content",
      automaticLayout: true,
      editContext: false,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      lineHeight: 21,
      lineNumbersMinChars: 3,
      minimap: { enabled: false },
      padding: { top: 12, bottom: 12 },
      scrollBeyondLastLine: false,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      stickyScroll: { enabled: false },
    });
    instance.current = view;
    const onEdit = view.onDidChangeModelContent((event) => {
      // Reloading via setValue flushes the model. Only propagate user edits.
      if (!event.isFlush) latest.current.onChange(view.getValue());
    });
    const save = view.addAction({
      id: "inf.save",
      label: "Save",
      keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
      run: () => latest.current.onSave(),
    });
    const observer = new MutationObserver(() => editor.setTheme(theme()));
    observer.observe(document.documentElement, { attributeFilter: ["class"] });
    return () => {
      observer.disconnect();
      save.dispose();
      onEdit.dispose();
      view.dispose();
      model.dispose();
      instance.current = null;
    };
  }, []);
  return <div ref={node} className="size-full" />;
}
