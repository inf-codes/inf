// Check the authority as typed before URL can reinterpret a numeric hostname,
// remove a control character or normalize away empty credentials.
export function localAddress(input: string) {
  const value = input.trim();
  if (value.length > 4096 || /[\\\p{Cc}]/u.test(value)) return;
  const raw = /^\d+$/.test(value)
    ? `http://localhost:${value}`
    : /^https?:\/\//i.test(value)
      ? value
      : `http://${value}`;
  if (!/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(raw))
    return;
  try {
    const url = new URL(raw);
    if (
      url.port !== "0" &&
      !url.pathname.startsWith("//") &&
      url.href.length <= 4096
    )
      return url.href;
  } catch {}
}

// Scan complete words in literal paragraph text only. Require an explicit
// port and never pick a host out of someone else's URL, code or credentials.
export function* bareSites(text: string) {
  for (const match of text.matchAll(
    /(?:^|\s)[("'«“[]?((?:localhost|127\.0\.0\.1):\d\S*)/gi,
  )) {
    const word = match[1];
    if (word.length > 4096) continue;
    const start = match.index + match[0].length - word.length;
    let end = word.length;
    while (end && /[.,!?;:…"'»”’]/u.test(word[end - 1])) end--;
    let value = word.slice(0, end);
    for (const [left, right] of [
      ["(", ")"],
      ["[", "]"],
    ]) {
      if (
        value.endsWith(right) &&
        value.split(right).length > value.split(left).length
      ) {
        value = value.slice(0, -1);
      }
    }
    if (/[<>"'\x60«»“”]/u.test(value)) continue;
    const url = localAddress(value);
    if (url) yield { start, end: start + value.length, url };
  }
}
