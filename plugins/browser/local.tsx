import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, isObject } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { toast } from "@inf.codes/ui/components/toast";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Globe,
  MousePointer2,
  RotateCw,
  Smartphone,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ActivityButton } from "../workbench/activity";

export function address(value: string) {
  const raw = value.trim();
  return /^\d+$/.test(raw)
    ? `http://localhost:${raw}`
    : raw.includes("://")
      ? raw
      : `http://${raw}`;
}

function local(raw: string) {
  try {
    const url = new URL(raw);
    if (
      raw.length <= 4096 &&
      !raw.includes("\\") &&
      ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      url.port !== "0" &&
      url.origin !== window.location.origin
    )
      return url.href;
  } catch {}
}

export function LocalPage({
  dispatch,
  node,
  id,
  showShared,
}: {
  dispatch: Dispatch;
  node: string;
  id: string | null;
  showShared: () => void;
}) {
  const { t } = useTranslation("browser");
  const [src, open] = useState("");
  const [draft, edit] = useState<string>();
  const [url, setUrl] = useState("");
  const [revision, reload] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, connect] = useState(false);
  const [picking, pick] = useState(false);
  const [snippet, preview] = useState("");
  const port = useRef<MessagePort | null>(null);
  const value = draft ?? url;

  useEffect(() => () => port.current?.close(), []);
  function reset() {
    port.current?.close();
    port.current = null;
    connect(false);
    pick(false);
    preview("");
    setError("");
  }
  function navigate(target: string) {
    reset();
    open(target);
    setUrl(target);
    edit(undefined);
    reload((n) => n + 1);
  }
  function attach(frame: HTMLIFrameElement) {
    reset();
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    port1.onmessage = ({ data }) => {
      if (port.current !== port1 || !isObject(data)) return;
      if (data.picking === true) {
        pick(true);
        return;
      }
      if (typeof data.url === "string") {
        const current = local(data.url);
        if (!current) return;
        connect(true);
        setUrl(current);
        preview("");
      } else {
        pick(false);
        if (typeof data.snippet === "string")
          preview(data.snippet.slice(0, 8192));
        if (data.error) setError(t("failed"));
      }
    };
    // Only the child gets this port. Its responses are untrusted display text.
    frame.contentWindow?.postMessage("inf-browser", "*", [port2]);
  }
  async function share() {
    if (id) return showShared();
    const target = local(address(value));
    if (!target) return setError(t("invalidLocal"));
    setBusy(true);
    setError("");
    try {
      await dispatch(node, {
        plugin: "browser",
        action: "open",
        payload: { url: target, narrow: true },
      });
      toast.add({ type: "success", title: t("sent") });
    } catch (reason) {
      setError(t(reason === "outcome_unknown" ? "uncertain" : "launch"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="flex shrink-0 items-center gap-1 border-b p-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const target = local(address(value));
          if (!target) return setError(t("invalidLocal"));
          navigate(target);
        }}
      >
        <Input
          value={value}
          onChange={(e) => edit(e.target.value)}
          aria-label={t("address")}
          placeholder="localhost:3000"
          onFocus={(e) => e.target.select()}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          onKeyDown={(e) => {
            if (e.key === "Escape") edit(undefined);
          }}
        />
        <Button
          type="submit"
          variant={src ? "ghost" : "default"}
          size={src ? "icon" : "sm"}
          disabled={!value.trim()}
          aria-label={t("go")}
        >
          {src ? <ArrowRight /> : t("go")}
        </Button>
      </form>
      <div className="flex shrink-0 items-center gap-0.5 border-b px-1 py-1">
        <ActivityButton
          compact
          icon={ArrowLeft}
          disabled={!connected}
          label={t("back")}
          onClick={() => port.current?.postMessage("back")}
        />
        <ActivityButton
          compact
          icon={ArrowRight}
          disabled={!connected}
          label={t("forward")}
          onClick={() => port.current?.postMessage("forward")}
        />
        <ActivityButton
          compact
          icon={RotateCw}
          disabled={!src}
          label={t("reload")}
          onClick={() =>
            connected ? port.current?.postMessage("reload") : navigate(url)
          }
        />
        <span className="flex-1" />
        <ActivityButton
          compact
          icon={MousePointer2}
          active={picking}
          disabled={!connected}
          label={t("grab")}
          onClick={() => {
            preview("");
            setError("");
            port.current?.postMessage(picking ? "cancel" : "pick");
            if (picking) pick(false);
          }}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || (!id && !value.trim())}
          onClick={share}
        >
          <Smartphone />
          {t(id ? "shared" : "share")}
        </Button>
        <ActivityButton
          compact
          icon={X}
          disabled={!src}
          label={t("closeLocal")}
          onClick={() => navigate("")}
        />
      </div>
      {error && (
        <p role="alert" className="p-2 text-center text-xs text-destructive">
          {error}
        </p>
      )}
      {picking && <p className="p-2 text-center text-xs">{t("pick")}</p>}
      {snippet && (
        <div className="flex min-h-0 items-start gap-1 border-b p-2">
          <pre className="max-h-28 min-w-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-all text-xs">
            {snippet}
          </pre>
          <ActivityButton
            compact
            icon={Copy}
            label={t("copy")}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(snippet);
                toast.add({ type: "success", title: t("copied") });
              } catch {
                setError(t("copyFailed"));
              }
            }}
          />
          <ActivityButton
            compact
            icon={X}
            label={t("dismiss")}
            onClick={() => preview("")}
          />
        </div>
      )}
      {src ? (
        <iframe
          key={revision}
          title={t("local")}
          className="min-h-0 w-full flex-1 border-0 bg-white"
          src={src}
          referrerPolicy="no-referrer"
          sandbox="allow-forms allow-scripts allow-same-origin"
          onLoad={(e) => attach(e.currentTarget)}
        />
      ) : (
        <div className="m-auto max-w-80 space-y-3 px-5 text-center">
          <Globe
            className="mx-auto size-8 text-muted-foreground"
            strokeWidth={1.4}
          />
          <p className="font-medium">{t("empty")}</p>
          <p className="text-sm text-muted-foreground">{t("localHint")}</p>
        </div>
      )}
    </>
  );
}
