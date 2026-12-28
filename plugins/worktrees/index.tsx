import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type Plugin,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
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
  Check,
  Folder,
  GitFork,
  LoaderCircle,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@inf.codes/ui/components/tabs";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useChatComposer } from "../chats/model";
import { useComputers } from "../devices/display";
import { useNodeProjects } from "../projects/use-folders";
import { useChatNavigation } from "../workbench/context";
import {
  type Channel,
  channel,
  list,
  owner,
  plugin,
  preview,
  type Receipt,
  type Review,
  validSlug,
} from "./model";

type Catalog = ReturnType<typeof list>;
type Stage = "checking" | "saving" | "done" | "changed" | "busy" | "expired";

function Recovery({
  access,
  projectId,
  entry,
  title,
  onDismiss,
  onOpen,
}: {
  access: Channel;
  projectId: string;
  entry: Receipt;
  title?: string;
  onDismiss: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation(plugin);
  const [state, setState] = useState<"reading" | "found" | "unknown">();
  async function check() {
    if (state === "reading" || !access.live()) return;
    setState("reading");
    try {
      const data = await access.request("result", {
        projectId,
        receipt: entry.receipt,
      });
      setState(
        data.projectId === projectId && data.chatId === entry.chatId
          ? "found"
          : "unknown",
      );
    } catch {
      setState("unknown");
    }
  }
  const found = state === "found";
  return (
    <section className="grid min-w-0 gap-2 rounded-xl border p-3">
      <div role="status" className="grid gap-1">
        <p className="text-sm font-medium">
          {t(found ? "done" : "interrupted")} ·{" "}
          <code title={entry.chatId} className="text-xs">
            {entry.chatId.slice(0, 8)}
          </code>
        </p>
        <p className="ui-hint">
          {found ? (
            title ? (
              <bdi>{title}</bdi>
            ) : (
              t("notListed")
            )
          ) : (
            t(state === "unknown" ? "unknown" : "readOnly")
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          className="min-h-10"
          disabled={state === "reading" || (found && !title)}
          onClick={found ? onOpen : () => void check()}
        >
          {t(found ? "go" : state === "reading" ? "checking" : "checkResult")}
        </Button>
        <Button
          type="button"
          className="min-h-10"
          variant="ghost"
          onClick={onDismiss}
        >
          {t("dismiss")}
        </Button>
      </div>
    </section>
  );
}

function Details({ review }: { review: Review }) {
  const { t } = useTranslation(plugin);
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere] max-[380px]:grid-cols-1 max-[380px]:gap-y-0.5 max-[380px]:leading-4 max-[380px]:[&>dt:not(:first-child)]:mt-2 [&>dt]:text-xs [&>dt]:text-muted-foreground">
      <dt>{t("project")}</dt>
      <dd>
        <bdi>{review.project}</bdi> ·{" "}
        <code className="text-xs" title={review.projectId}>
          {review.projectId.slice(0, 8)}
        </code>
      </dd>
      <dt>{t("chat")}</dt>
      <dd className="font-medium">
        <bdi>{review.title}</bdi>
      </dd>
      <dt>{t("repository")}</dt>
      <dd dir="ltr" className="select-text">
        <code className="text-xs">{review.source}</code>
      </dd>
      <dt>{t("branch")}</dt>
      <dd dir="ltr" className="font-medium select-text">
        {review.branch === "HEAD"
          ? t("detached", { commit: review.base.slice(0, 10) })
          : review.branch}
      </dd>
      <dt>{t("base")}</dt>
      <dd dir="ltr" className="select-text">
        <code className="text-xs">{review.base}</code>
      </dd>
      <dt>{t("folder")}</dt>
      <dd dir="ltr" className="select-text">
        <code className="text-xs">{review.folder}</code>
      </dd>
    </dl>
  );
}

function Picker({
  access,
  projectId,
  context,
  onClose,
}: {
  access: Channel;
  projectId: string;
  context: PluginContext;
  onClose: () => void;
}) {
  const { t } = useTranslation(plugin);
  const { session } = useChatComposer();
  const { select } = useChatNavigation();
  const { nodeId } = access.address;
  const device = useComputers()(nodeId);
  const [version, setVersion] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>();
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [choice, setChoice] = useState("");
  const [create, setCreate] = useState(false);
  const [review, setReview] = useState<Review>();
  const [status, setStatus] = useState<Stage>();
  const [recoveries, setRecoveries] = useState(() => access.pending(projectId));
  const active = useRef(true);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const slugId = useId();
  const loading = status === "checking" || status === "saving";
  const updated = status === "changed" || status === "expired";
  const ready = status === "done";
  const valid = title.trim() && (create ? validSlug(slug) : !!choice);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [review, ready]);

  useEffect(() => {
    let live = true;
    void access
      .request("list", { projectId })
      .then((data) => {
        if (!live) return;
        const value = list(data, projectId);
        setCatalog(value);
        setChoice(
          value.trees.find((row) => !row.current)?.id ?? value.source.id,
        );
      })
      .catch(() => {
        if (live) setCatalog(null);
      });
    return () => {
      live = false;
    };
  }, [access, projectId, version]);

  useEffect(() => {
    if (!review || status) return;
    const timer = setTimeout(
      () => setStatus("expired"),
      Math.max(0, review.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [review, status]);

  function reload() {
    setCatalog(undefined);
    setReview(undefined);
    setStatus(undefined);
    setVersion((value) => value + 1);
  }
  async function check() {
    if (!catalog || !valid || pending.current || session?.live === false)
      return;
    pending.current = true;
    setStatus("checking");
    try {
      const fields = {
        projectId,
        choice: create ? `new:${slug}` : choice,
        title: title.trim(),
      };
      const response = await access.request("preview", fields);
      setReview(preview(response, fields, catalog));
      setStatus(undefined);
    } catch (reason) {
      setStatus(reason === "busy" ? "busy" : "changed");
    } finally {
      pending.current = false;
    }
  }

  async function submit() {
    if (!review || pending.current || session?.live === false) return;
    // Once a mutation might have reached the owner, the only retry offered
    // by this dialog is a read of its durable receipt.
    if (status || !access.live()) return;
    if (review.expiresAt <= Date.now()) {
      setStatus("expired");
      return;
    }
    pending.current = true;
    setStatus("saving");
    try {
      access.remember(projectId, review);
      const data = await access.request("confirm", {
        projectId,
        proof: review.proof,
      });
      if (!active.current) return;
      if (data.projectId !== projectId || data.chatId !== review.chatId)
        throw Error("changed");
      access.forget(review);
      setStatus("done");
    } catch (error) {
      if (!active.current || !access.live()) return;
      if (error === "outcome_unknown" || error instanceof Error) {
        setRecoveries(access.pending(projectId));
        setReview(undefined);
        setTitle("");
        setSlug("");
        setStatus(undefined);
      } else {
        access.forget(review);
        setStatus("changed");
      }
    } finally {
      pending.current = false;
    }
  }

  const chats = context.state.nodes[nodeId]?.snapshot?.plugins.chats;
  function currentTitle(id: string) {
    if (!Array.isArray(chats)) return;
    const row = chats.find((row) => isObject(row) && row.id === id);
    if (isObject(row) && typeof row.title === "string") return row.title;
  }
  const available =
    ready && review && currentTitle(review.chatId) === review.title;
  function dismiss(entry: Receipt) {
    access.forget(entry);
    setRecoveries(access.pending(projectId));
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle
          ref={heading}
          tabIndex={-1}
          className="flex items-center gap-2 pe-4 outline-none"
        >
          <GitFork className="size-5 shrink-0" aria-hidden="true" />
          {t(ready ? "done" : review ? "confirmTitle" : "title")}
        </DialogTitle>
        <DialogDescription className="text-start [overflow-wrap:anywhere]">
          <bdi>{device.fullName}</bdi>
          {!review && catalog && (
            <>
              {" "}
              · <bdi>{catalog.project}</bdi>
            </>
          )}
        </DialogDescription>
      </DialogHeader>
      <div
        ref={body}
        data-tree-review={review ? "" : undefined}
        className="-mx-1 grid min-h-0 min-w-0 gap-4 overflow-y-auto overscroll-contain px-1 py-1"
      >
        {!review &&
          recoveries.map((entry) => (
            <Recovery
              key={entry.receipt}
              entry={entry}
              access={access}
              projectId={projectId}
              title={currentTitle(entry.chatId)}
              onDismiss={() => dismiss(entry)}
              onOpen={() => {
                if (
                  !access.live() ||
                  session?.live === false ||
                  !currentTitle(entry.chatId)
                )
                  return;
                dismiss(entry);
                onClose();
                select({ nodeId, id: entry.chatId });
              }}
            />
          ))}
        {review ? (
          <>
            <Details review={review} />
            {!ready && !status && <p className="ui-hint">{t("confirmText")}</p>}
          </>
        ) : catalog === null ? (
          <p className="ui-hint" role="alert">
            {t("unavailable")}
          </p>
        ) : !catalog ? (
          <p className="flex items-center gap-2 text-sm" role="status">
            <LoaderCircle
              aria-hidden="true"
              className="size-4 motion-safe:animate-spin"
            />
            {t("loading")}
          </p>
        ) : (
          <>
            <p className="ui-hint">{t("description")}</p>
            <div className="grid min-w-0 gap-2">
              <Label htmlFor={titleId}>{t("chat")}</Label>
              <Input
                className="h-10"
                id={titleId}
                autoComplete="off"
                dir="auto"
                value={title}
                disabled={loading}
                maxLength={240}
                placeholder={t("chatPlaceholder")}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <Tabs
              value={create ? "create" : "existing"}
              onValueChange={(value) => {
                if (loading) return;
                setCreate(value === "create");
                setStatus(undefined);
              }}
              className="min-w-0 gap-3"
            >
              <TabsList className="w-full group-data-horizontal/tabs:h-10">
                <TabsTrigger value="existing">{t("existing")}</TabsTrigger>
                <TabsTrigger value="create">{t("create")}</TabsTrigger>
              </TabsList>
              <TabsContent value="existing" className="min-w-0">
                <div className="grid max-h-[34dvh] min-w-0 gap-1 overflow-y-auto overscroll-contain px-1 py-1">
                  {catalog.trees.map((tree) => (
                    <Button
                      key={tree.id}
                      type="button"
                      disabled={loading}
                      variant={choice === tree.id ? "secondary" : "ghost"}
                      aria-pressed={choice === tree.id}
                      className="h-auto min-h-12 min-w-0 justify-start gap-2 px-2 py-2 text-start whitespace-normal"
                      onClick={() => {
                        setChoice(tree.id);
                        setStatus(undefined);
                      }}
                    >
                      <Folder className="size-4 shrink-0" aria-hidden="true" />
                      <span className="grid min-w-0 flex-1 gap-1 [overflow-wrap:anywhere]">
                        <span>
                          <bdi>
                            {tree.branch === "HEAD"
                              ? t("detached", {
                                  commit: tree.base.slice(0, 10),
                                })
                              : tree.branch}
                          </bdi>
                          {tree.current && (
                            <span className="text-xs font-normal text-muted-foreground">
                              {" "}
                              · {t("current")}
                            </span>
                          )}
                        </span>
                        <span
                          dir="ltr"
                          className="text-xs font-normal text-muted-foreground"
                        >
                          {tree.path}
                        </span>
                      </span>
                      {choice === tree.id && (
                        <Check className="size-4 shrink-0" aria-hidden="true" />
                      )}
                    </Button>
                  ))}
                </div>
              </TabsContent>
              <TabsContent value="create" className="grid min-w-0 gap-2">
                <Label htmlFor={slugId}>{t("slug")}</Label>
                <div className="flex min-w-0 items-center gap-1.5">
                  <code className="text-sm text-muted-foreground">inf/</code>
                  <Input
                    className="h-10 min-w-0"
                    id={slugId}
                    dir="ltr"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={slug}
                    maxLength={48}
                    aria-describedby={`${slugId}-help`}
                    aria-invalid={!!slug && !validSlug(slug)}
                    disabled={loading}
                    onChange={(event) => {
                      setSlug(event.target.value);
                      setStatus(undefined);
                    }}
                  />
                </div>
                <p id={`${slugId}-help`} className="ui-hint">
                  {t("slugHint")}
                </p>
              </TabsContent>
            </Tabs>
          </>
        )}
        {(updated || status === "busy") && (
          <p className="ui-hint" role="alert">
            {t(status)}
          </p>
        )}
      </div>
      <DialogFooter className="flex-row flex-wrap justify-end gap-2 max-[380px]:px-3 max-[380px]:py-3">
        {review && !status ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-10"
            onClick={() => setReview(undefined)}
          >
            {t("back")}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            className="min-h-10"
            disabled={loading}
            onClick={onClose}
          >
            {t("close")}
          </Button>
        )}
        {ready && review ? (
          <Button
            type="button"
            className="min-h-10"
            disabled={!available}
            onClick={() => {
              if (!available || !access.live() || session?.live === false)
                return;
              onClose();
              select({ nodeId, id: review.chatId });
            }}
          >
            {t("go")}
          </Button>
        ) : catalog === null || updated ? (
          <Button type="button" className="min-h-10" onClick={reload}>
            <RotateCw aria-hidden="true" />
            {t("retry")}
          </Button>
        ) : review ? (
          <Button
            type="button"
            className="min-h-10"
            disabled={loading}
            onClick={() => void submit()}
          >
            {t(
              status === "saving"
                ? "saving"
                : review.create
                  ? "confirmNew"
                  : "confirm",
            )}
          </Button>
        ) : (
          <Button
            type="button"
            className="min-h-10"
            disabled={!valid || loading || !catalog}
            onClick={() => void check()}
          >
            {t(loading ? "checking" : "review")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function Launcher({
  context,
  access,
  projectId,
}: {
  context: PluginContext;
  access: Channel;
  projectId: string;
}) {
  const { t } = useTranslation(plugin);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        aria-label={t("open")}
        title={t("open")}
        aria-haspopup="dialog"
        variant="ghost"
        size="icon"
        className="size-11 shrink-0 text-muted-foreground md:size-9 pointer-coarse:size-11"
        onClick={() => setOpen(true)}
      >
        <GitFork aria-hidden="true" className="size-4" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-hidden [overflow-wrap:anywhere] sm:max-w-lg"
          finalFocus={trigger}
          closeLabel={t("close")}
        >
          {open && (
            <Picker
              access={access}
              context={context}
              projectId={projectId}
              onClose={() => setOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Worktrees(context: PluginContext) {
  const { nodeId, projectId, id, online, session } = useChatComposer();
  const source = useNetworkSource();
  const projects = useNodeProjects(context.state, nodeId);
  const { dispatch } = context;
  const generation = source?.connection?.(nodeId)?.generation;
  const key = owner(context.state, nodeId, generation)?.key;
  const access = useMemo(() => {
    if (!key || !source) return;
    const current = owner(source.getSnapshot(), nodeId, generation);
    if (key === current?.key) return channel(source, dispatch, current);
  }, [source, nodeId, key, generation, dispatch]);
  if (
    !online ||
    !projectId ||
    !access ||
    session?.live === false ||
    !projects.some((project) => project.id === projectId)
  )
    return null;
  return (
    <Launcher
      key={JSON.stringify([access.key, id, projectId])}
      context={context}
      access={access}
      projectId={projectId}
    />
  );
}

export default {
  id: plugin,
  optional: true,
  slot: "chat-composer.project",
  Component: Worktrees,
} satisfies Plugin;
