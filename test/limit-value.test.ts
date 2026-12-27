import { describe, expect, it } from "vitest";
import { parseLimitInput, switchOnDefault } from "../client/limit-value.js";
import { defaultLimits } from "../shared/settings.js";

describe("parseLimitInput", () => {
  it("accepts whole numbers of 1 or more", () => {
    expect(parseLimitInput("1")).toBe(1);
    expect(parseLimitInput("5")).toBe(5);
    expect(parseLimitInput(" 12 ")).toBe(12);
  });

  it("refuses anything else, including trailing junk and decimals", () => {
    expect(parseLimitInput("5abc")).toBeNull();
    expect(parseLimitInput("2.5")).toBeNull();
    expect(parseLimitInput("0")).toBeNull();
    expect(parseLimitInput("-3")).toBeNull();
    expect(parseLimitInput("")).toBeNull();
    expect(parseLimitInput("say five")).toBeNull();
    expect(parseLimitInput("9999999999999999999999")).toBeNull();
  });
});

describe("switchOnDefault", () => {
  it("uses each limit's own default when a limit is switched back on", () => {
    expect(switchOnDefault("maxLiveHelpers")).toBe(defaultLimits.maxLiveHelpers);
    expect(switchOnDefault("maxLiveHelpers")).toBe(5);
    expect(switchOnDefault("maxDepth")).toBe(defaultLimits.maxDepth);
    expect(switchOnDefault("maxDepth")).toBe(2);
  });
});
