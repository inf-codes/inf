import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { credentials, dotsHost, oauth } from "./dots-fixture";

const providerId = "inf.dots";
const binding = { set: "dots", key: "account" };
const directory = [
  "GET wham/accounts/check",
  "GET tbo?limit=25&include_room_preview=false",
];

test.skipIf(process.platform === "win32")(
  "Dots connects from the vault in one request and sends only on an explicit chat turn",
  async () => {
    const { core, home, requests } = await dotsHost();
    const connect = (expectedRevision: number, secretRevision: number) =>
      core.plugin(providerId, "refresh", {
        expectedRevision,
        secretRevision,
        connect: true,
      });
    try {
      expect(await core.plugin(providerId, "status")).toMatchObject({
        loaded: false,
        token: false,
      });
      expect(await core.plugin(providerId, "catalog")).toEqual({ models: [] });
      expect(await connect(0, 0)).toMatchObject({ needsAccount: true });
      expect(await requests()).toEqual([]);
      const value = JSON.stringify(credentials);
      const secret = await core.call("secrets.set", {
        ...binding,
        expectedRevision: 0,
        value,
      });
      await expect(connect(0, 0)).rejects.toMatchObject({
        code: "revision_conflict",
      });
      const data = await connect(0, secret.revision);
      expect(data).toMatchObject({
        loaded: true,
        selected: "one",
        revision: 1,
        token: true,
      });
      expect(await core.plugin(providerId, "catalog")).toEqual({
        models: [
          { id: "one", name: "Robin", default: true },
          { id: "two", name: "Kai", default: false },
        ],
      });
      const snapshot = await core.call("state.snapshot");
      expect(snapshot.plugins).toContainEqual(
        expect.objectContaining({ id: providerId, configured: true }),
      );
      for (const word of Object.values(credentials))
        expect(JSON.stringify({ data, snapshot, secret })).not.toContain(word);
      expect(await requests()).toEqual(directory);
      const { chat } = await core.open("Dots");
      const { id } = await core.conversation("send", {
        chatId: chat.id,
        providerId,
        text: "Hello",
        operationId: crypto.randomUUID(),
      });
      await core.waitFor(id, "completed");
      expect(
        await core.plugin(providerId, "history", {
          model: "one",
          expectedRevision: 1,
        }),
      ).toMatchObject([
        { mine: true, text: "Hello" },
        { mine: false, text: "Ready." },
      ]);
      expect(
        (await requests()).filter((line) => line.startsWith("POST ")),
      ).toHaveLength(1);

      // A deleted vault record must never reactivate a legacy local file.
      const legacy = join(home, ".config/inf/dots.json");
      await Bun.write(legacy, value);
      await chmod(legacy, 0o600);
      const before = await requests();
      await core.call("secrets.remove", { ...binding, expectedRevision: 1 });
      expect(await core.plugin(providerId, "status")).toMatchObject({
        loaded: false,
        secretRevision: 2,
        revision: 2,
      });
      expect(await connect(2, 2)).toMatchObject({
        needsAccount: true,
        loaded: false,
      });
      expect(await requests()).toEqual(before);
    } finally {
      await core.stop();
    }
  },
  20000,
);

test.skipIf(process.platform === "win32")(
  "a private legacy account connects without installing a CLI or restarting",
  async () => {
    const { core, home, requests } = await dotsHost();
    try {
      const file = join(home, ".config/inf/dots.json");
      await Bun.write(file, JSON.stringify(credentials));
      await chmod(file, 0o600);
      const refresh = { expectedRevision: 0, secretRevision: 0, connect: true };
      expect(await core.plugin(providerId, "refresh", refresh)).toMatchObject({
        selected: "one",
        token: false,
      });
      expect(await requests()).toEqual(directory);
    } finally {
      await core.stop();
    }
  },
  15000,
);

test.skipIf(process.platform === "win32")(
  "ChatGPT confirmation links a personal account and a canceled ticket can never save a credential",
  async () => {
    const {core, confirm, requests} = await dotsHost();
    const authorize = (action:string,id?:string) => core.plugin(providerId,"authorize",{
      expectedRevision:0,secretRevision:0,action,...(id && {id}),
    });
    try {
      const first=await authorize("browser");
      expect(first.prompt).toMatchObject({mode:"browser"});
      expect(await authorize("poll",first.id)).toEqual({pending:true});
      await authorize("cancel",first.id);
      await expect(authorize("poll",first.id)).rejects.toMatchObject({code:"permission_denied"});
      expect(await core.call("secrets.status",binding)).toMatchObject({configured:false,revision:0});
      expect(await requests()).toEqual([]);
      const second=await authorize("device");
      expect(second.prompt).toMatchObject({mode:"device",code:"TEST-CODE"});
      expect(second.id).not.toBe(first.id);
      await confirm();
      let reply;
      for(let i=0;i<50;i++){
        reply=await authorize("poll",second.id);
        if (!reply.pending) break;
        await Bun.sleep(30);
      }
      expect(reply).toMatchObject({connected:{token:true,secretRevision:1,loaded:true,selected:"one",revision:1}});
      const saved = await core.call("secrets.status",binding);
      expect(saved).toMatchObject({configured:true,revision:1});
      const snapshot=await core.call("state.snapshot");
      for(const value of [credentials.account,credentials.user,oauth.access,oauth.refresh]){
        expect(JSON.stringify({reply,saved,snapshot,first,second})).not.toContain(value);
      }
      await expect(authorize("poll",second.id)).rejects.toMatchObject({code:"revision_conflict"});
      expect(await requests()).toEqual(directory);
      await core.plugin(providerId,"configure",{expectedRevision:1,model:""});
      expect(await core.plugin(providerId,"refresh",{expectedRevision:2,secretRevision:1,connect:true})).toMatchObject({selected:"one",revision:3});
      expect(await requests()).toEqual([...directory,...directory]);
    } finally {await core.stop();}
  },15000,
);

test.skipIf(process.platform === "win32")(
  "an unsuccessful sign-in leaves the vault and directory unchanged",
  async () => {
    const {core,confirm,requests} = await dotsHost();
    const params={expectedRevision:0,secretRevision:0};
    try {
      const {id}=await core.plugin(providerId,"authorize",{...params,action:"browser"});
      await confirm(false);
      const result = async () => {
        for(let i=0;i<50;i++) {
          const value=await core.plugin(providerId,"authorize",{...params,action:"poll",id});
          if(!value.pending) return value;
          await Bun.sleep(30);
        }
      };
      await expect(result()).rejects.toMatchObject({code:"dots_login"});
      expect(await requests()).toEqual([]);
      expect(await core.plugin(providerId,"status")).toMatchObject({loaded:false,token:false,secretRevision:0});
    } finally {await core.stop();}
  },15000,
);
