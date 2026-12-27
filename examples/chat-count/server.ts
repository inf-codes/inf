import { defineServer } from "@inf.codes/plugin-sdk/server";

export default defineServer({
  count(api) {
    const chats = api.call("chats", "list");
    return Array.isArray(chats) ? chats.length : 0;
  },
});
