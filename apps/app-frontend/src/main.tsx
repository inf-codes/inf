import "@inf.codes/ui/globals.css";
import "@inf.codes/plugins/style.css";
import type { ResourceLanguage } from "@inf.codes/i18n";
import type { Plugin } from "@inf.codes/plugin-sdk";
import {
  CodeSchemeProvider,
  official,
  registerBuiltins,
} from "@inf.codes/plugins";
import { syncThemes } from "@inf.codes/plugins/theme";
import { isTauri } from "@tauri-apps/api/core";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Extension } from "./extensions/Extension";
import { connect, dispatch } from "./native";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

if (
  isTauri() &&
  navigator.platform.startsWith("Mac") &&
  navigator.maxTouchPoints === 0
) {
  document.documentElement.dataset.macWindow = "";
}

const plugins = registerBuiltins(
  import.meta.glob<Plugin>("../../../plugins/*/index.tsx", {
    eager: true,
    import: "default",
  }),
  import.meta.glob<ResourceLanguage>("../../../plugins/*/locales/*.json", {
    eager: true,
    import: "default",
  }),
);
const app = createRoot(root);

void connect((view) => {
  syncThemes(view);
  app.render(
    <StrictMode>
      <CodeSchemeProvider>
        <App
          plugins={plugins}
          official={official}
          view={view}
          dispatch={dispatch}
          extension={Extension}
        />
      </CodeSchemeProvider>
    </StrictMode>,
  );
}).catch((error) =>
  console.error("Could not subscribe to native state", error),
);
