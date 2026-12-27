import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, NetworkView } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { QrCode, Smartphone } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { qrMatrix, qrPath } from "./qr";

function PairCode({
  local,
  phone,
  dispatch,
  close,
}: {
  local: string;
  phone: string;
  dispatch: Dispatch;
  close(): void;
}) {
  const { t } = useTranslation("devices");
  const [code, setCode] = useState<
    { size: number; path: string } | "missing" | "large"
  >();
  useEffect(() => {
    let active = true;
    void dispatch(local, { plugin: "devices", action: "qr", payload: phone })
      .then((response) => {
        if (!active) return;
        const rows = qrMatrix(response);
        setCode({ size: rows.length + 8, path: qrPath(rows) });
      })
      .catch((reason) => {
        if (active) setCode(reason === "invalid_payload" ? "large" : "missing");
      });
    const timer = setTimeout(close, 60000);
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    function onVisibility() {
      if (document.hidden) close();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [local, phone, dispatch, close]);

  if (!code || typeof code === "string")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t(code ?? "waiting", { phone })}
      </p>
    );

  return (
    <div className="flex flex-col items-center gap-3">
      <svg
        role="img"
        aria-label={t("codeFor", { phone })}
        viewBox={`-4 -4 ${code.size} ${code.size}`}
        className="aspect-square w-full max-w-[340px] rounded-md bg-white"
        shapeRendering="crispEdges"
      >
        <title>{t("codeFor", { phone })}</title>
        <path d={code.path} fill="black" />
      </svg>
      <p className="max-w-sm text-center text-sm">{t("scan")}</p>
      <p className="max-w-sm text-center text-xs text-muted-foreground">
        {t("private")}
      </p>
    </div>
  );
}

export function Phones({
  local,
  devices,
  dispatch,
}: Pick<NetworkView, "devices"> & { local: string; dispatch: Dispatch }) {
  const { t, i18n } = useTranslation("devices");
  const [selected, select] = useState<string>();
  const close = useCallback(() => select(undefined), []);
  const entries = Object.entries(devices ?? {}).filter(
    ([, d]) => d.kind === "phone",
  );
  const visible =
    selected && devices?.[selected]?.connectedAt === null
      ? selected
      : undefined;
  useEffect(() => {
    if (!visible) select(undefined);
  }, [visible]);

  return (
    <section className="mt-7 space-y-2">
      <h3 className="text-base font-medium">{t("phones")}</h3>
      {entries.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("setup")}</p>
      )}
      <ul className="divide-y">
        {entries.map(([id, { connectedAt }]) => (
          <li key={id} className="space-y-3 py-3">
            <div className="flex items-center gap-3">
              <Smartphone
                className="size-[18px] shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="font-medium [overflow-wrap:anywhere]">{id}</p>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {connectedAt !== null && (
                    <span className="size-1.5 shrink-0 rounded-full bg-[var(--online)]" />
                  )}
                  {connectedAt === null
                    ? t("offline")
                    : t("since", {
                        time: new Date(connectedAt).toLocaleString(
                          i18n.language,
                          { dateStyle: "short", timeStyle: "short" },
                        ),
                      })}
                </p>
              </div>
              {connectedAt === null && (
                <Button
                  variant="outline"
                  aria-expanded={visible === id}
                  onClick={() => select(visible === id ? undefined : id)}
                >
                  <QrCode aria-hidden="true" />
                  {t(visible === id ? "hideQr" : "showQr")}
                </Button>
              )}
            </div>
            {visible === id && (
              <PairCode
                local={local}
                phone={id}
                dispatch={dispatch}
                close={close}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
