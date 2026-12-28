import { invoke, isTauri } from "@tauri-apps/api/core";
import { type MouseEvent, useState } from "react";

function bytesOf(src: string) {
  const data = atob(src.slice(src.indexOf(",") + 1));
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}

// Desktop ships built-in screenshots as local assets. Read their original
// bytes only on an explicit save. Never follow an external image URL.
async function bundledBytes(src: string) {
  const response = await fetch(src, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error("Missing image asset");
  return new Uint8Array(await response.arrayBuffer());
}

// Use the original raster, including for WebP and JPEG. The PNG copy
// produced for the clipboard is a separate, re-encoded image.
export function useImageDownload(src?: string, id = "image") {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string>();
  const format = src && /^data:(image\/(png|jpeg|webp));base64,/.exec(src);
  const bundled = src && /^\/assets\/[\w-]+\.webp$/.test(src);
  const extension = format ? format[2] : bundled ? "webp" : undefined;
  const name = extension && `inf-codes-${id}.${extension}`;

  async function save(event: MouseEvent<HTMLAnchorElement>) {
    if (!src || !name || saving) return event.preventDefault();
    try {
      if (isTauri()) {
        event.preventDefault();
        setSaving(true);
        setFailed(undefined);
        const bytes = bundled ? await bundledBytes(src) : bytesOf(src);
        await invoke("save_chat_image", bytes);
      } else if (
        format &&
        document.documentElement.hasAttribute("data-mobile-app") &&
        typeof navigator.canShare === "function" &&
        typeof navigator.share === "function"
      ) {
        const files = [new File([bytesOf(src)], name, { type: format[1] })];
        if (!navigator.canShare({ files })) return;
        event.preventDefault();
        setSaving(true);
        setFailed(undefined);
        await navigator.share({ files });
      }
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError"))
        setFailed(src);
    } finally {
      setSaving(false);
    }
  }

  return {
    link: name && {
      download: name,
      onClick: save,
      "aria-busy": saving,
    },
    error: !!src && failed === src,
  };
}
