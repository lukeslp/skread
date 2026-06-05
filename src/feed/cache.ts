import type { RankedCandidate } from "../ranker/candidates";
import { WINDOWS, type Window } from "../ranker/types";

export interface FeedSkeleton {
  feed: { post: string }[];
  cursor?: string;
}

/**
 * Holds the latest ranked top-K per window and serves getFeedSkeleton bodies.
 * The store is a rebuildable cache: if a refresh fails it keeps the last-known
 * ranking rather than going blank, and an unpopulated window serves an empty
 * (but valid, 200) skeleton. Skeleton reads never throw.
 */
export class RankCache {
  private readonly top = new Map<Window, RankedCandidate[]>();
  private readonly updatedAt = new Map<Window, number>();

  set(window: Window, ranked: RankedCandidate[], nowMs: number): void {
    this.top.set(window, ranked);
    this.updatedAt.set(window, nowMs);
  }

  /** URIs-only skeleton for a window. Supports a simple offset cursor. */
  skeleton(window: Window, limit: number, cursor?: string): FeedSkeleton {
    const all = this.top.get(window) ?? [];
    const start = parseOffset(cursor);
    const page = all.slice(start, start + limit);
    const feed = page.map((r) => ({ post: r.uri }));
    const nextStart = start + page.length;
    const out: FeedSkeleton = { feed };
    if (nextStart < all.length) out.cursor = String(nextStart);
    return out;
  }

  updatedAtMs(window: Window): number | null {
    return this.updatedAt.get(window) ?? null;
  }

  /** Oldest window age in ms (for health). null until every window is populated. */
  stalenessMs(nowMs: number): number | null {
    let oldest = 0;
    for (const w of WINDOWS) {
      const at = this.updatedAt.get(w);
      if (at === undefined) return null;
      oldest = Math.max(oldest, nowMs - at);
    }
    return oldest;
  }
}

function parseOffset(cursor?: string): number {
  if (!cursor) return 0;
  const n = Number.parseInt(cursor, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
