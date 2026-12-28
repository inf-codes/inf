import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, isObject } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { ChevronRight, History, Trash2 } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import {
  isMemory,
  kinds,
  type Memory,
  readHistory,
  type Summary,
  target,
} from "./model";

interface Props {
  item?: Summary;
  trigger: HTMLButtonElement;
  fallback: RefObject<HTMLButtonElement | null>;
  node: string;
  scopes: { value: string; label: string }[];
  defaultScope: string;
  online: boolean;
  dispatch: Dispatch;
  close: () => void;
  refresh: () => void;
}

function Versions({
  node,
  item,
  dispatch,
}: Pick<Props, "node" | "dispatch"> & { item: Summary }) {
  const { t, i18n } = useTranslation("memory");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<ReturnType<typeof readHistory>>();
  useEffect(() => {
    let live = true;
    void dispatch(node, {
      plugin: "memory",
      action: "history",
      payload: { ...target(item), limit: 5, offset },
    }).then(
      (reply) => {
        if (live) setData(readHistory(reply, item));
      },
      () => {
        if (live) setData(null);
      },
    );
    return () => {
      live = false;
    };
  }, [node, dispatch, item, offset]);
  if (!data)
    return <p role="status">{t(data === null ? "failed" : "loading")}</p>;
  return (
    <div className="grid gap-2 text-sm">
      {data.entries.map((entry) => (
        <details key={entry.version} className="group/version border-b pb-2">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 group-open/version:rotate-90 motion-safe:transition-transform"
            />
            {t("version", { version: entry.version })} ·{" "}
            {new Date(entry.updatedAt).toLocaleString(i18n.language)}
          </summary>
          <div className="mt-2 grid gap-2 select-text">
            <p className="font-medium">{entry.summary}</p>
            <p className="whitespace-pre-wrap">{entry.details}</p>
            <p className="text-xs text-muted-foreground">
              {[
                t(`kinds.${entry.kind}`),
                t("weight", { value: entry.importance }),
                entry.pinned && t("pinned"),
                ...entry.tags.map((tag) => `#${tag}`),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p>{entry.writeReason}</p>
            {entry.sourceChatId && (
              <p className="text-xs text-muted-foreground">
                {t("source", { id: entry.sourceChatId })}
              </p>
            )}
          </div>
        </details>
      ))}
      {data.total > 5 && (
        <div className="flex flex-wrap justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={offset === 0}
            onClick={() => setOffset(offset - 5)}
          >
            {t("previous")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={offset + data.entries.length >= data.total}
            onClick={() => setOffset(offset + 5)}
          >
            {t("next")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function Editor({
  item,
  trigger,
  fallback,
  node,
  scopes,
  defaultScope,
  online,
  dispatch,
  close,
  refresh,
}: Props) {
  const { t } = useTranslation("memory");
  const computer = useComputers();
  const uid = useId();
  const [scope, setScope] = useState(item?.projectId ?? defaultScope);
  const [record, setRecord] = useState<Memory>();
  const [kind, setKind] = useState<Summary["kind"]>(item?.kind ?? "fact");
  const [pinned, setPinned] = useState(item?.pinned ?? false);
  const [history, setHistory] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!item) return;
    let live = true;
    void dispatch(node, {
      plugin: "memory",
      action: "get",
      payload: target(item),
    }).then(
      (value) => {
        if (!live) return;
        if (
          !isMemory(value) ||
          value.id !== item.id ||
          value.projectId !== item.projectId ||
          value.version !== item.version
        )
          setError("conflict");
        else setRecord(value);
      },
      () => {
        if (live) setError("unavailable");
      },
    );
    return () => {
      live = false;
    };
  }, [dispatch, node, item]);

  useEffect(() => {
    if (confirm) cancel.current?.focus();
  }, [confirm]);

  const review =
    error === "unknown" || error === "conflict" || error === "unavailable";
  const ready = !item || !!record;
  const scopeName = scopes.find(({ value }) => value === scope)?.label;
  const missing = !item && !scopeName;

  async function submit(form: HTMLFormElement) {
    if (!online || !ready || review || running.current || missing) return;
    const data = new FormData(form);
    const get = (name: string) => String(data.get(name) ?? "").trim();
    const changes = {
      summary: get("summary"),
      details: get("details"),
      kind,
      pinned,
      tags: get("tags")
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      importance: Number(get("importance")),
    };
    const action = confirm ? "forget" : item ? "update" : "add";
    const payload = item
      ? {
          ...target(item),
          expectedVersion: item.version,
          reason: t(confirm ? "deletedReason" : "editedReason"),
          ...(!confirm && changes),
        }
      : {
          name: get("name"),
          scope: scope === "global" ? "global" : "project",
          ...(scope !== "global" && { projectId: scope }),
          ...changes,
          reason: t("createdReason"),
        };
    running.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const result = await dispatch(node, {
        plugin: "memory",
        action,
        payload,
      });
      if (
        !isObject(result) ||
        typeof result.id !== "string" ||
        (item &&
          (result.id !== item.id || result.version !== item.version + 1)) ||
        (!confirm && !isMemory(result))
      ) {
        setError("unknown");
        return;
      }
      refresh();
    } catch (reason) {
      switch (reason) {
        case "busy":
          setError(item ? "conflict" : "duplicate");
          break;
        case "invalid_payload":
          setError("invalid");
          break;
        case "outcome_unknown":
          setError("unknown");
          break;
        case "unavailable":
          setError("unavailable");
          break;
        default:
          setError("failed");
      }
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running.current) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={() => (trigger.isConnected ? trigger : fallback.current)}
        className="max-h-[calc(100dvh-2rem)] scroll-pb-20 grid-cols-1 overflow-y-auto overscroll-contain [overflow-wrap:anywhere] motion-reduce:animate-none"
      >
        <DialogHeader>
          <DialogTitle className="leading-snug">
            {confirm
              ? t("confirm", { name: item?.name })
              : (item?.name ?? t("add"))}
          </DialogTitle>
          <DialogDescription>
            {confirm
              ? t("consequence")
              : item
                ? node +
                  " · " +
                  (scopeName ?? t("removed")) +
                  " · " +
                  t("version", { version: item.version })
                : t("description", { node: computer(node).label })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 grid-cols-1 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(event.currentTarget);
          }}
        >
          {!ready && !error && <p role="status">{t("loading")}</p>}
          {ready && (
            <fieldset
              disabled={saving || confirm || review}
              hidden={confirm}
              className={
                confirm
                  ? "hidden"
                  : "grid min-w-0 grid-cols-1 gap-3 disabled:opacity-70"
              }
            >
              {!item && (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${uid}-name`}>{t("name")}</Label>
                    <Input
                      id={`${uid}-name`}
                      required
                      autoComplete="off"
                      name="name"
                      maxLength={80}
                      placeholder="project-checks"
                      pattern={"[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,79}"}
                      title={t("slug")}
                    />
                  </div>
                  <SelectField
                    virtualized
                    aria-label={t("scope")}
                    className="w-full"
                    items={scopes}
                    value={scope}
                    onValueChange={setScope}
                  />
                </>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor={`${uid}-summary`}>{t("summary")}</Label>
                <Textarea
                  id={`${uid}-summary`}
                  name="summary"
                  defaultValue={record?.summary}
                  rows={2}
                  maxLength={400}
                  required
                  dir="auto"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${uid}-details`}>{t("details")}</Label>
                <Textarea
                  id={`${uid}-details`}
                  name="details"
                  defaultValue={record?.details}
                  rows={4}
                  maxLength={16000}
                  className="max-h-60 min-h-24"
                  required
                  dir="auto"
                />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-3">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={`${uid}-kind`}>{t("kind")}</Label>
                  <SelectField
                    className="w-full"
                    id={`${uid}-kind`}
                    aria-label={t("kind")}
                    items={kinds.map((value) => ({
                      value,
                      label: t(`kinds.${value}`),
                    }))}
                    value={kind}
                    onValueChange={setKind}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${uid}-importance`}>{t("importance")}</Label>
                  <Input
                    id={`${uid}-importance`}
                    name="importance"
                    type="number"
                    min={0}
                    max={100}
                    defaultValue={record?.importance ?? 50}
                    required
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${uid}-tags`}>{t("tags")}</Label>
                <Input
                  id={`${uid}-tags`}
                  name="tags"
                  defaultValue={record?.tags.join(", ")}
                  maxLength={840}
                  placeholder="build, tests"
                />
              </div>
              <div className="flex items-center justify-between gap-2 py-1">
                <Label htmlFor={`${uid}-pin`}>{t("pin")}</Label>
                <Switch
                  id={`${uid}-pin`}
                  checked={pinned}
                  onCheckedChange={setPinned}
                />
              </div>
            </fieldset>
          )}
          {record && !confirm && (
            <div className="grid gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="justify-self-start"
                aria-expanded={history}
                onClick={() => setHistory(!history)}
              >
                <History aria-hidden="true" />
                {t("history")}
              </Button>
              {history && online && (
                <Versions item={record} node={node} dispatch={dispatch} />
              )}
            </div>
          )}
          {(!online || error || missing) && (
            <p role="alert" className="text-sm text-destructive">
              {!online
                ? t("offline", { node: computer(node).label })
                : t(missing ? "missing" : (error ?? "failed"))}
            </p>
          )}
          <DialogFooter className="sticky -bottom-5 z-10 flex-row flex-wrap justify-end gap-2 bg-popover py-3 [&_button]:h-10 sm:[&_button]:h-8">
            {record && !confirm && !review && (
              <Button
                type="button"
                variant="ghost"
                disabled={saving || !online}
                className="mr-auto text-destructive max-sm:w-10"
                onClick={() => {
                  setError(undefined);
                  setConfirm(true);
                }}
              >
                <Trash2 aria-hidden="true" />
                <span className="max-sm:sr-only">{t("delete")}</span>
              </Button>
            )}
            <Button
              ref={cancel}
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => {
                if (confirm && !review) {
                  setError(undefined);
                  setConfirm(false);
                } else close();
              }}
            >
              {t("cancel")}
            </Button>
            {review ? (
              <Button type="button" onClick={refresh}>
                {t("check")}
              </Button>
            ) : (
              <Button
                type="submit"
                variant={confirm ? "destructive" : "default"}
                disabled={!online || !ready || saving || missing}
              >
                {t(saving ? "saving" : confirm ? "delete" : "save")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
