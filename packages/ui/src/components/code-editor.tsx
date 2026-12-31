import { lazy, Suspense } from "react";

export type CodeEditorProps = {
  path: string;
  value: string;
  readOnly: boolean;
  onChange(value: string): void;
  onSave(): void;
};

const Monaco = lazy(() => import("../lib/monaco"));

export function CodeEditor(props: CodeEditorProps) {
  return (
    <div
      data-slot="code-editor"
      className="relative size-full min-h-0 min-w-0 overflow-hidden"
    >
      <Suspense
        fallback={
          <div role="status" className="p-3 text-sm text-muted-foreground">
            Loading editor…
          </div>
        }
      >
        <Monaco key={props.path} {...props} />
      </Suspense>
    </div>
  );
}
