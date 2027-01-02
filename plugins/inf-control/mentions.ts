export type Agent = {
  kind: "agent";
  computer?: Computer;
  providerId: string;
  provider: string;
  model?: string;
  name: string;
};

export type Computer = {
  kind: "computer";
  id: string;
  name: string;
  fingerprint?: string;
  current: boolean;
  online: boolean;
};

export type Target = Agent | Computer;
export const fold = (s: string) => s.normalize("NFC").toLowerCase();
const handle = (s: string) =>
  s
    .trim()
    .replace(/[^\p{L}\p{N}_.-]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
const providerName = (id: string) => id.replace(/^inf\.provider-/, "");

export function targetKey(t: Target) {
  return t.kind === "agent"
    ? JSON.stringify([t.providerId, t.model])
    : JSON.stringify([t.id, t.fingerprint]);
}

export function names(t: Target) {
  const id =
    t.kind === "computer" ? t.id : (t.model ?? providerName(t.providerId));
  return [t.name, id].map(handle).filter(Boolean);
}

// Only complete words are short names. Substrings help filter the menu but
// never authorize a delivery. Exact IDs and display names take precedence.
export function words(t: Target) {
  return names(t).flatMap((name) =>
    name.split(/[._-]/).filter((part) => /^\p{L}[\p{L}\p{N}]{2,}$/u.test(part)),
  );
}

export function tokens(text: string) {
  // A quoted reply, an example in code, a file path and an email address
  // must not silently become assignments.
  const source = text.replace(
    /^[ \t]*>[^\n]*|^[ \t]*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1.*$|(?![\s\S]))|\x60[^\x60\n]*\x60/gm,
    (match) => " ".repeat(match.length),
  );
  return Array.from(
    source.matchAll(
      /(?:^|\s)@([\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_-])?)(?=[.,:;!?…)\]}»”'"]*(?:$|\s))/gu,
    ),
    (match) => {
      const start = match.index + match[0].length - match[1].length - 1;
      return { start, end: start + match[1].length + 1, name: match[1] };
    },
  );
}
