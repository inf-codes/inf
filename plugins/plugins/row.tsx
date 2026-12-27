import { useTranslation } from "@inf.codes/i18n";
import { type Installation, navigateTo } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  AppWindow,
  Blocks,
  Bot,
  Brain,
  ChartNoAxesCombined,
  Download,
  FolderOpen,
  Gauge,
  LoaderCircle,
  LockKeyhole,
  MessageCircleQuestionMark,
  MessagesSquare,
  Mic,
  MonitorSmartphone,
  Package,
  PanelLeft,
  PanelsTopLeft,
  Plug,
  ScrollText,
  Send,
  Server,
  Settings,
  SquareTerminal,
} from "lucide-react";
import { actions, isBuiltin, type Operation, type Result } from "./catalog";

const icons = new Map([
  ["ask-user-question", MessageCircleQuestionMark],
  ["chat-composer", Send],
  ["chat-list", PanelLeft],
  ["chat-renderer", ScrollText],
  ["chats", MessagesSquare],
  ["concurrency-limit", Gauge],
  ["devices", MonitorSmartphone],
  ["inline-vis", ChartNoAxesCombined],
  ["memory", Brain],
  ["node", Server],
  ["plugins", Plug],
  ["projects", FolderOpen],
  ["providers", Bot],
  ["secrets", LockKeyhole],
  ["settings", Settings],
  ["terminal", SquareTerminal],
  ["voice", Mic],
  ["window", AppWindow],
  ["workbench", PanelsTopLeft],
]);

export function PluginIcon({
  entry,
  className,
}: {
  entry: Installation;
  className?: string;
}) {
  const Icon = isBuiltin(entry)
    ? (icons.get(entry.manifest.id) ?? Blocks)
    : Package;
  return <Icon className={className} strokeWidth={1.6} aria-hidden="true" />;
}

export function Publisher({
  entry,
  full = false,
}: {
  entry: Installation;
  full?: boolean;
}) {
  const { t } = useTranslation("plugins");
  const official = isBuiltin(entry);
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
  const { manifest, status } = entry;
  if (entry.required)
    return (
      <span
        title={t("required")}
        className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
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
    <span className="relative inline-flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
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
    <li className="relative flex min-w-0 flex-col gap-3 rounded-xl border border-input bg-card/30 p-3 transition-colors has-[:focus-visible]:border-foreground/40 hover:border-foreground/25 hover:bg-foreground/[0.035]">
      <h3 className="flex items-center gap-3 text-sm font-semibold">
        <span className="grid size-6 shrink-0 place-items-center rounded border border-input bg-foreground/[0.04] text-muted-foreground">
          <PluginIcon entry={entry} className="size-4" />
        </span>
        <button
          type="button"
          id={`plugin-card-${id}`}
          className="min-w-0 cursor-pointer truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
          aria-label={t("details", { name: title })}
          onClick={() => navigateTo(`/plugins/${id}`)}
        >
          {title}
        </button>
      </h3>
      <p className="line-clamp-2 min-h-9 text-[13px] leading-[18px] text-muted-foreground [overflow-wrap:anywhere]">
        {description || t("local")}
      </p>
      <div className="mt-auto flex min-h-9 items-center justify-between gap-2 border-t border-input pt-2 text-xs">
        <Publisher entry={entry} />
        <PluginAction result={result} {...controls} />
      </div>
    </li>
  );
}
