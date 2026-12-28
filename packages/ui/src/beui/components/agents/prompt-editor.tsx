"use client";

import { history, redo, undo } from "prosemirror-history";
import { type Node as DocNode, Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";

/** One inline object occupies exactly one character, including for caret math. */
export const objectMarker = "\uFFFC";
export interface PromptToken {
  id: string;
  label: string;
  image: boolean;
}
export interface PromptEditorHandle {
  selectionStart: number;
  selectionEnd: number;
  focus(options?: FocusOptions): void;
  setSelectionRange(start: number, end: number): void;
}

const schema = new Schema({
  nodes: {
    doc: { content: "inline*", whitespace: "pre" },
    text: { group: "inline" },
    token: {
      inline: true,
      group: "inline",
      atom: true,
      selectable: false,
      attrs: { id: {}, label: {}, image: {} },
      leafText: () => objectMarker,
      toDOM: ({ attrs }) => [
        "span",
        {
          "data-prompt-token": attrs.id,
          title: String(attrs.label),
          class:
            "mr-1.5 inline-flex max-w-[calc(100%-0.5rem)] items-center gap-1 align-middle rounded-full border border-foreground/10 bg-foreground/5 px-1.5 py-px text-xs leading-4 text-muted-foreground select-none",
          contenteditable: "false",
        },
        [
          "http://www.w3.org/2000/svg svg",
          {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2",
            "stroke-linejoin": "round",
            "stroke-linecap": "round",
            class: "size-3 shrink-0",
            "aria-hidden": "true",
          },
          [
            "http://www.w3.org/2000/svg path",
            {
              d: attrs.image
                ? "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l5-5 3 3 5-6 5 5M8 8h.1"
                : "M6 3h8l5 5v13H5V3h1Zm8 0v6h5M9 13h6m-6 4h6",
            },
          ],
        ],
        ["span", { class: "min-w-0 truncate" }, String(attrs.label)],
      ],
    },
  },
});

function buildDocument(value: string, tokens: PromptToken[]) {
  const nodes: DocNode[] = [];
  let i = 0;
  for (const part of value.split(objectMarker)) {
    if (i > 0) {
      const token = tokens[i - 1];
      if (token) nodes.push(schema.node("token", token));
    }
    if (part) nodes.push(schema.text(part));
    i++;
  }
  return schema.node("doc", null, nodes);
}

interface EditorProps {
  ref: Ref<PromptEditorHandle>;
  value: string;
  tokens: PromptToken[];
  readOnly?: boolean;
  onEdit: (text: string, ids: string[]) => void;
  onCaret: (position: number) => void;
  onKey: (event: KeyboardEvent) => void;
  attributes: Record<string, string>;
  maxRows: number;
  minRows: number;
}

// Mount only when a draft contains inline file references. Never parse markup
// from a clipboard, and never serialize attachment bytes or absolute paths to the DOM.
export function PromptEditor({ ref, ...props }: EditorProps) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const current = useRef(props);
  useLayoutEffect(() => {
    current.current = props;
  });
  useLayoutEffect(() => {
    if (!container.current) return;
    const { value, tokens } = current.current;
    const view = new EditorView(container.current, {
      state: EditorState.create({
        doc: buildDocument(value, tokens),
        plugins: [history()],
      }),
      attributes: current.current.attributes,
      editable: () => !current.current.readOnly,
      dispatchTransaction(tr) {
        const state = view.state.apply(tr);
        view.updateState(state);
        if (tr.docChanged) {
          const ids: string[] = [];
          state.doc.forEach((node) => {
            if (node.type.name === "token") ids.push(node.attrs.id);
          });
          current.current.onEdit(state.doc.textContent, ids);
        }
        if (tr.docChanged || tr.selectionSet)
          current.current.onCaret(
            state.selection.empty ? state.selection.head : -1,
          );
      },
      handleDOMEvents: {
        keydown(view, event) {
          if (
            view.composing ||
            event.isComposing ||
            event.keyCode === 229 ||
            !view.editable
          )
            return false;
          current.current.onKey(event);
          if (event.defaultPrevented) return true;
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "z"
          ) {
            event.preventDefault();
            return (event.shiftKey ? redo : undo)(view.state, view.dispatch);
          }
          if (event.key === "Enter") {
            event.preventDefault();
            view.dispatch(view.state.tr.insertText("\n").scrollIntoView());
            return true;
          }
          return false;
        },
        paste(view, event) {
          if (event.defaultPrevented) return true;
          event.preventDefault();
          const text = event.clipboardData
            ?.getData("text/plain")
            .replaceAll(objectMarker, "")
            .replace(/\r\n?/g, "\n");
          if (text && view.editable)
            view.dispatch(view.state.tr.insertText(text).scrollIntoView());
          return true;
        },
        drop(_view, event) {
          // File drops run on the surrounding composer. Don't let a browser
          // insert a file URL or duplicate a reference via HTML drag data.
          event.preventDefault();
          return true;
        },
      },
      clipboardTextSerializer(slice) {
        return slice.content.textBetween(0, slice.content.size, "", (node) =>
          String(node.attrs.label ?? ""),
        );
      },
    });
    editor.current = view;
    return () => {
      view.destroy();
      editor.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    view.setProps({ attributes: props.attributes });
    if (view.composing) return;
    const next = buildDocument(props.value, props.tokens);
    if (view.state.doc.eq(next)) return;
    const { from, to } = view.state.selection;
    // Keep an external change (e.g. voice input or renumbering) out of
    // typing history. A removed file must not survive as a stale undo item.
    const prev = view.state.doc;
    if (
      next.childCount !== prev.childCount ||
      next.content.size !== prev.content.size
    ) {
      const tr = view.state.tr
        .replaceWith(0, prev.content.size, next.content)
        .setMeta("addToHistory", false);
      const clamp = (n: number) => Math.min(n, tr.doc.content.size);
      tr.setSelection(TextSelection.create(tr.doc, clamp(from), clamp(to)));
      view.updateState(view.state.apply(tr));
    } else {
      const tr = view.state.tr;
      next.forEach((node, pos) => {
        if (node.type.name === "token")
          tr.setNodeMarkup(pos, undefined, node.attrs);
      });
      if (!tr.doc.eq(next))
        tr.replaceWith(0, tr.doc.content.size, next.content);
      view.updateState(view.state.apply(tr.setMeta("addToHistory", false)));
    }
  });

  useImperativeHandle(
    ref,
    () => ({
      get selectionStart() {
        return editor.current?.state.selection.from ?? 0;
      },
      get selectionEnd() {
        return editor.current?.state.selection.to ?? 0;
      },
      focus() {
        editor.current?.focus();
      },
      setSelectionRange(start, end) {
        const view = editor.current;
        if (!view) return;
        const clamp = (n: number) =>
          Math.min(Math.max(0, n), view.state.doc.content.size);
        view.dispatch(
          view.state.tr
            .setSelection(
              TextSelection.create(view.state.doc, clamp(start), clamp(end)),
            )
            .scrollIntoView(),
        );
      },
    }),
    [],
  );
  return (
    <div
      ref={container}
      style={{
        minHeight: props.minRows * 24,
        maxHeight: `min(28dvh, var(--prompt-max-height, 100dvh), ${props.maxRows * 24 + 12}px)`,
      }}
      className="scrollbar-hide overflow-y-auto overscroll-contain px-2 py-1.5 text-(length:--text-message) leading-6 [overflow-wrap:anywhere] [&_.ProseMirror]:min-h-6 [&_.ProseMirror]:whitespace-pre-wrap [&_.ProseMirror]:outline-none"
    />
  );
}
