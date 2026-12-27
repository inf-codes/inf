import type { ConfigContext, ExpoConfig } from "expo/config";

// Keep app.json as the default for local builds and CI on main.
export default function configure({
  config,
}: Pick<ConfigContext, "config">): Partial<ExpoConfig> {
  const version = process.env.INF_RELEASE_VERSION;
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
    android: { ...config.android, versionCode },
    ios: { ...config.ios, buildNumber: buildNumber ?? config.ios?.buildNumber },
  };
}
