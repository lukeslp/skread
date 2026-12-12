import type { RankedCandidate } from "../ranker/candidates";
import { WINDOWS, type Window } from "../ranker/types";
import { REFRESH_INTERVAL_MS } from "./config";

export interface FeedSkeleton {
  feed: { post: string }[];
  cursor?: string;
}

interface Ranking {
  ranked: RankedCandidate[];
  updatedAt: number;
}

/**
 * Holds the latest ranked top-K per window and serves getFeedSkeleton bodies.
 * The store is a rebuildable cache: if a refresh fails it keeps the last-known
 * ranking rather than going blank, and an unpopulated window serves an empty
 * (but valid, 200) skeleton. Skeleton reads never throw.
 */
export class RankCache {
  private readonly search = new Map<Window, Ranking>();
  private readonly firehose = new Map<Window, Ranking & { eligible: boolean }>();

  set(window: Window, ranked: RankedCandidate[], nowMs: number): void {
    this.search.set(window, { ranked, updatedAt: nowMs });
  }

  setFirehose(window: Window, ranked: RankedCandidate[] | null, nowMs: number): void {
    if (ranked !== null) {
      this.firehose.set(window, { ranked, updatedAt: nowMs, eligible: true });
    } else {
      const last = this.firehose.get(window);
      if (last) last.eligible = false;
    }
  }

  hasFirehose(window: Window): boolean {
    return this.firehose.get(window)?.eligible ?? false;
  }

  private selected(window: Window): Ranking | undefined {
    const live = this.firehose.get(window);
    const search = this.search.get(window);
    if (!live) return search;
    // When search has been skipped for a long time, keep the last good
    // snapshot until search refreshes instead of serving a days-old seed.
    if (live.eligible || !search || search.updatedAt < live.updatedAt - REFRESH_INTERVAL_MS) return live;
    return search;
  }

  /** URIs-only skeleton for a window. Supports a simple offset cursor. */
  skeleton(window: Window, limit: number, cursor?: string): FeedSkeleton {
    const all = this.selected(window)?.ranked ?? [];
    const start = parseOffset(cursor);
    const page = all.slice(start, start + limit);
    const feed = page.map((r) => ({ post: r.uri }));
    const nextStart = start + page.length;
    const out: FeedSkeleton = { feed };
    if (nextStart < all.length) out.cursor = String(nextStart);
    return out;
  }

  updatedAtMs(window: Window): number | null {
    return this.selected(window)?.updatedAt ?? null;
  }

  /** Oldest window age in ms (for health). null until every window is populated. */
  stalenessMs(nowMs: number): number | null {
    let oldest = 0;
    for (const w of WINDOWS) {
      const at = this.updatedAtMs(w);
      if (at === null) return null;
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
