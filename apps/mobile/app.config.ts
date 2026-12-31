import type { ConfigContext, ExpoConfig } from "expo/config";

// Keep in sync with ApkRelease.versionCode. A version always identifies the
// same Android build, even on an offline release machine.
export function versionCode(version: string) {
  if (!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version))
    throw Error("Expected a stable mobile release version");
  const [major, minor, patch] = version.split(".").map(Number);
  const code = major * 1_000_000 + minor * 1_000 + patch;
  if (code < 1 || code > 2_100_000_000)
    throw Error("Android versionCode is out of range");
  return code;
}

export default function configure({
  config,
}: Pick<ConfigContext, "config">): Partial<ExpoConfig> {
  const version = process.env.INF_RELEASE_VERSION ?? config.version;
  const projectId = process.env.EXPO_PROJECT_ID;
  const googleServicesFile = process.env.EXPO_GOOGLE_SERVICES_FILE;
  if (googleServicesFile && !projectId)
    throw Error("Set EXPO_PROJECT_ID with EXPO_GOOGLE_SERVICES_FILE");
  if (projectId) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId))
      throw Error("Invalid EXPO_PROJECT_ID");
    config = {
      ...config,
      extra: {
        ...config.extra,
        eas: { ...config.extra?.eas, projectId },
        androidNotifications: !!googleServicesFile,
      },
      android: {
        ...config.android,
        ...(googleServicesFile && { googleServicesFile }),
      },
      plugins: [
        ...(config.plugins ?? []).filter(
          (entry) =>
            (Array.isArray(entry) ? entry[0] : entry) !== "expo-notifications",
        ),
        [
          "expo-notifications",
          {
            defaultChannel: "chats",
            enableRemoteNotifications: true,
            enableBackgroundRemoteNotifications: true,
            mode: process.env.INF_RELEASE_VERSION
              ? "production"
              : "development",
          },
        ],
      ],
    };
  }
  const buildNumber =
    process.env.INF_IOS_BUILD_NUMBER ?? config.ios?.buildNumber;
  if (!version || !buildNumber || !/^[1-9]\d{0,8}$/.test(buildNumber))
    throw Error("Invalid mobile version or iOS build number");
  return {
    ...config,
    version,
    android: {
      ...config.android,
      versionCode: versionCode(version),
      // Only distributed APKs should be able to request installation.
      ...(process.env.INF_RELEASE_VERSION && {
        permissions: [
          ...new Set([
            ...(config.android?.permissions ?? []),
            "android.permission.ACCESS_NETWORK_STATE",
            "android.permission.REQUEST_INSTALL_PACKAGES",
          ]),
        ],
      }),
    },
    ios: { ...config.ios, buildNumber },
  };
}
