import github from "@iconify-icons/ph/github-logo";
import { Button } from "@inf.codes/ui/components/button";
import { ArrowLeft } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { Textarea } from "@inf.codes/ui/components/textarea";
import {
  defineView,
  Icon,
  type Selection,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { Board } from "./board";
import { Connect } from "./connect";
import { DetailView } from "./detail";
import { pluginId, type Reference, type Status } from "./model";
import { usePreload } from "./preload";
import {
  Feedback,
  Revision,
  useAction,
  useRead,
  Visible,
  WorkChanged,
} from "./session";

const area = "workbench.pages/v1";
type OpenChat = (id: string) => void;

function CreateIssue({
  repo,
  created,
  cancel,
}: {
  repo: string;
  created: (n: number) => void;
  cancel: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const id = useId();
  const { busy, submit, notice } = useAction();
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim())
          void submit<{ number: number }>(
            "create",
            { repo, title, body },
            (data) => created(data.number),
          );
      }}
    >
      <h2 className="text-lg font-semibold">
        {tr("New issue in")} {repo}
      </h2>
      <Label htmlFor={id}>{tr("Title")}</Label>
      <Input
        id={id}
        disabled={busy}
        maxLength={256}
        required
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <Label htmlFor={`${id}-body`}>{tr("Description")}</Label>
      <Textarea
        id={`${id}-body`}
        disabled={busy}
        maxLength={14000}
        className="min-h-44"
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      {notice}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
          {tr("Cancel")}
        </Button>
        <Button type="submit" disabled={busy || !title.trim()}>
          {busy ? tr("Creating…") : tr("Create issue")}
        </Button>
      </div>
    </form>
  );
}

type PanelProps = {
  openChat: OpenChat;
  initialProject?: string;
};

function Session(props: PanelProps) {
  const status = useRead<Status>("status", {});
  return (
    <Panel
      {...props}
      key={status.data?.configured ? status.data.revision : "connect"}
      status={status}
    />
  );
}

function Panel({
  openChat,
  initialProject,
  status,
}: PanelProps & { status: ReturnType<typeof useRead<Status>> }) {
  const { t: tr } = useI18n("ui");
  const { state, error, selected } = useCore();
  const screens = useArea(area);
  const { data, loading, error: failure, refresh, run } = status;
  const active = useContext(Visible);
  const scroller = useRef<HTMLElement>(null);
  const [item, select] = useState<
    | { target: Reference; start: boolean; workspaceId?: string }
    | { create: string }
  >();
  const [changes, changed] = useState(0);
  const [manage, setManage] = useState(false);
  useLayoutEffect(() => {
    if (!active) setManage(false);
  }, [active]);
  const back = () =>
    manage ? setManage(false) : item ? select(undefined) : screens.back();
  const enabled = state?.plugins.some(
    (p) => p.id === pluginId && p.enabled !== false,
  );
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 gap-1 px-2 text-muted-foreground md:h-7"
            onClick={back}
          >
            <ArrowLeft /> {tr("Back")}
          </Button>
        </div>
        <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Icon glyph={github} size={19} /> GitHub
        </h1>
        <span
          className="ml-3 truncate text-xs text-muted-foreground"
          title={selected ?? undefined}
        >
          {selected ? tr("Connected computer") : tr("This computer")}
          {data?.configured &&
            (typeof data.revision === "string"
              ? " · GitHub CLI"
              : " " + tr("· Saved token"))}
        </span>
        {data?.configured && selected === null && !item && !manage && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => setManage(true)}
          >
            {tr("Connection")}
          </Button>
        )}
      </header>
      <div className="workspace-panels bg-canvas">
        <main
          ref={scroller}
          className="github-page min-w-0 flex-1 overflow-y-auto overscroll-contain"
          aria-label="GitHub"
        >
          <div
            className={
              data?.configured && !manage && !error && !failure && enabled
                ? "h-full"
                : "gh-detail"
            }
          >
            {error || !enabled ? (
              <p role="alert">
                {error || tr("Enable GitHub on this computer.")}
              </p>
            ) : !data || failure ? (
              <Feedback loading={loading} error={failure} retry={refresh} />
            ) : (
              <>
                {active && (!data.configured || manage) && (
                  <Connect
                    key={data.revision}
                    status={data}
                    checking={loading}
                    check={async () => {
                      await run();
                      setManage(false);
                    }}
                  />
                )}
                {data.configured && (
                  <Revision.Provider value={data.revision}>
                    <WorkChanged.Provider value={() => changed((n) => n + 1)}>
                      <div hidden={!!item || manage} className="h-full">
                        <Visible.Provider value={active && !item && !manage}>
                          <Board
                            changes={changes}
                            initialProject={initialProject}
                            inspect={(target, start, workspaceId) =>
                              select({ target, start, workspaceId })
                            }
                            create={(repo) => select({ create: repo })}
                          />
                        </Visible.Provider>
                      </div>
                      {item && (
                        <div
                          className={
                            "create" in item ? "gh-detail" : "gh-detail-page"
                          }
                        >
                          {"create" in item ? (
                            <CreateIssue
                              repo={item.create}
                              cancel={back}
                              created={(number) =>
                                select({
                                  target: {
                                    repo: item.create,
                                    number,
                                    kind: "issue",
                                  },
                                  start: false,
                                })
                              }
                            />
                          ) : (
                            <DetailView
                              scroller={scroller}
                              back={back}
                              target={item.target}
                              initialLaunch={item.start}
                              workspaceId={item.workspaceId}
                              openChat={openChat}
                            />
                          )}
                        </div>
                      )}
                    </WorkChanged.Provider>
                  </Revision.Provider>
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </>
  );
}

export default defineView((ui) => {
  let navigate: OpenChat | undefined;
  let initialProject: string | undefined;
  const page = ui.pages.register({
    area,
    id: "github",
    keepMounted: true,
    render: function GitHub({ active }) {
      const { state, metadata } = useCore();
      const plugin = state?.plugins.find((p) => p.id === pluginId);
      return (
        <Visible.Provider value={active}>
          <Session
            key={
              state && plugin
                ? metadata.key(state.identity, plugin, "github")
                : ""
            }
            initialProject={initialProject}
            openChat={(id) => navigate?.(id)}
          />
        </Visible.Provider>
      );
    },
  });
  ui.slots.add<Selection>("workbench.tools/v1", function Launcher(selection) {
    const screens = useArea(area);
    const { state } = useCore();
    usePreload(selection.project?.id);
    useLayoutEffect(() => {
      navigate = (id) => {
        if (screens.activeId !== page) return;
        screens.clear();
        selection.openChat(id);
      };
      return () => {
        navigate = undefined;
      };
    }, [selection, screens]);
    if (!state?.plugins.some((p) => p.id === pluginId && p.enabled !== false))
      return null;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        aria-label="GitHub"
        title="GitHub"
        aria-pressed={screens.activeId === page}
        onClick={() => {
          initialProject = selection.project?.id;
          screens.open(page);
        }}
        className="size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
      >
        <Icon glyph={github} size={21} />
      </Button>
    );
  });
});
