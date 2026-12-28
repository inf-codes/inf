import { useTranslation } from "@inf.codes/i18n";
import { type Installation, navigateTo } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  AppWindow,
  ArrowUpRight,
  BellRing,
  Blocks,
  Bot,
  Brain,
  CalendarClock,
  ChartNoAxesCombined,
  ChartPie,
  Download,
  FolderOpen,
  Gauge,
  GitFork,
  Globe,
  HardDrive,
  LoaderCircle,
  LockKeyhole,
  MapPinned,
  MessageCircleQuestionMark,
  MessageSquareText,
  MessagesSquare,
  Mic,
  Monitor,
  MonitorSmartphone,
  Package,
  PanelLeft,
  PanelsTopLeft,
  Plug,
  Scan,
  ScrollText,
  Send,
  Server,
  Settings,
  Sigma,
  SquareTerminal,
} from "@inf.codes/ui/components/icons";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  actions,
  type CatalogEntry,
  isBuiltin,
  type Operation,
  type Result,
  repository,
} from "./catalog";

const icons = new Map([
  ["ask-user-question", MessageCircleQuestionMark],
  ["automations", CalendarClock],
  ["browser", Globe],
  ["chat-composer", Send],
  ["chat-list", PanelLeft],
  ["chat-renderer", ScrollText],
  ["chats", MessagesSquare],
  ["composer-predictions", MessageSquareText],
  ["computer-use", Monitor],
  ["concurrency-limit", Gauge],
  ["devices", MonitorSmartphone],
  ["inf-control", MessagesSquare],
  ["worktrees", GitFork],
  ["inline-vis", ChartNoAxesCombined],
  ["latex", Sigma],
  ["memory", Brain],
  ["node", Server],
  ["plugins", Plug],
  ["projects", FolderOpen],
  ["provider-limits", ChartPie],
  ["providers", Bot],
  ["push-notifications", BellRing],
  ["secrets", LockKeyhole],
  ["settings", Settings],
  ["slot-catalog", MapPinned],
  ["slot-overlay", Scan],
  ["storage", HardDrive],
  ["terminal", SquareTerminal],
  ["voice", Mic],
  ["window", AppWindow],
  ["workbench", PanelsTopLeft],
]);

export function PluginIcon({
  entry,
  className,
}: {
  entry: CatalogEntry;
  className?: string;
}) {
  const Icon = isBuiltin(entry)
    ? (icons.get(entry.manifest.id) ?? Blocks)
    : Package;
  return <Icon className={className} aria-hidden="true" />;
}

export function Publisher({
  entry,
  full = false,
}: {
  entry: CatalogEntry;
  full?: boolean;
}) {
  const { t } = useTranslation("plugins");
  const official = isBuiltin(entry);
  const repo = repository(entry);
  if (!official && repo)
    return (
      <a
        className="relative inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        href={repo.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="truncate">{repo.owner}</span>
        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
      </a>
    );
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
      {official ? (
        <span className="grid size-[18px] shrink-0 place-items-center rounded-full bg-foreground text-background">
          <span className="inf-mark w-3.5" aria-hidden="true" />
        </span>
      ) : (
        <Package aria-hidden="true" className="size-4 shrink-0" />
      )}
      <span className={full ? "min-w-0" : "truncate"}>
        {entry.listing?.marketplace ?? t("local")}
      </span>
    </span>
  );
}

export interface Controls {
  pending: string | null;
  change: (entry: Installation, action: Operation) => void;
}

export function PluginAction({
  result,
  pending,
  change,
}: Controls & { result: Result }) {
  const { t } = useTranslation("plugins");
  const { entry, title } = result;
  if (!("digest" in entry))
    return (
      <span className="shrink-0 text-xs font-medium text-foreground">
        {t("community.preview")}
      </span>
    );
  const { manifest, status } = entry;
  if (entry.required)
    return (
      <span
        title={t("required")}
        className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
      >
        <LockKeyhole className="size-3" aria-hidden="true" />
        <span className="sr-only">{t("required")}</span>
        <span aria-hidden="true">
          {t(isBuiltin(entry) ? "builtin" : "required")}
        </span>
      </span>
    );

  const action = actions[status];
  const saving = pending === manifest.id;
  const offline = !entry.sources.length;
  const disabled = pending !== null || offline;
  return (
    <span className="relative inline-flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
      {saving ? (
        <LoaderCircle
          aria-label={t("saving")}
          className="size-3.5 animate-spin"
        />
      ) : offline ? (
        <span>{t("offline")}</span>
      ) : isBuiltin(entry) ? (
        <span>{t("builtin")}</span>
      ) : null}
      {status === "available" ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={`${t("install")} ${title}`}
          aria-busy={saving}
          onClick={() => change(entry, "install")}
          className="-mr-1.5 h-7 gap-1 px-1.5 text-xs pointer-coarse:min-h-11"
        >
          <Download aria-hidden="true" className="size-3.5" />
          {t("install")}
        </Button>
      ) : (
        <Switch
          checked={status === "enabled"}
          disabled={disabled}
          aria-label={title}
          aria-busy={saving}
          title={`${t(action)} ${title}. ${t("hint")}`}
          onCheckedChange={() => change(entry, action)}
        />
      )}
    </span>
  );
}

export function PluginCard({
  result,
  ...controls
}: Controls & { result: Result }) {
  const { t } = useTranslation("plugins");
  const { entry, title, description } = result;
  const { id } = entry.manifest;
  return (
    <li className="ui-card group/plugin relative flex flex-col gap-3 p-4 transition-colors has-[:focus-visible]:border-foreground/40 hover:border-foreground/25">
      <h3 className="flex items-center gap-3 text-(length:--text-message) font-semibold tracking-tight">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-foreground/[0.07] text-foreground motion-safe:transition-transform ease-ui motion-safe:group-hover/plugin:scale-105">
          <PluginIcon entry={entry} className="size-[18px]" />
        </span>
        <button
          type="button"
          id={`plugin-card-${id}`}
          className="min-w-0 cursor-pointer truncate text-left outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
          aria-label={t("details", { name: title })}
          onClick={() => navigateTo(`/plugins/${id}`)}
        >
          {title}
        </button>
      </h3>
      <p className="line-clamp-3 min-h-10 text-(length:--text-ui) leading-5 text-muted-foreground [overflow-wrap:anywhere]">
        {description || t("local")}
      </p>
      <div className="mt-auto flex min-h-8 items-center justify-between gap-2 pt-1 text-xs">
        <Publisher entry={entry} />
        <PluginAction result={result} {...controls} />
      </div>
    </li>
  );
}
