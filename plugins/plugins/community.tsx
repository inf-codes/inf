import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import type { CommunityPlugin } from "@inf.codes/plugin-sdk/community";
import { Button, buttonVariants } from "@inf.codes/ui/components/button";
import {
  ArrowUpRight,
  LoaderCircle,
  RefreshCw,
} from "@inf.codes/ui/components/icons";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { withCommunity } from "./catalog";
import { desktopInstaller } from "./local";

export type CommunitySnapshot = {
  status: "idle" | "loading" | "ready" | "failed";
  offers: CommunityPlugin[];
};

const empty: CommunitySnapshot = { status: "idle", offers: [] };
let index = empty;
let fetchedAt = 0;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

function publish(next: CommunitySnapshot) {
  index = next;
  for (const notify of listeners) notify();
}

async function refresh() {
  if (index.status === "loading") return;
  publish({ ...index, status: "loading" });
  try {
    const offers = await invoke<CommunityPlugin[]>("community_catalog");
    if (!Array.isArray(offers)) throw new Error("Missing catalog");
    fetchedAt = Date.now();
    publish({ status: "ready", offers });
  } catch {
    publish({ ...index, status: "failed" });
  }
}

// The title tabs and the page share a read-only projection. The network
// snapshot and the list of plugins that can actually run stay untouched.
export function useCatalog(state: PluginContext["state"], load = false) {
  const desktop = desktopInstaller();
  const snapshot = useSyncExternalStore(
    subscribe,
    () => (desktop ? index : empty),
    () => empty,
  );
  useEffect(() => {
    if (load && desktop && Date.now() - fetchedAt >= 5 * 60_000) void refresh();
  }, [desktop, load]);
  const entries = useMemo(
    () => withCommunity(state.catalog, snapshot.offers),
    [state.catalog, snapshot.offers],
  );
  return { entries, community: desktop ? snapshot : undefined };
}

export function CommunityTools({ snapshot }: { snapshot: CommunitySnapshot }) {
  const { t } = useTranslation("plugins");
  const loading = snapshot.status === "loading";
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t("community.refresh")}
        disabled={loading}
        onClick={refresh}
        className="hidden text-muted-foreground md:inline-flex pointer-coarse:size-11"
      >
        {loading ? (
          <LoaderCircle aria-hidden="true" className="animate-spin" />
        ) : (
          <RefreshCw aria-hidden="true" />
        )}
      </Button>
      <a
        target="_blank"
        rel="noopener noreferrer"
        href="https://github.com/inf-codes/inf/issues/new?template=plugin.yml"
        className={buttonVariants({
          variant: "outline",
          size: "sm",
          className:
            "col-span-2 min-h-11 gap-2 bg-card text-(length:--text-ui) md:min-h-9 pointer-coarse:min-h-11",
        })}
      >
        {t("community.submit")}{" "}
        <ArrowUpRight aria-hidden="true" className="size-3.5" />
      </a>
    </>
  );
}

export function CommunityStatus({ snapshot }: { snapshot: CommunitySnapshot }) {
  const { t } = useTranslation("plugins");
  if (snapshot.status !== "failed") return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-(length:--text-ui) text-muted-foreground">
      <p role="alert">
        {t(snapshot.offers.length ? "community.stale" : "community.failed")}
      </p>
      <Button variant="link" size="sm" onClick={refresh}>
        {t("community.retry")}
      </Button>
    </div>
  );
}
