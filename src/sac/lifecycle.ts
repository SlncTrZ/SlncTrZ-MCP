import {
  SAC_AGENT_ID,
  SacError,
  type SacOwnerActivityEvent,
  type SacOwnerAgent,
  type SacOwnerOverview,
  type SacRetiredAgent,
  type SacStore
} from "./store.js";

export const SAC_DEFAULT_ACTIVITY_LIMIT = 50;
export const SAC_MAX_ACTIVITY_LIMIT = 100;
export const SAC_DEFAULT_AGENT_LIMIT = 512;
export const SAC_MAX_AGENT_LIMIT = 512;

function boundedLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), 1), max);
}

export interface SacLifecycleOverviewOptions {
  readonly activityLimit?: number;
  readonly agentLimit?: number;
  readonly includeRetired?: boolean;
}

export interface SacLifecycleAgentOptions {
  readonly agentLimit?: number;
  readonly includeRetired?: boolean;
}

/** Owner-only SAC lifecycle facade: stats and safe identity retirement. */
export class SacLifecycleManager {
  readonly #store: SacStore;
  readonly #now: () => number;

  constructor(store: SacStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  overview(options: SacLifecycleOverviewOptions = {}): SacOwnerOverview {
    return this.#store.ownerOverview({
      activityLimit: boundedLimit(
        options.activityLimit,
        SAC_DEFAULT_ACTIVITY_LIMIT,
        SAC_MAX_ACTIVITY_LIMIT
      ),
      agentLimit: boundedLimit(options.agentLimit, SAC_DEFAULT_AGENT_LIMIT, SAC_MAX_AGENT_LIMIT),
      includeRetired: options.includeRetired ?? true
    });
  }

  activity(limit: number = SAC_DEFAULT_ACTIVITY_LIMIT): SacOwnerActivityEvent[] {
    return this.#store.ownerActivity(
      boundedLimit(limit, SAC_DEFAULT_ACTIVITY_LIMIT, SAC_MAX_ACTIVITY_LIMIT)
    );
  }

  agents(options: SacLifecycleAgentOptions = {}): SacOwnerAgent[] {
    return this.#store.ownerAgents({
      agentLimit: boundedLimit(options.agentLimit, SAC_DEFAULT_AGENT_LIMIT, SAC_MAX_AGENT_LIMIT),
      includeRetired: options.includeRetired ?? true
    });
  }

  retire(agentId: string): SacRetiredAgent {
    if (!SAC_AGENT_ID.test(agentId)) throw new SacError("sac_invalid_agent_id");
    return this.#store.retireAgent(agentId, this.#now());
  }
}
