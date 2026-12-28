import type { Theme } from "@inf.codes/mobile-bridge";
import { getLocales } from "expo-localization";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  useColorScheme,
  View,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { type Locale, messages } from "./messages";
import { pairing, relay } from "./native";
import { Pairing } from "./Pairing";
import { preview } from "./session";
import { useAndroidUpdates } from "./update-native";
import { Workspace } from "./Workspace";

interface Invite {
  link: string;
  computers: string[];
}

export function App() {
  useAndroidUpdates();
  const scheme = useColorScheme();
  const [theme, setTheme] = useState<Theme>(
    scheme === "light" ? "light" : "dark",
  );
  const [systemLocale] = useState<Locale>(() =>
    getLocales().some((l) => l.languageCode === "ru") ? "ru" : "en",
  );
  const [locale, setLocale] = useState(systemLocale);
  const copy = messages[locale];
  const [frame, setFrame] = useState<string>();
  const background =
    frame ??
    (theme === "light" ? "#efeeeb" : theme === "oled" ? "#000000" : "#111113");
  const [opening, setOpening] = useState(true);
  const [link, setLink] = useState<string>();
  const [candidate, setCandidate] = useState<Invite>();
  const [managing, setManaging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"storage" | "invalid">();
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const switching = useRef(false);
  const workspace = useRef<{ disconnect(): Promise<void> }>(null);
  const reportFailure = useCallback(() => setFailed(true), []);
  const show = useCallback((input: string) => {
    if (switching.current) return;
    const next = input.trim();
    setManaging(true);
    try {
      setCandidate({ link: next, computers: preview(relay, next) });
      setFailure(undefined);
    } catch {
      setCandidate(undefined);
      setFailure("invalid");
    }
  }, []);

  useEffect(() => {
    let live = true;
    const events = Linking.addEventListener("url", ({ url }) => show(url));
    void Promise.all([pairing.read(), Linking.getInitialURL()])
      .then(([saved, initial]) => {
        if (!live) return;
        if (saved) {
          preview(relay, saved);
          setLink(saved);
        }
        if (initial && initial !== saved && initial.startsWith("inf.codes:"))
          show(initial);
      })
      .catch(() => {
        if (live) setFailure("storage");
      })
      .finally(() => {
        if (live) setOpening(false);
      });
    return () => {
      live = false;
      events.remove();
    };
  }, [show]);

  function cancel() {
    setFailure(undefined);
    setCandidate(undefined);
    setManaging(false);
  }
  async function apply(next?: string) {
    if (switching.current) return;
    switching.current = true;
    setBusy(true);
    try {
      if (next) await pairing.save(next);
      else await pairing.forget();
      if (link && link !== next && workspace.current) {
        // A missing computer must never prevent the user from forgetting a link.
        await Promise.race([
          workspace.current.disconnect(),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]);
      }
      setLink(next);
      setFrame(undefined);
      setVersion((current) => current + 1);
      setFailed(false);
      cancel();
    } catch {
      setFailure("storage");
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }
  const screen = (
    <Pairing
      copy={copy}
      background={background}
      light={theme === "light"}
      busy={busy}
      paired={!!link}
      computers={candidate?.computers}
      error={failure && copy[failure]}
      onConfirm={() => {
        if (candidate) void apply(candidate.link);
      }}
      onCandidate={show}
      onCancel={cancel}
      onForget={() =>
        Alert.alert(copy.forgetTitle, copy.forgetHint, [
          { text: copy.cancel, style: "cancel" },
          {
            text: copy.forget,
            style: "destructive",
            onPress: () => void apply(),
          },
        ])
      }
      retry={
        failed
          ? () => {
              cancel();
              setFailed(false);
            }
          : undefined
      }
    />
  );
  return (
    <SafeAreaProvider style={{ backgroundColor: background }}>
      <StatusBar style={theme === "light" ? "dark" : "light"} />
      {opening ? (
        <View style={{ flex: 1, justifyContent: "center" }}>
          <ActivityIndicator />
        </View>
      ) : !link || failed ? (
        screen
      ) : (
        <>
          <Workspace
            key={version}
            ref={workspace}
            link={link}
            systemLocale={systemLocale}
            language={locale}
            light={theme === "light"}
            onSettings={() => setManaging(true)}
            onAppearance={(mode, language, frame) => {
              setTheme(mode);
              setFrame(frame);
              setLocale(language);
            }}
            onError={reportFailure}
            background={background}
          />
          <Modal
            visible={managing}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={cancel}
          >
            <SafeAreaProvider>{screen}</SafeAreaProvider>
          </Modal>
        </>
      )}
    </SafeAreaProvider>
  );
}
