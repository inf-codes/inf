import { useTranslation } from "@inf.codes/i18n";
import type { Installation } from "@inf.codes/plugin-sdk";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import {
  ChevronDown,
  LockKeyhole,
  MessagesSquare,
  MonitorSmartphone,
  NotebookText,
  Puzzle,
} from "lucide-react";
import { useId, useState } from "react";
import { actions, type Operation, type search } from "./catalog";

type Result = ReturnType<typeof search>[number];

const icons = new Map([
  ["chat-list", MessagesSquare],
  ["devices", MonitorSmartphone],
  ["prompts", NotebookText],
]);

export interface Controls {
  pending: string | null;
  change: (entry: Installation, action: Operation) => void;
}

function Uninstall({
  title,
  disabled,
  confirm,
}: {
  title: string;
  disabled: boolean;
  confirm: () => void;
}) {
  const { t } = useTranslation("plugins");
  return (
    <Dialog>
      <DialogTrigger
        disabled={disabled}
        render={
          <Button variant="destructive" className="min-h-11 sm:min-h-8" />
        }
      >
        {t("uninstall")}
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="max-h-[85dvh] overflow-y-auto overscroll-contain border border-transparent p-5 motion-reduce:animate-none"
      >
        <DialogHeader>
          <DialogTitle className="leading-snug [overflow-wrap:anywhere]">
            {t("confirm", { name: title })}
          </DialogTitle>
          <DialogDescription>{t("consequence")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose
            render={
              <Button variant="outline" className="min-h-11 sm:min-h-8" />
            }
          >
            {t("cancel")}
          </DialogClose>
          <DialogClose
            disabled={disabled}
            render={
              <Button variant="destructive" className="min-h-11 sm:min-h-8" />
            }
            onClick={confirm}
          >
            {t("uninstall")}
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PluginRow({
  result,
  pending,
  change,
}: Controls & { result: Result }) {
  const { entry, title, description, category } = result;
  const { manifest, listing, required, status } = entry;
  const { id, calls } = manifest;
  const { t } = useTranslation("plugins");
  const [expanded, setExpanded] = useState(false);
  const panel = useId();
  const action = actions[status];
  const actionLabel = t(pending === id ? "saving" : action);
  const offline = !entry.sources.length;
  const disabled = pending !== null || offline;
  const Icon = required ? LockKeyhole : (icons.get(id) ?? Puzzle);

  return (
    <li className="py-3 first:pt-1 last:pb-1">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          className="-ml-2 h-auto min-h-11 min-w-0 shrink justify-start gap-2 px-2 py-1 text-left whitespace-normal transition-colors sm:gap-3"
          aria-expanded={expanded}
          aria-controls={expanded ? panel : undefined}
          aria-label={t("details", { name: title })}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon
            aria-hidden="true"
            className="hidden size-5 text-muted-foreground min-[375px]:block"
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
          <ChevronDown
            aria-hidden="true"
            className={
              expanded
                ? "size-3.5 rotate-180 text-muted-foreground"
                : "size-3.5 text-muted-foreground"
            }
          />
        </Button>
        {required ? (
          <span className="text-xs text-muted-foreground">{t("required")}</span>
        ) : (
          <Button
            className="min-h-11 transition-colors sm:min-h-8"
            variant={status === "available" ? "default" : "outline"}
            disabled={disabled}
            aria-label={`${actionLabel} ${title}`}
            aria-busy={pending === id}
            onClick={() => change(entry, action)}
          >
            {actionLabel}
          </Button>
        )}
      </div>
      <div className="min-[375px]:pl-7 sm:pl-8">
        {(!required || expanded) && (
          <p className="text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {entry.digest && listing && (
              <span className="font-medium">{listing.marketplace} · </span>
            )}
            {description || t("local")}
          </p>
        )}
        {((!required && status !== "available") || offline) && (
          <div className="mt-2 flex flex-wrap gap-1">
            {!required && status !== "available" && (
              <Badge variant="secondary">{t(status)}</Badge>
            )}
            {offline && <Badge variant="outline">{t("offline")}</Badge>}
          </div>
        )}
        {expanded && (
          <div id={panel} className="mt-3 space-y-3">
            <dl className="grid grid-cols-[minmax(0,40%)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm [overflow-wrap:anywhere] [&_dt]:text-muted-foreground">
              <dt>{t("id")}</dt>
              <dd>{id}</dd>
              <dt>{t("version")}</dt>
              <dd>{manifest.version}</dd>
              <dt>{t("source")}</dt>
              <dd>
                {listing
                  ? `${listing.marketplace} · ${listing.source}`
                  : t("local")}
              </dd>
              {category && (
                <>
                  <dt>{t("category")}</dt>
                  <dd>{category}</dd>
                </>
              )}
              <dt>{t("permissions")}</dt>
              <dd>
                {calls.length
                  ? calls.join(", ")
                  : t(entry.digest ? "noCalls" : "coreAccess")}
              </dd>
            </dl>
            {!required && entry.digest && status !== "available" && (
              <Uninstall
                key={`${entry.writer}:${entry.revision}`}
                title={title}
                disabled={disabled}
                confirm={() => change(entry, "uninstall")}
              />
            )}
          </div>
        )}
      </div>
    </li>
  );
}
