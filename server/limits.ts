import { defaultLimits, type LimitsSettings } from "../shared/settings.js";

/** The label Paseo puts on every agent that another agent started. */
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

export type ActiveTurnBehavior = "interrupt" | "steer" | "queue";

/** The smallest part of the Paseo SDK the limiter needs, so tests can fake it. */
export interface LimiterPaseo {
  agents: {
    list(options?: unknown): Promise<ListPage>;
    ref(id: string): {
      archive(): Promise<unknown>;
      refresh(): Promise<{ agent: { id: string; labels?: Record<string, string> } | null } | null>;
      send(text: string, options?: { activeTurnBehavior?: ActiveTurnBehavior }): Promise<void>;
    };
  };
}

export interface ListPage {
  entries: Array<{ agent: { id: string; labels?: Record<string, string>; archivedAt?: string | null } }>;
  pageInfo: { nextCursor?: string | null; hasMore?: boolean };
}

export interface ListRequest {
  includeBackground?: boolean;
  filter?: { labels?: Record<string, string>; includeArchived?: boolean; includeBackground?: boolean };
  sort?: Array<{ key: "status_priority" | "created_at" | "updated_at" | "title" | "archived_at"; direction: "asc" | "desc" }>;
  page?: { limit: number; cursor?: string };
}

// The daemon's fetch_agents request caps a page at 200 entries, and its default
// order is updated_at, so pages must ask for a stable order of their own.
const PAGE_SIZE = 200;
const STABLE_SORT: ListRequest["sort"] = [{ key: "created_at", direction: "asc" }];

function parentFromLabels(labels: Record<string, string> | undefined): string | null {
  const parent = labels?.[PARENT_AGENT_ID_LABEL];
  return typeof parent === "string" && parent ? parent : null;
}

function nextCursor(page: ListPage): string | undefined {
  return page.pageInfo?.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
}

/** The live (not archived) children of one parent, and only those. */
export async function listLiveChildren(paseo: LimiterPaseo, parent: string): Promise<string[]> {
  const live = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      includeBackground: true,
      filter: { labels: { [PARENT_AGENT_ID_LABEL]: parent } },
      sort: STABLE_SORT,
      page: { limit: PAGE_SIZE, cursor },
    } satisfies ListRequest);
    for (const entry of page.entries) {
      if (!entry.agent.archivedAt) live.add(entry.agent.id);
    }
    cursor = nextCursor(page);
  } while (cursor);
  return [...live];
}

export interface SettingsHandle {
  read(): Promise<
    { status: "ready"; values: LimitsSettings } | { status: "invalid"; revision: string; error: string }
  >;
  subscribe?(
    listener: (
      state:
        | { status: "ready"; values: LimitsSettings }
        | { status: "invalid"; revision: string; error: string },
    ) => void | Promise<void>,
  ): () => void;
}

/**
 * Reads the stored settings once and waits for them, so no creation is judged against
 * the defaults while a user's own choice is still being loaded. If the stored values are
 * invalid, or the read fails, the documented defaults apply and the reason is logged.
 */
export async function waitForSettings(handle: SettingsHandle): Promise<LimitsSettings> {
  try {
    const state = await handle.read();
    if (state.status === "ready") return state.values;
    console.error(`helper-limits: settings are invalid (${state.error}); using the defaults`);
  } catch (error) {
    console.error("helper-limits: reading settings failed; using the defaults:", error);
  }
  return defaultLimits;
}

export type CreateOutcome =
  | "ignored"
  | "allowed"
  | "not-judged"
  | "archived-count"
  | "archived-depth"
  | "count-archive-failed"
  | "depth-archive-failed";

export interface HookAgent {
  id: string;
  parentAgentId: string | null;
}

export interface LimiterDeps {
  getSettings(): Promise<LimitsSettings>;
}

function countMessage(agentId: string, live: number, max: number, archived: boolean): string {
  const limit = `you already have ${live} live helpers and the limit is ${max}`;
  if (archived) {
    return `Helper limits: ${agentId} was archived as soon as it started because ${limit}; archive a helper you are done with before starting another.`;
  }
  return `Helper limits: ${agentId} is over ${limit}, could not be archived and is still running; do not start another copy of it, and archive a helper you are done with.`;
}

function depthMessage(agentId: string, depth: number, max: number, archived: boolean): string {
  const limit = `helpers may nest at most ${max} level${max === 1 ? "" : "s"} deep and it would be level ${depth} or deeper`;
  if (archived) {
    return `Helper limits: ${agentId} was archived as soon as it started because ${limit}; do the work yourself or inside a helper you already have.`;
  }
  return `Helper limits: ${agentId} is beyond ${limit}, could not be archived and is still running; do not start another copy of it, and do the work yourself or inside a helper you already have.`;
}

export function createHelperLimiter(deps: LimiterDeps) {
  // One promise chain per parent, so two helpers started at the same moment are judged
  // one after the other: never both allowed, never both archived when one place is left.
  const locks = new Map<string, Promise<unknown>>();

  function withLock(parent: string, run: () => Promise<CreateOutcome>): Promise<CreateOutcome> {
    const previous = locks.get(parent) ?? Promise.resolve();
    const next = previous.then(run, run);
    locks.set(parent, next);
    return next.finally(() => {
      if (locks.get(parent) === next) locks.delete(parent);
    });
  }

  /**
   * The nesting depth of the parent: how many agents stand above it, read live one
   * agent at a time. Stops as soon as the given limit can decide the answer, at a
   * missing agent, or at a cycle. A detached agent has no parent label, so it counts
   * as top level from the moment it is detached.
   */
  async function depthOf(paseo: LimiterPaseo, parent: string, maxDepth: number): Promise<number> {
    const seen = new Set<string>();
    let current: string | null = parent;
    let depth = 0;
    while (current && !seen.has(current)) {
      seen.add(current);
      const result: { agent: { id: string; labels?: Record<string, string> } | null } | null =
        await paseo.agents.ref(current).refresh();
      const next: string | null = result?.agent ? parentFromLabels(result.agent.labels) : null;
      if (!next || seen.has(next)) return depth;
      depth += 1;
      if (depth >= maxDepth) return depth; // already too deep; stop reading
      current = next;
    }
    return depth;
  }

  return {
    /** Runs after a helper is created; never touches agents without a parent. */
    async onCreate(agent: HookAgent, paseo: LimiterPaseo): Promise<CreateOutcome> {
      const parent = agent.parentAgentId;
      if (!parent) return "ignored";
      return withLock(parent, async () => {
        const settings = await deps.getSettings();
        const maxLive = settings.maxLiveHelpers;
        const maxDepth = settings.maxDepth;
        let liveCount = 0;
        let parentDepth = 0;
        try {
          // Each limit reads only what it needs; both off reads nothing at all.
          if (maxLive !== "off") {
            const live = await listLiveChildren(paseo, parent);
            liveCount = live.filter((id) => id !== agent.id).length;
          }
          if (maxDepth !== "off") parentDepth = await depthOf(paseo, parent, maxDepth);
        } catch (error) {
          console.error(`helper-limits: ${agent.id} could not be judged; it is left running:`, error);
          return "not-judged";
        }
        const overDepth = maxDepth !== "off" && parentDepth >= maxDepth;
        const overCount = maxLive !== "off" && liveCount + 1 > maxLive;
        if (!overDepth && !overCount) return "allowed";
        let archived = true;
        try {
          await paseo.agents.ref(agent.id).archive();
        } catch (error) {
          archived = false;
          console.error(`helper-limits: archiving ${agent.id} failed:`, error);
        }
        const message = overDepth
          ? depthMessage(agent.id, parentDepth + 1, maxDepth as number, archived)
          : countMessage(agent.id, liveCount, maxLive as number, archived);
        try {
          // Queued, not sent: the parent is mid-turn when it starts a helper, and a
          // plain send would interrupt that turn.
          await paseo.agents.ref(parent).send(message, { activeTurnBehavior: "queue" });
        } catch (error) {
          console.error(`helper-limits: telling ${parent} failed:`, error);
        }
        if (overDepth) return archived ? "archived-depth" : "depth-archive-failed";
        return archived ? "archived-count" : "count-archive-failed";
      });
    },
  };
}
