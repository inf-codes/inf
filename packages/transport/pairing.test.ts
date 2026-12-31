import { expect, test } from "bun:test";
import { pairingEmoji } from "./pairing";

test("phones and computers use the same seven ordered symbols", () => {
  const sample = "000102030405ff" + "0".repeat(50);
  expect(pairingEmoji(sample)).toBe("🐶 🐱 🐭 🐹 🐰 🦊 📦");
  expect(pairingEmoji(sample.toUpperCase())).toBe(pairingEmoji(sample));
  expect(pairingEmoji("AB CD EF")).toBeNull();
  expect(pairingEmoji("x".repeat(64))).toBeNull();
  const symbols = new Set(
    Array.from(
      { length: 256 },
      (_, i) =>
        pairingEmoji(i.toString(16).padStart(2, "0").repeat(32))?.split(" ")[0],
    ),
  );
  expect(symbols.size).toBe(256);
  for (const value of symbols)
    expect(value).toMatch(/^\p{Emoji_Presentation}$/u);
});
