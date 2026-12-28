import {
  CameraView,
  scanFromURLAsync,
  useCameraPermissions,
} from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Copy } from "./messages";
import { updates } from "./update-native";

const logo = require("../assets/icon.png");
type Props = {
  copy: Copy;
  light: boolean;
  background: string;
  paired: boolean;
  computers?: string[];
  busy: boolean;
  error?: string;
  onConfirm(): void;
  onCandidate(text: string): void;
  onCancel(): void;
  onForget(): void;
  retry?(): void;
};

export function Pairing(props: Props) {
  const {
    copy,
    light,
    background,
    paired,
    computers,
    busy,
    error,
    onConfirm,
    onCandidate,
    onCancel,
    onForget,
    retry,
  } = props;
  const [permission, askPermission] = useCameraPermissions();
  const update = useSyncExternalStore(updates.subscribe, updates.snapshot);
  const available = update?.available;
  const ready = update?.ready;
  const [scanning, setScanning] = useState(false);
  const [denied, setDenied] = useState(false);
  const scanned = useRef(false);
  const { width, height } = useWindowDimensions();
  const camera = scanning && !computers && !!permission?.granted;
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

  async function scan() {
    try {
      const current = permission?.granted ? permission : await askPermission();
      setDenied(!current.granted);
      if (current.granted) {
        scanned.current = false;
        setScanning(true);
      }
    } catch {
      setDenied(true);
    }
  }

  async function photo() {
    try {
      const image = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: false,
      });
      if (image.canceled) return;
      const codes = await scanFromURLAsync(image.assets[0].uri, ["qr"]);
      onCandidate(codes.length === 1 ? codes[0].data : "");
    } catch {
      onCandidate("");
    }
  }

  const title = computers
    ? copy.review
    : camera
      ? copy.camera
      : retry
        ? copy.failed
        : paired
          ? copy.managing
          : copy.title;
  const horizontal = width >= 650 && height <= 650 && camera;
  return (
    <SafeAreaView style={[styles.root, { backgroundColor: background }]}>
      <ScrollView
        contentContainerStyle={[styles.wrapper, horizontal && styles.wide]}
        alwaysBounceVertical={false}
      >
        {camera && (
          <View
            style={[
              styles.camera,
              {
                width: Math.max(164, Math.min(width - 72, height * 0.49, 360)),
              },
            ]}
          >
            <CameraView
              facing="back"
              style={StyleSheet.absoluteFill}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onMountError={() => {
                setScanning(false);
                setDenied(true);
              }}
              onBarcodeScanned={({ data }) => {
                if (scanned.current) return;
                scanned.current = true;
                setScanning(false);
                onCandidate(data);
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
          {computers && (
            <Text
              style={[
                styles.names,
                {
                  color: foreground,
                  backgroundColor: light ? "#ffffff" : "#202020",
                },
              ]}
            >
              {computers.join("  ·  ")}
            </Text>
          )}
          {!camera && !retry && (
            <Text style={[styles.text, { color: subdued }]}>
              {computers
                ? copy.trust + (paired ? ` ${copy.replace}` : "")
                : copy.intro}
            </Text>
          )}
          {denied && !computers && (
            <Text
              accessibilityRole="alert"
              style={[styles.text, { color: foreground }]}
            >
              {copy.cameraDenied}
            </Text>
          )}
          {error && !camera && (
            <Text
              accessibilityRole="alert"
              style={[styles.text, { color: foreground }]}
            >
              {error}
            </Text>
          )}
          <View style={styles.buttons}>
            {camera ? (
              button(copy.cancel, () => setScanning(false))
            ) : computers ? (
              <>
                {button(copy.connect, onConfirm, true)}
                {button(copy.cancel, onCancel)}
              </>
            ) : (
              <>
                {retry && button(copy.retry, retry, true)}
                {denied
                  ? button(
                      copy.systemSettings,
                      () => void Linking.openSettings(),
                    )
                  : button(copy.scan, scan, !retry)}
                {button(copy.photo, photo)}
                {paired && !retry && button(copy.cancel, onCancel)}
                {paired && button(copy.forget, onForget)}
                {available &&
                  button(
                    `${copy.download} ${available} (${Math.ceil((update.size ?? 0) / 1048576)} ${copy.mb})`,
                    () =>
                      void updates.command({
                        operation: "download",
                        version: available,
                      }),
                  )}
                {ready &&
                  update.status !== "installing" &&
                  button(
                    update.status === "permission"
                      ? copy.allow
                      : `${copy.install} ${ready}`,
                    () =>
                      void updates.command({
                        operation:
                          update.status === "permission"
                            ? "settings"
                            : "install",
                        version: ready,
                      }),
                  )}
              </>
            )}
          </View>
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
