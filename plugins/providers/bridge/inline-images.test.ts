import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { prepareHost } from "./build";
import { claudeInput, imageBlock } from "./inline-images";
import { injectInlineImages } from "./prepare";
import { hostIds } from "./worker";

const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const url = `data:image/png;base64,${data}`;
const image = { type: "image", url };
const claudeImage = {
  type: "image",
  source: { type: "base64", media_type: "image/png", data },
} as const;

test("ACP and Pi receive unmodified base64 data, never a path or a text marker", () => {
  expect(imageBlock(url, true)).toEqual({
    type: "image",
    mimeType: "image/png",
    data,
  });
  expect(() => imageBlock(url, false)).toThrow("image_input_unsupported");
  for (const invalid of [
    null,
    {},
    "https://example.test/shot.png",
    "file:///shot.png",
    "data:image/svg+xml;base64,YQ==",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,AB==",
    `${url}\n`,
    `${url}=`,
    url + "a".repeat(2_400_000),
  ]) {
    expect(() => imageBlock(invalid, true)).toThrow("invalid_image_input");
  }
});

test("Claude keeps the upstream text formatter, including around multiple image blocks", () => {
  const text = (value: string) => ({ type: "text", text: value }) as const;
  const format = (items: unknown) =>
    Array.isArray(items)
      ? items.map((item) => item.text).join("\n")
      : String(items);
  expect(claudeInput("hello", format)).toBe("hello");
  expect(claudeInput([text("hello"), text("файл")], format)).toBe(
    "hello\nфайл",
  );
  expect(claudeInput([image], format)).toEqual([claudeImage]);
  expect(
    claudeInput(
      [image, text("hello"), text("файл"), image, text("end")],
      format,
    ),
  ).toEqual([claudeImage, text("hello\nфайл"), claudeImage, text("end")]);
  expect(() =>
    claudeInput([{ type: "image", url: "file:///foo" }], format),
  ).toThrow("invalid_image_input");
});

test("preparation rejects a damaged module or a changed, duplicate or already adapted binding", () => {
  const anchor = "let s=i9t(t.input);if(s===void 0)";
  const raw = new TextEncoder().encode(anchor).buffer;
  for (const id of hostIds) {
    expect(() => prepareHost(id, raw)).toThrow("integrity check failed");
  }
  const adapt = (source: string) => injectInlineImages("claude-code", source);
  const generated = adapt(anchor);
  expect(generated).toContain("infClaudeInput(t.input,i9t)");
  for (const source of ["", anchor + anchor, generated, generated + anchor]) {
    expect(() => adapt(source)).toThrow("Unexpected provider image binding");
  }
});

const dist = join(import.meta.dir, "dist");
test.skipIf(!hostIds.every((id) => existsSync(join(dist, `${id}-host.js`))))(
  "cached upstream and generated modules match both release pins",
  async () => {
    for (const id of hostIds) {
      const raw = await Bun.file(join(dist, `${id}-host.js`)).arrayBuffer();
      const generated = prepareHost(id, raw);
      if (id === "codex") {
        expect(generated).toContain('from "../codex-images"');
        expect(generated).toContain('method:"thread/images/read"');
        expect(generated).toContain('from "../codex-automations"');
        expect(generated).toContain("await infPolicy.verify?.(R)");
        expect(generated).toContain("deferLoading:t.alwaysListed===true?false");
      } else {
        expect(generated).toContain('from "../inline-images"');
        expect(generated).toContain(
          id === "claude-code" ? "infClaudeInput(" : "infInlineImage(",
        );
      }
      const compiled = Bun.file(join(dist, `${id}-inline-host.js`));
      if (await compiled.exists())
        expect((await compiled.text()) === generated).toBe(true);
    }
  },
);
