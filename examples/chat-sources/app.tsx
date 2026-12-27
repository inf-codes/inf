import { defineApp } from "@inf.codes/plugin-sdk/app";
import { Button } from "@inf.codes/ui/components/button";
import { useState } from "react";

export default defineApp(function ChatSources({ nodes, locale }) {
  const [open, setOpen] = useState(false);
  const online = nodes.filter((node) => node.online).map((node) => node.id);
  return (
    <div style={{ paddingTop: 4 }}>
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {locale === "ru" ? "В сети" : "Online"} · {online.length}/{nodes.length}
      </Button>
      {open && (
        <span style={{ marginInlineStart: 8 }}>{online.join(", ")}</span>
      )}
    </div>
  );
});
