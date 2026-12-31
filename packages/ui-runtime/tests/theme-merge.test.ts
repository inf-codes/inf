import { expect, test } from "bun:test";
import { mergeLibrary } from "../../../plugins/settings/theme-sync";
import { presets, validLibrary } from "../../../plugins/theme-assist/palette";

const original = {
  id: "custom-00112233445566778899aabbccddeeff",
  name: "Evening",
  colors: presets.dark,
};
const local = { ...original, colors: presets.light };
const remote = { ...original, colors: presets.oled };

test("conflicting palette edits preserve both copies and remap the local choice exactly once", () => {
  const { themes, aliases } = mergeLibrary([original], [local], [remote]);
  expect(validLibrary(themes)).toBe(true);
  expect(themes).toEqual([
    remote,
    {
      ...local,
      name: "Evening (2)",
      installedAs: "Evening",
      id: expect.any(String),
    },
  ]);
  expect(aliases.get(local.id)).toBe(themes[1].id);
  expect(mergeLibrary([original], [local], themes)).toEqual({
    themes,
    aliases,
  });
});

test("deletions propagate unless another client edited the same palette offline", () => {
  expect(mergeLibrary([original], [original], []).themes).toEqual([]);
  expect(mergeLibrary([original], [], [original]).themes).toEqual([]);
  expect(mergeLibrary([original], [], [remote]).themes).toEqual([remote]);
  const result = mergeLibrary([original], [local], []);
  expect(result.themes).toEqual([{ ...local, id: expect.any(String) }]);
  expect(result.aliases.get(local.id)).toBe(result.themes[0].id);
  expect(result.themes[0].id).not.toBe(local.id);
});
