import { expect, test } from "bun:test";
import type { NetworkView } from "@inf.codes/plugin-sdk";
import { searchChats } from "../chat-list/filters";
import type { ChatRow } from "../chats/model";
import { computers, display, icons, phoneDisplay, validName } from "./display";

function machine(
  name: string,
  icon: string,
  online = true,
): NetworkView["nodes"][string] {
  return {
    online,
    snapshot: {
      revision: 1,
      plugins: { devices: { computer: { name, icon } } },
    },
  };
}

test("duplicate display names include the routing ID even when a host is offline", () => {
  const get = computers({
    work: machine("Studio", "laptop"),
    home: machine("STUDIO", "house", false),
    lab: machine("remote", "cloud"),
    remote: { online: false, snapshot: null },
  });
  expect(get("work").label).toBe("Studio · work");
  expect(get("home").label).toBe("STUDIO · home");
  expect(get("home").Icon).toBe(icons.house);
  expect(get("lab").label).toBe("remote · lab");
  expect(get("remote").label).toBe("remote");
  expect(get("missing").label).toBe("missing");
});

test("only curated icons and single-line names are rendered", () => {
  for (const icon of [
    "constructor",
    "__proto__",
    "https://example.com/image.jpg",
    "",
  ]) {
    expect(display("mac", { icon, name: "\u202eabc" }, "monitor").Icon).toBe(
      icons.monitor,
    );
  }
  expect(validName("🖥".repeat(48))).toBe(true);
  expect(validName("🖥".repeat(49))).toBe(false);
  for (const name of ["\n", "a\u0000b", "a\u202eb", "\u200b"]) {
    expect(display("mac", { name }, "monitor").label).toBe("mac");
  }
  const profiles = { phones: { one: { name: " Phone A ", icon: "tablet" } } };
  expect(phoneDisplay("one", profiles).label).toBe("Phone A");
  expect(phoneDisplay("one", profiles).Icon).toBe(icons.tablet);
  expect(phoneDisplay("two", profiles).label).toBe("two");
  expect(phoneDisplay("two", profiles).Icon).toBe(icons.smartphone);
});

test("chat search matches both the chosen name and the original computer ID", () => {
  const devices = computers({
    mac: machine("Студия", "laptop"),
    box: machine("Работа", "server"),
  });
  const list: ChatRow[] = ["mac", "box"].map((nodeId) => ({
    key: JSON.stringify([nodeId, "1"]),
    online: true,
    nodeId,
    item: { id: "1", title: "Test", messageCount: 0, updatedAt: 1 },
    call: async () => null,
  }));
  const options = { computerName: (id: string) => devices(id).label };
  for (const query of ["MAC", "студия"]) {
    expect(searchChats(list, query, "", options)).toEqual([list[0]]);
    expect(searchChats(list, query, "box", options)).toEqual([]);
  }
});
