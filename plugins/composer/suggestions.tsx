import at from "@iconify-icons/ph/at";
import fileText from "@iconify-icons/ph/file-text";
import folder from "@iconify-icons/ph/folder";
import gear from "@iconify-icons/ph/gear";
import lightning from "@iconify-icons/ph/lightning";
import planIcon from "@iconify-icons/ph/list-checks";
import paperclip from "@iconify-icons/ph/paperclip";
import robot from "@iconify-icons/ph/robot";
import terminal from "@iconify-icons/ph/terminal";
import { PromptMatches } from "@inf.codes/ui/agents/prompt-actions";
import { errorMessage, Icon, useCore } from "@inf.codes/ui-runtime";
import { type KeyboardEvent, useEffect, useState } from "react";

type FileEntry = { kind: "file" | "directory"; path: string; name: string };
type Skill = { name: string; description: string };
type Action =
  "attach" | "insert" | "model" | "mention" | "skill" | "providers" | "plan";
type Item = {
  icon: typeof at;
  label: string;
  value: string;
  action?: Action;
  file?: FileEntry;
  skill?: Skill;
  command?: string;
  description?: string;
};
export type Trigger = { token: string; offset: number };

export function trigger(text: string, position: number): Trigger | undefined {
  const token =
    /(?:^|\s)(@[^\s@]*|\$(?:[\p{L}_][\p{L}\p{N}_.:-]*)?|\/[\w.:-]*)$/iu.exec(
      text.slice(Math.max(0, position - 258), position),
    )?.[1];
  if (token === "$" && /[\d.,]/.test(text[position] ?? "")) return;
  if (token && token.length <= 257)
    return { token, offset: position - token.length };
}

export function useSuggestions({
  workspaceId,
  current,
  codex,
  acp,
  acpCommands,
  plan,
  planned,
  select,
  close,
}: {
  workspaceId: string;
  current?: Trigger;
  codex: boolean;
  acp: boolean;
  acpCommands: () => Promise<Skill[]>;
  plan: boolean;
  planned: boolean;
  select: (result: Item) => void;
  close: () => void;
}) {
  const { query } = useCore();
  const [rows, setRows] = useState<Item[]>([]);
  const [notice, setNotice] = useState("");
  const [index, focus] = useState(0);
  const [glide, setGlide] = useState(false);
  const file = current?.token.startsWith("@");
  const skills = codex && current?.token.startsWith("$");
  const commands = acp && current?.token.startsWith("/");
  const value = current?.token.slice(1) ?? "";
  const folderEnd = value.lastIndexOf("/") + 1;
  const path = file ? value.slice(0, folderEnd) : undefined;
  const filter = (file ? value.slice(folderEnd) : value).toLowerCase();
  useEffect(() => {
    setRows([]);
    if (path === undefined && !skills && !commands) return;
    setNotice(
      commands
        ? "Loading commands…"
        : skills
          ? "Loading Codex skills…"
          : "Looking for files…",
    );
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
      if (skills) {
        const available = await query<Skill[]>("plugin.call", {
          plugin: "inf.provider-codex",
          method: "skills",
          params: {},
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
          if (active) {
            setRows(entries);
            setNotice("");
          }
        },
        (reason) => {
          if (active) setNotice(errorMessage(reason));
        },
      );
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, workspaceId, path, skills, commands, acpCommands]);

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
  ];
  actions.push(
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
  );
  if (codex) {
    actions.push({
      icon: lightning,
      label: "Use a Codex skill",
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
  if (commands)
    actions.push(
      ...rows.filter(
        (row) => row.command && !actions.some((a) => a.value === row.value),
      ),
    );

  const items: Item[] =
    file || skills
      ? rows
          .filter(
            (entry) =>
              entry.label.toLowerCase().includes(filter) ||
              entry.skill?.description.toLowerCase().includes(filter),
          )
          .slice(0, 50)
      : actions.filter(
          (entry) =>
            !current?.token.startsWith("$") &&
            (entry.value.startsWith(filter) ||
              entry.label.toLowerCase().includes(filter)),
        );
  const active = !!(file || skills || (current && items.length));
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
      id="composer-suggestions"
      open={active}
      label={
        file ? "Project files" : skills ? "Codex skills" : "Message actions"
      }
      status={
        (file || skills) && !items.length
          ? notice || (skills ? "No skills found" : "No files found")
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
              <Icon glyph={item.icon} size={16} />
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
