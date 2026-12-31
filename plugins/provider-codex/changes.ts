// Codex sends the complete contents of additions and deletions. Only updates
// carry unified diffs. The activity API accepts plain text, so preserve the
// direction and line numbers using standard hunks that older views also read.
export function filePatch(kind: unknown, text: string) {
  if (!text || (kind !== "add" && kind !== "delete")) return text;
  const body = text.replace(/\r\n?/g, "\n");
  const lines = body.replace(/\n$/, "").split("\n");
  const add = kind === "add";
  const header = add
    ? `@@ -0,0 +1,${lines.length} @@`
    : `@@ -1,${lines.length} +0,0 @@`;
  const patch = [header, ...lines.map((line) => (add ? "+" : "-") + line)];
  if (!body.endsWith("\n")) patch.push("\\ No newline at end of file");
  return patch.join("\n");
}
