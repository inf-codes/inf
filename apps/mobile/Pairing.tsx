import {
  CameraView,
  scanFromURLAsync,
  useCameraPermissions,
} from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { pairingEmoji } from "../../packages/transport/pairing";
import { type Connection, invitation } from "./bridge";
import { copy } from "./messages";

const logo = require("./assets/icon.png");
type Mode = "idle" | "scanning" | "manual" | "review";
const titles = {
  opening: copy.opening,
  storage: copy.failed,
  joining: copy.joining,
  cancelling: copy.cancelling,
  pending: copy.pending,
  scanning: copy.camera,
  manual: copy.manual,
  review: copy.review,
  idle: copy.title,
};
type Props = {
  state: Exclude<Connection, { phase: "connected" }>;
  onJoin(token: string): Promise<unknown>;
  onCancel(): Promise<void>;
  onRetry(): Promise<void>;
  onBack?(): void;
};

export function Pairing({ state, onJoin, onCancel, onRetry, onBack }: Props) {
  const light = useColorScheme() === "light";
  const background = light ? "#f5f5f5" : "#111111";
  const [permission, askPermission] = useCameraPermissions();
  const [mode, setMode] = useState<Mode>("idle");
  const [denied, setDenied] = useState(false);
  const [expanded, setExpanded] = useState("");
  const emoji = state.phase === "pending" && pairingEmoji(state.fingerprint);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState(
    state.phase === "idle" && state.error ? copy[state.error] : undefined,
  );
  const scanned = useRef(false);
  const token = useRef("");
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const width = window.width - insets.left - insets.right;
  const height = window.height - insets.top - insets.bottom;
  const opening =
    state.phase === "opening" ||
    state.phase === "joining" ||
    state.phase === "cancelling";
  const busy = opening || picking;
  const camera = mode === "scanning" && !!permission?.granted;
  const foreground = light ? "#181818" : "#f2f2f2";
  const subdued = light ? "#595959" : "#adadad";
  const button = (text: string, press: () => void, primary = false) => (
    <Pressable
      accessibilityRole="button"
      disabled={busy}
      onPress={press}
      style={({ pressed }) => [
        styles.button,
        {
          opacity: busy ? 0.48 : pressed ? 0.7 : 1,
          backgroundColor: primary ? foreground : light ? "#ffffff" : "#202020",
          borderColor: primary ? "transparent" : light ? "#e5e5e5" : "#2d2d2d",
        },
      ]}
    >
      <Text
        style={{
          color: primary ? background : foreground,
          fontSize: 16,
          fontWeight: "600",
          textAlign: "center",
        }}
      >
        {text}
      </Text>
    </Pressable>
  );

  function cancel() {
    scanned.current = true;
    token.current = "";
    setError(undefined);
    setMode("idle");
  }

  function candidate(text: string) {
    const value = invitation(text);
    token.current = value ?? "";
    setDenied(false);
    setError(value ? undefined : copy.invalid);
    setMode(value ? "review" : "idle");
  }

  function confirm() {
    if (!token.current) return;
    const value = token.current;
    token.current = "";
    setMode("idle");
    void onJoin(value).catch(() => setError(copy.invalid));
  }

  async function scan() {
    setError(undefined);
    try {
      const current = permission?.granted ? permission : await askPermission();
      setDenied(!current.granted);
      if (current.granted) {
        scanned.current = false;
        setMode("scanning");
      }
    } catch {
      setDenied(true);
    }
  }

  async function photo() {
    setPicking(true);
    setError(undefined);
    try {
      const image = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: false,
      });
      if (image.canceled) return;
      const codes = await scanFromURLAsync(image.assets[0].uri, ["qr"]);
      candidate(codes.length === 1 ? codes[0].data : "");
    } catch {
      candidate("");
    } finally {
      setPicking(false);
    }
  }

  const title = titles[state.phase === "idle" ? mode : state.phase];
  const horizontal = camera && width >= 650 && width > height;
  return (
    <SafeAreaView style={[styles.root, { backgroundColor: background }]}>
      <ScrollView
        contentContainerStyle={[styles.wrapper, horizontal && styles.wide]}
        alwaysBounceVertical={false}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
      >
        {camera && (
          <View
            style={[
              styles.camera,
              {
                width: Math.max(
                  164,
                  Math.min(
                    horizontal ? width * 0.4 : width - 72,
                    height * 0.49,
                    360,
                  ),
                ),
              },
            ]}
          >
            <CameraView
              facing="back"
              style={StyleSheet.absoluteFill}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onMountError={() => {
                setMode("idle");
                setDenied(true);
              }}
              onBarcodeScanned={({ data }) => {
                if (scanned.current) return;
                scanned.current = true;
                candidate(data);
              }}
            />
          </View>
        )}
        <View style={[styles.panel, horizontal && { flex: 1 }]}>
          {!camera && (
            <Image source={logo} style={styles.logo} accessible={false} />
          )}
          <Text
            style={[styles.title, { color: foreground }]}
            accessibilityRole="header"
          >
            {title}
          </Text>

          {opening ? (
            <ActivityIndicator color={foreground} />
          ) : state.phase === "storage" ? (
            <>
              <Text
                accessibilityRole="alert"
                style={[styles.text, { color: foreground }]}
              >
                {copy.storage}
              </Text>
              <View style={styles.buttons}>
                {button(copy.retry, () => void onRetry(), true)}
              </View>
            </>
          ) : state.phase === "pending" ? (
            <>
              {emoji && (
                <Text
                  style={[
                    styles.emoji,
                    { backgroundColor: light ? "#ffffff" : "#202020" },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {emoji}
                </Text>
              )}
              {emoji && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    expanded: expanded === state.fingerprint,
                  }}
                  hitSlop={8}
                  onPress={() =>
                    setExpanded(
                      expanded === state.fingerprint ? "" : state.fingerprint,
                    )
                  }
                >
                  <Text style={{ color: subdued, fontSize: 14 }}>
                    {expanded === state.fingerprint ? copy.hide : copy.full}
                  </Text>
                </Pressable>
              )}
              {(!emoji || expanded === state.fingerprint) && (
                <Text
                  selectable
                  style={[
                    styles.names,
                    {
                      color: foreground,
                      backgroundColor: light ? "#ffffff" : "#202020",
                    },
                  ]}
                >
                  {state.fingerprint}
                </Text>
              )}
              <Text style={[styles.text, { color: subdued }]}>
                {copy.verify}
              </Text>
              {state.cancelFailed && (
                <Text
                  accessibilityRole="alert"
                  style={[styles.text, { color: foreground }]}
                >
                  {copy.cancelFailed}
                </Text>
              )}
              <View style={styles.buttons}>
                {button(copy.cancel, () => void onCancel())}
              </View>
            </>
          ) : (
            <>
              {!camera && mode !== "manual" && (
                <Text style={[styles.text, { color: subdued }]}>
                  {mode === "review" ? copy.trust : copy.intro}
                </Text>
              )}
              {onBack && mode === "review" && (
                <Text style={[styles.text, { color: foreground }]}>
                  {copy.replace}
                </Text>
              )}
              {mode === "manual" && (
                <TextInput
                  style={[
                    styles.names,
                    {
                      color: foreground,
                      backgroundColor: light ? "#ffffff" : "#202020",
                    },
                  ]}
                  accessibilityLabel={copy.code}
                  placeholder={copy.code}
                  placeholderTextColor={subdued}
                  secureTextEntry
                  autoCorrect={false}
                  autoComplete="off"
                  autoCapitalize="none"
                  onChangeText={(text) => {
                    token.current = text;
                  }}
                  onSubmitEditing={() => candidate(token.current)}
                />
              )}
              {denied && mode === "idle" && (
                <Text
                  accessibilityRole="alert"
                  style={[styles.text, { color: foreground }]}
                >
                  {copy.cameraDenied}
                </Text>
              )}
              {error && (
                <Text
                  accessibilityRole="alert"
                  style={[styles.text, { color: foreground }]}
                >
                  {error}
                </Text>
              )}
              <View style={styles.buttons}>
                {camera ? (
                  button(copy.cancel, cancel)
                ) : mode === "review" ? (
                  <>
                    {button(copy.connect, confirm, true)}
                    {button(copy.cancel, cancel)}
                  </>
                ) : mode === "manual" ? (
                  <>
                    {button(copy.next, () => candidate(token.current), true)}
                    {button(copy.cancel, cancel)}
                  </>
                ) : (
                  <>
                    {denied &&
                      !permission?.granted &&
                      button(
                        copy.systemSettings,
                        () =>
                          void Linking.openSettings().catch(() =>
                            setDenied(true),
                          ),
                      )}
                    {button(copy.scan, scan, true)}
                    {button(copy.photo, photo)}
                    {button(copy.manual, () => {
                      setError(undefined);
                      setMode("manual");
                    })}
                    {onBack && button(copy.back, onBack)}
                  </>
                )}
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  wrapper: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 20,
  },
  wide: { flexDirection: "row" },
  camera: {
    aspectRatio: 1,
    borderRadius: 24,
    overflow: "hidden",
    backgroundColor: "#222222",
  },
  panel: { alignItems: "center", gap: 12, maxWidth: 372, width: "100%" },
  title: {
    fontSize: 24,
    lineHeight: 30,
    textAlign: "center",
    fontWeight: "600",
    letterSpacing: -0.5,
  },
  text: { fontSize: 16, lineHeight: 23, textAlign: "center" },
  emoji: {
    width: "100%",
    fontSize: 31,
    padding: 14,
    borderRadius: 16,
    overflow: "hidden",
    writingDirection: "ltr",
    textAlign: "center",
  },
  names: {
    padding: 16,
    width: "100%",
    borderRadius: 16,
    overflow: "hidden",
    fontSize: 16,
    lineHeight: 26,
    textAlign: "center",
    fontWeight: "500",
  },
  logo: { width: 72, height: 72, marginBottom: 10 },
  button: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  buttons: { gap: 8, width: "100%", marginTop: 16 },
});
