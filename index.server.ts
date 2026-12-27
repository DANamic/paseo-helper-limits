import type { PluginServerContext } from "@getpaseo/plugin/server";
import { helperLimits, type LimitsSettings } from "./shared/settings.js";
import { createHelperLimiter, waitForSettings } from "./server/limits.js";

export default async function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(helperLimits);
  // The entry may be async and Paseo waits for it, so no hook can fire before the
  // user's stored choice (even "off") has been read. Bad or missing values fall
  // back to the documented defaults, and the reason is logged.
  let current: LimitsSettings = await waitForSettings(settings);
  const stopSubscription = settings.subscribe((state) => {
    if (state.status === "ready") current = state.values;
  });

  const limiter = createHelperLimiter({ getSettings: async () => current });

  const stopCreate = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    await limiter.onCreate(agent, paseo);
  });
  return () => {
    stopCreate();
    stopSubscription();
  };
}
