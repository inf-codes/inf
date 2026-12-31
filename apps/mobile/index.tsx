import { registerRootComponent, requireNativeView } from "expo";
import { requireNativeModule } from "expo-modules-core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Modal,
  Platform,
  StyleSheet,
  View,
  type ViewProps,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { createClient } from "./bridge";
import workbench from "./dist/workbench.json";
import type { WorkspaceLayout } from "./layout";
import { notifications } from "./notifications";
import { Pairing } from "./Pairing";
import { updates, useAndroidUpdates } from "./update-native";

const client = createClient(
  requireNativeModule("InfRelay"),
  updates,
  notifications,
);
const origin = "https://mobile.inf.invalid/";
const source = { html: workbench.html, baseUrl: origin };
const Layout =
  Platform.OS === "ios"
    ? requireNativeView<
        ViewProps & {
          onBarChange(event: { nativeEvent: WorkspaceLayout }): void;
        }
      >("InfRelay")
    : null;

function Workspace({ session }: { session: number }) {
  const view = useRef<WebView<object>>(null);
  const [{ bar, keyboard }, setLayout] = useState<WorkspaceLayout>({
    bar: { edge: "none" },
    keyboard: 0,
  });
  const script = `window.__infLayout?.(${JSON.stringify(bar)});true;`;
  useEffect(() => {
    view.current?.injectJavaScript(script);
  }, [script]);
  useEffect(
    () =>
      updates.subscribe(() => {
        view.current?.injectJavaScript(
          "window.dispatchEvent(new Event('inf:updates'));true;",
        );
      }),
    [],
  );

  // Measure the whole window, independently of the web content and keyboard.
  // When UIKit provides a bar guide, the workbench owns the horizontal insets.
  return (
    <View style={{ flex: 1 }}>
      {Layout && (
        <Layout
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          onBarChange={({ nativeEvent: { bar, keyboard } }) =>
            setLayout({ bar, keyboard })
          }
        />
      )}
      <SafeAreaView
        style={{ flex: 1, marginBottom: keyboard }}
        edges={
          bar.edge !== "none"
            ? ["top"]
            : keyboard
              ? ["top", "left", "right"]
              : undefined
        }
      >
        <WebView<object>
          ref={view}
          source={source}
          onLoad={() => view.current?.injectJavaScript(script)}
          mediaCapturePermissionGrantType="prompt"
          allowsInlineMediaPlayback
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          bounces={false}
          hideKeyboardAccessoryView
          overScrollMode="never"
          scrollEnabled={false}
          originWhitelist={["*"]}
          allowFileAccess={false}
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(req) =>
            req.url === origin ||
            req.url === "about:blank" ||
            (!req.isTopFrame && req.url === "about:srcdoc")
          }
          onMessage={async (event) => {
            const { url, data } = event.nativeEvent;
            if (url !== origin && url !== "about:blank") return;
            const response = await client.send(data, session);
            view.current?.injectJavaScript(
              `window.__infReply?.(${JSON.stringify(response)});true;`,
            );
          }}
        />
      </SafeAreaView>
    </View>
  );
}

function App() {
  useAndroidUpdates();
  const state = useSyncExternalStore(client.subscribe, client.snapshot);
  const reconnecting = client.reconnecting();
  const session = client.session();
  const pairing = state.phase !== "connected" && (
    <Pairing
      key={state.phase}
      state={state}
      onJoin={client.join}
      onCancel={client.cancel}
      onRetry={client.open}
      onBack={reconnecting ? client.back : undefined}
    />
  );
  return (
    <SafeAreaProvider>
      {(state.phase === "connected" || reconnecting) && (
        <Workspace key={session} session={session} />
      )}
      {reconnecting ? (
        <Modal animationType="slide" onRequestClose={client.back}>
          <SafeAreaProvider>{pairing}</SafeAreaProvider>
        </Modal>
      ) : (
        pairing
      )}
    </SafeAreaProvider>
  );
}
registerRootComponent(App);
