import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// "off" means the limit is not enforced.
export const helperLimits = defineSettings({
  id: "limits",
  scope: "host",
  version: 1,
  schema: z.object({
    maxLiveHelpers: z.union([z.number().int().min(1), z.literal("off")]).default(5),
    maxDepth: z.union([z.number().int().min(1), z.literal("off")]).default(2),
  }),
});

export type LimitsSettings = z.infer<typeof helperLimits.schema>;

export const defaultLimits: LimitsSettings = { maxLiveHelpers: 5, maxDepth: 2 };
