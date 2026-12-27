import { invoke, isTauri } from "@tauri-apps/api/core";
import { type MouseEvent, useState } from "react";

function bytesOf(src: string) {
  const data = atob(src.slice(src.indexOf(",") + 1));
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}

// Use the original raster, including for WebP and JPEG. The PNG copy
// produced for the clipboard is a separate, re-encoded image.
export function useImageDownload(src?: string, id = "image") {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const format = src && /^data:(image\/(png|jpeg|webp));base64,/.exec(src);
  const name = format && `inf-codes-${id}.${format[2]}`;

  async function save(event: MouseEvent<HTMLAnchorElement>) {
    if (!src || !format || !name || saving) return event.preventDefault();
    try {
      if (isTauri()) {
        event.preventDefault();
        setSaving(true);
        setError(false);
        await invoke("save_chat_image", bytesOf(src));
      } else if (
        document.documentElement.hasAttribute("data-mobile-app") &&
        typeof navigator.canShare === "function" &&
        typeof navigator.share === "function"
      ) {
        const files = [new File([bytesOf(src)], name, { type: format[1] })];
        if (!navigator.canShare({ files })) return;
        event.preventDefault();
        setSaving(true);
        setError(false);
        await navigator.share({ files });
      }
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError"))
        setError(true);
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
    error,
  };
}
