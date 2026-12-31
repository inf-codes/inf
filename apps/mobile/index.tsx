import { registerRootComponent } from "expo";
import { requireNativeModule } from "expo-modules-core";
import { useRef, useSyncExternalStore } from "react";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { createClient } from "./bridge";
import workbench from "./dist/workbench.json";
import { Pairing } from "./Pairing";

const client = createClient(requireNativeModule("InfRelay"));
const origin = "https://mobile.inf.invalid/";

function App() {
  const view = useRef<WebView<object>>(null);
  const state = useSyncExternalStore(client.subscribe, client.snapshot);
  return (
    <SafeAreaProvider>
      {state.phase !== "connected" ? (
        <Pairing
          key={state.phase}
          state={state}
          onJoin={client.join}
          onCancel={client.cancel}
          onRetry={client.open}
        />
      ) : (
        <SafeAreaView style={{ flex: 1 }}>
          <WebView<object>
            ref={view}
            source={{ html: workbench.html, baseUrl: origin }}
            originWhitelist={["*"]}
            allowFileAccess={false}
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(req) =>
              req.url === origin || req.url === "about:blank"
            }
            onMessage={async (event) => {
              const { url, data } = event.nativeEvent;
              if (url !== origin && url !== "about:blank") return;
              const response = await client.send(data);
              view.current?.injectJavaScript(
                `window.__infReply?.(${JSON.stringify(response)});true;`,
              );
            }}
          />
        </SafeAreaView>
      )}
    </SafeAreaProvider>
  );
}
registerRootComponent(App);
