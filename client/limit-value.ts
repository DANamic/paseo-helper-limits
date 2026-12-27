import { defaultLimits } from "../shared/settings.js";

export type LimitKey = "maxLiveHelpers" | "maxDepth";

/** A limit is a whole number of 1 or more: "5abc", "2.5" and "" are refused. */
export function parseLimitInput(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/** Each limit's own default, used when a limit is switched back on. */
export function switchOnDefault(key: LimitKey): number {
  return defaultLimits[key] as number;
}
