/** The four ranking windows skread exposes. v1 ships "day"; the rest are wired
 *  through the scoring/engine layers so adding them later is config, not code. */
export type Window = "hour" | "day" | "week" | "month";

export const WINDOWS: readonly Window[] = ["hour", "day", "week", "month"] as const;

/** Window length in milliseconds — a post older than this is out of the window. */
export const WINDOW_MS: Record<Window, number> = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
};

/**
 * The engagement a post has accrued, expressed in UNIQUE accounts. The engine
 * is responsible for deduping by actor so these are distinct-account counts,
 * not raw event counts — that is what makes a single account liking N times
 * worth one like (the anti-gaming primitive).
 */
export interface EngagementSnapshot {
  /** Post creation time (ms epoch), from the post record's createdAt. */
  createdAtMs: number;
  /** Count of distinct accounts that currently like the post. */
  uniqueLikers: number;
  /** Count of distinct accounts that currently repost the post. */
  uniqueReposters: number;
}

/** Injectable clock so scoring/ranking are deterministic under test (no Date.now). */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };
