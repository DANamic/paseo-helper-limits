import { describe, expect, it } from "vitest";
import {
  PARENT_AGENT_ID_LABEL,
  createHelperLimiter,
  listLiveChildren,
  waitForSettings,
  type HookAgent,
  type ListRequest,
  type LimiterPaseo,
} from "../server/limits.js";
import { defaultLimits, type LimitsSettings } from "../shared/settings.js";

interface FakeAgent {
  id: string;
  parentAgentId: string | null;
  archivedAt?: string | null;
  background?: boolean;
}

interface FakePaseo extends LimiterPaseo {
  requests: ListRequest[];
  refreshes: string[];
  archived: string[];
  sent: Array<{ id: string; text: string; options?: unknown }>;
  add(agent: FakeAgent): void;
  failingArchiveFor: Set<string>;
  failingListFor: Set<string>;
  store: FakeAgent[];
}

/** Mirrors the daemon: archived agents stay out unless asked for, labels filter server-side. */
function fakePaseo(agents: FakeAgent[]): FakePaseo {
  const requests: ListRequest[] = [];
  const refreshes: string[] = [];
  const archived: string[] = [];
  const sent: Array<{ id: string; text: string; options?: unknown }> = [];
  const failingArchiveFor = new Set<string>();
  const failingListFor = new Set<string>();
  const labels = (agent: FakeAgent) =>
    (agent.parentAgentId
      ? { [PARENT_AGENT_ID_LABEL]: agent.parentAgentId }
      : {}) as Record<string, string>;
  const paseo: FakePaseo = {
    requests,
    refreshes,
    archived,
    sent,
    failingArchiveFor,
    failingListFor,
    store: agents,
    add: (agent) => agents.push(agent),
    agents: {
      list: async (options?: unknown) => {
        const request = (options ?? {}) as ListRequest;
        const parent = request.filter?.labels?.[PARENT_AGENT_ID_LABEL];
        if (parent && failingListFor.has(parent)) throw new Error("directory read failed");
        requests.push(request);
        const includeArchived = request.filter?.includeArchived === true;
        const includeBackground =
          request.includeBackground === true || request.filter?.includeBackground === true;
        const labelFilter = request.filter?.labels;
        const rows = agents.filter(
          (agent) =>
            (includeArchived || !agent.archivedAt) &&
            (includeBackground || !agent.background) &&
            (labelFilter
              ? Object.entries(labelFilter).every(
                  ([key, value]) =>
                    (key === PARENT_AGENT_ID_LABEL ? agent.parentAgentId : undefined) === value,
                )
              : true),
        );
        const limit = request.page?.limit ?? 100;
        const start = Number(request.page?.cursor ?? "0");
        const pageRows = rows.slice(start, start + limit);
        return {
          entries: pageRows.map((agent) => ({
            agent: { id: agent.id, archivedAt: agent.archivedAt ?? null, labels: labels(agent) },
          })),
          pageInfo: {
            hasMore: start + limit < rows.length,
            nextCursor: start + limit < rows.length ? String(start + limit) : null,
          },
        };
      },
      ref: (id: string) => ({
        archive: async () => {
          if (failingArchiveFor.has(id)) throw new Error("agent is running");
          archived.push(id);
          const agent = agents.find((candidate) => candidate.id === id);
          if (agent) agent.archivedAt = new Date().toISOString();
        },
        refresh: async () => {
          refreshes.push(id);
          const agent = agents.find((candidate) => candidate.id === id);
          return agent ? { agent: { id: agent.id, labels: labels(agent) } } : null;
        },
        send: async (text: string, options?: unknown) => {
          sent.push({ id, text, options });
        },
      }),
    },
  };
  return paseo;
}

const hooks = (id: string, parentAgentId: string | null): HookAgent => ({ id, parentAgentId });

const limits = (maxLiveHelpers: number | "off", maxDepth: number | "off"): LimitsSettings => ({
  maxLiveHelpers,
  maxDepth,
});

function limiter(paseo: FakePaseo, settings: LimitsSettings) {
  return createHelperLimiter({ getSettings: async () => settings });
}

const topLevel = (id: string): FakeAgent => ({ id, parentAgentId: null });

describe("live helper limit", () => {
  it("archives a helper over the limit and tells the parent the limit and what to do", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "h6", parentAgentId: "top" },
    ]);
    const outcome = await limiter(paseo, limits(5, 2)).onCreate(hooks("h6", "top"), paseo);
    expect(outcome).toBe("archived-count");
    expect(paseo.archived).toEqual(["h6"]);
    expect(paseo.sent).toHaveLength(1);
    expect(paseo.sent[0]).toMatchObject({
      id: "top",
      text: expect.stringMatching(
        /already have 5 live helpers and the limit is 5.*archive a helper you are done with/,
      ),
    });
  });

  it("allows a helper when a place is free", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "h5", parentAgentId: "top" },
    ]);
    expect(await limiter(paseo, limits(5, 2)).onCreate(hooks("h5", "top"), paseo)).toBe("allowed");
    expect(paseo.archived).toEqual([]);
  });

  it("does not count archived helpers: live means not archived, so a finished helper counts until archived", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "h1", parentAgentId: "top", archivedAt: "2026-01-01T00:00:00Z" },
      { id: "h2", parentAgentId: "top" },
      { id: "h3", parentAgentId: "top" },
      { id: "h4", parentAgentId: "top" },
      { id: "h5", parentAgentId: "top" },
      { id: "h6", parentAgentId: "top" },
    ]);
    const outcome = await limiter(paseo, limits(5, 2)).onCreate(hooks("h6", "top"), paseo);
    expect(outcome).toBe("allowed");
    expect(paseo.archived).toEqual([]);
  });

  it("counts background helpers too", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top", background: true })),
      { id: "h6", parentAgentId: "top", background: true },
    ]);
    expect(await limiter(paseo, limits(5, 2)).onCreate(hooks("h6", "top"), paseo)).toBe("archived-count");
  });

  it("asks only for that parent's live helpers when counting", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      topLevel("other"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "x1", parentAgentId: "other" },
      { id: "x2", parentAgentId: "other", archivedAt: "2026-01-01T00:00:00Z" },
      { id: "h6", parentAgentId: "top" },
    ]);
    await limiter(paseo, limits(5, "off")).onCreate(hooks("h6", "top"), paseo);
    expect(paseo.requests.length).toBeGreaterThan(0);
    for (const request of paseo.requests) {
      expect(request.filter?.labels).toEqual({ [PARENT_AGENT_ID_LABEL]: "top" });
      expect(request.filter?.includeArchived).not.toBe(true);
      expect(request.includeBackground).toBe(true);
      expect(request.filter?.includeBackground).toBeUndefined();
      expect(request.page?.limit ?? 0).toBeLessThanOrEqual(200);
    }
  });

  it("passes the stable sort on every page", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...Array.from({ length: 205 }, (_, n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "late", parentAgentId: "top" },
    ]);
    expect(await limiter(paseo, limits(300, "off")).onCreate(hooks("late", "top"), paseo)).toBe("allowed");
    expect(paseo.requests).toHaveLength(2);
    for (const request of paseo.requests) {
      expect(request.sort).toEqual([{ key: "created_at", direction: "asc" }]);
    }
  });

  it("a failed read leaves the helper running", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "h6", parentAgentId: "top" },
    ]);
    paseo.failingListFor.add("top");
    const outcome = await limiter(paseo, limits(5, 2)).onCreate(hooks("h6", "top"), paseo);
    expect(outcome).toBe("not-judged");
    expect(paseo.archived).toEqual([]);
    expect(paseo.sent).toEqual([]);
  });

  it("frees the place of a helper that was deleted, which no hook reports", async () => {
    const paseo = fakePaseo([topLevel("top")]);
    const engine = limiter(paseo, limits(2, 2));
    paseo.add({ id: "h1", parentAgentId: "top" });
    expect(await engine.onCreate(hooks("h1", "top"), paseo)).toBe("allowed");
    paseo.add({ id: "h2", parentAgentId: "top" });
    expect(await engine.onCreate(hooks("h2", "top"), paseo)).toBe("allowed");
    // h1 is deleted outright: gone from the daemon, and no hook fires.
    paseo.store.splice(paseo.store.findIndex((agent) => agent.id === "h1"), 1);
    paseo.add({ id: "h3", parentAgentId: "top" });
    expect(await engine.onCreate(hooks("h3", "top"), paseo)).toBe("allowed");
    expect(paseo.archived).toEqual([]);
  });

  it("queues the notice so it never interrupts the parent's running turn", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "h6", parentAgentId: "top" },
    ]);
    await limiter(paseo, limits(5, "off")).onCreate(hooks("h6", "top"), paseo);
    expect(paseo.sent).toHaveLength(1);
    // Without an explicit behavior the daemon interrupts a running turn.
    expect(paseo.sent[0].options).toEqual({ activeTurnBehavior: "queue" });
  });

  it("listLiveChildren returns only the parent's live helpers", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      topLevel("other"),
      { id: "h1", parentAgentId: "top" },
      { id: "gone", parentAgentId: "top", archivedAt: "2026-01-01T00:00:00Z" },
      { id: "x1", parentAgentId: "other" },
    ]);
    expect(await listLiveChildren(paseo, "top")).toEqual(["h1"]);
  });
});

describe("nesting limit", () => {
  it("with depth 1, a helper's helper is archived with one sentence about the rule", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "h1", parentAgentId: "top" },
      { id: "h2", parentAgentId: "h1" },
    ]);
    const engine = limiter(paseo, limits(5, 1));
    expect(await engine.onCreate(hooks("h1", "top"), paseo)).toBe("allowed");
    expect(await engine.onCreate(hooks("h2", "h1"), paseo)).toBe("archived-depth");
    expect(paseo.archived).toEqual(["h2"]);
    expect(paseo.sent).toHaveLength(1);
    expect(paseo.sent[0]).toMatchObject({
      id: "h1",
      text: expect.stringMatching(
        /was archived as soon as it started because helpers may nest at most 1 level deep and it would be level 2 or deeper/,
      ),
    });
  });

  it("with depth 2, a second-level helper is allowed and a third-level helper is not", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "h1", parentAgentId: "top" },
      { id: "h2", parentAgentId: "h1" },
      { id: "h3", parentAgentId: "h2" },
    ]);
    const engine = limiter(paseo, limits(5, 2));
    expect(await engine.onCreate(hooks("h1", "top"), paseo)).toBe("allowed");
    expect(await engine.onCreate(hooks("h2", "h1"), paseo)).toBe("allowed");
    expect(await engine.onCreate(hooks("h3", "h2"), paseo)).toBe("archived-depth");
  });

  it("walks the chain live for parents that existed before the plugin ran", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "h1", parentAgentId: "top" },
      { id: "h2", parentAgentId: "h1" },
      { id: "h3", parentAgentId: "h2" },
    ]);
    const outcome = await limiter(paseo, limits(5, 2)).onCreate(hooks("h3", "h2"), paseo);
    expect(outcome).toBe("archived-depth");
    // The walk stops as soon as two ancestors say the helper is one level too deep.
    expect(paseo.refreshes).toEqual(["h2", "h1"]);
  });

  it("a detached ancestor is judged at its new depth", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "d1", parentAgentId: "top" },
      { id: "d2", parentAgentId: "d1" },
    ]);
    const engine = limiter(paseo, limits(5, 2));
    expect(await engine.onCreate(hooks("d1", "top"), paseo)).toBe("allowed");
    expect(await engine.onCreate(hooks("d2", "d1"), paseo)).toBe("allowed");
    // Detaching d1 removes its parent label, so d2's helpers sit one level higher.
    const d1 = paseo.store.find((agent) => agent.id === "d1");
    d1!.parentAgentId = null;
    paseo.add({ id: "d3", parentAgentId: "d2" });
    expect(await engine.onCreate(hooks("d3", "d2"), paseo)).toBe("allowed");
  });

  it("stops walking as soon as the limit decides", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "a1", parentAgentId: "top" },
      { id: "a2", parentAgentId: "a1" },
      { id: "a3", parentAgentId: "a2" },
      { id: "a4", parentAgentId: "a3" },
      { id: "a5", parentAgentId: "a4" },
    ]);
    const outcome = await limiter(paseo, limits(5, 2)).onCreate(hooks("a5", "a4"), paseo);
    expect(outcome).toBe("archived-depth");
    expect(paseo.refreshes).toEqual(["a4", "a3"]);
  });

  it("reads nothing but the ancestry when the count limit is off", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "h1", parentAgentId: "top" },
      { id: "h2", parentAgentId: "top" },
    ]);
    const engine = limiter(paseo, limits("off", 2));
    expect(await engine.onCreate(hooks("h2", "top"), paseo)).toBe("allowed");
    expect(paseo.requests).toEqual([]);
    expect(paseo.refreshes.length).toBeGreaterThan(0);
  });
});

describe("off state", () => {
  it("reads nothing at all when both limits are off", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "h8", parentAgentId: "top" },
    ]);
    const engine = limiter(paseo, limits("off", "off"));
    expect(await engine.onCreate(hooks("h8", "top"), paseo)).toBe("allowed");
    paseo.add({ id: "d1", parentAgentId: "top" });
    paseo.add({ id: "d2", parentAgentId: "d1" });
    paseo.add({ id: "d3", parentAgentId: "d2" });
    paseo.add({ id: "d4", parentAgentId: "d3" });
    expect(await engine.onCreate(hooks("d4", "d3"), paseo)).toBe("allowed");
    expect(paseo.archived).toEqual([]);
    expect(paseo.sent).toEqual([]);
    expect(paseo.requests).toEqual([]);
    expect(paseo.refreshes).toEqual([]);
  });

  it("applies the depth limit on its own", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "h1", parentAgentId: "top" },
      { id: "h2", parentAgentId: "h1" },
      { id: "h3", parentAgentId: "h2" },
    ]);
    const engine = limiter(paseo, limits("off", 2));
    expect(await engine.onCreate(hooks("h3", "h2"), paseo)).toBe("archived-depth");
    expect(await engine.onCreate(hooks("h1", "top"), paseo)).toBe("allowed");
  });
});

describe("agents the plugin must never touch", () => {
  it("ignores a hand-started agent, which has no parent", async () => {
    const paseo = fakePaseo([topLevel("mine")]);
    expect(await limiter(paseo, limits(5, 2)).onCreate(hooks("mine", null), paseo)).toBe("ignored");
    expect(paseo.archived).toEqual([]);
    expect(paseo.requests).toEqual([]);
    expect(paseo.refreshes).toEqual([]);
  });

  it("never archives an agent that existed before it ran, it only counts them", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `old${n}`, parentAgentId: "top" })),
      { id: "new", parentAgentId: "top" },
    ]);
    await limiter(paseo, limits(5, 2)).onCreate(hooks("new", "top"), paseo);
    expect(paseo.archived).toEqual(["new"]);
    expect(paseo.archived).not.toContain("old1");
  });
});

describe("two helpers started at the same moment", () => {
  it("lets one through and archives the other, never both and never neither", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "a", parentAgentId: "top" },
      { id: "b", parentAgentId: "top" },
    ]);
    const engine = limiter(paseo, limits(5, 2));
    const outcomes = await Promise.all([
      engine.onCreate(hooks("a", "top"), paseo),
      engine.onCreate(hooks("b", "top"), paseo),
    ]);
    outcomes.sort();
    expect(outcomes).toEqual(["allowed", "archived-count"]);
    expect(paseo.archived.length).toBe(1);
    expect(paseo.sent.length).toBe(1);
  });

  it("archives both when the limit is already full for both", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "a", parentAgentId: "top" },
      { id: "b", parentAgentId: "top" },
    ]);
    const engine = limiter(paseo, limits(5, 2));
    const outcomes = await Promise.all([
      engine.onCreate(hooks("a", "top"), paseo),
      engine.onCreate(hooks("b", "top"), paseo),
    ]);
    expect(outcomes.filter((outcome) => outcome === "archived-count")).toHaveLength(2);
  });
});

describe("a helper started while its parent is still being judged", () => {
  it("judges the child's depth from live reads, not from the parent's pending judgment", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      { id: "mid", parentAgentId: "top" },
      { id: "leaf", parentAgentId: "mid" },
    ]);
    let releaseParent: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseParent = resolve;
    });
    let calls = 0;
    const engine = createHelperLimiter({
      getSettings: async () => {
        calls += 1;
        if (calls === 1) await gate; // the parent's judgment is slow
        return limits(5, 1);
      },
    });
    const parentJudged = engine.onCreate(hooks("mid", "top"), paseo);
    // While "mid" is still being judged, it starts a helper of its own.
    const childOutcome = await engine.onCreate(hooks("leaf", "mid"), paseo);
    expect(childOutcome).toBe("archived-depth");
    releaseParent?.();
    expect(await parentJudged).toBe("allowed");
    expect(paseo.archived).toEqual(["leaf"]);
  });
});

describe("archiving fails", () => {
  it("says the helper is still running and keeps counting it", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "stuck", parentAgentId: "top" },
      { id: "next", parentAgentId: "top" },
    ]);
    paseo.failingArchiveFor.add("stuck");
    const engine = limiter(paseo, limits(5, 2));
    expect(await engine.onCreate(hooks("stuck", "top"), paseo)).toBe("count-archive-failed");
    expect(paseo.sent[0]).toMatchObject({
      id: "top",
      text: expect.stringMatching(/could not be archived and is still running/),
    });
    expect(await engine.onCreate(hooks("next", "top"), paseo)).toBe("archived-count");
  });
});

describe("archiving frees a place", () => {
  it("notices a helper archived by anyone, with no hook of its own", async () => {
    const paseo = fakePaseo([
      topLevel("top"),
      ...[1, 2, 3, 4, 5].map((n) => ({ id: `h${n}`, parentAgentId: "top" })),
      { id: "new", parentAgentId: "top" },
    ]);
    const engine = limiter(paseo, limits(5, 2));
    expect(await engine.onCreate(hooks("new", "top"), paseo)).toBe("archived-count");
    await paseo.agents.ref("h5").archive();
    paseo.add({ id: "fresh", parentAgentId: "top" });
    expect(await engine.onCreate(hooks("fresh", "top"), paseo)).toBe("allowed");
  });
});

describe("settings", () => {
  it("waits for the stored values before enforcing anything", async () => {
    const state = await waitForSettings({
      read: () => Promise.resolve({ status: "ready", values: limits("off", "off") }),
    });
    expect(state).toEqual(limits("off", "off"));
  });

  it("falls back to the defaults when the stored values are invalid", async () => {
    const state = await waitForSettings({
      read: () => Promise.resolve({ status: "invalid", revision: "r1", error: "bad values" }),
    });
    expect(state).toEqual(defaultLimits);
  });

  it("falls back to the defaults when the read itself fails", async () => {
    const state = await waitForSettings({
      read: () => Promise.reject(new Error("storage gone")),
    });
    expect(state).toEqual(defaultLimits);
  });
});
