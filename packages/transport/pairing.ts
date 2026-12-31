// The same ordered alphabet must be bundled on both sides. Append a new
// protocol version rather than reordering it. One code point per symbol.
const symbols = Array.from(
  "🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔" +
    "🐧🐦🐤🦆🦅🦉🦇🐺🐗🐴🦄🐝🐛🦋🐌🐞" +
    "🐜🦟🦗🦂🐢🐍🦎🐙🦑🦐🦀🐡🐠🐬🐳🦈" +
    "🐊🐅🦓🦍🐘🦏🐪🦒🦘🐏🦙🐓🦚🦜🦢🐾" +
    "🌵🎄🌴🌱🍀🎍🍃🍂🍁🍄🐚🌻🌹🌷🌸💐" +
    "🌎🌙⭐🌈🔥💧🌊⚡⛄🌋🗿🌞🌀☔🗻🌌" +
    "🍎🍐🍊🍋🍌🍉🍇🍓🍒🍑🥭🍍🥥🥝🍅🥑" +
    "🍆🥕🌽🥦🥒🥔🥐🍞🧀🍳🥞🥓🍔🍟🍕🌭" +
    "🌮🍜🍣🥟🍤🍦🍩🍪🎂🍭🍫🍿🍯☕🍵🍼" +
    "⚽🏀🏈⚾🎾🏐🎱🏓🏸🥊🎯🎳🎣🎿🛹🏆" +
    "🚗🚕🚌🚑🚒🚜🛵🚲🚂🚇🚀🛸🚁🚢⛵🚦" +
    "🎡🎢🎠🎪🗽🏰🗼🏠⛺🏥🏦💈⛲🌉⛪🏭" +
    "⌚📱💻📷📺📻⏰⌛💡🔦🔋🔌💿💾📡🔭" +
    "🔑🔒🔔🔨🔧🔩💎💰🔮🧲💊💉🔬🧸🎁🎈" +
    "🎉🎀🎨🎬🎤🎧🎷🎸🎹🎺🎻🥁🎲🎮👾🧩" +
    "👑🎩👓👕👖👗👞👠🎒🧦💄💍📚📌📎📦",
);

// Display a short visual check only. Approval always sends the complete
// identity fingerprint, including when a peer uses an older display format.
export function pairingEmoji(fingerprint: string): string | null {
  if (!/^[0-9a-f]{64}$/i.test(fingerprint)) return null;
  return Array.from(
    { length: 7 },
    (_, index) =>
      symbols[Number.parseInt(fingerprint.slice(2 * index, 2 * index + 2), 16)],
  ).join(" ");
}
