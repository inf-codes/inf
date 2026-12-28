import { useTranslation } from "@inf.codes/i18n";
import { browserOffer } from "@inf.codes/mobile-bridge";
import { openLocalSite } from "@inf.codes/mobile-bridge/page";
import {
  type AppState,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { ArrowRight, Globe } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { toast } from "@inf.codes/ui/components/toast";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ChatView, chatIdentity } from "../chat-renderer/disclosure";
import type { ChatRow } from "../chats/model";
import { useComputers } from "../devices/display";
import { useChatVisible, useWorkbench } from "../workbench/context";
import { bareSites, localAddress } from "./address";

function failure(reason: unknown) {
  switch (reason) {
    case "offline":
      return "offline";
    case "invalid_payload":
      return "invalidLocal";
    case "outcome_unknown":
      return "uncertain";
    case "forbidden":
      return "changed";
    case "busy":
      return "busy";
    default:
      return "launch";
  }
}

// Use the chat's identity even when a different computer is selected in
// Browser. A stale message cannot open the same local ID in a new group.
export function useChatSite(state: AppState, chat?: ChatRow, view?: ChatView) {
  const { t } = useTranslation("browser");
  const source = useNetworkSource();
  const computer = useComputers();
  const visible = useChatVisible();
  const node = chat?.nodeId;
  const id = chat?.item.id;
  const entry = state.catalog.get("browser");
  const enabled =
    !!state.phoneId && entry?.status === "enabled" && !entry.digest;
  const current = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [view, enabled, visible]);

  return useMemo(() => {
    if (!source || !enabled || !node || !id || !view) return null;
    return {
      bareSites,
      computer: t("linkComputer", { computer: computer(node).label }),
      open(event: MouseEvent, href: string) {
        if (!event.isTrusted || !visible || current.current) return;
        const latest = source.getSnapshot();
        if (
          view.key !== chatIdentity(latest, node, id).key ||
          (source.connection && view.connection !== source.connection(node)) ||
          latest.catalog.get("browser")?.status !== "enabled"
        )
          return;
        const url = localAddress(href);
        const offer = browserOffer(latest, node);
        if (!offer || !url) {
          toast.add({
            type: "error",
            title: t(
              !url
                ? "invalidLocal"
                : latest.nodes[node]?.online
                  ? "updateComputer"
                  : "offline",
            ),
          });
          return;
        }
        const request = new AbortController();
        current.current = request;
        void openLocalSite(
          view.dispatch,
          event,
          node,
          { url, offer },
          request.signal,
        )
          .catch((reason) => {
            if (!request.signal.aborted)
              toast.add({ type: "error", title: t(failure(reason)) });
          })
          .finally(() => {
            if (current.current === request) current.current = null;
          });
      },
    };
  }, [node, id, source, enabled, visible, view, t, computer]);
}

type Props = PluginContext & {
  node?: string;
  supported: boolean;
  grant?: { id: string; url: string };
};

export function Phone({ state, dispatch, node, supported, grant }: Props) {
  const { t } = useTranslation("browser");
  const { rightPanel } = useWorkbench();
  const source = useNetworkSource();
  const connection = node && source?.connection?.(node);
  const online = !!node && state.nodes[node]?.online;
  const offer = node && browserOffer(state, node);
  const [value, edit] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [error, fail] = useState<ReturnType<typeof failure>>();
  const [pending, setPending] = useState(false);
  const current = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    fail(undefined);
    setPending(false);
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [node, rightPanel, online, connection]);

  async function open(event: Event, shared = false) {
    if (
      !node ||
      !online ||
      !event.isTrusted ||
      current.current ||
      connection !== source?.connection?.(node) ||
      rightPanel !== "browser"
    )
      return;
    const url = localAddress(value);
    if (!shared && !url) {
      fail("invalidLocal");
      input.current?.focus();
      return;
    }
    const request = new AbortController();
    current.current = request;
    fail(undefined);
    setPending(true);
    input.current?.blur();
    try {
      if (shared && grant) {
        await openLocalSite(
          dispatch,
          event,
          node,
          { grant: grant.id },
          request.signal,
        );
      } else if (!shared && offer && url) {
        await openLocalSite(
          dispatch,
          event,
          node,
          { url, offer },
          request.signal,
        );
      }
    } catch (reason) {
      if (!request.signal.aborted) fail(failure(reason));
    } finally {
      if (current.current === request) {
        current.current = null;
        setPending(false);
      }
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [container:phone-browser/size]">
      <form
        className="sticky top-0 z-10 flex shrink-0 items-center gap-2 border-b bg-background p-2"
        onSubmit={(event) => event.preventDefault()}
      >
        <Input
          ref={input}
          name="address"
          className="h-11 flex-1 text-[16px] md:text-[16px]"
          value={value}
          onChange={(event) => {
            edit(event.target.value);
            fail(undefined);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              offer
            ) {
              event.preventDefault();
              if (!event.repeat) void open(event.nativeEvent);
            }
          }}
          aria-label={t("address")}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error === "invalidLocal"}
          placeholder="localhost:3000"
          inputMode="url"
          enterKeyHint="go"
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          readOnly={pending}
        />
        <Button
          type="submit"
          className="h-11 px-4"
          disabled={pending || !offer}
          onClick={(event) => {
            event.preventDefault();
            void open(event.nativeEvent);
          }}
        >
          {t("go")}
        </Button>
      </form>
      {error && (
        <p
          id={errorId}
          role="alert"
          className="px-3 pt-3 text-center text-sm text-destructive"
        >
          {t(error)}
        </p>
      )}
      <div
        data-browser-help=""
        className="m-auto flex w-full max-w-sm shrink-0 flex-col items-center gap-3 px-5 py-5 text-center"
      >
        <Globe aria-hidden="true" className="size-8 text-muted-foreground" />
        {!online ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t(node ? "offline" : "unavailable")}
          </p>
        ) : (
          <>
            {!offer && (
              <>
                <p className="font-medium">{t("updateComputer")}</p>
                <p className="text-sm text-muted-foreground">
                  {t(supported ? "versionPhone" : "versionHint")}
                </p>
              </>
            )}
            {grant ? (
              <>
                <p className="max-w-full select-text break-all font-medium">
                  {grant.url}
                </p>
                <p
                  data-browser-note=""
                  className="text-sm text-muted-foreground"
                >
                  {t("separate")}
                </p>
                <Button
                  className="min-h-11"
                  variant="outline"
                  disabled={pending}
                  onClick={(event) => void open(event.nativeEvent, true)}
                >
                  {t("preview")} <ArrowRight />
                </Button>
              </>
            ) : (
              offer && (
                <>
                  {!error && <p className="font-medium">{t("phoneHint")}</p>}
                  <p
                    data-browser-note=""
                    className="text-sm text-muted-foreground"
                  >
                    {t("separate")}
                  </p>
                </>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}
