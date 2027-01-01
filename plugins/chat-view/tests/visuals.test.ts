import { expect, test } from "bun:test";
import { interleave } from "../activity-model";
import { segmentBlocks, visualBlocks } from "../visuals";

const directive = '::inline-vis{file="reports/notes.md" height="310"}';
const html = "<strong>Outcome</strong>";
const fence = `~~~inline-vis\n${html}\n~~~`;

test("a final external chart reference offers recovery without becoming a file read", () => {
  const line = 'visualize  {"path":"/tmp/mandarins-at-midnight.html"}';
  const text = `Here is the chart.\n\n${line}\n`;
  expect(visualBlocks(text, "completed").map((b) => b.data)).toEqual([
    { external: line },
  ]);
  expect(visualBlocks(text, "running")).toEqual([]);
  for (const example of [
    `> ${line}`,
    `~~~text\n${line}\n~~~`,
    `- ${line}`,
    `Example: ${line}`,
    `${line}\nMore`,
    'visualize {"path":"a.html","extra":1}',
  ]) {
    expect(visualBlocks(example, "completed")).toEqual([]);
  }
});

test("offer only closed top-level inline-vis fences and standalone file lines in source order", () => {
  const text = ["A summary", fence, "More detail", directive, "End."].join(
    "\n",
  );
  const parts = visualBlocks(text, "completed");
  expect(parts.map((part) => part.data)).toEqual([{ html }, { directive }]);
  expect(parts.map(({ start, end }) => text.slice(start, end))).toEqual([
    fence,
    directive,
  ]);
  expect(visualBlocks("  " + directive, "completed")[0]?.data).toEqual({
    directive,
  });
  expect(
    visualBlocks(directive + "\r\n" + directive, "completed"),
  ).toHaveLength(2);
  const longer = "````inline-vis\r\n<div>```</div>\r\n````";
  expect(visualBlocks(longer, "completed")[0]?.data).toEqual({
    html: "<div>```</div>",
  });
});

test("incomplete fences only report progress, files wait for completion", () => {
  const partial = "```inline-vis\n<div>";
  for (const status of ["running", "waiting_for_input"] as const) {
    expect(visualBlocks(partial, status)[0]?.data).toEqual({ writing: true });
    expect(visualBlocks(fence, status)[0]?.data).toEqual({ html });
    expect(visualBlocks(directive, status)).toEqual([]);
  }
  for (const status of ["cancelled", "failed", "interrupted"] as const)
    expect(visualBlocks(fence + "\n" + directive, status)).toEqual([]);
  for (const value of [
    partial,
    "````inline-vis\nhello\n```",
    "~~~inline-vis\n \n~~~",
    "~~~inline-vis preview\nhello\n~~~",
  ])
    expect(visualBlocks(value, "completed")).toEqual([]);
});

test("never turn examples or nested Markdown into previews", () => {
  for (const text of [
    "> " + directive,
    "- " + directive,
    "    " + directive,
    "\\" + directive,
    "See " + directive,
    directive + " here",
    "`" + directive + "`",
    "```text\n" + directive + "\n```",
    "```\n" + directive,
    "````html\n" + fence + "\n````",
    "<div>\n" + directive + "\n</div>",
    "`example\n" + directive + "\nexample`",
    "[example\n" + directive + "\n](https://example.invalid)",
    "> ~~~inline-vis\n> hello\n> ~~~",
    "x".repeat(100_000) + "\n" + directive,
  ])
    expect(visualBlocks(text, "completed")).toEqual([]);
  expect(visualBlocks((directive + "\n").repeat(50), "completed")).toHaveLength(
    8,
  );
});

test("activity offsets cannot split a preview or expose a directive inside code", () => {
  const code = "```text\n" + directive + "\n```";
  const text = "📊\n" + code + "\n" + fence + "\n" + directive;
  const before = text.indexOf(fence);
  const items = [
    text.indexOf(directive),
    before,
    text.lastIndexOf(directive) + 10,
  ].map((offset, i) => ({
    id: String(i),
    kind: "Tool",
    title: "Reading",
    offset,
  }));
  const blocks = visualBlocks(text, "completed");
  const shown = interleave(text, items).flatMap((segment) =>
    segment.kind === "text"
      ? segmentBlocks(blocks, segment.offset, segment.text.length).map(
          (block) => block.data,
        )
      : [],
  );
  expect(shown).toEqual([{ html }]);
});
