import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  CalendarClock,
  Check,
  PencilLine,
} from "@inf.codes/ui/components/icons";
import { useContext, useEffect, useState } from "react";
import { chatIdentity, useDetails } from "../chat-renderer/disclosure";
import { ReplyIdentity, useReplyBlock } from "../chat-renderer/response";
import { SavedReply, useChatComposer } from "../chats/model";
import { Editor } from "./editor";
import {
  failure,
  invoke,
  type Proposal,
  plugin,
  presets,
  readProposal,
  revision,
  save,
  showTasks,
} from "./model";
import { NextRun, usePreview } from "./timing";

function Card({
  nodeId,
  proposal,
  ...context
}: PluginContext & { nodeId: string; proposal: Proposal }) {
  const { t } = useTranslation(plugin);
  const { plan, agent } = proposal;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const online = context.state.nodes[nodeId]?.online === true;
  const confirmed = saved || proposal.confirmed;
  const preview = usePreview(
    context.dispatch,
    nodeId,
    !confirmed && online,
    plan,
  );
  const rule = plan.schedule;
  const preset =
    rule.kind === "cron" &&
    presets.find(([, value]) => value === rule.expression);
  const blocked = confirmed || saving || !online || error === "unknown";
  async function confirm() {
    if (blocked || !preview?.nextAt) return;
    setSaving(true);
    try {
      await save(context.dispatch, nodeId, plan, { origin: proposal });
      setSaved(true);
    } catch (reason) {
      setError(failure(reason));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="ui-card my-2 grid w-full max-w-lg min-w-0 gap-3 p-3.5 text-sm [overflow-wrap:anywhere] sm:p-4">
      <div className="flex items-start gap-2.5">
        <CalendarClock className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="grid min-w-0 gap-1">
          <strong className="font-semibold" dir="auto">
            {confirmed ? t("title") : plan.title}
          </strong>
          {!confirmed && (
            <span className="text-xs leading-relaxed text-muted-foreground">
              {[
                t(plan.target === "source" ? "same" : "new"),
                nodeId,
                agent.provider,
                agent.model,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </div>
      </div>
      {confirmed ? (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span role="status" className="inline-flex items-center gap-1.5">
            <Check aria-hidden="true" className="size-4" /> {t("confirmed")}
          </span>
          <Button
            size="sm"
            variant="link"
            className="px-0 pointer-coarse:min-h-10"
            onClick={showTasks}
          >
            {t("manage")}
          </Button>
        </div>
      ) : (
        <>
          {plan.steps.length === 1 ? (
            <div className="whitespace-pre-wrap" dir="auto">
              {plan.steps[0]}
            </div>
          ) : (
            <ol className="m-0! grid list-decimal gap-2 ps-5 marker:text-muted-foreground">
              {plan.steps.map((text, index) => (
                <li
                  className="whitespace-pre-wrap"
                  key={`${index}-${text.slice(0, 20)}`}
                  dir="auto"
                >
                  {text}
                </li>
              ))}
            </ol>
          )}
          <div className="grid gap-1">
            <span className="text-sm font-medium">
              {rule.kind === "cron"
                ? preset
                  ? t(`presets.${preset[0]}`)
                  : t("cronText", { expression: rule.expression })
                : rule.kind === "once"
                  ? rule.at.replace("T", " ")
                  : t("minutes", { value: rule.minutes })}
              {" · "}
              {plan.timezone}
            </span>
            <NextRun preview={preview} zone={plan.timezone} />
          </div>
          {error && (
            <p role="alert" className="text-xs">
              {t(`error.${error}`)}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              className="min-h-10 sm:min-h-9"
              size="sm"
              variant="ghost"
              disabled={blocked}
              onClick={() => setEditing(true)}
            >
              <PencilLine aria-hidden="true" /> {t("edit")}
            </Button>
            <Button
              className="min-h-10 sm:min-h-9"
              size="sm"
              disabled={blocked || !preview?.nextAt}
              onClick={() => void confirm()}
            >
              {t(saving ? "saving" : "confirm")}
            </Button>
          </div>
        </>
      )}
      {editing && !confirmed && (
        <Editor
          {...context}
          nodeId={nodeId}
          proposal={proposal}
          close={(created) => {
            setEditing(false);
            if (created) setSaved(true);
          }}
        />
      )}
    </div>
  );
}

function ExternalNotice({
  source,
  offset,
}: {
  source: string;
  offset: number;
}) {
  const { t } = useTranslation(plugin);
  const { open, summary } = useDetails(`automation-source:${offset}`, {});
  return (
    <aside className="ui-card my-2 grid w-full max-w-lg min-w-0 gap-2 p-3.5 text-sm sm:p-4">
      <div className="flex items-start gap-2.5">
        <CalendarClock className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="grid min-w-0 gap-1">
          <strong className="font-semibold">{t("external.title")}</strong>
          <p className="leading-relaxed text-muted-foreground">
            {t("external.hint")}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <details open={open} className="min-w-0 open:w-full">
          <summary
            {...summary}
            className="cursor-pointer rounded-sm py-2.5 text-muted-foreground focus-visible:outline-ring"
          >
            {t("external.source")}
          </summary>
          <code className="block select-text whitespace-pre-wrap text-xs [overflow-wrap:anywhere]">
            {source}
          </code>
        </details>
        <Button
          className="ms-auto min-h-10 px-0"
          size="sm"
          variant="link"
          onClick={showTasks}
        >
          {t("external.open")}
        </Button>
      </div>
    </aside>
  );
}

export function ProposalBlock(context: PluginContext) {
  const block = useReplyBlock();
  const saved = useContext(SavedReply);
  const replyId = useContext(ReplyIdentity);
  const { nodeId, id, online } = useChatComposer();
  const { state, dispatch } = context;
  const version = revision(state, nodeId);
  const turn =
    saved?.role === "assistant" && saved.turnId === replyId
      ? saved.turnId
      : undefined;
  const body =
    block?.name === plugin &&
    block.kind === "fence" &&
    block.status === "closed"
      ? block.body
      : undefined;
  const key = JSON.stringify([chatIdentity(state, nodeId, id).key, turn]);
  const [verified, setVerified] = useState<{
    key: string;
    body: string;
    proposal?: Proposal;
  }>();
  useEffect(() => {
    if (
      !online ||
      version === undefined ||
      !id ||
      !turn ||
      !body ||
      body.length > 12 * 1024
    )
      return;
    let live = true;
    void invoke(dispatch, nodeId, "proposal", { source: id, turnId: turn })
      .then((data) => {
        if (live)
          setVerified({
            key,
            body,
            proposal: readProposal(data, id, turn, body),
          });
      })
      .catch(() => {
        if (live) setVerified(undefined);
      });
    return () => {
      live = false;
    };
  }, [key, nodeId, id, turn, version, online, dispatch, body]);
  if (turn && block?.kind === "directive" && block.provider === "codex") {
    return <ExternalNotice source={block.body} offset={block.offset} />;
  }
  if (
    version !== undefined &&
    verified?.key === key &&
    verified.body === body &&
    verified.proposal
  ) {
    return (
      <Card
        key={key}
        {...context}
        nodeId={nodeId}
        proposal={verified.proposal}
      />
    );
  }
  return block?.fallback ?? null;
}
