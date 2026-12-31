import type { Kind, State } from "./model";

export type WorkFilter = { kind: Kind; state: State | "ANY"; query: string };
export const initialFilter: WorkFilter = {
  kind: "pr",
  state: "OPEN",
  query: "",
};

export function searchText({ kind, state, query }: WorkFilter) {
  return [
    "is:" + kind,
    state === "ANY" ? "" : "is:" + state.toLowerCase(),
    query,
  ]
    .filter(Boolean)
    .join(" ");
}

// Split only on spaces outside quotes. Keep malformed input intact so the
// server can reject it rather than running a different, broader search.
export function searchTokens(raw: string): string[] {
  const tokens: string[] = [];
  let token = "";
  let quoted = false;
  for (const char of raw) {
    if (char === '"') quoted = !quoted;
    if (quoted || !/\s/.test(char)) token += char;
    else if (token) {
      tokens.push(token);
      token = "";
    }
  }
  if (token) tokens.push(token);
  return tokens;
}

export function parseSearch(raw: string, previous: Kind): WorkFilter {
  let kind = previous;
  let state: WorkFilter["state"] = "ANY";
  const terms: string[] = [];
  for (const token of searchTokens(raw)) {
    const type = /^(?:is|type):(pr|issue)$/i.exec(token);
    const status = /^(?:is|state):(open|closed|merged)$/i.exec(token);
    if (type) kind = type[1].toLowerCase() as Kind;
    else if (status) state = status[1].toUpperCase() as State;
    else terms.push(token);
  }
  return { kind, state, query: terms.join(" ") };
}

export function projectMatches(
  project: { name: string; path: string; repo: string },
  query: string,
) {
  const needle = query.trim().toLowerCase();
  return [project.name, project.path, project.repo].some((value) =>
    value.toLowerCase().includes(needle),
  );
}
