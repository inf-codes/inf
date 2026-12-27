import { expect, test } from "bun:test";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { renderToStaticMarkup } from "react-dom/server";
import type { Generation } from "./images";
import { originalForLink } from "./original-link";

const original = {
  id: "image-1",
  status: "completed",
  raster: { mimeType: "image/png", width: 10, height: 20, size: 300 },
} satisfies Generation;
const path = "/tmp/.codex/generated_images/session/test file.png";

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
