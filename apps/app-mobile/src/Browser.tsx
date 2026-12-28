import { requireNativeView, requireOptionalNativeModule } from "expo";
import { memo, type Ref, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewProps,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { type Locale, messages } from "./messages";
import type { BrowserPreview, Client } from "./session";

type Command = "back" | "forward" | "reload";
type Controls = { navigate(command: Command): Promise<void> };
type History = { back: boolean; forward: boolean; failed: boolean };

// This view has no message channel, injected scripts or access to the
// workspace. Only native navigation controls and history flags cross here.
export const supportsBrowser = !!requireOptionalNativeModule("InfBrowser");
const Page = supportsBrowser
  ? requireNativeView<
      ViewProps & {
        ref?: Ref<Controls>;
        source: Pick<BrowserPreview, "uri" | "key">;
        onHistory(event: { nativeEvent: History }): void;
      }
    >("InfBrowser")
  : null;

interface Props {
  preview: BrowserPreview;
  client: Client;
  locale: Locale;
  light: boolean;
}

export const Browser = memo(function Browser({
  preview,
  client,
  locale,
  light,
}: Props) {
  const page = useRef<Controls>(null);
  const [history, setHistory] = useState<History>();
  const copy = messages[locale];
  const color = light ? "#171717" : "#fafafa";
  const backgroundColor = light ? "#fafafa" : "#171717";
  const { uri, key } = preview;
  const source = useMemo(() => ({ uri, key }), [uri, key]);
  if (!Page) return null;
  const close = () => client.closeBrowser();
  function navigate(command: Command) {
    void page.current?.navigate(command).catch(close);
  }
  function button(label: string, onPress: () => void, disabled = false) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.button,
          { opacity: disabled ? 0.3 : pressed ? 0.6 : 1 },
        ]}
      >
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
          style={{ color, fontSize: 15, fontWeight: "500" }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }
  return (
    <Modal
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={() => (history?.back ? navigate("back") : close())}
    >
      <SafeAreaProvider style={{ backgroundColor }}>
        <SafeAreaView style={styles.full}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
            style={[styles.origin, { color }]}
          >
            {preview.url.split("/").slice(0, 3).join("/")}
          </Text>
          <View style={styles.toolbar}>
            {button(copy.browserBack, () => navigate("back"), !history?.back)}
            {button(
              copy.browserForward,
              () => navigate("forward"),
              !history?.forward,
            )}
            {button(
              copy.browserReload,
              () => navigate("reload"),
              preview.offline,
            )}
            {button(copy.browserClose, close)}
          </View>
          {!history && <ActivityIndicator />}
          {(preview.offline || history?.failed) && (
            <Text
              accessibilityRole="alert"
              style={{ color, textAlign: "center", padding: 12 }}
            >
              {preview.offline ? copy.browserOffline : copy.browserFailed}
            </Text>
          )}
          <Page
            ref={page}
            source={source}
            style={styles.full}
            onHistory={({ nativeEvent: { back, forward, failed } }) =>
              setHistory({ back, forward, failed })
            }
          />
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
});

const styles = StyleSheet.create({
  full: { flex: 1 },
  toolbar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4 },
  button: {
    flex: 1,
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  origin: {
    textAlign: "center",
    fontSize: 14,
    paddingHorizontal: 8,
    paddingTop: 6,
  },
});
