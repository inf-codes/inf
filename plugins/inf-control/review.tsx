import { useTranslation } from "@inf.codes/i18n";
import { isObject, type Json, type PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowUpRight,
  GitFork,
  MessageSquare,
  ShieldCheck,
} from "@inf.codes/ui/components/icons";
import { useContext, useEffect, useState } from "react";
import { type GroupSession, SavedReply } from "../chats/model";
import { useComputers } from "../devices/display";
import { useChatNavigation } from "../workbench/context";
import {
  header,
  type Owner,
  type Proposal,
  plugin,
  review,
  type Target,
} from "./model";
import {
  type Channel,
  useChannel,
  useChatOwner,
  useMutation,
  useRequest,
} from "./session";

export function OpenChat({
  channel,
  chat,
  close,
}: {
  channel: Channel;
  chat: Target;
  close?: () => void;
}) {
  const { t } = useTranslation(plugin);
  const { select } = useChatNavigation();
  const [changed, setChanged] = useState(false);
  return (
    <Button
      className="h-auto min-h-10 max-w-full justify-start gap-2 whitespace-normal text-start"
      size="sm"
      variant="outline"
      disabled={changed}
      title={chat.id}
      onClick={() => {
        const current = channel.read(chat.id);
        if (!current || current.title !== chat.title) {
          setChanged(true);
          return;
        }
        close?.();
        select({ nodeId: channel.address.nodeId, id: chat.id });
      }}
    >
      <MessageSquare aria-hidden="true" />
      <bdi className="min-w-0 [overflow-wrap:anywhere]">
        {changed ? t("stale") : t("open", { title: chat.title })}
      </bdi>
      <code className="shrink-0 text-xs font-normal text-muted-foreground">
        {chat.id.slice(0, 8)}
      </code>
      <ArrowUpRight aria-hidden="true" />
    </Button>
  );
}

function Review({
  draft,
  channel,
  refresh,
  turnId,
}: {
  draft: Proposal;
  turnId: string;
  channel: Channel;
  refresh: () => void;
}) {
  const { t } = useTranslation(plugin);
  const computer = useComputers()(channel.address.nodeId);
  const { submit, status } = useMutation();
  const { agent, worktree, project, proof, expiresAt } = draft;
  const [expired, setExpired] = useState(() => expiresAt <= Date.now());
  useEffect(() => {
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const problem =
    status === "unknown" || draft.uncertain
      ? "unknown"
      : status === "failed"
        ? "failed"
        : !proof || expired
          ? "stale"
          : undefined;
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border bg-background p-3 text-sm [overflow-wrap:anywhere] sm:p-4">
      <h3 className="flex items-center gap-2 font-semibold">
        {worktree ? (
          <GitFork className="size-4" aria-hidden="true" />
        ) : (
          <ShieldCheck className="size-4" aria-hidden="true" />
        )}
        {t(`actions.${draft.action}`)}
      </h3>
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-xs leading-5 [&>dt]:text-muted-foreground">
        <dt>{t("computer")}</dt>
        <dd>
          <bdi>{computer.fullName}</bdi>
        </dd>
        <dt>{t("project")}</dt>
        <dd>
          {project ? (
            <>
              <bdi>{project.name}</bdi> · <code>{project.id}</code>
            </>
          ) : (
            t("noProject")
          )}
        </dd>
        <dt>{t("chat")}</dt>
        <dd>
          <bdi>{draft.title}</bdi> · <code>{draft.id}</code>
        </dd>
        {draft.newTitle && (
          <>
            <dt>{t("newTitle")}</dt>
            <dd className="font-medium">
              <bdi>{draft.newTitle}</bdi>
            </dd>
          </>
        )}
        {agent && (
          <>
            <dt>{t("model")}</dt>
            <dd>
              {agent.provider} · {agent.model ?? t("defaultModel")}
            </dd>
          </>
        )}
        {worktree && (
          <>
            <dt>{t("repository")}</dt>
            <dd>
              <code>{worktree.source}</code>
            </dd>
            <dt>{t(worktree.create ? "newBranch" : "branch")}</dt>
            <dd>
              <code>{worktree.branch}</code>
            </dd>
            <dt>{t("commit")}</dt>
            <dd>
              <code>{worktree.base}</code>
            </dd>
            <dt>{t("folder")}</dt>
            <dd>
              <code>{worktree.path}</code>
            </dd>
          </>
        )}
      </dl>
      {draft.message && (
        <>
          <p
            dir="auto"
            className="max-h-48 overflow-auto rounded-lg bg-muted p-3 whitespace-pre-wrap"
          >
            {draft.message}
          </p>
          <p className="ui-hint">{t("cost")}</p>
        </>
      )}
      {problem ? (
        <p role="status" className="ui-hint">
          {t(problem)}
        </p>
      ) : (
        <Button
          size="sm"
          className="min-h-10 w-fit max-w-full"
          disabled={!!status}
          onClick={() =>
            void submit(async () => {
              if (!proof || expiresAt <= Date.now()) throw Error("expired");
              const result = await channel.invoke("confirm", { turnId, proof });
              return (
                isObject(result) &&
                (result.status === "done" || result.status === "accepted")
              );
            }, refresh)
          }
        >
          {t(
            status ??
              (draft.message
                ? "confirmStart"
                : worktree?.create
                  ? "confirmBranch"
                  : "confirm"),
          )}
        </Button>
      )}
    </section>
  );
}

function Result({ items }: { items: Record<string, Json>[] }) {
  const { t } = useTranslation(plugin);
  if (!items.length) return <p className="ui-hint">{t("empty")}</p>;
  return (
    <ul className="grid gap-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere]">
      {items.map((row) => {
        const id = row.id ?? row.messageId;
        if (typeof id !== "string") return null;
        const title = [
          row.title,
          row.name,
          row.project,
          row.provider,
          row.model,
        ]
          .filter((value) => typeof value === "string")
          .join(" · ");
        return (
          <li className="grid gap-1" key={id}>
            <bdi>{title}</bdi>
            <code className="select-text text-xs text-muted-foreground">
              {id}
            </code>
          </li>
        );
      })}
    </ul>
  );
}

function Response({
  context,
  target,
  chatId,
  session,
  turnId,
}: {
  context: PluginContext;
  target: Owner;
  chatId: string;
  session?: GroupSession;
  turnId: string;
}) {
  const { t } = useTranslation(plugin);
  const channel = useChannel(context, target, chatId, session);
  const chats = context.state.nodes[target.nodeId]?.snapshot?.plugins.chats;
  const { value, failed, refresh } = useRequest(
    channel,
    "review",
    turnId,
    review,
    chats,
  );
  if (failed)
    return (
      <p role="status" className="ui-hint">
        {t("stale")}
      </p>
    );
  if (!value) return null;
  return (
    <div className="my-2 grid min-w-0 justify-items-start gap-2">
      {value.problem && (
        <p role="status" className="ui-hint">
          {t(value.problem)}
        </p>
      )}
      {value.result && <Result items={value.result} />}
      {value.links.map((link) => {
        const current = header(context.state, target.nodeId, link.id);
        return (
          current && <OpenChat key={link.id} channel={channel} chat={current} />
        );
      })}
      {value.proposals.map((draft) => (
        <Review
          key={draft.id + draft.proof}
          draft={draft}
          turnId={turnId}
          channel={channel}
          refresh={refresh}
        />
      ))}
    </div>
  );
}

export function ControlResponse(context: PluginContext) {
  const saved = useContext(SavedReply);
  const current = useChatOwner(context);
  const { t } = useTranslation(plugin);
  if (!saved?.hasControl || saved.role !== "assistant" || !saved.turnId)
    return null;
  if (!current) return <p className="ui-hint">{t("unavailable")}</p>;
  return (
    <Response
      key={current.key + saved.turnId}
      context={context}
      target={current.target}
      chatId={current.chatId}
      session={current.session}
      turnId={saved.turnId}
    />
  );
}
