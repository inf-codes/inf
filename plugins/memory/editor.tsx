import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { History } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { errorMessage, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useId, useRef, useState } from "react";
import {
  type Kind,
  kinds,
  limits,
  type Memory,
  pageSize,
  pluginId,
} from "./contract";
import { type Choice, globalChoice, scopeLabel, useRead } from "./session";

const kindItems = kinds.map((value) => ({
  value,
  label: value[0].toUpperCase() + value.slice(1),
}));

function Provenance({ item }: { item: Memory }) {
  const { t: tr, locale } = useI18n("ui");
  return (
    <div className="grid min-w-0 gap-1 text-xs leading-5 text-muted-foreground wrap-anywhere">
      <span>
        v{item.version} · {new Date(item.updatedAt).toLocaleString(locale)} ·{" "}
        {item.sourceChatId
          ? `Chat ${item.sourceChatId}`
          : tr("Memory settings")}
      </span>
      <span>{item.reason}</span>
    </div>
  );
}

function Versions({ id }: { id: string }) {
  const { t: tr, locale } = useI18n("ui");
  const [offset, setOffset] = useState(0);
  const [version, select] = useState<number>();
  const history = useRead("history", { id, offset });
  const record = useRead("get", { id, version }, version !== undefined);
  if (version !== undefined) {
    const { data: item, error } = record;
    return (
      <div className="grid min-w-0 gap-3 wrap-anywhere">
        <Button
          className="min-h-10 justify-self-start"
          variant="outline"
          onClick={() => select(undefined)}
        >
          {tr("All versions")}
        </Button>
        {error ? (
          <p role="alert">{error}</p>
        ) : item ? (
          <>
            <Provenance item={item} />
            <p className="select-text font-medium">{item.summary}</p>
            <p className="select-text whitespace-pre-wrap">{item.details}</p>
            <p className="ui-hint">
              {item.kind} {tr("· Importance")} {item.importance}
              {item.pinned && " " + tr("· Pinned")}
            </p>
            {!!item.tags.length && (
              <p className="ui-hint">{item.tags.join(", ")}</p>
            )}
          </>
        ) : (
          <p role="status">{tr("Loading version…")}</p>
        )}
      </div>
    );
  }
  if (history.error) return <p role="alert">{history.error}</p>;
  if (!history.data) return <p role="status">{tr("Loading history…")}</p>;
  return (
    <div className="grid min-w-0 gap-2">
      <ul className="ui-group">
        {history.data.memories.map((item) => (
          <li key={item.version}>
            <button
              type="button"
              className="grid w-full min-w-0 gap-1 rounded-lg py-3 text-left wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => select(item.version)}
            >
              <span className="text-xs text-muted-foreground">
                v{item.version} ·{" "}
                {new Date(item.updatedAt).toLocaleString(locale)}
              </span>
              <span>{item.summary}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {offset > 0 && (
          <Button
            variant="outline"
            className="min-h-10"
            onClick={() => setOffset(offset - pageSize)}
          >
            {tr("Newer")}
          </Button>
        )}
        {history.data.nextOffset !== undefined && (
          <Button
            variant="outline"
            className="min-h-10"
            onClick={() => setOffset(offset + pageSize)}
          >
            {tr("Older")}
          </Button>
        )}
      </div>
    </div>
  );
}

type Mode = "edit" | "history" | "forget";
type EditorProps = {
  id?: string;
  choices: Choice[];
  initialScope: string | null;
  close: (message?: string) => void;
};

export function MemoryDialog({
  id,
  choices,
  initialScope,
  close,
}: EditorProps) {
  const { t: tr } = useI18n("ui");
  const { plugin } = useCore();
  const { data: current, error, refresh } = useRead("get", { id }, !!id);
  const writing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [reload, setReload] = useState(0);
  const [mode, show] = useState<Mode>("edit");
  async function submit(
    method: "save" | "forget",
    params: Record<string, unknown>,
  ) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setFailure("");
    try {
      const result = await plugin<{ name: string }>(pluginId, method, params);
      close(
        method === "save"
          ? `Saved “${result.name}”.`
          : `Removed “${result.name}” from memory.`,
      );
    } catch (reason) {
      setFailure(errorMessage(reason));
      refresh();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !writing.current) close();
      }}
    >
      <DialogContent className="sm:max-w-xl" showCloseButton={!busy}>
        <DialogHeader className="min-w-0 pr-6">
          <DialogTitle className="wrap-anywhere">
            {!id
              ? tr("Add memory")
              : mode === "history"
                ? tr("Version history")
                : mode === "forget"
                  ? tr("Forget this memory?")
                  : tr("Edit memory")}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {current
              ? `${current.name} · ${scopeLabel(current.projectId, choices)}`
              : tr("Keep sensitive information and credentials out of memory.")}
          </DialogDescription>
          {error && current && (
            <div className="grid gap-2">
              <p role="alert" className="text-destructive wrap-anywhere">
                {error}
              </p>
              <Button variant="outline" className="min-h-10" onClick={refresh}>
                {tr("Try again")}
              </Button>
            </div>
          )}
        </DialogHeader>
        {id && !current ? (
          <>
            {error ? (
              <p role="alert">{error}</p>
            ) : (
              <p role="status">{tr("Loading memory…")}</p>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                className="min-h-10"
                onClick={() => close()}
              >
                {tr("Cancel")}
              </Button>
              {error && (
                <Button className="min-h-10" onClick={refresh}>
                  {tr("Try again")}
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <Editor
            key={reload}
            current={current}
            choices={choices}
            initialScope={initialScope}
            mode={mode}
            show={(next) => {
              setFailure("");
              show(next);
            }}
            busy={busy}
            unavailable={!!error}
            failure={failure}
            submit={submit}
            close={close}
            reload={() => {
              setFailure("");
              show("edit");
              setReload(reload + 1);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Editor({
  current,
  choices,
  initialScope,
  mode,
  show,
  busy,
  unavailable,
  failure,
  submit,
  close,
  reload,
}: EditorProps & {
  current?: Memory;
  mode: Mode;
  show: (mode: Mode) => void;
  busy: boolean;
  unavailable: boolean;
  failure: string;
  submit: (method: "save" | "forget", params: Record<string, unknown>) => void;
  reload: () => void;
}) {
  const { t: tr } = useI18n("ui");
  // A refresh may advance the stored version, but cannot overwrite this draft
  // or silently change the expectedVersion used by save and forget.
  const [base] = useState(current);
  const [scope, setScope] = useState(initialScope);
  const [name, setName] = useState("");
  const [summary, setSummary] = useState(base?.summary ?? "");
  const [details, setDetails] = useState(base?.details ?? "");
  const [tags, setTags] = useState(base?.tags.join(", ") ?? "");
  const [kind, setKind] = useState<Kind>(base?.kind ?? "fact");
  const [importance, setImportance] = useState(String(base?.importance ?? 50));
  const [pinned, setPinned] = useState(base?.pinned ?? false);
  const [reason, setReason] = useState("");
  const field = useId();
  const stale = base?.version !== current?.version;
  const target = base
    ? { id: base.id, expectedVersion: base.version }
    : scope === globalChoice.value
      ? { scope: "global" }
      : { scope: "project", projectId: scope };

  if (mode === "history" && base)
    return (
      <>
        <Versions id={base.id} />
        <DialogFooter>
          <Button
            className="min-h-10"
            variant="outline"
            onClick={() => show("edit")}
          >
            {tr("Back to editor")}
          </Button>
        </DialogFooter>
      </>
    );

  const warning = stale ? (
    <div role="alert" className="grid gap-2">
      <p>
        {tr(
          "This memory changed on another device or in chat. Reload to discard your draft and review the latest version.",
        )}
      </p>
      <Button
        type="button"
        disabled={unavailable}
        variant="outline"
        className="min-h-10"
        onClick={reload}
      >
        {tr("Reload latest version")}
      </Button>
    </div>
  ) : failure ? (
    <p role="alert" className="text-destructive wrap-anywhere">
      {failure}
    </p>
  ) : null;

  if (mode === "forget" && base)
    return (
      <>
        <p>
          {tr(
            "Agents will no longer find this memory or its history. Previous versions remain in the local database.",
          )}
        </p>
        {warning}
        <DialogFooter>
          <Button
            variant="outline"
            className="min-h-10"
            disabled={busy}
            onClick={() => show("edit")}
          >
            {tr("Cancel")}
          </Button>
          <Button
            variant="destructive"
            className="min-h-10"
            disabled={busy || stale || unavailable}
            onClick={() =>
              submit("forget", {
                ...target,
                reason: "Forgotten in Memory settings",
              })
            }
          >
            {tr("Forget memory")}
          </Button>
        </DialogFooter>
      </>
    );

  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || stale || unavailable || (!base && !scope)) return;
        submit("save", {
          ...target,
          ...(!base && { name }),
          summary,
          details,
          kind,
          pinned,
          importance: Number(importance),
          tags: tags
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean),
          reason:
            reason.trim() ||
            (base ? "Edited in Memory settings" : "Added in Memory settings"),
        });
      }}
    >
      {base ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Provenance item={base} />
          <Button
            type="button"
            className="min-h-10"
            variant="outline"
            disabled={busy}
            onClick={() => show("history")}
          >
            <History aria-hidden="true" />
            {tr("History")}
          </Button>
        </div>
      ) : (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={`${field}-scope`}>{tr("Scope")}</Label>
            <SelectField
              id={`${field}-scope`}
              className="h-10 w-full min-w-0"
              value={scope}
              placeholder={tr("Choose scope")}
              items={choices}
              onValueChange={setScope}
            />
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={`${field}-name`}>{tr("Name")}</Label>
            <Input
              required
              id={`${field}-name`}
              className="h-10"
              autoCapitalize="none"
              autoComplete="off"
              placeholder="release-checks"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={limits.name}
            />
          </div>
        </div>
      )}
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`${field}-summary`}>
          {tr("Summary")}{" "}
          <span className="ml-auto text-xs font-normal text-muted-foreground">
            {summary.length}/{limits.summary}
          </span>
        </Label>
        <Textarea
          required
          id={`${field}-summary`}
          className="max-h-32"
          autoComplete="off"
          placeholder={tr("What should agents see at the start of a turn?")}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          maxLength={limits.summary}
        />
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`${field}-details`}>{tr("Details")}</Label>
        <Textarea
          required
          id={`${field}-details`}
          className="max-h-64 min-h-24"
          autoComplete="off"
          placeholder={tr("Include evidence, examples or caveats.")}
          value={details}
          onChange={(event) => setDetails(event.target.value)}
          maxLength={limits.details}
        />
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`${field}-tags`}>{tr("Tags")}</Label>
        <Input
          id={`${field}-tags`}
          className="h-10"
          value={tags}
          autoCapitalize="none"
          placeholder={tr("testing, releases")}
          onChange={(event) => setTags(event.target.value)}
        />
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={`${field}-kind`}>{tr("Kind")}</Label>
          <SelectField
            id={`${field}-kind`}
            className="h-10 w-full min-w-0"
            value={kind}
            items={kindItems}
            onValueChange={setKind}
          />
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={`${field}-importance`}>{tr("Importance")}</Label>
          <Input
            required
            id={`${field}-importance`}
            className="h-10"
            type="number"
            min={0}
            max={100}
            value={importance}
            onChange={(event) => setImportance(event.target.value)}
          />
        </div>
        <Label htmlFor={`${field}-pinned`} className="min-h-10 self-end gap-3">
          <Switch
            id={`${field}-pinned`}
            checked={pinned}
            onCheckedChange={setPinned}
          />
          {tr("Pinned")}
        </Label>
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`${field}-reason`}>
          {tr("Reason for saving (optional)")}
        </Label>
        <Input
          id={`${field}-reason`}
          className="h-10"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={limits.reason}
        />
      </div>
      {warning}
      <DialogFooter>
        {base && (
          <Button
            type="button"
            variant="destructive"
            disabled={busy || stale || unavailable}
            className="min-h-10 sm:mr-auto"
            onClick={() => show("forget")}
          >
            {tr("Forget")}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="min-h-10"
          disabled={busy}
          onClick={() => close()}
        >
          {tr("Cancel")}
        </Button>
        <Button
          type="submit"
          className="min-h-10"
          disabled={busy || stale || unavailable || (!base && !scope)}
        >
          {busy ? tr("Saving…") : tr("Save memory")}
        </Button>
      </DialogFooter>
    </form>
  );
}
