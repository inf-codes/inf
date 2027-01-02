import { Button } from "@inf.codes/ui/components/button";
import { Monitor } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { Slot, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useId, useState } from "react";
import { type Limit, limits } from "./model";
import { type ControlActions, Notice, useTarget } from "./overview";
import { Review } from "./request";
import { useSession } from "./session";

export function Settings() {
  const { t: tr } = useI18n("ui");
  const { device, deviceId, online } = useTarget();
  const session = useSession(true);
  const { data, busy, submit } = session;
  const [draft, change] = useState<{ value: Limit; base: Limit }>();
  const next = draft?.value;
  const conflict = draft && data && draft.base !== data.limit;
  useEffect(() => {
    if (draft && draft.value === data?.limit) change(undefined);
  }, [draft, data?.limit]);
  const id = useId();
  const archiveId = useId();
  return (
    <div className="grid min-w-0 gap-5">
      {online && (
        <Slot<ControlActions> name="inf-control.actions/v1" context={{}} />
      )}
      {data?.proposals.map((draft) => (
        <Review key={draft.id} draft={draft} session={session} />
      ))}
      <Notice session={session} />
      <section>
        <h3 className="ui-heading">{tr("Try asking")}</h3>
        <ul className="mt-2 grid list-disc gap-2 ps-5 text-sm leading-5 text-foreground marker:text-muted-foreground">
          <li>{tr("Rename this chat to “Release plan” and pin it.")}</li>
          <li>
            {tr(
              "Ask two agents in new chats to review the UI and the tests. Summarize their reports here.",
            )}
          </li>
          <li>
            {tr(
              "Create a chat to check the form in a separate worktree of this project.",
            )}
          </li>
        </ul>
      </section>
      <fieldset className="min-w-0">
        <legend className="ui-heading">{tr("Messages between chats")}</legend>
        <p className="ui-hint mt-1 mb-3">
          {tr(
            "All tasks from one request share a limit on this computer. Unlimited allows any number of messages within one hour. Each delivered message, including a reply, runs a model and may cost money.",
          )}
        </p>
        {!online ? (
          <p className="ui-empty">
            {tr(
              "Check the connection and enable Inf Control on this computer.",
            )}
          </p>
        ) : data ? (
          <section className="ui-group" aria-label={device}>
            <div className="ui-row">
              <Label htmlFor={id} className="min-w-0 flex-1 wrap-anywhere">
                <Monitor aria-hidden="true" className="size-4 shrink-0" />
                <bdi title={deviceId}>{device}</bdi>
              </Label>
              <SelectField
                id={id}
                value={String(next ?? data.limit)}
                aria-label={tr("Message limit")}
                disabled={busy}
                className="h-10 w-full sm:h-8 sm:w-48"
                items={limits.map((value) => ({
                  value: String(value),
                  label:
                    value === "unlimited"
                      ? "Unlimited"
                      : value === 0
                        ? "Messaging off"
                        : `Up to ${value} messages`,
                }))}
                onValueChange={(value) => {
                  session.dismiss();
                  const limit = limits.find((item) => String(item) === value);
                  change(
                    limit === undefined || limit === data.limit
                      ? undefined
                      : { value: limit, base: data.limit },
                  );
                }}
              />
              {next !== undefined && next !== data.limit && (
                <div className="grid w-full min-w-0 gap-2">
                  {conflict ? (
                    <p role="alert" className="ui-hint wrap-anywhere">
                      {tr(
                        "The message limit changed on another device. Reload settings to discard your unsaved choice.",
                      )}
                    </p>
                  ) : (
                    <p className="ui-hint wrap-anywhere">
                      {tr(
                        "Changing the limit stops all current task chains on",
                      )}{" "}
                      {device}
                      {tr(". Other chats keep running.")}
                    </p>
                  )}
                  <div className="settings-actions flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      className="min-h-10"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        session.dismiss();
                        change(undefined);
                      }}
                    >
                      {conflict ? tr("Reload settings") : tr("Cancel")}
                    </Button>
                    <Button
                      size="sm"
                      className="min-h-10"
                      disabled={busy || !!conflict}
                      onClick={() =>
                        submit(
                          "configure",
                          { limit: next, expectedRevision: data.revision },
                          () => change(undefined),
                        )
                      }
                    >
                      {next === 0
                        ? tr("Turn off messaging")
                        : tr("Change limit")}
                    </Button>
                  </div>
                </div>
              )}
            </div>
            <div className="grid min-w-0 gap-1 py-3">
              <Label
                className="min-h-7 justify-between gap-4 leading-5"
                htmlFor={archiveId}
              >
                {tr("Auto-archive worker chats")}
                <Switch
                  id={archiveId}
                  checked={data.autoArchive}
                  disabled={busy}
                  onCheckedChange={(autoArchive) =>
                    void submit("configure", {
                      expectedRevision: data.revision,
                      autoArchive,
                    })
                  }
                />
              </Label>
              <p className="ui-hint max-w-prose">
                {tr(
                  "When the coordinator accepts the final report without a follow-up, Inf archives the chat it created for the task. Pinned chats stay in the list.",
                )}
              </p>
            </div>
          </section>
        ) : (
          !session.loadError && <p role="status">{tr("Loading settings…")}</p>
        )}
        <p className="ui-hint mt-3">
          {tr(
            "Agents send only the messages they compose. Chat history stays in its original chat. To stop work, open Chat tasks above the composer. Selecting or creating a worktree requires confirmation.",
          )}
        </p>
      </fieldset>
    </div>
  );
}
