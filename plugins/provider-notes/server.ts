import { definePlugin } from "@inf.codes/plugin-sdk/server";

// A notebook is a provider that never opens a process or submits a prompt.
export default definePlugin(({ providers }) => {
  const complete = () => ({ status: "completed" }) as const;
  providers.register({ run: complete, respond: complete });
});
