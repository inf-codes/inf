import {
  appOrigin,
  type BarPlacement,
  channelMarker,
  externalWebLink,
  localeMarker,
  localPage,
  readMessage,
  scriptFor,
  type Theme,
} from "@inf.codes/mobile-bridge";
import { requireNativeView } from "expo";
import { randomUUID } from "expo-crypto";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Linking,
  Platform,
  StyleSheet,
  View,
  type ViewProps,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import type { Locale } from "./messages";
import { relay } from "./native";
import { Client } from "./session";

// Built by Vite from exactly the same entry and plugin list as desktop.
// This module is generated before bundling and is never fetched over a URL.
const html: string = require("../../app-frontend/dist-mobile/page.js");

function openLink(target: string) {
  if (externalWebLink(target))
    void Linking.openURL(target).catch(() => undefined);
}

const Layout =
  Platform.OS === "ios"
    ? requireNativeView<
        ViewProps & {
          onBarChange(event: {
            nativeEvent: { bar: BarPlacement; keyboard: number };
          }): void;
        }
      >("InfRelay")
    : null;

interface Props {
  systemLocale: Locale;
  link: string;
  onSettings(): void;
  onAppearance(theme: Theme, locale: Locale): void;
  onError(): void;
  background: string;
}

export function Workspace({
  link,
  systemLocale,
  onSettings,
  onAppearance,
  onError,
  background,
}: Props) {
  const ref = useRef<WebView<unknown>>(null);
  const canGoBack = useRef(false);
  const [channel] = useState(() => randomUUID());
  const source = useMemo(
    () => ({
      html: html
        .replace(channelMarker, channel)
        .replace(localeMarker, systemLocale),
      baseUrl: appOrigin,
    }),
    [channel, systemLocale],
  );
  const [client] = useState(() => new Client(relay, onError));
  const [ready, setReady] = useState(false);
  const [{ bar, keyboard }, setLayout] = useState<{
    bar: BarPlacement;
    keyboard: number;
  }>({ bar: { edge: "none" }, keyboard: 0 });
  useEffect(() => {
    if (ready)
      ref.current?.injectJavaScript(scriptFor({ type: "bar", placement: bar }));
  }, [bar, ready]);

  useEffect(() => {
    const resume = () => {
      try {
        client.start(link);
      } catch {
        onError();
      }
    };
    if (AppState.currentState !== "background") resume();
    const changes = AppState.addEventListener("change", (state) => {
      if (state === "active") resume();
      else if (state === "background") client.stop();
    });
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!canGoBack.current) return false;
      ref.current?.goBack();
      return true;
    });
    return () => {
      changes.remove();
      back.remove();
      client.stop();
    };
  }, [client, link, onError]);

  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(onError, 15000);
    return () => clearTimeout(timeout);
  }, [ready, onError]);

  return (
    <SafeAreaView
      edges={bar.edge === "none" && !keyboard ? ["top", "bottom"] : ["top"]}
      style={{ flex: 1, backgroundColor: background }}
    >
      {Layout && (
        <Layout
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          onBarChange={({ nativeEvent }) => setLayout(nativeEvent)}
        />
      )}
      <SafeAreaView
        style={{ flex: 1, marginBottom: keyboard }}
        edges={bar.edge === "none" ? ["left", "right"] : []}
      >
        <WebView<unknown>
          ref={ref}
          source={source}
          originWhitelist={["*"]}
          style={{ backgroundColor: background }}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          bounces={false}
          hideKeyboardAccessoryView
          overScrollMode="never"
          scrollEnabled={false}
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          mixedContentMode="never"
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows
          allowsInlineMediaPlayback
          mediaCapturePermissionGrantType="prompt"
          onOpenWindow={({ nativeEvent }) => openLink(nativeEvent.targetUrl)}
          onShouldStartLoadWithRequest={(request) => {
            if (
              localPage(request.url) ||
              request.url === "about:blank" ||
              request.url === "about:srcdoc"
            )
              return true;
            if (request.navigationType === "click") openLink(request.url);
            return false;
          }}
          onNavigationStateChange={(nav) => {
            canGoBack.current = nav.canGoBack;
          }}
          onMessage={({ nativeEvent: { data, url } }) => {
            const message = readMessage(data, url, channel);
            if (!message) return;
            switch (message.type) {
              case "ready":
                client.subscribe((event) =>
                  ref.current?.injectJavaScript(scriptFor(event)),
                );
                setReady(true);
                break;
              case "appearance":
                onAppearance(message.theme, message.locale);
                break;
              case "settings":
                onSettings();
                break;
              case "dispatch":
                void client.dispatch(message);
                break;
            }
          }}
          onError={onError}
          onContentProcessDidTerminate={onError}
          onRenderProcessGone={onError}
        />
      </SafeAreaView>
      {!ready && (
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: background, justifyContent: "center" },
          ]}
        >
          <ActivityIndicator size="large" color="#888888" />
        </View>
      )}
    </SafeAreaView>
  );
}
