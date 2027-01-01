import bag from "@iconify-icons/ph/bag-simple";
import card from "@iconify-icons/ph/credit-card";
import { Button } from "@inf.codes/ui/components/button";
import {
  BookOpenText,
  Bot,
  ChevronDown,
  CircleHelp,
  Folder,
  Globe,
  Server,
  Smartphone,
} from "@inf.codes/ui/components/icons";
import { providerMark } from "@inf.codes/ui/components/provider-icons";
import { Icon } from "@inf.codes/ui-runtime";
import type { Attention } from "./chat-tree";
import type { ProjectOption } from "./directory";

// Use the repository identity so a pinned chat and every checkout keep the
// same color when filtering, reordering or switching between list layouts.
const colors = [
  "light-dark(#267052, #72c6a1)",
  "light-dark(#475cba, #99aaff)",
  "light-dark(#a34e1d, #ef9e69)",
  "light-dark(#8f419e, #d598e5)",
  "light-dark(#156884, #70bed8)",
  "light-dark(#a03962, #ef94b4)",
  "light-dark(#6b5c1e, #d7bc65)",
  "light-dark(#6451ab, #bba7fa)",
];

function projectColor(project?: ProjectOption) {
  if (!project) return "var(--muted-foreground)";
  let hash = 0;
  for (const char of project.workspace.projectId)
    hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

function projectIcon(name: string) {
  const words = name.toLowerCase().split(/[.\s_-]+/);
  if (
    words.some((word) =>
      ["shop", "storefront", "store", "commerce"].includes(word),
    )
  )
    return <Icon glyph={bag} size={11} />;
  if (words.some((word) => ["payments", "payment", "billing"].includes(word)))
    return <Icon glyph={card} size={11} />;
  if (words.some((word) => ["docs", "documentation", "wiki"].includes(word)))
    return <BookOpenText className="size-[11px]" />;
  if (words.some((word) => ["mobile", "ios", "android"].includes(word)))
    return <Smartphone className="size-[11px]" />;
  if (words.some((word) => ["api", "backend", "server"].includes(word)))
    return <Server className="size-[11px]" />;
  if (words.some((word) => ["web", "site", "frontend"].includes(word)))
    return <Globe className="size-[11px]" />;
  return <Folder className="size-[11px]" />;
}

export function ProjectLabel({
  project,
  name,
}: {
  project?: ProjectOption;
  name: string;
}) {
  return (
    <span
      data-chat-project=""
      className="flex min-w-0 items-center gap-1.5 font-semibold"
      style={{ color: projectColor(project) }}
    >
      <span className="grid size-3.5 shrink-0 place-items-center rounded-[4px] bg-current">
        <span className="inline-flex text-sidebar">
          {projectIcon(project?.worktree?.project ?? name)}
        </span>
      </span>
      <bdi dir="auto" className="truncate" title={name}>
        {name}
      </bdi>
    </span>
  );
}

const russian =
  typeof navigator !== "undefined" && navigator.language?.startsWith("ru");

export function age(time: number, now: number) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return russian ? "сейчас" : "now";
  if (minutes < 60) return minutes + (russian ? " мин" : "m");
  if (minutes < 1440) return Math.floor(minutes / 60) + (russian ? " ч" : "h");
  const days = Math.floor(minutes / 1440);
  if (days < 7) return days + (russian ? " дн" : "d");
  if (days < 30) return Math.floor(days / 7) + (russian ? " нед" : "w");
  if (days < 365) return Math.floor(days / 30) + (russian ? " мес" : "mo");
  return Math.floor(days / 365) + (russian ? " г" : "y");
}

export function statusLabel(status?: string) {
  switch (status) {
    case "running":
      return russian ? "Работает" : "Working";
    case "waiting":
    case "waiting_for_input":
      return russian ? "Ждёт ответа" : "Needs you";
    case "queued":
      return russian ? "В очереди" : "Queued";
    case "failed":
      return russian ? "Ошибка" : "Failed";
    case "interrupted":
      return russian ? "Прервано" : "Interrupted";
    case "cancelled":
      return russian ? "Отменено" : "Cancelled";
    case "offline":
      return "Offline";
  }
}

export function Status({ status }: { status: string }) {
  const label = statusLabel(status);
  if (!label)
    return (
      <span className="max-w-[40%] truncate text-xs text-muted-foreground">
        {status}
      </span>
    );
  return (
    <span
      data-chat-status={status}
      className="shrink-0 text-xs font-semibold text-muted-foreground md:pointer-fine:text-[0.6875rem]"
    >
      {label}
    </span>
  );
}

export function AgentIcon({ provider }: { provider?: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/85 [&_svg]:size-3.5"
    >
      {(provider && providerMark(provider)) || <Bot />}
    </span>
  );
}

export function ChildBadge({
  label,
  controls,
  count,
  state,
  expanded,
  toggle,
  provider,
  agents,
}: {
  label: string;
  controls?: string;
  count: number;
  state: Attention;
  expanded: boolean;
  toggle(): void;
  provider?: string;
  agents?: boolean;
}) {
  const description = [count, statusLabel(state)].filter(Boolean).join(" · ");
  return (
    <Button
      type="button"
      aria-controls={controls}
      variant="ghost"
      aria-expanded={expanded}
      aria-label={label}
      aria-description={description}
      title={[label, description].join(" · ")}
      data-chat-children={state}
      className={`relative row-start-1 ms-1 mb-1.5 flex h-6 items-center gap-1 self-end rounded-full border-0 px-1.5 text-xs font-semibold tabular-nums before:absolute before:-inset-y-1 before:inset-x-0 md:pointer-fine:h-5 ${agents ? "col-start-3" : "col-start-2"}`}
      onClick={toggle}
    >
      {agents ? (
        <Bot className="size-3.5" />
      ) : (
        <AgentIcon provider={provider} />
      )}
      {count}
      {state === "waiting" && (
        <CircleHelp className="size-3" data-chat-status="waiting" />
      )}
      <ChevronDown
        className={
          expanded
            ? "size-3 rotate-180 motion-safe:transition-transform"
            : "size-3 motion-safe:transition-transform"
        }
      />
    </Button>
  );
}
