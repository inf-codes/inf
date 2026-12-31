import { registerRootComponent } from "expo";
import { requireNativeModule } from "expo-modules-core";
import { useRef } from "react";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { bridge } from "./bridge";
import workbench from "./dist/workbench.json";

const dispatch = bridge(requireNativeModule("InfRelay"));
const origin = "https://mobile.inf.invalid/";

function App() {
  const view = useRef<WebView<object>>(null);
  return (
    <SafeAreaProvider>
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
            const response = await dispatch(data);
            view.current?.injectJavaScript(
              `window.__infReply?.(${JSON.stringify(response)});true;`,
            );
          }}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
registerRootComponent(App);
