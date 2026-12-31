import box from "@iconify-icons/ph/package";
import { Icon, type PluginMetadata } from "@inf.codes/ui-runtime";
import { useState } from "react";

// The UI build collects only referenced local assets. A remote manifest can
// choose a bundled glyph or an image file, never supply inline SVG markup.
type Media = {
  glyphs: Record<string, typeof box>;
  files: Record<string, string>;
  images: Record<string, string>;
};
const media = (
  globalThis as typeof globalThis & { __INF_PLUGIN_MEDIA__?: Media }
).__INF_PLUGIN_MEDIA__;

export function imageUrl(id: string, path: string) {
  if (path.startsWith("https://raw.githubusercontent.com/")) return path;
  const key = media?.files[`${id}/${path}`];
  return key && media?.images[key];
}

export function PluginIcon({
  entry,
  size,
}: {
  entry: { id: string; icon?: string };
  size: number;
}) {
  const [failed, fail] = useState("");
  const { id, icon } = entry;
  const url = icon && imageUrl(id, icon);
  if (url && url !== failed)
    return (
      <img
        alt=""
        width={size}
        height={size}
        src={url}
        referrerPolicy="no-referrer"
        onError={() => fail(url)}
        className="shrink-0 object-contain"
        style={{ width: size, height: size }}
      />
    );
  const glyph = icon?.startsWith("ph:") && media?.glyphs[icon];
  return <Icon glyph={glyph || box} size={size} />;
}

export function localizedScreens(
  shots: PluginMetadata["screenshots"],
  language: string,
) {
  if (!shots) return [];
  if (Array.isArray(shots)) return shots;
  const byLang = new Map(
    Object.entries(shots).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const tag = language.toLowerCase();
  return (
    byLang.get(tag) ??
    byLang.get(tag.split("-")[0]) ??
    byLang.get("en") ??
    byLang.values().next().value ??
    []
  );
}
