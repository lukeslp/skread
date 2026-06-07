import type { CandidatePost } from "../ranker/candidates";
import { rankCandidates } from "../ranker/candidates";
import { WINDOWS, type Window } from "../ranker/types";
import { BLOCKED_LABELS, TOP_K } from "./config";
import type { RankCache } from "./cache";

export interface RefreshResult {
  candidates: number;
  refreshed: boolean;
}

/**
 * Re-rank every window and update the cache. `gather` is per-window so each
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
    let candidates: CandidatePost[] = [];
    try {
      candidates = await gather(window);
    } catch {
      candidates = [];
    }
    if (candidates.length === 0) continue; // leave this window's last-known ranking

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
