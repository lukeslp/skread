import type { CandidatePost } from "../ranker/candidates";
import { rankCandidates } from "../ranker/candidates";
import { WINDOWS, WINDOW_MS, type Window } from "../ranker/types";
import type { FirehoseTracker } from "../firehose/tracker";
import { BLOCKED_LABELS, TOP_K, MIN_FIREHOSE_POSTS, FIREHOSE_COVERAGE } from "./config";
import type { RankCache } from "./cache";

export interface RefreshResult {
  candidates: number;
  refreshed: boolean;
}

/**
 * Re-rank windows without firehose coverage. `gather` is per-window so each
 * window draws a candidate set scoped to its own time range (searchPosts with
 * sort=top + since=<window>), rather than re-ranking one shallow, recency-biased
 * pool for all four — which made "top of week/month" really "top of the last few
 * hours". Windows are ranked by raw engagement ("Top", sorted high-to-low).
 *
 * A window that gathers nothing (or throws) is skipped, keeping its last-known
 * ranking rather than blanking out. `candidates` is the count of distinct posts
 * seen across all windows this refresh.
 */
export async function refreshCache(
  cache: RankCache,
  gather: (window: Window) => Promise<CandidatePost[]>,
  now: () => number = Date.now,
): Promise<RefreshResult> {
  const seen = new Set<string>();
  let refreshed = false;

  for (const window of WINDOWS) {
    if (cache.hasFirehose(window)) continue;
    let candidates: CandidatePost[] = [];
    try {
      candidates = await gather(window);
    } catch {
      candidates = [];
    }
    // A firehose snapshot may have taken over while search was in flight.
    if (candidates.length === 0 || cache.hasFirehose(window)) continue;

    const ranked = rankCandidates(candidates, window, now(), {
      limit: TOP_K,
      blockedLabels: BLOCKED_LABELS,
      sort: "engagement",
    });
    cache.set(window, ranked, now());
    for (const c of candidates) seen.add(c.uri);
    refreshed = true;
  }

  return { candidates: seen.size, refreshed };
}

/**
 * Push the firehose tracker's rankings into the served cache, per window. A
 * window only takes over from the search seed once it has enough engaged posts.
 * No server-side label gate here (jetstream commits carry no moderation labels);
 * the consuming AppView applies per-viewer moderation when it hydrates the
 * skeleton, which is the real protection either way.
 */
export function snapshotToCache(
  cache: RankCache,
  tracker: FirehoseTracker,
  connection: number | null,
  nowMs: number,
): void {
  for (const window of WINDOWS) {
    const coverageMs = tracker.coverage.coveredMs(window, nowMs, connection);
    const eligible = coverageMs >= WINDOW_MS[window] * FIREHOSE_COVERAGE &&
      tracker.windowSize(window, nowMs) >= MIN_FIREHOSE_POSTS;
    cache.setFirehose(window, eligible ? tracker.topK(window, TOP_K, nowMs) : null, nowMs);
  }
}
