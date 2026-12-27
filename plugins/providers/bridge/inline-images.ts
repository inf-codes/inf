// These helpers are included only in the generated worker. Raster signatures
// and per-turn budgets are checked by the Rust engine before serialization.
export function imageBlock(url: unknown, supported: boolean) {
  if (supported !== true) throw Error("image_input_unsupported");
  const invalid = () => Error("invalid_image_input");
  if (typeof url !== "string" || url.length > 2_400_032) throw invalid();
  const match =
    /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!match) throw invalid();
  const [, mimeType, data] = match;
  if (
    !data ||
    !mimeType ||
    data.length > 2_400_000 ||
    data.length % 4 !== 0 ||
    Buffer.from(data, "base64").toString("base64") !== data
  )
    throw invalid();
  return { type: "image", mimeType, data };
}

// The upstream text formatter handles mentions and commands. Keep it intact
// and only split the text into groups at image boundaries.
export function claudeInput(
  input: unknown,
  format: (items: unknown) => string | undefined,
) {
  if (!Array.isArray(input) || !input.some((item) => item?.type === "image"))
    return format(input);

  const blocks: Array<
    | { type: "text"; text: string }
    | {
        type: "image";
        source: { type: "base64"; media_type: string; data: string };
      }
  > = [];
  let pending: unknown[] = [];
  function flush() {
    if (!pending.length) return;
    const text = format(pending);
    if (text) blocks.push({ type: "text", text });
    pending = [];
  }
  for (const item of input) {
    if (item?.type !== "image") {
      pending.push(item);
      continue;
    }
    flush();
    const { mimeType, data } = imageBlock(item.url, true);
    blocks.push({
      type: "image",
      source: { type: "base64", media_type: mimeType, data },
    });
  }
  flush();
  return blocks;
}
