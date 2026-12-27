import { encodeChunk } from "../chats/attachments";
import { decode, maxAssets, type Reader, validPath } from "./preview";

const types: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  ogg: "audio/ogg",
  webm: "video/webm",
  wav: "audio/wav",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
};

export function relativePath(file: string, raw: string) {
  let name: string;
  try {
    name = decodeURIComponent(raw.trim().split(/[?#]/, 1)[0]);
  } catch {
    return;
  }
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("~") ||
    name.includes(":")
  )
    return;
  const path = file.split("/").slice(0, -1);
  for (const part of name.split("/")) {
    if (part === "..") {
      if (!path.pop()) return;
    } else if (part && part !== ".") path.push(part);
  }
  const result = path.join("/");
  return validPath(result) ? result : undefined;
}

export function mediaType(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  return ext && Object.hasOwn(types, ext) ? types[ext] : undefined;
}

// Only the trusted renderer resolves static references. A running page has
// no way to ask for a file. Count expanded bytes too, even for cached paths.
export function assetLoader(read: Reader) {
  const files = new Map<string, Uint8Array | undefined>();
  let remaining = maxAssets;
  return async (path: string) => {
    if (!mediaType(path) || !remaining) return;
    if (!files.has(path)) {
      if (files.size >= 64) return;
      try {
        files.set(path, (await read(path, remaining)).bytes);
      } catch {
        files.set(path, undefined);
      }
    }
    const bytes = files.get(path);
    if (!bytes || bytes.length > remaining) return;
    remaining -= bytes.length;
    return bytes;
  };
}

export async function embedAssets(html: string, file: string, read: Reader) {
  // Detached documents have no browsing context. No page element is inserted
  // into the application DOM, including while collecting relative file names.
  const page = document.implementation.createHTMLDocument();
  page.documentElement.innerHTML = html;
  const load = assetLoader(read);

  async function url(base: string, value: string) {
    const path = relativePath(base, value);
    const type = path && mediaType(path);
    if (!path || !type || type.startsWith("text/")) return;
    const bytes = await load(path);
    if (bytes) return `data:${type};base64,${encodeChunk(bytes)}`;
  }

  async function css(base: string, text: string, depth = 0): Promise<string> {
    let output = "";
    let cursor = 0;
    for (const match of text.matchAll(
      /(?:@import\s+(?:url\(\s*)?|url\(\s*)(?:"([^"]+)"|'([^']+)'|([^"'\s)]+))\s*\)?/gi,
    )) {
      const name = match[1] ?? match[2] ?? match[3];
      const path = relativePath(base, name);
      if (!path) continue;
      let replacement: string | undefined;
      if (match[0].startsWith("@")) {
        if (depth >= 4 || mediaType(path) !== "text/css") continue;
        const bytes = await load(path);
        if (bytes) replacement = await css(path, decode(bytes), depth + 1);
      } else {
        const data = await url(base, name);
        if (data) replacement = `url("${data}")`;
      }
      if (replacement !== undefined) {
        output += text.slice(cursor, match.index) + replacement;
        cursor = match.index + match[0].length;
        if (match[0].startsWith("@") && text[cursor] === ";") cursor++;
      }
    }
    return output + text.slice(cursor);
  }

  // Process inline CSS before inserting linked stylesheets. Their relative
  // paths use the stylesheet's own directory, including nested imports.
  for (const tag of page.querySelectorAll("style")) {
    if (tag.textContent) tag.textContent = await css(file, tag.textContent);
  }
  for (const tag of page.querySelectorAll<HTMLLinkElement>(
    'link[rel~="stylesheet"][href]',
  )) {
    const path = relativePath(file, tag.getAttribute("href") ?? "");
    if (!path || mediaType(path) !== "text/css") continue;
    const bytes = await load(path);
    if (!bytes) continue;
    const style = page.createElement("style");
    style.textContent = await css(path, decode(bytes));
    style.media = tag.media;
    tag.replaceWith(style);
  }
  for (const tag of page.querySelectorAll("script[src]")) {
    const path = relativePath(file, tag.getAttribute("src") ?? "");
    if (!path || mediaType(path) !== "text/javascript") continue;
    const bytes = await load(path);
    if (bytes)
      tag.setAttribute(
        "src",
        `data:text/javascript;base64,${encodeChunk(bytes)}`,
      );
  }
  for (const tag of page.querySelectorAll("img,source,video,audio,image")) {
    for (const attr of ["src", "poster", "href", "xlink:href"]) {
      const value = tag.getAttribute(attr);
      if (!value) continue;
      const data = await url(file, value);
      if (data) tag.setAttribute(attr, data);
    }
    const srcset = tag.getAttribute("srcset");
    if (srcset && !srcset.includes("data:")) {
      const sources: string[] = [];
      for (const item of srcset.split(",")) {
        const [name, scale] = item.trim().split(/\s+/);
        const data = await url(file, name);
        if (data) sources.push(scale ? `${data} ${scale}` : data);
      }
      if (sources.length) tag.setAttribute("srcset", sources.join(", "));
    }
  }
  for (const tag of page.querySelectorAll("[style]"))
    tag.setAttribute("style", await css(file, tag.getAttribute("style") ?? ""));
  return page.documentElement.outerHTML;
}
