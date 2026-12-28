import { useTranslation } from "@inf.codes/i18n";
import { type Installation, navigateTo } from "@inf.codes/plugin-sdk";
import type { CommunityPlugin } from "@inf.codes/plugin-sdk/community";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  CircleAlert,
  CircleCheck,
  Download,
  FolderPlus,
  LoaderCircle,
  X,
} from "@inf.codes/ui/components/icons";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Capabilities } from "./details";

type Review = {
  ticket: string;
  manifest: Installation["manifest"];
  previous: { version: string; status: Installation["status"] } | null;
  package?: Pick<CommunityPlugin, "source" | "sha256">;
};

type Notice =
  { error: string } | { id: string; name: string; updated: boolean };
const failures = new Set([
  "folder",
  "entry",
  "manifest",
  "conflict",
  "changed",
  "builder",
  "build",
  "size",
  "timeout",
  "busy",
  "storage",
  "download",
  "integrity",
]);

export function desktopInstaller() {
  return (
    typeof window !== "undefined" &&
    isTauri() &&
    window.top === window &&
    !document.documentElement.hasAttribute("data-mobile-app")
  );
}

function finish(ticket: string, install: boolean) {
  return invoke<void>("finish_local_plugin", { ticket, install });
}

// WebKit needs a focusable scroll region for keyboard scrolling. Only put
// the region in the tab order when the manifest actually overflows.
function keyboardScroll(element: HTMLElement | null) {
  if (!element) return;
  const observer = new ResizeObserver(() => {
    element.tabIndex = element.scrollHeight > element.clientHeight ? 0 : -1;
  });
  observer.observe(element);
  return () => observer.disconnect();
}

function ReviewDetails({
  review: { manifest, previous, package: pkg },
  updating,
}: {
  review: Review;
  updating: boolean;
}) {
  const { t } = useTranslation("plugins");
  return (
    <section
      aria-label={t("capabilities")}
      ref={keyboardScroll}
      className="space-y-4 overflow-y-auto overscroll-contain p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <DialogHeader>
        <DialogTitle className="leading-snug">
          {t(updating ? "folder.replace" : "folder.confirm", {
            name: manifest.title,
          })}
        </DialogTitle>
        <DialogDescription>
          {t(
            updating
              ? pkg
                ? "community.updateWarning"
                : "folder.updateWarning"
              : pkg
                ? "community.installWarning"
                : "folder.warning",
          )}
          {pkg && ` ${t("community.warning")}`}
        </DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-2 gap-3 text-(length:--text-ui) [&_dt]:text-muted-foreground">
        <div>
          <dt>{t("id")}</dt>
          <dd>
            <code>{manifest.id}</code>
          </dd>
        </div>
        <div>
          <dt>{t("version")}</dt>
          <dd>
            <code>
              {previous && previous.version !== manifest.version
                ? t("folder.versions", {
                    from: previous.version,
                    to: manifest.version,
                  })
                : manifest.version}
            </code>
          </dd>
        </div>
      </dl>
      <Capabilities manifest={manifest} permissionsFirst />
      {pkg && (
        <dl className="space-y-2 text-xs [&_dt]:mb-1 [&_dt]:text-muted-foreground [&_dd]:select-text">
          <div>
            <dt>{t("source")}</dt>
            <dd>{pkg.source}</dd>
          </div>
          <div>
            <dt>SHA-256</dt>
            <dd className="font-mono">{pkg.sha256}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

export function LocalInstall({
  disabled,
  offer,
}: {
  disabled: boolean;
  offer?: CommunityPlugin;
}) {
  const { t, i18n } = useTranslation("plugins");
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (pending.current) void finish(pending.current, false).catch(() => {});
    },
    [],
  );

  if (!desktopInstaller()) return null;

  function report(error: unknown) {
    const reason =
      typeof error === "string" && failures.has(error) ? error : "unavailable";
    setNotice({ error: reason });
  }

  async function pick() {
    if (busy || open) return;
    setBusy(true);
    setNotice(null);
    try {
      const selection = offer
        ? await invoke<Review>("review_community_plugin", {
            id: offer.id,
            sha256: offer.sha256,
          })
        : await invoke<Review | null>("pick_local_plugin", {
            locale: i18n.language,
          });
      if (!selection) return;
      if (!trigger.current) {
        await finish(selection.ticket, false);
        return;
      }
      pending.current = selection.ticket;
      setReview(selection);
      setOpen(true);
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
      if (!pending.current)
        requestAnimationFrame(() =>
          trigger.current?.focus({ preventScroll: true }),
        );
    }
  }

  const updating = !!review?.previous && review.previous.status !== "available";
  async function decide(install: boolean) {
    if (!review || !pending.current) return;
    pending.current = null;
    setBusy(install);
    try {
      await finish(review.ticket, install);
      if (install)
        setNotice({
          id: review.manifest.id,
          name: review.manifest.title,
          updated: updating,
        });
    } catch (error) {
      if (install) report(error);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  }

  return (
    <>
      <Button
        ref={trigger}
        variant={offer ? "default" : "outline"}
        size="sm"
        className={
          offer
            ? "min-h-9 gap-2 text-(length:--text-ui) pointer-coarse:min-h-11"
            : "col-span-2 min-h-11 gap-2 bg-card text-(length:--text-ui) md:min-h-9 pointer-coarse:min-h-11"
        }
        disabled={disabled || busy}
        aria-haspopup="dialog"
        aria-busy={busy}
        onClick={pick}
      >
        {offer ? (
          busy ? (
            <LoaderCircle
              className="size-3.5 animate-spin"
              aria-hidden="true"
            />
          ) : (
            <Download className="size-3.5" aria-hidden="true" />
          )
        ) : (
          <FolderPlus aria-hidden="true" className="size-3.5" />
        )}
        {t(
          offer
            ? busy
              ? "community.verifying"
              : "community.review"
            : "folder.action",
        )}
      </Button>
      <Dialog
        open={open}
        onOpenChangeComplete={(visible) => {
          if (!visible) setReview(null);
        }}
        onOpenChange={(open) => {
          if (!open) void decide(false);
        }}
      >
        <DialogContent
          showCloseButton={false}
          initialFocus={cancel}
          finalFocus={trigger}
          className="max-h-[90dvh] grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 [overflow-wrap:anywhere] motion-reduce:animate-none sm:max-w-lg"
        >
          {review && (
            <>
              <ReviewDetails review={review} updating={updating} />
              <DialogFooter className="mx-0 mb-0 flex-row flex-wrap justify-end max-sm:p-3 [&_button]:h-auto [&_button]:min-h-8 [&_button]:max-w-full [&_button]:whitespace-normal pointer-coarse:[&_button]:min-h-11">
                <Button
                  ref={cancel}
                  variant="outline"
                  disabled={busy}
                  onClick={() => decide(false)}
                >
                  {t("cancel")}
                </Button>
                <Button
                  disabled={busy || disabled}
                  aria-live="polite"
                  onClick={() => decide(true)}
                >
                  {t(
                    busy
                      ? offer
                        ? "community.installing"
                        : "folder.installing"
                      : updating
                        ? "folder.update"
                        : "install",
                  )}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      {notice && (
        <div className="col-span-2 flex w-full items-center gap-2 rounded-md bg-muted px-3 py-1.5 [overflow-wrap:anywhere]">
          {"error" in notice ? (
            <>
              <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
              <p className="flex-1" role="alert">
                {t(
                  offer
                    ? `community.errors.${notice.error}`
                    : `folder.errors.${notice.error}`,
                  { defaultValue: t("community.errors.unavailable") },
                )}
              </p>
            </>
          ) : (
            <>
              <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
              <p className="flex-1" role="status">
                {t(notice.updated ? "folder.updated" : "folder.installed", {
                  name: notice.name,
                })}
              </p>
              <Button
                variant="link"
                size="sm"
                className="px-1 underline"
                onClick={() => navigateTo(`/plugins/${notice.id}`)}
              >
                {t("folder.open")}
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("close")}
            onClick={() => {
              setNotice(null);
              trigger.current?.focus();
            }}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
    </>
  );
}
