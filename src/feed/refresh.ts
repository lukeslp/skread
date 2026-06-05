import type { CandidatePost } from "../ranker/candidates";
import { rankCandidates } from "../ranker/candidates";
import { WINDOWS } from "../ranker/types";
import { BLOCKED_LABELS, TOP_K } from "./config";
import type { RankCache } from "./cache";

export interface RefreshResult {
  candidates: number;
  refreshed: boolean;
}

/**
 * Re-rank every window from a freshly gathered candidate set and update the
 * cache. `gather` is injected so this is unit-testable and so the candidate
 * source (getFeed today, searchPosts later) can change without touching the
 * ranking. On an empty/failed gather the cache is left untouched — last-known
 * rankings keep serving rather than blanking out.
 */
export async function refreshCache(
  cache: RankCache,
  gather: () => Promise<CandidatePost[]>,
  now: () => number = Date.now,
): Promise<RefreshResult> {
  let candidates: CandidatePost[] = [];
  try {
    candidates = await gather();
  } catch {
    candidates = [];
  }
  if (candidates.length === 0) return { candidates: 0, refreshed: false };

  for (const window of WINDOWS) {
    const ranked = rankCandidates(candidates, window, now(), {
      limit: TOP_K,
      blockedLabels: BLOCKED_LABELS,
    });
    cache.set(window, ranked, now());
  }
  return { candidates: candidates.length, refreshed: true };
}
