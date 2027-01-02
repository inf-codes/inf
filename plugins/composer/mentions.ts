import {
  type Agent,
  type Computer,
  fold,
  names,
  type Target,
  targetKey,
  tokens,
  words,
} from "@inf.codes/plugin-inf-control/mentions";
import type { Translate } from "@inf.codes/ui-runtime";

export { type Agent, type Computer, type Target, targetKey, tokens };
export type Mention = { start: number; end: number; target: Target };
export type Step = {
  offset: number;
  mention: string;
  providerId: string;
  model?: string;
  device?: { id: string; fingerprint: string; offset: number; mention: string };
};

export function searchTargets(targets: Target[], query: string) {
  const filter = fold(query);
  function score(t: Target) {
    const labels = names(t).map(fold);
    if (filter && labels.includes(filter)) return 0;
    if (filter && words(t).some((part) => fold(part) === filter)) return 1;
    const provider = t.kind === "agent" && t.provider;
    if (!filter || labels.some((s) => s.startsWith(filter)))
      return t.kind === "computer" ? 3 : t.model ? 4 : 2;
    if (
      labels.some((s) => s.includes(filter)) ||
      (provider && fold(provider).includes(filter))
    )
      return 5;
    return 6;
  }
  return targets
    .map((target) => ({ target, score: score(target) }))
    .filter(
      ({ score, target }) =>
        score < 6 && (target.kind !== "computer" || target.online),
    )
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(a.target.kind === "agent" && !!a.target.computer) -
          Number(b.target.kind === "agent" && !!b.target.computer),
    )
    .map(({ target }) => target);
}

export function mentionText(target: Target, filter: string) {
  const matched =
    filter &&
    (words(target).find((s) => fold(s) === fold(filter)) ||
      (target.kind === "agent" &&
        target.model &&
        words(target).find((s) => fold(s).startsWith(fold(filter)))));
  return "@" + (matched || names(target)[0]);
}

// Preserve an explicit choice (including a duplicate model name) through
// edits around the token. Never move a binding into pasted replacement text.
export function moveMentions(
  before: string,
  after: string,
  saved: Mention[] = [],
) {
  let left = 0;
  while (left < before.length && before[left] === after[left]) left++;
  let right = before.length;
  const delta = after.length - before.length;
  while (
    right > left &&
    right + delta > left &&
    before[right - 1] === after[right + delta - 1]
  )
    right--;
  return saved.flatMap((m) =>
    m.end <= left
      ? [m]
      : m.start >= right
        ? [{ ...m, start: m.start + delta, end: m.end + delta }]
        : [],
  );
}

export function resolveMentions(
  text: string,
  targets: Target[],
  saved: Mention[] | undefined,
  tr: Translate,
) {
  type Word = ReturnType<typeof tokens>[number];
  type Machine = Word & { target: Computer };
  const groups: { word: Word; agents: Agent[]; machine?: Machine }[] = [];
  const mentions: Mention[] = [];
  const steps: Step[] = [];
  let problem = "";
  let unknown: string | undefined;
  let prefix: Machine | undefined;
  const issue = (name: string) => {
    problem ||= tr("Choose @{name} from the list to confirm the target.", {
      name,
    });
  };
  for (const word of tokens(text)) {
    const { start, end, name } = word;
    const choice = saved?.find(
      (item) => item.start === start && item.end === end,
    );
    const match = (s: string) => fold(s) === fold(name);
    const matches = targets.filter(
      (t) =>
        (!choice || targetKey(t) === targetKey(choice.target)) &&
        (names(t).some(match) || words(t).some(match)),
    );
    const computers = matches.filter((t) => t.kind === "computer");
    const agents = matches.filter((t) => t.kind === "agent");
    if (computers.length) {
      const [target] = computers;
      if (
        computers.length > 1 ||
        agents.length ||
        prefix ||
        groups.at(-1)?.machine
      ) {
        issue(name);
        continue;
      }
      mentions.push({ start, end, target });
      if (!target.online || (!target.current && !target.fingerprint))
        problem ||= tr("{device} is offline.", { device: target.name });
      const machine = { ...word, target };
      const last = groups.at(-1);
      if (last) last.machine = machine;
      else prefix = machine;
    } else if (agents.length) {
      groups.push({ word, agents, machine: prefix });
      prefix = undefined;
    } else if (choice) issue(name);
    else unknown ??= name;
  }
  for (const {
    word: { start, end, name },
    agents,
    machine,
  } of groups) {
    const peer = machine && !machine.target.current ? machine : undefined;
    const available = agents.filter((a) => a.computer?.id === peer?.target.id);
    const exact = available.filter((a) =>
      names(a).some((n) => fold(n) === fold(name)),
    );
    const candidates = exact.length ? exact : available;
    if (candidates.length !== 1) {
      if (!candidates.length && machine)
        problem ||= tr("@{name} is unavailable on {device}.", {
          name,
          device: machine.target.name,
        });
      else issue(name);
      continue;
    }
    const [target] = candidates;
    mentions.push({ start, end, target });
    steps.push({
      offset: start,
      mention: text.slice(start, end),
      providerId: target.providerId,
      model: target.model,
      ...(peer?.target.fingerprint && {
        device: {
          id: peer.target.id,
          fingerprint: peer.target.fingerprint,
          offset: peer.start,
          mention: text.slice(peer.start, peer.end),
        },
      }),
    });
  }
  if (mentions.length && !steps.length)
    problem ||= tr("Mention an agent to run on this computer.");
  if (mentions.length && unknown) issue(unknown);
  if (steps.length > 8) problem ||= tr("Mention up to 8 agents per message.");
  return {
    mentions: mentions.sort((a, b) => a.start - b.start),
    steps,
    problem,
  };
}
