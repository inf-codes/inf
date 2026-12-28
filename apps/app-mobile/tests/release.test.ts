import { afterEach, beforeEach, expect, test } from "bun:test";
import configure from "../app.config";
import { expo } from "../app.json";

const config = {
  name: "inf.codes",
  slug: "inf-codes",
  version: "0.1.0",
  android: { package: "codes.inf.mobile" },
  ios: expo.ios,
};
const prior = [
  process.env.INF_RELEASE_VERSION,
  process.env.INF_IOS_BUILD_NUMBER,
  process.env.EXPO_PROJECT_ID,
  process.env.EXPO_GOOGLE_SERVICES_FILE,
];
beforeEach(() => {
  delete process.env.EXPO_PROJECT_ID;
  delete process.env.EXPO_GOOGLE_SERVICES_FILE;
});
afterEach(() => {
  const [version, build, project, google] = prior;
  if (version === undefined) delete process.env.INF_RELEASE_VERSION;
  else process.env.INF_RELEASE_VERSION = version;
  if (build === undefined) delete process.env.INF_IOS_BUILD_NUMBER;
  else process.env.INF_IOS_BUILD_NUMBER = build;
  if (project === undefined) delete process.env.EXPO_PROJECT_ID;
  else process.env.EXPO_PROJECT_ID = project;
  if (google === undefined) delete process.env.EXPO_GOOGLE_SERVICES_FILE;
  else process.env.EXPO_GOOGLE_SERVICES_FILE = google;
});

test("remote notifications are opt-in per build and keep one Expo plugin", () => {
  const base = {
    ...config,
    plugins: ["expo-notifications", "expo-localization"],
  };
  delete process.env.INF_RELEASE_VERSION;
  process.env.EXPO_PROJECT_ID = "invalid";
  expect(() => configure({ config: base })).toThrow("EXPO_PROJECT_ID");
  process.env.EXPO_PROJECT_ID = "11111111-2222-4333-8444-555555555555";
  const local = configure({ config: base });
  expect(local.extra?.androidNotifications).toBe(false);
  expect(local.extra?.eas?.projectId).toBe(process.env.EXPO_PROJECT_ID);
  expect(local.plugins).toEqual([
    "expo-localization",
    [
      "expo-notifications",
      {
        defaultChannel: "chats",
        enableRemoteNotifications: true,
        enableBackgroundRemoteNotifications: true,
        mode: "development",
      },
    ],
  ]);
  process.env.INF_RELEASE_VERSION = "1.0.0";
  process.env.EXPO_GOOGLE_SERVICES_FILE = "google-services.json";
  const release = configure({ config: base });
  expect(release.extra?.androidNotifications).toBe(true);
  expect(release.android?.googleServicesFile).toBe("google-services.json");
  expect(release.android?.versionCode).toBe(1_000_000);
  expect(release.plugins?.[1]).toMatchObject([
    "expo-notifications",
    { mode: "production" },
  ]);
  delete process.env.EXPO_PROJECT_ID;
  expect(() => configure({ config: base })).toThrow("EXPO_PROJECT_ID");
});

test("local builds keep app.json, tags set both native versions and preserve the application IDs", () => {
  delete process.env.INF_RELEASE_VERSION;
  expect(configure({ config })).toBe(config);
  expect(config.ios.infoPlist.CADisableMinimumFrameDurationOnPhone).toBe(true);
  process.env.INF_RELEASE_VERSION = "1.2.3";
  process.env.INF_IOS_BUILD_NUMBER = "42";
  expect(configure({ config })).toEqual({
    ...config,
    version: "1.2.3",
    android: {
      ...config.android,
      versionCode: 1_002_003,
      permissions: [
        "android.permission.ACCESS_NETWORK_STATE",
        "android.permission.REQUEST_INSTALL_PACKAGES",
      ],
    },
    ios: { ...config.ios, buildNumber: "42" },
  });
});

test("Android version codes increase across patch, minor and major rollovers", () => {
  const versions = ["0.1.0", "0.1.1", "0.1.999", "0.2.0", "0.999.999", "1.0.0"];
  expect(
    versions.map((version) => {
      process.env.INF_RELEASE_VERSION = version;
      return configure({ config }).android?.versionCode;
    }),
  ).toEqual([1000, 1001, 1999, 2000, 999999, 1000000]);
});

test("ambiguous versions, overflows and invalid TestFlight builds fail closed", () => {
  for (const version of [
    "0.0.0",
    "1.00.1",
    "1.0.1000",
    "1.1000.0",
    "1.0.1-beta",
    "2100.0.1",
  ]) {
    process.env.INF_RELEASE_VERSION = version;
    expect(() => configure({ config })).toThrow();
  }
  process.env.INF_RELEASE_VERSION = "1.2.3";
  for (const build of ["", "0", "01", "1.2", "1000000000"]) {
    process.env.INF_IOS_BUILD_NUMBER = build;
    expect(() => configure({ config })).toThrow();
  }
});
