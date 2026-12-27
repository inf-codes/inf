import "@inf.codes/ui/globals.css";
import type { Plugin } from "@inf.codes/plugin-sdk";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { connect, dispatch } from "./native";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

const plugins = Object.values(
  import.meta.glob<Plugin>("./plugins/*/index.tsx", {
    eager: true,
    import: "default",
  }),
);
const app = createRoot(root);

void connect((view) => {
  app.render(
    <StrictMode>
      <App plugins={plugins} view={view} dispatch={dispatch} />
    </StrictMode>,
  );
}).catch((error) =>
  console.error("Could not subscribe to native state", error),
);
