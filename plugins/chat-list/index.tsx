import { useTranslation } from "@inf.codes/i18n";
import type { Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { cn } from "@inf.codes/ui/lib/utils";
import {
  CalendarDays,
  ChevronDown,
  History,
  MessageCirclePlus,
  Monitor,
  Search,
  WifiOff,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { type ChatRow, chats } from "../chats/model";
import { type Selection, useWorkbench } from "../workbench/context";

export { chats };

export function searchChats(list: ChatRow[], query: string, computer = "") {
  const match = query.trim().toLowerCase();
  return list.filter(
    ({ nodeId, item }) =>
      (!computer || computer === nodeId) &&
      (nodeId.toLowerCase().includes(match) ||
        item.title.toLowerCase().includes(match)),
  );
}

interface Navigation {
  selected: Selection | null;
  select(value: Selection | null): void;
}

function Group({
  group,
  rows,
  selected,
  select,
}: Navigation & {
  group: "today" | "earlier";
  rows: ChatRow[];
}) {
  const { t, i18n } = useTranslation("chat-list");
  const [collapsed, setCollapsed] = useState(false);
  const listId = useId();
  if (!rows.length) return null;
  const Icon = group === "today" ? CalendarDays : History;
  const time = new Intl.DateTimeFormat(
    i18n.language,
    group === "today"
      ? { timeStyle: "short" }
      : { month: "short", day: "numeric" },
  );

  return (
    <div>
      <Button
        variant="ghost"
        aria-expanded={!collapsed}
        aria-controls={listId}
        className="h-8 w-full gap-2 rounded-md px-2.5 text-[11px] font-medium text-muted-foreground aria-expanded:bg-transparent"
        onClick={() => setCollapsed(!collapsed)}
      >
        <Icon className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
        {t(group)}
        <span className="h-px flex-1 bg-border" />
        <ChevronDown
          strokeWidth={1.6}
          aria-hidden="true"
          className={collapsed ? "size-3.5 -rotate-90" : "size-3.5"}
        />
      </Button>
      <ul id={listId} hidden={collapsed} className="space-y-0.5">
        {rows.map(({ nodeId, item, key, online }) => {
          const active = selected?.nodeId === nodeId && selected.id === item.id;
          const Device = online ? Monitor : WifiOff;
          return (
            <li key={key}>
              <Button
                variant="ghost"
                aria-current={active ? "true" : undefined}
                className={cn(
                  "h-auto min-h-14 w-full flex-col items-stretch gap-1 rounded-md px-2.5 py-2 text-left text-[13px] font-normal whitespace-normal",
                  active ? "bg-accent hover:bg-accent" : "hover:bg-accent/65",
                )}
                onClick={() => select({ nodeId, id: item.id })}
              >
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Device
                    className="size-3"
                    strokeWidth={1.6}
                    aria-hidden="true"
                  />
                  <span className="truncate">{nodeId}</span>
                  {!online && <span className="shrink-0">{t("offline")}</span>}
                  <time
                    className="ml-auto shrink-0 tabular-nums"
                    dateTime={new Date(item.updatedAt).toISOString()}
                  >
                    {time.format(item.updatedAt)}
                  </time>
                </span>
                <span
                  dir="auto"
                  className="truncate leading-5"
                  title={item.title}
                >
                  {item.title}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Sidebar({
  list,
  nodes,
  ...navigation
}: Navigation & { list: ChatRow[]; nodes: string[] }) {
  const { t } = useTranslation("chat-list");
  const [query, setQuery] = useState("");
  const [computer, setComputer] = useState("");
  const target = nodes.includes(computer) ? computer : "";
  const filtered = searchChats(list, query, target);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const today = filtered.filter(({ item }) => item.updatedAt >= midnight);
  const earlier = filtered.filter(({ item }) => item.updatedAt < midnight);

  return (
    <section
      className="flex min-h-0 flex-1 flex-col text-[13px]"
      aria-label={t("chats")}
    >
      <Button
        variant="ghost"
        className="h-11 w-full justify-start gap-2 rounded-none px-4 text-[13px]"
        onClick={() => navigation.select(null)}
      >
        <MessageCirclePlus strokeWidth={1.6} aria-hidden="true" />
        {t("newChat")}
      </Button>
      <NativeSelect
        className="w-full text-muted-foreground [&>select]:h-9 [&>select]:rounded-none [&>select]:border-transparent [&>select]:bg-transparent dark:[&>select]:bg-transparent [&>select]:pl-3.5 [&>select]:text-[13px] [&>select]:font-medium [&>select]:hover:bg-accent/60 [&>svg]:right-4 [&>svg]:size-3.5"
        value={target}
        onChange={(event) => setComputer(event.target.value)}
        aria-label={t("computer")}
      >
        <NativeSelectOption value="">{t("allDevices")}</NativeSelectOption>
        {nodes.map((id) => (
          <NativeSelectOption key={id} value={id}>
            {id}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <div className="relative mx-2.5 my-2">
        <Search
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          strokeWidth={1.6}
          aria-hidden="true"
        />
        <Input
          type="search"
          value={query}
          className="h-8 rounded-md border-transparent bg-foreground/5 pl-7 text-[13px] md:text-[13px] dark:bg-foreground/5"
          aria-label={t("search")}
          placeholder={t("search")}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1.5 pb-3">
        {!filtered.length && (
          <p
            role="status"
            className="px-2.5 py-3 text-xs text-muted-foreground"
          >
            {t(query.trim() || target ? "noResults" : "emptyList")}
          </p>
        )}
        <Group group="today" rows={today} {...navigation} />
        <Group group="earlier" rows={earlier} {...navigation} />
      </div>
    </section>
  );
}

function ChatList({ state, dispatch }: PluginContext) {
  const { selected, select } = useWorkbench();
  const list = useMemo(() => chats({ state, dispatch }), [state, dispatch]);
  const nodes = Object.keys(state.nodes).sort();
  return (
    <Sidebar list={list} nodes={nodes} selected={selected} select={select} />
  );
}

export default {
  id: "chat-list",
  slot: "primarySidebar",
  optional: true,
  Component: ChatList,
} satisfies Plugin;
