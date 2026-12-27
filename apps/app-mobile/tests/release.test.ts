import { afterEach, expect, test } from "bun:test";
import configure from "../app.config";

const config = {
  name: "inf.codes",
  slug: "inf-codes",
  version: "0.1.0",
  android: { package: "codes.inf.mobile" },
  ios: { bundleIdentifier: "codes.inf.mobile" },
};
const prior = [
  process.env.INF_RELEASE_VERSION,
  process.env.INF_IOS_BUILD_NUMBER,
];
afterEach(() => {
  const [version, build] = prior;
  if (version === undefined) delete process.env.INF_RELEASE_VERSION;
  else process.env.INF_RELEASE_VERSION = version;
  if (build === undefined) delete process.env.INF_IOS_BUILD_NUMBER;
  else process.env.INF_IOS_BUILD_NUMBER = build;
});

test("local builds keep app.json, tags set both native versions and preserve the application IDs", () => {
  delete process.env.INF_RELEASE_VERSION;
  expect(configure({ config })).toBe(config);
  process.env.INF_RELEASE_VERSION = "1.2.3";
  process.env.INF_IOS_BUILD_NUMBER = "42";
  expect(configure({ config })).toEqual({
    ...config,
    version: "1.2.3",
    android: { ...config.android, versionCode: 1_002_003 },
    ios: { ...config.ios, buildNumber: "42" },
  });
});

test("Android version codes increase across patch, minor and major rollovers", () => {
  const versions = ["0.1.0", "0.1.999", "0.2.0", "0.999.999", "1.0.0"];
  expect(
    versions.map((version) => {
      process.env.INF_RELEASE_VERSION = version;
      return configure({ config }).android?.versionCode;
    }),
  ).toEqual([1000, 1999, 2000, 999999, 1000000]);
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
