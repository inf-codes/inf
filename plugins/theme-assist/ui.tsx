import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  ChevronRight,
  Download,
  X,
} from "@inf.codes/ui/components/icons";
import { type Chat, defineView, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useState } from "react";
import { palette, type ThemeProposal, validTheme } from "./palette";
import { installedTheme, useThemes } from "./themes";

const backend = "inf.theme-assist";

function dismissed(key: string): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(ids)) return ids.filter((id) => typeof id === "string");
  } catch {}
  return [];
}

function ThemeCard({
  proposals,
  close,
}: {
  proposals: Pick<ThemeProposal, "theme">[];
  close?: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const { themes, selected, install, select } = useThemes();
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const position = index % proposals.length;
  const { theme } = proposals[position];
  const preview = useMemo(() => palette(theme.colors), [theme]);
  const saved = installedTheme(themes, theme);
  const applied = saved?.id === selected;
  function move(delta: number) {
    setIndex((position + delta + proposals.length) % proposals.length);
    setError("");
  }
  function change() {
    setError("");
    try {
      if (saved) select(saved.id);
      else install(theme);
    } catch {
      setError(
        saved
          ? "Could not apply this theme on this device."
          : "Could not save this theme. Check storage on this device.",
      );
    }
  }
  return (
    <article
      aria-label={tr("Theme proposal")}
      className="@container/theme min-w-0 rounded-2xl border border-border bg-background p-2.5"
    >
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 @min-[30rem]/theme:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="w-19 shrink-0 overflow-hidden rounded-lg border border-border @min-[30rem]/theme:w-22">
            <svg
              data-theme-preview={preview.mode}
              viewBox="0 0 92 50"
              aria-hidden="true"
              className="block w-full"
            >
              <rect
                width="92"
                height="50"
                fill={preview.effective.background}
              />
              <path d="M0 0H26V50H0Z" fill={preview.effective.sidebar} />
              <path d="M26 0V50" stroke={preview.effective.border} />
              <rect
                x="4"
                y="7"
                width="16"
                height="3"
                rx="1.5"
                fill={preview.effective.foreground}
              />
              <path
                d="M4 16h13M4 22h9"
                stroke={preview.effective.secondary}
                strokeWidth="2"
                strokeLinecap="round"
              />
              <rect
                x="59"
                y="6"
                width="27"
                height="7"
                rx="3.5"
                fill={preview.effective.selection}
              />
              <path
                d="M33 18h38M33 23h26"
                stroke={preview.effective.foreground}
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <rect
                x="32"
                y="32"
                width="54"
                height="12"
                rx="4"
                fill={preview.effective.card}
                stroke={preview.effective.control}
              />
              <circle cx="80" cy="38" r="3" fill={preview.effective.primary} />
            </svg>
          </div>
          <div className="min-w-0" aria-live="polite">
            <div
              className="truncate text-sm font-medium"
              title={saved?.name ?? theme.name}
              dir="auto"
            >
              {saved?.name ?? theme.name}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
              <span>
                {preview.mode === "dark" ? tr("Dark theme") : tr("Light theme")}
              </span>
              <span className="flex shrink-0 -space-x-0.5" aria-hidden="true">
                {(["frame", "selection", "primary", "foreground"] as const).map(
                  (role) => (
                    <span
                      key={role}
                      className="size-3 rounded-full ring-1 ring-border"
                      style={{ backgroundColor: preview.effective[role] }}
                    />
                  ),
                )}
              </span>
            </div>
          </div>
        </div>
        <div className="order-last col-span-2 flex min-w-0 flex-wrap items-center justify-between gap-1 @min-[30rem]/theme:order-none @min-[30rem]/theme:col-span-1 @min-[30rem]/theme:gap-3">
          {proposals.length > 1 && (
            <div className="flex items-center text-xs text-muted-foreground tabular-nums">
              <Button
                variant="ghost"
                size="icon-sm"
                className="pointer-coarse:size-10"
                aria-label={tr("Previous theme")}
                onClick={() => move(-1)}
              >
                <ChevronRight className="rotate-180" aria-hidden="true" />
              </Button>
              <span>
                {position + 1} / {proposals.length}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="pointer-coarse:size-10"
                aria-label={tr("Next theme")}
                onClick={() => move(1)}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          )}
          {applied ? (
            <span
              role="status"
              className="ms-auto flex h-8 items-center gap-1.5 px-2 text-sm text-muted-foreground pointer-coarse:h-10"
            >
              <Check aria-hidden="true" className="size-4 text-brand" />{" "}
              {tr("Applied")}
            </span>
          ) : (
            <Button
              className="ms-auto pointer-coarse:h-10"
              variant={saved ? "default" : "secondary"}
              onClick={change}
            >
              {!saved && <Download aria-hidden="true" />}
              {saved ? tr("Apply theme") : tr("Install theme")}
            </Button>
          )}
        </div>
        {close && (
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground pointer-coarse:size-10"
            aria-label={tr("Dismiss theme proposals")}
            title={tr("Dismiss theme proposals on this device")}
            onClick={close}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </article>
  );
}

function Suggestions({
  source,
  last,
  scope,
}: {
  source: string;
  last?: string;
  scope: string;
}) {
  const { query } = useCore();
  const [proposals, setProposals] = useState<ThemeProposal[]>([]);
  const [hidden, hide] = useState(() => dismissed(scope));
  useEffect(() => {
    let live = true;
    query<ThemeProposal[]>("plugin.call", {
      plugin: backend,
      method: "proposals",
      params: { source },
    }).then(
      (rows) => {
        if (!live) return;
        setProposals(
          Array.isArray(rows)
            ? rows.filter(
                (row) =>
                  row?.source === source &&
                  typeof row.id === "string" &&
                  validTheme(row.theme),
              )
            : [],
        );
      },
      () => {
        if (live) setProposals([]);
      },
    );
    return () => {
      live = false;
    };
  }, [query, source, last]);
  const visible = proposals.filter((row) => !hidden.includes(row.id));
  if (!visible.length) return null;
  function close() {
    // Hide the whole stack at once. The server and other devices retain it.
    const ids = proposals.map((row) => row.id);
    hide(ids);
    try {
      localStorage.setItem(scope, JSON.stringify(ids));
    } catch {
      // Storage may be unavailable. Still clear the current composer.
    }
  }
  return <ThemeCard key={visible[0].id} proposals={visible} close={close} />;
}

function ThemeProposals({ chat }: { chat?: Chat }) {
  const { state, error } = useCore();
  if (
    !chat ||
    chat.archived ||
    error ||
    !state?.plugins.some(
      (item) => item.id === backend && item.enabled !== false,
    )
  )
    return null;
  const last = state.turns
    .slice()
    .reverse()
    .find((turn) => turn.chatId === chat.id && turn.status === "completed");
  const scope = `inf.codes.hiddenThemes.${state.identity.nodeId}/${chat.id}`;
  return (
    <Suggestions key={scope} scope={scope} source={chat.id} last={last?.id} />
  );
}

export default defineView((ui) => {
  ui.slots.add<{
    chat?: Chat;
    preview?: { tag: string; data: Record<string, unknown> };
  }>("chat.widgets/v1", ({ chat, preview }) => {
    if (!preview) return <ThemeProposals chat={chat} />;
    if (preview.tag !== "PROPOSE_THEME") return null;
    const { name, ...colors } = preview.data;
    const theme = { name, colors };
    return validTheme(theme) ? <ThemeCard proposals={[{ theme }]} /> : null;
  });
});
