import at from "@iconify-icons/ph/at";
import fileText from "@iconify-icons/ph/file-text";
import folder from "@iconify-icons/ph/folder";
import gear from "@iconify-icons/ph/gear";
import lightning from "@iconify-icons/ph/lightning";
import planIcon from "@iconify-icons/ph/list-checks";
import paperclip from "@iconify-icons/ph/paperclip";
import plug from "@iconify-icons/ph/plug";
import robot from "@iconify-icons/ph/robot";
import terminal from "@iconify-icons/ph/terminal";
import { TargetIcon } from "@inf.codes/plugin-inf-control/agent-mention";
import { PromptMatches } from "@inf.codes/ui/agents/prompt-actions";
import {
  errorMessage,
  Icon,
  type SkillSummary as Skill,
  type Snapshot,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { type KeyboardEvent, useEffect, useState } from "react";
import { searchTargets, type Target, targetKey } from "./mentions";
import { codex as codexId } from "./models";

type FileEntry = { kind: "file" | "directory"; path: string; name: string };
type Action =
  "attach" | "insert" | "model" | "mention" | "skill" | "providers" | "plan";
type Item = {
  icon: typeof at;
  label: string;
  value: string;
  action?: Action;
  file?: FileEntry;
  target?: Target;
  skill?: Skill;
  command?: string;
  description?: string;
};
export type Trigger = { token: string; offset: number };

function pluginSkills(plugins: Snapshot["plugins"]): Item[] {
  const rows: Item[] = [];
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    for (const { name, description } of plugin.skills ?? []) {
      const label = `${plugin.id}:${name}`;
      rows.push({
        label,
        icon: plug,
        value: `$${label}`,
        skill: { name: label, description },
      });
    }
  }
  return rows;
}

export function trigger(text: string, position: number): Trigger | undefined {
  const token =
    /(?:^|\s)(@[^\s@]*|\$(?:[\p{L}_][\p{L}\p{N}_.:-]*)?|\/[\p{L}\p{N}_.:-]*)$/iu.exec(
      text.slice(Math.max(0, position - 258), position),
    )?.[1];
  if (token === "$" && /[\d.,]/.test(text[position] ?? "")) return;
  // A complete mention followed by sentence punctuation ends the menu.
  // Enter should submit the question, not accept an unrelated completion.
  if (/^@[\p{L}\p{N}_][\p{L}\p{N}_.-]*[.,:;!?…)\]}»”'"]+$/u.test(token ?? ""))
    return;
  if (token && token.length <= 257)
    return { token, offset: position - token.length };
}

export function useSuggestions({
  workspaceId,
  targets,
  current,
  codex,
  compact,
  acpProvider,
  acpCommands,
  plan,
  planned,
  select,
  close,
}: {
  workspaceId: string;
  targets: Target[];
  current?: Trigger;
  codex: boolean;
  compact: boolean;
  acpProvider?: string;
  acpCommands: () => Promise<Skill[]>;
  plan: boolean;
  planned: boolean;
  select: (result: Item) => void;
  close: () => void;
}) {
  const { state, query, metadata } = useCore();
  const { t: tr } = useI18n("ui");
  const [result, setResult] = useState<{
    scope: string;
    rows?: Item[];
    notice?: string;
  }>();
  const [index, focus] = useState(0);
  const [glide, setGlide] = useState(false);
  const file = current?.token.startsWith("@");
  const dollar = current?.token.startsWith("$");
  const slash = current?.token.startsWith("/");
  const local = (dollar || slash) && state ? pluginSkills(state.plugins) : [];
  const native =
    codex &&
    dollar &&
    state?.plugins.find(
      (plugin) =>
        plugin.id === codexId &&
        plugin.enabled !== false &&
        plugin.configured !== false,
    );
  const nativeKey =
    native && state
      ? metadata.key(state.identity, native, "skills")
      : undefined;
  const commands = slash ? acpProvider : undefined;
  const value = current?.token.slice(1) ?? "";
  const folderEnd = value.lastIndexOf("/") + 1;
  const path = file ? value.slice(0, folderEnd) : undefined;
  const filter = (file ? value.slice(folderEnd) : value).toLowerCase();
  const node = JSON.stringify([
    state?.identity.networkId,
    state?.identity.nodeId,
  ]);
  const scope = JSON.stringify([node, workspaceId, path, nativeKey, commands]);
  const rows = result?.scope === scope ? (result.rows ?? []) : [];
  const notice = result?.scope === scope ? result.notice : undefined;
  useEffect(() => {
    if (path === undefined && !nativeKey && !commands) {
      setResult(undefined);
      return;
    }
    setResult({
      scope,
      notice: commands
        ? "Loading commands…"
        : nativeKey
          ? "Loading Codex skills…"
          : "Looking for files…",
    });
    let active = true;
    async function lookup(): Promise<Item[]> {
      if (commands) {
        const available = await acpCommands();
        const names = new Set<string>();
        return available.flatMap(({ name, description }) => {
          const value = name.replace(/^\//, "");
          if (!/^[\w.:-]{1,80}$/.test(value) || names.has(value)) return [];
          names.add(value);
          return [
            {
              icon: terminal,
              label: `/${value}`,
              value,
              command: value,
              description,
            },
          ];
        });
      }
      if (nativeKey) {
        // Refresh on each opening. A transient CLI failure must not discard
        // a result from the same node, provider version and binary binding.
        const available = await metadata
          .load(
            nativeKey,
            () =>
              query<Skill[]>("plugin.call", {
                plugin: codexId,
                method: "skills",
                params: {},
              }),
            true,
          )
          .catch((reason) => {
            const cached = metadata.peek<Skill[]>(nativeKey);
            if (cached) return cached;
            throw reason;
          });
        return available.map((skill) => ({
          label: skill.name,
          icon: lightning,
          value: skill.name,
          skill,
        }));
      }
      if (!workspaceId) throw Error("Choose a project to search its files.");
      const entries = await query<FileEntry[]>("plugin.call", {
        plugin: "inf.files",
        method: "list",
        params: { workspaceId, path: path?.slice(0, -1) },
      });
      return entries.map((entry) => ({
        label: entry.name,
        icon: entry.kind === "directory" ? folder : fileText,
        value: entry.path,
        file: entry,
      }));
    }
    const timer = setTimeout(() => {
      lookup().then(
        (entries) => {
          if (active) setResult({ scope, rows: entries });
        },
        (reason) => {
          if (active) setResult({ scope, notice: errorMessage(reason) });
        },
      );
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    query,
    workspaceId,
    path,
    nativeKey,
    metadata,
    scope,
    commands,
    acpCommands,
  ]);

  const actions: Item[] = [
    {
      icon: paperclip,
      label: "Attach photos and files",
      value: "attach",
      action: "attach",
    },
    {
      icon: fileText,
      label: "Insert text from file",
      value: "insert",
      action: "insert",
    },
    {
      icon: at,
      label: "Mention a project file",
      value: "file",
      action: "mention",
    },
    {
      icon: robot,
      label: "Choose model",
      value: "model",
      action: "model",
    },
    {
      icon: gear,
      label: "Manage providers",
      value: "providers",
      action: "providers",
    },
  ];
  if (codex || local.length) {
    actions.push({
      icon: lightning,
      label: codex ? "Use a Codex skill" : "Use a plugin skill",
      value: "skill",
      action: "skill",
    });
  }
  if (plan)
    actions.push({
      icon: planIcon,
      label: planned ? "Turn off plan mode" : "Turn on plan mode",
      value: "plan",
      action: "plan",
    });
  if (codex && compact)
    actions.push({
      icon: terminal,
      label: "/compact",
      value: "compact",
      command: "compact",
      description: tr("Summarize this chat with Codex to free context space"),
    });
  if (commands)
    actions.push(
      ...rows.filter(
        (row) => row.command && !actions.some((a) => a.value === row.value),
      ),
    );

  const names = new Set(local.map((entry) => entry.label));
  const matches = (entry: Item) =>
    entry.label.toLowerCase().includes(filter) ||
    entry.skill?.description.toLowerCase().includes(filter);
  const people =
    file && !folderEnd
      ? searchTargets(targets, filter)
          .slice(0, filter ? 24 : 8)
          .map((target): Item => {
            const detail =
              target.kind === "computer"
                ? tr(target.current ? "This computer" : "Computer")
                : [
                    target.model ? target.provider : tr("Provider"),
                    target.model &&
                    targets.some(
                      (other) =>
                        other.kind === "agent" &&
                        other.providerId === target.providerId &&
                        other.computer?.id === target.computer?.id &&
                        other.name === target.name &&
                        other.model !== target.model,
                    )
                      ? target.model
                      : undefined,
                    target.computer?.name,
                  ]
                    .filter(Boolean)
                    .join(" · ");
            return {
              icon: robot,
              label: target.name,
              target,
              value: JSON.stringify([
                "mention",
                targetKey(target),
                target.kind === "agent" && target.computer?.id,
              ]),
              description: detail,
            };
          })
      : [];
  const items = file
    ? [...people, ...rows.filter(matches).slice(0, 50)]
    : [
        ...(slash
          ? actions.filter(
              (entry) => entry.value.startsWith(filter) || matches(entry),
            )
          : []),
        ...local.filter(matches).slice(0, 50),
        ...(nativeKey
          ? rows
              .filter((entry) => !names.has(entry.label) && matches(entry))
              .slice(0, 50)
          : []),
      ];
  const active = !!(file || nativeKey || (current && items.length));
  const selected = index < items.length ? index : 0;
  const token = current?.token;
  useEffect(() => {
    if (token) {
      focus(0);
      setGlide(false);
    }
  }, [token]);
  function keydown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!active || event.metaKey || event.ctrlKey) return false;
    if (event.key === "Escape") {
      close();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (items.length) {
        const next =
          (selected + (event.key === "ArrowUp" ? -1 : 1) + items.length) %
          items.length;
        setGlide(false);
        focus(next);
        document
          .getElementById(`composer-item-${next}`)
          ?.scrollIntoView({ block: "nearest" });
      }
      return true;
    }
    if (!event.shiftKey && (event.key === "Tab" || event.key === "Enter")) {
      if (event.repeat) return true;
      if (items[selected]) select(items[selected]);
      else if (event.key === "Tab") {
        close();
        return false;
      }
      return true;
    }
    return false;
  }
  const list = (
    <PromptMatches
      key={node}
      id="composer-suggestions"
      open={active}
      label={
        file
          ? targets.length
            ? tr("Agents, computers and files")
            : tr("Project files")
          : dollar
            ? local.length
              ? "Skills"
              : "Codex skills"
            : "Message actions"
      }
      status={
        (file || nativeKey) && !items.length
          ? notice || (nativeKey ? "No skills found" : "No files found")
          : undefined
      }
      selected={selected}
      glide={glide}
      hover={(n) => {
        setGlide(true);
        focus(n);
      }}
      rows={items.map((item, n) => ({
        id: `composer-item-${n}`,
        value: item.value,
        title: item.skill?.description ?? item.description,
        pick: () => select(item),
        content: (
          <>
            <span
              aria-hidden="true"
              className="flex shrink-0 text-muted-foreground"
            >
              {item.target ? (
                <TargetIcon target={item.target} />
              ) : (
                <Icon glyph={item.icon} size={16} />
              )}
            </span>
            {item.skill ? (
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate font-medium">
                  ${item.label}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.skill.description}
                </span>
              </span>
            ) : (
              <span className="min-w-0 truncate">{item.label}</span>
            )}
            {item.command && (
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {item.description}
              </span>
            )}
            {item.target && (
              <span className="ms-auto min-w-0 max-w-[52%] truncate text-xs text-muted-foreground">
                {item.description}
              </span>
            )}
            {item.action && (
              <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground/70">
                /{item.value}
              </span>
            )}
            {item.file?.kind === "directory" && (
              <span className="ml-auto text-dim">/</span>
            )}
          </>
        ),
      }))}
    />
  );
  return {
    list,
    keydown,
    active,
    selectedId:
      active && items[selected] ? `composer-item-${selected}` : undefined,
  };
}
