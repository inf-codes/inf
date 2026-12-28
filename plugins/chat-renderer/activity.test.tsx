import { expect, test } from "bun:test";
import { i18n } from "@inf.codes/i18n";
import type { Json } from "@inf.codes/plugin-sdk";
import { FileDiff, parseDiff } from "@inf.codes/ui/agents/file-diff";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { renderToStaticMarkup } from "react-dom/server";
import {
  citationSources,
  groupCommands,
  projectActivities,
  TurnActivity,
  unmatchedTools,
} from "./activity";
import en from "./locales/activity.en.json";
import ru from "./locales/activity.ru.json";

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function render(activities: Json[] | undefined, busy = false) {
  return renderToStaticMarkup(
    <TurnActivity activities={activities} busy={busy} showSources />,
  );
}

test("activity streams keep concurrent command output separate and replace the final snapshot", () => {
  const events: Json[] = [
    {
      kind: "command",
      id: "a",
      text: "test a",
      status: "running",
      language: "shell",
    },
    { kind: "command", id: "b", text: "test b", status: "running" },
    { kind: "output", id: "a", text: "first " },
    { kind: "output", id: "b", text: "isolated" },
    { kind: "output", id: "a", text: "line" },
    { kind: "command", id: "a", text: "test a", status: "completed" },
    { kind: "output", id: "a", text: "first line", status: "completed" },
    { kind: "result", id: "c", title: "Read", text: "example" },
    { kind: "result", id: "c", text: "more", status: "failed" },
  ];
  const { blocks } = projectActivities(events);
  expect(blocks).toHaveLength(3);
  expect(blocks[0]).toMatchObject({
    kind: "tool",
    command: "test a",
    output: "first line",
    status: "success",
  });
  expect(blocks[1]).toMatchObject({
    kind: "tool",
    command: "test b",
    output: "isolated",
    status: "running",
  });
  expect(blocks[2]).toMatchObject({
    kind: "tool",
    title: "Read",
    output: "example\nmore",
    status: "error",
  });
  const html = render(events, true);
  expect(html).not.toContain("first line");
  expect(html).not.toContain("isolated");
  expect(html).toContain("test a");
  expect(html).toContain("test b");
  expect(html.match(/aria-expanded="false"/g)).toHaveLength(4);
  expect(html).not.toContain('aria-expanded="true"');
  expect(html).toContain("Read");
  expect(html).not.toContain("Run again");
});

test("repeated output deltas stay intact and snapshots replace, even after truncation", () => {
  const command: Json = { kind: "command", id: "a", text: "test a" };
  const delta: Json = { kind: "output", id: "a", text: "x", snapshot: false };
  const events = [command, delta, delta, { ...delta, text: "xx!" }];
  const { blocks } = projectActivities(events);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]).toMatchObject({ command: "test a", output: "xxxx!" });
  const final = { ...delta, text: "done", snapshot: true };
  const complete = projectActivities([delta, ...events, final, final]);
  expect(complete.blocks[0]).toMatchObject({ output: "done" });
  expect(complete.blocks[0].key).toBe(blocks[0].key);
});

test("the tool lifecycle supplies missing command statuses without hiding newer results", () => {
  const command = { kind: "command", id: "c", text: "bun test" };
  const output = { kind: "output", id: "c", text: "line" };
  const position = { offset: 5, order: 2 };
  const call = { id: "c", name: "Shell", status: "in_progress", position };
  const running = {
    id: "c",
    text: command.text,
    position,
    startedAt: 123,
    output: "line",
  };
  const live = projectActivities([{ ...command, position }, output], [call]);
  expect(live.blocks).toHaveLength(1);
  expect(live.blocks[0]).toMatchObject({
    command: command.text,
    status: "running",
  });
  for (const events of [[output], []]) {
    const clipped = projectActivities(events, [call], [], [running]);
    expect(clipped.blocks).toHaveLength(1);
    expect(clipped.blocks[0]).toMatchObject({
      key: live.blocks[0].key,
      position,
      command: command.text,
      output: "line",
      status: "running",
    });
  }
  expect(
    projectActivities([command], [{ ...call, status: "completed" }]).blocks[0],
  ).toMatchObject({ status: "success" });
  expect(
    projectActivities([{ ...command, status: "failed" }], [call]).blocks[0],
  ).toMatchObject({ status: "error" });
});

test("plans use the last snapshot and context stays out of the timeline", () => {
  const events: Json[] = [
    { kind: "context", used: 1, limit: 10 },
    { kind: "context", used: 300, limit: 1000 },
    { kind: "context", used: -1, limit: 2000 },
    { kind: "plan", steps: [{ text: "obsolete", status: "pending" }] },
    {
      kind: "plan",
      steps: [
        { text: "Read", status: "completed" },
        { text: "Check", status: "active" },
        { text: "Report", status: "pending" },
        { text: "Failed test", status: "failed" },
        null,
      ],
    },
    { kind: "status", text: "Start" },
    { kind: "status", text: "Checking" },
  ];
  const data = projectActivities(events);
  expect(data.steps.map((item) => item.status)).toEqual([
    "completed",
    "in-progress",
    "pending",
    "failed",
  ]);
  const html = render(events, true);
  expect(html).toContain("Checking");
  expect(html).toContain("Report");
  expect(html).not.toContain("obsolete");
  expect(render([{ kind: "context", used: 123 }])).toBe("");
  expect(render([{ kind: "context", used: 123, limit: 1000 }])).toBe("");
  expect(render([{ kind: "plan", text: "Plain plan" }])).toContain(
    "Plain plan",
  );
});

test("one row per invocation, preserving repeated commands and separating runs at a diff", () => {
  const commands = ["one", "two", "three", "four"].map((id) => ({
    id,
    kind: "command",
    text: "pwd",
    status: "completed",
  }));
  const tools = commands.map(({ id, text, status }) => ({
    id,
    name: text,
    status,
  }));
  const extra = { id: "five", name: "pwd", status: "completed" };
  expect(unmatchedTools([...tools, extra], commands)).toEqual([extra]);
  expect(
    unmatchedTools([{ ...extra, status: "running" }, ...tools, extra], []),
  ).toEqual([extra, ...tools]);
  expect(
    unmatchedTools([extra], [{ kind: "status", id: "five", text: "working" }]),
  ).toEqual([extra]);
  expect(groupCommands(projectActivities(commands).blocks)).toHaveLength(1);
  const split = projectActivities([
    ...commands.slice(0, 2),
    { kind: "diff", text: "@@ -1 +1 @@\n-a\n+b" },
    ...commands.slice(2),
  ]).blocks;
  expect(groupCommands(split).map((block) => block.kind)).toEqual([
    "commands",
    "diff",
    "commands",
  ]);
  expect(render(commands).match(/aria-expanded="false"/g)).toHaveLength(5);
  expect(render(commands.slice(0, 1))).not.toContain('hidden=""');
});

test("activity keys survive prepended history, repeated files and clipped tool output", () => {
  const position = { offset: 7, order: 4 };
  const diff = {
    kind: "diff",
    id: "edit",
    path: "same.ts",
    text: "+line",
    position,
  };
  const prefix = "a".repeat(128);
  const call = { kind: "command", id: `${prefix}1`, text: "pwd" };
  const again = { ...call, id: `${prefix}2` };
  const legacy = { kind: "result", text: "line" };
  const activities = [diff, diff, call, again, legacy, legacy];
  const keys = (rows: Json[]) =>
    projectActivities(rows).blocks.map((row) => row.key);
  const live = keys(activities);
  expect(new Set(live).size).toBe(activities.length);
  expect(
    keys([
      { ...diff, position: { ...position, order: 2 } },
      { ...diff, path: "other.ts" },
      { ...call, id: "earlier" },
      ...activities,
      { kind: "output", id: call.id, text: "line" },
    ]).slice(3),
  ).toEqual(live);
  expect(keys([{ kind: "output", id: call.id, text: "new output" }])).toEqual([
    live[2],
  ]);
  const trace = { id: call.id, name: "Shell", status: "running", position };
  expect(projectActivities([], [trace]).blocks[0].key).toBe(live[2]);
});

test("unified diffs preserve headers and supplied hunk counters without inventing line numbers", () => {
  const diff =
    "--- a/file.rs\n+++ b/file.rs\n@@ -3,2 +6,3 @@\n keep\n-old\n+new\n+extra\n@@ -10 +14 @@\n-last\n+final\n";
  const lines = parseDiff(diff).sections[0].lines;
  expect(lines.slice(0, 3).every((line) => line.type === "context")).toBe(true);
  expect(lines[3]).toMatchObject({ content: "keep", oldLine: 3, newLine: 6 });
  expect(lines[4]).toMatchObject({
    content: "old",
    type: "removed",
    oldLine: 4,
  });
  expect(lines[4].newLine).toBeUndefined();
  expect(lines[6]).toMatchObject({
    content: "extra",
    type: "added",
    newLine: 8,
  });
  expect(lines.at(-1)).toMatchObject({ content: "final", newLine: 14 });
  expect(parseDiff("+partial").sections[0].lines[0].newLine).toBeUndefined();
  const html = render([
    { kind: "diff", path: "file.rs", text: diff },
    { kind: "code", language: "python", text: "print(42)" },
  ]);
  expect(html).toContain("file.rs");
  expect(html).toContain("print(42)");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("+3");
  expect(html).toContain("−2");
  expect(html).not.toContain("extra");
  expect(renderToStaticMarkup(<FileDiff patch={diff} defaultOpen />)).toContain(
    "extra",
  );
});

test("activity grammars respect explicit metadata and keep one disclosure per file in a call", () => {
  const patch = "+++ b/other.py\n@@ -0,0 +1 @@\n+const value = 2;";
  const call = { kind: "diff", id: "edit", text: patch, status: "running" };
  const first = { ...call, path: "src/one file.ts", language: "rs" };
  const second = { ...call, path: "two.py", language: "text" };
  const { blocks } = projectActivities([
    first,
    second,
    call,
    { kind: "code", language: "patch", text: patch },
    { kind: "code", path: "lib/test.TS", text: "const n = 1;" },
    { kind: "code", path: "test.ts", language: "py", text: "print(2)" },
  ]);
  expect(blocks[0]).toMatchObject({
    kind: "diff",
    file: "one file.ts",
    language: "rust",
    streaming: true,
  });
  expect(blocks[1]).toMatchObject({ file: "two.py", language: "text" });
  expect(blocks[2]).toMatchObject({ kind: "diff", body: patch });
  expect(blocks[3]).toMatchObject({ kind: "diff", body: patch });
  expect(blocks[4]).toMatchObject({
    kind: "code",
    file: "test.TS",
    language: "typescript",
  });
  expect(blocks[5]).toMatchObject({ kind: "code", language: "python" });
  expect(new Set(blocks.map((block) => block.key)).size).toBe(blocks.length);
  const updated = projectActivities([
    { kind: "command", text: "test" },
    second,
    { ...first, text: `${patch}\n+more`, status: "completed" },
  ]);
  expect(updated.blocks[2]).toMatchObject({
    key: blocks[0].key,
    streaming: false,
  });
  expect(updated.blocks[1].key).toBe(blocks[1].key);
  const html = render([first, second, call], true);
  expect(html.match(/aria-expanded="false"/g)).toHaveLength(3);
  expect(html).toContain("one file.ts");
  expect(html).toContain("other.py");
  expect(html).not.toContain("src/");
  expect(html).not.toContain("const value");
});

test("citations remove credentials, fragments and queries, deduplicate receipts and never request an icon", () => {
  const input: Json[] = [
    {
      kind: "citation",
      url: "https://example.test/docs?token=hidden#caption",
      title: "Reference",
    },
    { kind: "citation", url: "https://example.test/docs" },
    ...[
      "https://user:pass@example.com/",
      "file:///tmp/file",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "http://127.0.0.1/",
      "http://[::1]/",
      "https://host.local",
      "http://test.internal/",
      "https://foo.localhost.",
      "http://example.test/\nnext",
    ].map((url) => ({ kind: "citation", url })),
  ];
  const sources = citationSources(input);
  expect(sources).toHaveLength(1);
  expect(sources[0]).toMatchObject({
    id: "1",
    domain: "example.test",
    title: "Reference",
    url: "https://example.test/docs",
  });
  const html = renderToStaticMarkup(
    <StreamingResponse status="complete" sources={sources} defaultSourcesOpen>
      Answer
    </StreamingResponse>,
  );
  expect(html).toContain("Reference");
  expect(html).not.toContain("hidden#");
  expect(html).not.toContain("<img");
  expect(render(input)).not.toContain("<img");
  expect(
    renderToStaticMarkup(<TurnActivity activities={input} busy={false} />),
  ).toBe("");
});

test("only bounded, correctly labelled inline raster images are displayed", () => {
  const unsafe = [
    "https://example.test/image.png",
    "file:///tmp/image.png",
    "data:image/svg+xml;base64,PHN2Zy8+",
    "data:image/png;base64,PHN2Zy8+",
    png.replace("png", "jpeg"),
    png + "A".repeat(25 * 1024),
  ];
  for (const image of unsafe)
    expect(render([{ kind: "image", image }])).toBe("");
  const html = render([
    {
      kind: "image",
      image: png,
      path: "/tmp/hidden",
      url: "https://example.test/img",
    },
  ]);
  expect(html).toContain('data-slot="image-generation"');
  expect(html).toContain(png);
  expect(html).toContain("1 × 1");
  expect(html).not.toContain("1024 × 1024");
  expect(html).not.toContain("https://example.test");
});

test("unknown data is dropped, plain code and tool output are escaped, and both locales are registered", () => {
  expect(render(undefined)).toBe("");
  expect(
    render([null, 42, [], {}, { kind: "raw", args: { text: "hidden" } }]),
  ).toBe("");
  const html = render([
    {
      kind: "result",
      title: "<script>title</script>",
      text: "<script>alert(1)</script>",
      args: { message: "hidden-value" },
    },
    {
      kind: "code",
      text: "<img src=outside>",
      language: "unsupported",
      path: "../../hidden-path",
    },
  ]);
  expect(html).toContain("&lt;script&gt;title");
  expect(html).not.toContain("alert(1)");
  expect(html).toContain("&lt;img src=outside&gt;");
  expect(html).not.toContain("hidden-value");
  expect(html).not.toContain("hidden-path");
  const keys = (entries: object) =>
    [
      ...new Set(
        Object.keys(entries).map((k) =>
          k.replace(/_(one|few|many|other)$/, ""),
        ),
      ),
    ].sort();
  expect(keys(en)).toEqual(keys(ru));
  expect(i18n.t("command", { ns: "provider-activity", lng: "ru" })).toBe(
    ru.command,
  );
  expect(i18n.t("command", { ns: "provider-activity", lng: "en" })).toBe(
    en.command,
  );
});
