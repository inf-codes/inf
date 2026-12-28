import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  type NetworkView,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Globe,
  MousePointer2,
  RotateCw,
  Smartphone,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { toast } from "@inf.codes/ui/components/toast";
import { useEffect, useRef, useState } from "react";
import { phoneDisplay } from "../devices/display";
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
      !url.pathname.startsWith("//") &&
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
  devices,
  profiles,
  share,
}: {
  dispatch: Dispatch;
  node: string;
  devices: NetworkView["devices"];
  profiles: Json | undefined;
  share?: { id: string; url: string; phone: string };
}) {
  const { t } = useTranslation("browser");
  const [src, open] = useState("");
  const [draft, edit] = useState<string>();
  const [url, setUrl] = useState("");
  const [revision, reload] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{
    url: string;
    phone: string;
    replace: string | null;
  }>();
  const phones = Object.entries(devices ?? {})
    .filter(
      ([, device]) => device.kind === "phone" && device.connectedAt != null,
    )
    .map(([id]) => phoneDisplay(id, profiles));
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
    setReview(undefined);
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
        if (data.error) setError(t("grabFailed"));
      }
    };
    // Only the child gets this port. Its responses are untrusted display text.
    frame.contentWindow?.postMessage("inf-browser", "*", [port2]);
  }
  function reviewAccess() {
    const target = local(address(value));
    if (!target) return setError(t("invalidLocal"));
    setError("");
    setReview({
      url: target,
      phone: phones[0]?.id ?? "",
      replace: share?.id ?? null,
    });
  }
  async function changeAccess(action: "share" | "revoke") {
    const payload = action === "share" ? review : share?.id;
    if (!payload || busy) return;
    setBusy(true);
    setError("");
    try {
      await dispatch(node, { plugin: "browser", action, payload });
      setReview(undefined);
    } catch (reason) {
      setError(t(reason === "outcome_unknown" ? "uncertain" : "failed"));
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
          onChange={(e) => {
            setReview(undefined);
            edit(e.target.value);
          }}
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
          disabled={busy || !value.trim()}
          onClick={reviewAccess}
        >
          <Smartphone />
          {t("share")}
        </Button>
        <ActivityButton
          compact
          icon={X}
          disabled={!src}
          label={t("closeLocal")}
          onClick={() => navigate("")}
        />
      </div>
      {share && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-2 py-1 text-xs">
          <Smartphone className="size-4 shrink-0" aria-hidden="true" />
          <div role="status" className="min-w-0 flex-1">
            <p className="truncate font-medium">
              {phoneDisplay(share.phone, profiles).fullName}
            </p>
            <p className="truncate text-muted-foreground">
              {new URL(share.url).origin}
            </p>
            <p className="text-muted-foreground">{t("updatePhone")}</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => changeAccess("revoke")}
          >
            {t("revoke")}
          </Button>
        </div>
      )}
      {review && (
        <section
          aria-label={t("access")}
          className="shrink-0 space-y-3 border-b p-3 text-sm"
        >
          <div className="space-y-1">
            <p className="font-medium">{t("access")}</p>
            <p className="break-all font-mono text-xs">
              {new URL(review.url).origin}
            </p>
            <p className="text-xs text-muted-foreground">{t("scope")}</p>
            {review.replace && <p className="text-xs">{t("replace")}</p>}
          </div>
          {phones.length ? (
            <NativeSelect
              aria-label={t("phone")}
              value={review.phone}
              onChange={(e) => setReview({ ...review, phone: e.target.value })}
              className="w-full [&_select]:h-9 [&_select]:truncate"
            >
              {!phones.some((p) => p.id === review.phone) && (
                <option disabled value={review.phone}>
                  {t("phone")}
                </option>
              )}
              {phones.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName}
                </option>
              ))}
            </NativeSelect>
          ) : (
            <p className="text-muted-foreground">{t("connectPhone")}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setReview(undefined)}
            >
              {t("cancel")}
            </Button>
            <Button
              size="sm"
              disabled={
                busy ||
                local(address(value)) !== review.url ||
                !phones.some((p) => p.id === review.phone) ||
                review.replace !== (share?.id ?? null)
              }
              onClick={() => changeAccess("share")}
            >
              {t("allow")}
            </Button>
          </div>
        </section>
      )}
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
          <Globe className="mx-auto size-8 text-muted-foreground" />
          <p className="font-medium">{t("empty")}</p>
          <p className="text-sm text-muted-foreground">{t("localHint")}</p>
        </div>
      )}
    </>
  );
}
