import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  useNetworkView,
} from "@inf.codes/plugin-sdk";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@inf.codes/ui/components/alert-dialog";
import { Button } from "@inf.codes/ui/components/button";
import { useEffect, useState } from "react";
import { deviceSnapshot } from "../binding";
import { phoneDisplay } from "../devices/display";
import { messageError, pluginId } from "./model";

function subscriptions(value: Json) {
  if (!Array.isArray(value)) throw Error("unavailable");
  return value.flatMap((entry) => {
    if (!isObject(entry)) return [];
    const { id, phone, label, platform, tokenSuffix } = entry;
    if (
      typeof id !== "string" ||
      typeof label !== "string" ||
      typeof tokenSuffix !== "string" ||
      !(phone === null || typeof phone === "string")
    )
      return [];
    return [
      {
        id,
        phone,
        label,
        platform: platform === "ios" ? "iOS" : "Android",
        tokenSuffix,
      },
    ];
  });
}

export function Phones({
  nodeId,
  dispatch,
}: {
  nodeId: string;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation(pluginId);
  const devices =
    useNetworkView(deviceSnapshot)?.nodes[nodeId]?.snapshot?.plugins.devices;
  const [rows, setRows] = useState<ReturnType<typeof subscriptions>>([]);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState<string>();
  useEffect(() => {
    if (busy) return;
    let live = true;
    const refresh = () => {
      void dispatch(nodeId, { plugin: pluginId, action: "list" })
        .then(subscriptions)
        .then((list) => {
          if (live) setRows(list);
        })
        .catch(() => {
          if (live) fail("failed");
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [nodeId, dispatch, busy]);

  async function remove(id: string) {
    if (busy) return;
    setBusy(true);
    fail(undefined);
    try {
      await dispatch(nodeId, {
        plugin: pluginId,
        action: "remove",
        payload: { id },
      });
      setRows((current) => current.filter((row) => row.id !== id));
    } catch (reason) {
      fail(messageError(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!rows.length && !error) return null;
  return (
    <section>
      <h3 className="ui-heading mb-2">{t("phones")}</h3>
      <div className="ui-group">
        {rows.map((entry) => {
          const name = entry.phone
            ? phoneDisplay(entry.phone, devices).label
            : entry.label;
          return (
            <div className="ui-row" key={entry.id}>
              <div className="min-w-0 flex-1 text-(length:--text-ui) [overflow-wrap:anywhere]">
                <bdi>{name}</bdi>
                <p className="text-xs text-muted-foreground">
                  {entry.platform} · …{entry.tokenSuffix}
                </p>
              </div>
              <AlertDialog>
                <AlertDialogTrigger
                  render={
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      aria-label={t("removeLabel", { name })}
                    >
                      {t("remove")}
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("removeTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("removeHint", { name })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy}
                      onClick={() => void remove(entry.id)}
                    >
                      {t("remove")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t(error)}
        </p>
      )}
    </section>
  );
}
