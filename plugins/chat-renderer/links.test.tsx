import { expect, test } from "bun:test";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { renderToStaticMarkup } from "react-dom/server";
import { formulas } from "../latex/source";
import type { Generation } from "./images";
import { originalForLink } from "./original-link";
import { codexFooter } from "./response";

const original = {
  id: "image-1",
  status: "completed",
  raster: { mimeType: "image/png", width: 10, height: 20, size: 300 },
} satisfies Generation;
const path = "/tmp/.codex/generated_images/session/test file.png";

function inline(source: string) {
  return formulas(source).map(({ start, end, body }) => ({
    start,
    end,
    content: <span data-math={body} />,
  }));
}

test("an opaque Markdown construct cannot expose a masked source range", () => {
  for (const text of [
    ">     $x$",
    "-     $x$",
    "https://example.test/a>$x$",
    "\x60a $x$ b\x60",
  ]) {
    const start = text.indexOf("$x$");
    const html = renderToStaticMarkup(
      <ChatResponse
        text={text}
        inline={() => [
          { start, end: start + 3, content: "Unexpected replacement" },
        ]}
      />,
    );
    expect(html).toContain("$x$");
    expect(html).not.toMatch(/\uE000|%ee%80%80|Unexpected replacement/i);
  }
});

test("inline source ranges preserve Markdown links, code, directives and exact fence positions", () => {
  const text = [
    "🧭 **Start** $x^*y+xy^*$ [price $a$](https://example.test/$a$) \x60$code$\x60",
    "",
    "\\[",
    "a_i",
    "",
    "=",
    "\\begin{bmatrix}x_0\\\\x_1\\end{bmatrix}",
    "\\]",
    "",
    "Use $b$",
    '::inline-vis{file="a/$v$.svg"}',
    "or $c$",
    "",
    "\x60\x60\x60inline-vis",
    "$d$",
    "\x60\x60\x60",
    "",
    "| Item | Mode |",
    "| --- | --- |",
    "| $|a|^2$ | \x60$x$\x60 |",
    "",
    "End \uE000 $z$",
  ].join("\r\n");
  const html = renderToStaticMarkup(
    <ChatResponse
      text={text}
      streaming
      inline={inline}
      Block={(block) => (
        <span data-block={block.kind === "fence" ? block.status : block.kind}>
          {block.body}
        </span>
      )}
    />,
  );
  expect(html).toContain("<strong>Start</strong>");
  expect(html).toContain('href="https://example.test/$a$"');
  expect(html).toContain("price $a$");
  expect(html).toContain("<code>$code$</code>");
  expect(html).toContain('data-math="x^*y+xy^*"');
  expect(html).toContain("\\begin{bmatrix}x_0\\\\x_1\\end{bmatrix}");
  expect(html).not.toContain("<h2");
  expect(html).toContain('data-math="b"');
  expect(html).toContain('data-block="directive">file=&quot;a/$v$.svg&quot;');
  expect(html).toContain('data-math="c"');
  expect(html).toContain('data-block="closed">$d$');
  expect(html).toContain('data-math="|a|^2"');
  expect(html).toContain("<code>$x$</code>");
  expect(html).toContain('data-math="z"');
  expect(html.match(/\uE000/g)).toHaveLength(1);
});

test("math in a later fragment keeps absolute patch, plugin and Codex footer offsets", () => {
  const prefix = "Earlier 🧭 $t$ before a tool.\r\n";
  const marker =
    'genui {"display_automation":{"automation_id":"Automation_1"}}';
  const text = [
    "📐 \\[a_i\n=\n\\frac{1}{x}\\]",
    "",
    "\x60\x60\x60diff",
    "-$x$",
    "+$y$",
    "\x60\x60\x60",
    "",
    "See $b$",
    '::inline-vis{file="a/$v$.svg"}',
    "Result $c$",
    marker,
  ].join("\r\n");
  const full = prefix + text;
  const footer = codexFooter(full);
  const render = (textStart: number) =>
    renderToStaticMarkup(
      <ChatResponse
        text={text}
        textStart={textStart}
        inline={inline}
        footer={footer}
        Block={(block) =>
          block.kind === "fence" ? (
            block.fallback
          ) : (
            <span data-name={block.name} data-offset={block.offset} />
          )
        }
        Patch={({ offset, patch }) => <span data-patch={offset}>{patch}</span>}
      />,
    );
  const html = render(prefix.length);
  expect(html).toContain('data-math="b"');
  expect(html).toContain('data-math="c"');
  expect(html.match(/data-math=/g)).toHaveLength(3);
  expect(html).toContain(`data-patch="${full.indexOf("\x60\x60\x60")}"`);
  expect(html).toContain("-$x$\r\n+$y$");
  for (const [name, line] of [
    ["inline-vis", "::inline-vis"],
    ["automations", marker],
  ]) {
    expect(html).toContain(
      `data-name="${name}" data-offset="${full.indexOf(line)}"`,
    );
  }
  expect(render(prefix.length - 1)).not.toContain('data-name="automations"');
});

test("unfinished display math cannot swallow a provider footer or expose one in code", () => {
  const marker =
    'genui {"display_automation":{"automation_id":"Automation_1"}}';
  const render = (text: string) =>
    renderToStaticMarkup(
      <ChatResponse
        text={text}
        inline={inline}
        footer={codexFooter(text)}
        Block={(block) =>
          block.kind === "directive" ? block.provider : block.fallback
        }
      />,
    );
  expect(render(`Unfinished \\[x_i\n${marker}`)).toContain("codex");
  expect(render(`$t$\n\n\x60\x60\x60text\n${marker}`)).not.toContain("codex");
});

test("Markdown renders web links, bare URLs and external image labels without loading embeds", () => {
  const html = renderToStaticMarkup(
    <ChatResponse
      text={
        "[Example](https://example.test/a?b=c#fragment) https://example.test/b www.example.test\n\n![Photo](https://example.test/img.jpg)"
      }
    />,
  );
  expect(html).toContain('href="https://example.test/a?b=c#fragment"');
  expect(html).toContain('href="https://example.test/b"');
  expect(html).toContain('href="http://www.example.test/"');
  expect(html).toContain('href="https://example.test/img.jpg"');
  expect(html).not.toContain("<img");
  expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(
    4,
  );
});

test("only the reply renderer can turn a local Markdown link into a saved original", () => {
  const text = `[Save](<${path}>)\n\n[Second](sandbox:/mnt/data/example.png)`;
  const plain = renderToStaticMarkup(<ChatResponse text={text} />);
  expect(plain).toContain("Save");
  expect(plain).not.toContain("href=");
  const html = renderToStaticMarkup(
    <ChatResponse
      text={text}
      renderFileLink={(url, label) => {
        const image = originalForLink(url, [original]);
        return image && <span data-image={image.id}>{label}</span>;
      }}
    />,
  );
  expect(html).toContain('<span data-image="image-1">Save</span>');
  expect(html).toContain('<span data-image="image-1">Second</span>');
  expect(html).not.toContain(".codex");
  expect(html).not.toContain("sandbox:");
});

test("untrusted links never become navigations or image downloads", () => {
  const invalid = [
    "javascript:alert(1)",
    "data:text/html,test",
    "tauri://localhost/",
    "https://user:pass@example.test/",
    "//example.test/path",
    "#/settings",
    "file:///tmp/private.png",
    "/tmp/report.txt",
    "sandbox:/mnt/data/../private.png",
    "sandbox:/mnt/data/fake.svg",
  ];
  const html = renderToStaticMarkup(
    <ChatResponse
      text={invalid.map((url) => `[Link](<${url}>)`).join("\n\n")}
      renderFileLink={(url) => originalForLink(url, [original])?.id}
    />,
  );
  expect(html.match(/Link/g)).toHaveLength(invalid.length);
  expect(html).not.toContain("<a ");
  expect(html).not.toContain("image-1");
});

test("downloads require exactly one matching, completed raster in this turn", () => {
  const jpeg = {
    ...original,
    id: "image-2",
    raster: { ...original.raster, mimeType: "image/jpeg" },
  } satisfies Generation;
  for (const url of [
    path,
    `file://${encodeURI(path)}`,
    "~/.codex/generated_images/session/1.png",
    "C:/data/.codex/generated_images/session/1.PNG",
    "sandbox:/mnt/data/%D1%82%D0%B5%D1%81%D1%82.png",
  ]) {
    expect(originalForLink(url, [original, jpeg])).toBe(original);
  }
  expect(originalForLink("sandbox:/mnt/data/file.jpg", [original, jpeg])).toBe(
    jpeg,
  );
  expect(originalForLink(path, [])).toBeUndefined();
  expect(originalForLink(path, [jpeg])).toBeUndefined();
  expect(
    originalForLink(path, [{ id: "image-1", status: "failed" }]),
  ).toBeUndefined();
  expect(
    originalForLink(path, [original, { ...original, id: "image-3" }]),
  ).toBeUndefined();
  for (const url of [
    "/tmp/.codex/generated_images/%2e%2e/test.png",
    "/tmp/.codex/generated_images/session/%.png",
    "sandbox:/mnt/data/test%00.png",
    "https://example.test/.codex/generated_images/session/1.png",
    "file://example.test/.codex/generated_images/session/1.png",
  ]) {
    expect(originalForLink(url, [original])).toBeUndefined();
  }
});
