import arrow from "@iconify-icons/ph/arrow-right";
import chatCircle from "@iconify-icons/ph/chat-circle";
import folder from "@iconify-icons/ph/folder";
import folderOpen from "@iconify-icons/ph/folder-open";
import folderPlus from "@iconify-icons/ph/folder-plus";
import plus from "@iconify-icons/ph/plus";
import {
  type Chat,
  defineView,
  errorMessage,
  Icon,
  type Project,
  type Selection,
  Slot,
  useCore,
  type Workspace,
} from "@inf.codes/ui-runtime";
import { useState } from "react";

function useOpenChat({ openChat }: Selection) {
  const { state, plugin } = useCore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create(
    path: string,
    project?: Project,
    workspace?: Workspace,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!project) {
        const { chat } = await plugin<{ chat: Chat }>("inf.projects", "open", {
          path,
          title: "New chat",
        });
        openChat(chat.id);
        return;
      }
      const ws =
        workspace ??
        (await plugin<Workspace>("inf.projects", "attach", {
          projectId: project.id,
          path,
        }));
      const count =
        state?.chats.filter((c) => c.workspaceId === ws.id).length ?? 0;
      const chat = await plugin<Chat>("inf.projects", "chat", {
        workspaceId: ws.id,
        title: count ? `New chat ${count + 1}` : "New chat",
      });
      openChat(chat.id);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, create };
}

function OpenRepository(context: Selection) {
  const { state } = useCore();
  const { busy, error, create } = useOpenChat(context);
  const [path, setPath] = useState("");
  const normalized = path.trim().replace(/\/+$/, "");
  const workspace = state?.workspaces.find((ws) => ws.path === normalized);
  const project = state?.projects.find((p) =>
    workspace ? p.id === workspace.projectId : p.path === normalized,
  );

  return (
    <div className="cl-open">
      <form
        className="cl-form"
        onSubmit={(event) => {
          event.preventDefault();
          void create(path.trim(), project, workspace);
        }}
      >
        <span className="wb-logo" />
        <h1>Open a Git repository</h1>
        <p>Start a chat in a local working directory.</p>
        <label htmlFor="repository-path">Repository path</label>
        <div className="cl-input">
          <Icon glyph={folderOpen} size={19} />
          <input
            id="repository-path"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="none"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="/Users/you/code/project"
            disabled={busy}
            required
          />
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="cl-form-actions">
          {context.chat && (
            <button
              type="button"
              disabled={busy}
              onClick={() => context.chat && context.openChat(context.chat.id)}
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="wb-primary"
            disabled={busy || !path.trim()}
          >
            {busy ? "Opening…" : project ? "New chat" : "Open repository"}
            <Icon glyph={arrow} size={16} />
          </button>
        </div>
      </form>
    </div>
  );
}

function ChatList(context: Selection) {
  const { state } = useCore();
  const { busy, error, create } = useOpenChat(context);
  if (!state) return null;
  const active = new Map(state.turns.map((turn) => [turn.chatId, turn.status]));
  return (
    <nav className="cl-list" aria-label="Projects and chats">
      <button
        type="button"
        className="cl-add"
        onClick={() => {
          context.openRepository();
          requestAnimationFrame(() =>
            document.getElementById("repository-path")?.focus(),
          );
        }}
      >
        <Icon glyph={folderPlus} size={18} />
        Open repository
      </button>
      <h2>Projects</h2>
      {!state.projects.length && (
        <p className="cl-hint">No repositories open</p>
      )}
      {error && <p role="alert">{error}</p>}
      {state.projects.map((project) => {
        const workspaces = state.workspaces.filter(
          (ws) => ws.projectId === project.id,
        );
        return (workspaces.length ? workspaces : [undefined]).map((ws) => {
          const path = ws?.path ?? project.path;
          const name =
            workspaces.length > 1
              ? `${project.name} / ${path.split(/[\\/]/).at(-1)}`
              : project.name;
          const chats = state.chats
            .filter((chat) => chat.workspaceId === ws?.id)
            .reverse();
          return (
            <section key={ws?.id ?? project.id}>
              <div className="cl-project" title={path}>
                <Icon glyph={folder} size={17} />
                <strong className="wb-truncate">{name}</strong>
                <button
                  type="button"
                  disabled={busy}
                  className="wb-icon"
                  aria-label={`New chat in ${name}`}
                  title="New chat"
                  onClick={() => create(path, project, ws)}
                >
                  <Icon glyph={plus} size={16} />
                </button>
              </div>
              {chats.map((chat) => {
                const status = active.get(chat.id);
                return (
                  <div className="cl-row" key={chat.id}>
                    <button
                      type="button"
                      className="cl-chat"
                      aria-current={
                        chat.id === context.chat?.id ? "page" : undefined
                      }
                      title={chat.title}
                      onClick={() => context.openChat(chat.id)}
                    >
                      <Icon glyph={chatCircle} size={15} />
                      <span className="wb-truncate">{chat.title}</span>
                      {(status === "running" ||
                        status === "waiting_for_input") && (
                        <span
                          className="cl-dot"
                          title={
                            status === "running"
                              ? "Running"
                              : "Waiting for input"
                          }
                        />
                      )}
                    </button>
                    <Slot name="chat-list.row.actions/v1" context={{ chat }} />
                  </div>
                );
              })}
            </section>
          );
        });
      })}
    </nav>
  );
}

export default defineView((ui) => {
  ui.slots.add("workbench.sidebar/v1", ChatList);
  ui.slots.add("workbench.blank/v1", OpenRepository);
});
