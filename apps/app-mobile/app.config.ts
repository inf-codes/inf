import type { ConfigContext, ExpoConfig } from "expo/config";

// Keep app.json as the default for local builds and CI on main.
export default function configure({
  config,
}: Pick<ConfigContext, "config">): Partial<ExpoConfig> {
  const version = process.env.INF_RELEASE_VERSION;
  const projectId = process.env.EXPO_PROJECT_ID;
  const googleServicesFile = process.env.EXPO_GOOGLE_SERVICES_FILE;
  if (googleServicesFile && !projectId)
    throw Error("Set EXPO_PROJECT_ID with EXPO_GOOGLE_SERVICES_FILE");
  if (projectId) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId))
      throw Error("Invalid EXPO_PROJECT_ID");
    const plugins =
      config.plugins?.filter(
        (plugin) =>
          (Array.isArray(plugin) ? plugin[0] : plugin) !== "expo-notifications",
      ) ?? [];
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
        ...plugins,
        [
          "expo-notifications",
          {
            defaultChannel: "chats",
            enableRemoteNotifications: true,
            enableBackgroundRemoteNotifications: true,
            mode: version ? "production" : "development",
          },
        ],
      ],
    };
  }
  if (!version) return config;

  if (!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version))
    throw Error("Expected a stable mobile release version");
  const [major, minor, patch] = version.split(".").map(Number);
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  if (versionCode < 1 || versionCode > 2_100_000_000)
    throw Error("Android versionCode is out of range");

  const buildNumber = process.env.INF_IOS_BUILD_NUMBER;
  if (buildNumber !== undefined && !/^[1-9]\d{0,8}$/.test(buildNumber))
    throw Error("Invalid TestFlight build number");
  return {
    ...config,
    version,
    android: {
      ...config.android,
      versionCode,
      permissions: [
        ...new Set([
          ...(config.android?.permissions ?? []),
          "android.permission.ACCESS_NETWORK_STATE",
          "android.permission.REQUEST_INSTALL_PACKAGES",
        ]),
      ],
    },
    ios: { ...config.ios, buildNumber: buildNumber ?? config.ios?.buildNumber },
  };
}
