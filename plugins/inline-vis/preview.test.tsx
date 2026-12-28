import { expect, mock, test } from "bun:test";
import { registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Dispatch,
  type Json,
  mergeState,
  PluginHost,
} from "@inf.codes/plugin-sdk";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantResponse } from "../chat-renderer/response";
import { interleave } from "../chat-renderer/timeline";
import { chunkBytes, encodeChunk } from "../chats/attachments";
import { ComposerContext } from "../chats/model";
import { official } from "../index";
import { assetLoader, relativePath } from "./assets";
import { frameHeight } from "./html-frame";
import plugin from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  decode,
  maxDocument,
  parseDirective,
  previewReader,
  type Target,
} from "./preview";

registerTranslations(plugin.id, { en, ru });

const target: Target = { file: "report.md", source: "thread-storage" };
const directive = '::inline-vis{file="report.md"}';
const fence = "```inline-vis\n<b>inside</b>\n```";

function render(
  text: string,
  streaming = false,
  mode: "active" | "removed" | "disabled" | "external" = "active",
) {
  const state = mergeState({ local: null, nodes: {} }, official);
  const entry = state.catalog.get(plugin.id);
  if (!entry) throw Error("Missing built-in");
  if (mode === "disabled" || mode === "external") {
    state.catalog = new Map(state.catalog).set(plugin.id, {
      ...entry,
      digest: mode === "external" ? "a".repeat(64) : null,
      status: mode === "disabled" ? "disabled" : "enabled",
    });
  }
  const dispatch = mock(async (): Promise<Json> => null);
  const renderer = {
    id: "chat-renderer",
    Component: () => (
      <ComposerContext
        value={{
          id: "chat",
          nodeId: "mac",
          online: true,
          locked: false,
          insert() {},
          voiceBusy() {},
          bind: () => () => {},
        }}
      >
        <AssistantResponse text={text} streaming={streaming} replyId="turn" />
      </ComposerContext>
    ),
  };
  const sibling = {
    id: "widget",
    slot: plugin.slot,
    Component: () => <div>Unrelated</div>,
  };
  const html = renderToStaticMarkup(
    <PluginHost
      plugins={
        mode === "removed" ? [renderer, sibling] : [renderer, plugin, sibling]
      }
      dispatch={dispatch}
      state={state}
    />,
  );
  expect(dispatch).not.toHaveBeenCalled();
  expect(html).not.toContain("Unrelated");
  return html;
}

test("preview offsets survive a clipped stream and later Markdown segmentation", () => {
  const prefix = "📊 Report\n\n";
  const pair = `${directive}\n\n${fence}\n\n`;
  const all = prefix + pair + pair;
  const offsets = (text: string, textStart: number) => {
    const result: number[] = [];
    renderToStaticMarkup(
      <ChatResponse
        text={text}
        textStart={textStart}
        Block={({ offset }) => {
          result.push(offset);
          return null;
        }}
      />,
    );
    return result;
  };
  const expected = offsets(all, 0);
  expect(expected).toEqual([
    all.indexOf(directive),
    all.indexOf(fence),
    all.lastIndexOf(directive),
    all.lastIndexOf(fence),
  ]);
  const split = prefix.length + pair.length;
  expect(offsets(all.slice(split), split)).toEqual(expected.slice(2));
  const rows = interleave(
    [{ kind: "call", position: { offset: split, order: 1 } }],
    all,
  );
  expect(
    rows.flatMap((row) => ("body" in row ? offsets(row.body, row.start) : [])),
  ).toEqual(expected);
});

test("only completed nonempty inline-vis fences get an opaque frame in assistant replies", () => {
  for (const text of [
    fence,
    fence.replaceAll("\n", "\r\n"),
    "before\n\n````inline-vis\n<p>```</p>\n````\n\nafter",
    "~~~inline-vis\n<b>ok</b>\n~~~~",
  ]) {
    const html = render(text, true);
    expect(html).toContain("<iframe");
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("allow-same-origin");
    expect(html).not.toContain("<b>inside</b>");
  }
  expect(render(fence.slice(0, -3), true)).toContain('role="status"');
  for (const text of [
    "```inline-vis\n\n```",
    fence.slice(0, -3),
    "````inline-vis\ncontent\n```",
    fence.replace("inline-vis", "inline-vis title"),
    fence.replace("inline-vis", "html"),
    `\`\`\`\`markdown\n${fence}\n\`\`\`\``,
  ]) {
    const html = render(text);
    expect(html).not.toContain("<iframe");
    expect(html).toContain("<code");
  }
  expect(renderToStaticMarkup(<ChatResponse text={fence} />)).not.toContain(
    "<iframe",
  );
});

test("disabling preserves the original response and does not mount a different block contribution", () => {
  const builtin = official.find((entry) => entry.manifest.id === plugin.id);
  expect(builtin).toMatchObject({
    required: false,
    status: "enabled",
    digest: null,
    manifest: { slot: plugin.slot },
  });
  expect(plugin.optional).toBe(true);
  for (const mode of ["disabled", "removed", "external"] as const) {
    const html = render(`${fence}\n\n${directive}`, false, mode);
    expect(html).toContain("::inline-vis");
    expect(html).toContain("<code");
    expect(html).not.toContain("<iframe");
  }
});

test("file directives are standalone and never interpreted inside Markdown examples", () => {
  const html = render(`**First**\n${directive}\n${directive}\n_Last_`);
  expect(html).toContain("<strong>First</strong>");
  expect(html).toContain("<em>Last</em>");
  expect(html.match(/role="status"/g)).toHaveLength(2);
  expect(render('::inline-vis{file="../a.md"}')).toContain('role="alert"');
  for (const text of [
    `before ${directive}`,
    `${directive} more`,
    `\\${directive}`,
    `\`${directive}\``,
    `\`\`\`text\n${directive}\n\`\`\``,
    directive.slice(0, -1),
    `> ${directive}`,
    `    ${directive}`,
    `[example](${directive})`,
  ]) {
    const result = render(text, true);
    expect(result).not.toContain('role="alert"');
    expect(result).not.toContain("min-h-20");
  }
});

test("source, file, height, attributes and relative assets are confined", () => {
  expect(parseDirective('file="my folder/page.HTM"')).toEqual({
    file: "my folder/page.HTM",
    source: "workspace",
  });
  expect(parseDirective('file="./reports/overview.md"')?.file).toBe(
    "reports/overview.md",
  );
  expect(
    parseDirective("height=80 source='thread-storage' file='report.md'"),
  ).toEqual({ ...target, height: 80 });
  expect(parseDirective('file="test.markdown" height="2000"')?.height).toBe(
    2000,
  );
  for (const raw of [
    "",
    'file="a.md" extra="a"',
    'file="a.md" file="a.md"',
    'file="a.md" source="root"',
    ...["-1", "79", "2001", "1e3", "80px", "80.0"].map(
      (n) => `file="a.html" height="${n}"`,
    ),
    ...[
      "https://host/a.md",
      "/a.md",
      "../../a.md",
      "C:\\test.md",
      "~/.test.html",
      "page.js",
      "bad\0.md",
    ].map((p) => `file="${p}"`),
  ])
    expect(parseDirective(raw)).toBeUndefined();
  expect(relativePath("reports/sub/page.html", "../chart%20one.svg?v=3")).toBe(
    "reports/chart one.svg",
  );
  for (const path of [
    "https://host/x",
    "/logo.png",
    "../%2e%2e/data.svg",
    "..\\data.svg",
    "file:///x",
    "#hash",
    "%FF",
    "data:image/svg+xml,foo",
  ]) {
    expect(relativePath("reports/index.html", path)).toBeUndefined();
  }
  expect(frameHeight(2)).toBe(80);
  expect(frameHeight(2048)).toBe(2000);
  expect(frameHeight(300, 240)).toBe(240);
  expect(frameHeight(123.4)).toBe(124);
});

test("multi-part UTF-8 previews keep their version, node, source and chat across requests", async () => {
  const value = `${"x".repeat(chunkBytes - 1)}📊`;
  const bytes = new TextEncoder().encode(value);
  let changed = false;
  const dispatch = mock(async (_node: string, action: Action) => {
    const { offset } = action.payload as { offset: number };
    return {
      data: encodeChunk(bytes.slice(offset, offset + chunkBytes)),
      size: bytes.length,
      sha256: (offset && changed ? "b" : "a").repeat(64),
    };
  });
  const reader = previewReader(
    dispatch,
    "linux",
    "1",
    target,
    new AbortController().signal,
  );
  expect(decode((await reader()).bytes)).toBe(value);
  expect(dispatch.mock.calls).toEqual(
    [0, chunkBytes].map((offset) => [
      "linux",
      {
        plugin: "inline-vis",
        action: "preview",
        payload: { id: "1", ...target, offset },
      },
    ]),
  );
  changed = true;
  await expect(reader()).rejects.toThrow("Inconsistent");
  expect(() => decode(new Uint8Array([0xff]))).toThrow();
  expect(() => decode(new Uint8Array([0]))).toThrow();
});

test("oversized, malformed, truncated and cancelled reads cannot create a preview", async () => {
  const controller = new AbortController();
  const valid = { data: "QQ==", size: 1, sha256: "a".repeat(64) };
  for (const part of [
    null,
    { ...valid, size: maxDocument + 1 },
    { ...valid, size: 2 },
    { ...valid, data: "!!" },
    { ...valid, sha256: "" },
    { ...valid, size: -1 },
  ]) {
    await expect(
      previewReader(async () => part, "mac", "1", target, controller.signal)(),
    ).rejects.toThrow();
  }
  const dispatch: Dispatch = mock(async () => valid);
  controller.abort();
  await expect(
    previewReader(dispatch, "mac", "1", target, controller.signal)(),
  ).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
  const read = mock(async () => ({
    bytes: new Uint8Array(2),
    sha256: valid.sha256,
  }));
  const load = assetLoader(read);
  await load("style.css");
  await load("style.css");
  await load("file.env");
  expect(read).toHaveBeenCalledTimes(1);
});
