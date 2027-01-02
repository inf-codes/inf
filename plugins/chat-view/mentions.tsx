import { AgentMention } from "@inf.codes/plugin-inf-control/agent-mention";
import {
  fold,
  names,
  type Target,
  targetKey,
  tokens,
  words,
} from "@inf.codes/plugin-inf-control/mentions";
import {
  type StepLabel,
  useRelations,
} from "@inf.codes/plugin-inf-control/relations";
import { type Snapshot, useCore } from "@inf.codes/ui-runtime";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useReducer,
} from "react";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { ReplyTurn } from "./disclosure";

type Directory = ReturnType<typeof useRelations>;
type Catalog = { models?: { id: string; name: string }[] };

const Mentions = createContext<
  | {
      lookup: (
        name: string,
        turnId?: string,
        start?: number,
      ) => Target | undefined;
      links: Directory;
    }
  | undefined
>(undefined);

export function LiteralText({ children }: { children: ReactNode }) {
  return <Mentions.Provider value={undefined}>{children}</Mentions.Provider>;
}

function agent(
  providerId: string,
  provider: string,
  model?: string,
  name = model ?? provider,
): Target {
  return { kind: "agent", providerId, provider, model, name };
}
function computer(id: string, name: string): Target {
  return { kind: "computer", id, name, online: true, current: false };
}

// Use the original assignment when available. Older chats can still display
// known names from the model picker without launching CLIs on history reads.
export function MentionProvider({
  chatId,
  active,
  children,
}: {
  chatId: string;
  active: boolean;
  children: ReactNode;
}) {
  const links = useRelations(active ? chatId : undefined);
  const { state, metadata } = useCore();
  const devices = useDeviceNames();
  const [revision, refresh] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    if (!active) return;
    const unsubscribe = metadata.subscribe(refresh);
    return () => {
      unsubscribe();
    };
  }, [metadata, active]);
  const scope =
    active &&
    state &&
    JSON.stringify({
      identity: state.identity,
      providers: state.plugins.flatMap((p) =>
        p.provider
          ? [
              {
                id: p.id,
                name: p.provider.name,
                version: p.version,
                bindingRevision: p.bindingRevision,
              },
            ]
          : [],
      ),
      models: [
        ...new Set(
          state.turns.flatMap((t) =>
            t.chatId === chatId && t.model
              ? [JSON.stringify([t.providerId, t.model])]
              : [],
          ),
        ),
      ],
    });
  const lookup = useMemo(() => {
    if (!scope) return () => undefined;
    const {
      identity,
      providers,
      models,
    }: {
      identity: Snapshot["identity"];
      providers: {
        id: string;
        name: string;
        version: string;
        bindingRevision?: number;
      }[];
      models: string[];
    } = JSON.parse(scope);
    const exact = new Map<string, Target | null>();
    const short = new Map<string, Target | null>();
    const selected = new Map<string, Target | null>();
    const labels = new Map<string, string>();
    function add(index: typeof short, label: string, target: Target) {
      const key = fold(label);
      const prior = index.get(key);
      if (prior === undefined) index.set(key, target);
      else if (prior && targetKey(prior) !== targetKey(target)) {
        index.set(
          key,
          prior.kind === "agent" &&
            target.kind === "agent" &&
            target.providerId === prior.providerId
            ? agent(prior.providerId, prior.provider)
            : null,
        );
      }
    }
    function register(target: Target) {
      for (const name of names(target)) add(exact, name, target);
      for (const name of words(target)) add(short, name, target);
    }
    for (const p of providers) {
      labels.set(p.id, p.name);
      register(agent(p.id, p.name));
      const key = metadata.key(
        identity,
        p,
        p.id === "inf.provider-codex" ? "check" : "catalog",
      );
      for (const row of metadata.peek<Catalog>(key)?.models ?? []) {
        if (row.id && row.name) register(agent(p.id, p.name, row.id, row.name));
      }
    }
    for (const encoded of models) {
      const [id, model]: [string, string] = JSON.parse(encoded);
      register(agent(id, labels.get(id) ?? id, model));
    }
    for (const [id, name] of devices) register(computer(id, name));
    if (identity)
      register(
        computer(
          identity.deviceId,
          devices.get(identity.deviceId) ?? identity.deviceId,
        ),
      );
    const byTurn = new Map<string, StepLabel[]>();
    const assigned = (step: StepLabel) =>
      agent(
        step.providerId,
        labels.get(step.providerId) ?? step.providerId,
        step.model,
      );
    // Keep an explicit alias usable in a follow-up, including before the
    // next tool call and when a remote catalog is no longer available.
    for (const route of links.routes ?? []) {
      for (const turn of route.turns) byTurn.set(turn, route.steps);
      for (const step of route.steps) {
        const target = assigned(step);
        add(selected, step.mention.slice(1), target);
        for (const label of names(target)) add(selected, label, target);
        for (const label of words(target)) add(selected, label, target);
        if (step.computer) {
          const label = step.computer.slice(1);
          add(selected, label, computer(label, label));
        }
      }
    }
    return (name: string, turnId?: string, start?: number) => {
      const key = fold(name);
      const steps = turnId && byTurn.get(turnId);
      if (steps) {
        const handle = "@" + key;
        const match =
          start !== undefined &&
          steps.find((s) => s.offset === start && fold(s.mention) === handle);
        if (match) return assigned(match);
        for (const s of steps) {
          if (fold(s.mention) === handle) return assigned(s);
          if (s.computer && fold(s.computer) === handle)
            return computer(name, name);
        }
      }
      return (
        selected.get(key) ??
        (exact.has(key) ? exact.get(key) : short.get(key)) ??
        undefined
      );
    };
  }, [scope, revision, metadata, devices, links.routes]);
  const value = useMemo(
    () => (active ? { links, lookup } : undefined),
    [active, links, lookup],
  );
  return <Mentions.Provider value={value}>{children}</Mentions.Provider>;
}

export function useReport(taskId: string) {
  const book = useContext(Mentions);
  const task = book?.links.tasks?.find((row) => row.taskId === taskId);
  const link =
    task?.peer && book?.links.children.find((c) => c.id === task.worker);
  return { task, link: link || undefined };
}

export function useMentionParts(text: string, wholePrompt = false) {
  const book = useContext(Mentions);
  const turn = useContext(ReplyTurn);
  if (!book || !text.includes("@")) return [];
  return tokens(text).flatMap(({ start, end, name }) => {
    const target = book.lookup(name, turn?.id, wholePrompt ? start : undefined);
    return target
      ? [
          {
            start,
            end,
            content: (
              <AgentMention
                key={start}
                target={target}
                handle={text.slice(start, end)}
              />
            ),
          },
        ]
      : [];
  });
}

export function MentionText({ text }: { text: string }) {
  const parts = useMentionParts(text);
  if (!parts.length) return text;
  let offset = 0;
  const nodes: ReactNode[] = [];
  for (const part of parts) {
    nodes.push(text.slice(offset, part.start), part.content);
    offset = part.end;
  }
  return (
    <>
      {nodes}
      {text.slice(offset)}
    </>
  );
}
