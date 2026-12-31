import caretRight from "@iconify-icons/ph/caret-right";
import desktop from "@iconify-icons/ph/desktop";
import sidebar from "@iconify-icons/ph/sidebar-simple";
import { defineView, Icon, Slot, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import type { Selection } from "./slots";

function Workbench() {
  const { state, error } = useCore();
  const [selected, select] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [navigation, setNavigation] = useState<boolean>();
  const chat =
    state?.chats.find((c) => c.id === selected) ?? state?.chats.at(-1);
  const workspace = state?.workspaces.find((ws) => ws.id === chat?.workspaceId);
  const project = state?.projects.find((p) => p.id === workspace?.projectId);

  useEffect(() => {
    // Keep the open conversation stable when another client creates a chat.
    if (chat) select(chat.id);
  }, [chat]);

  function closeDrawer() {
    if (window.matchMedia("(max-width: 720px)").matches) setNavigation(false);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        closeDrawer();
        setOpening(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const context: Selection = {
    project,
    workspace,
    chat,
    openChat(id) {
      select(id);
      setOpening(false);
      closeDrawer();
    },
    openRepository() {
      setOpening(true);
      closeDrawer();
    },
  };

  return (
    <div className="workbench" data-nav={navigation}>
      <button
        type="button"
        className="wb-curtain"
        aria-label="Close sidebar"
        onClick={closeDrawer}
      />
      <aside className="wb-sidebar">
        <header className="wb-brand">
          <span className="wb-logo" />
          inf.codes
        </header>
        <Slot name="workbench.sidebar/v1" context={context} />
        <Slot name="workbench.tools/v1" context={context} />
        <footer title={state?.identity.nodeId} className="wb-node">
          <Icon glyph={desktop} size={16} />
          {state ? "This computer" : "Core"}
          <span className="wb-status" data-ready={state !== null && !error}>
            {error ? "Offline" : state ? "Connected" : "Connecting"}
          </span>
        </footer>
      </aside>
      <main className="wb-main">
        <header className="wb-header">
          <button
            type="button"
            className="wb-icon"
            aria-label="Toggle sidebar"
            title="Toggle sidebar"
            onClick={() =>
              setNavigation(
                !(
                  navigation ?? window.matchMedia("(min-width: 721px)").matches
                ),
              )
            }
          >
            <Icon glyph={sidebar} size={19} />
          </button>
          {chat && !opening ? (
            <>
              <span className="wb-truncate wb-path" title={workspace?.path}>
                {project?.name}
              </span>
              <Icon glyph={caretRight} size={11} />
              <strong className="wb-truncate">{chat.title}</strong>
              <Slot name="workbench.header.actions/v1" context={context} />
            </>
          ) : (
            <strong>{chat ? "Open repository" : "Workspace"}</strong>
          )}
        </header>
        {error && (
          <div role="alert" className="wb-alert">
            {error}
          </div>
        )}
        {chat && (
          <div className="wb-content" hidden={opening}>
            <Slot name="workbench.main/v1" context={context} />
          </div>
        )}
        {state && (!chat || opening) && (
          <Slot name="workbench.blank/v1" context={context} />
        )}
      </main>
    </div>
  );
}

export default defineView((ui) => ui.slots.add("app.root/v1", Workbench));
