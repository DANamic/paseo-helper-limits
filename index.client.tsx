import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HelperLimitsSettings } from "./client/settings-screen.js";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: "helper-limits",
    title: "Helper limits",
    icon: "SlidersHorizontal",
    Component: HelperLimitsSettings,
  });
  return () => {};
}
