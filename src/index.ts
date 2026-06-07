import { RankCache } from "./feed/cache";
import { refreshCache } from "./feed/refresh";
import { createServer } from "./server";
import { gatherCandidates } from "./bsky/client";
import type { Window } from "./ranker/types";
import { PORT, REFRESH_INTERVAL_MS, SERVICE_DID } from "./feed/config";

const cache = new RankCache();
// Per-window candidate source: a top-sorted, window-scoped search across trending
// topics + broad terms, so "top of week/month" actually spans the week/month.
// Broad-terms-only (topicLimit 0): api.bsky.app hard-403s after ~10 rapid
// searchPosts, so the whole refresh must fit a tiny throttled budget — 2 seeds
// x 4 windows = 8 spaced calls. Trending seeds would blow the budget.
const gather = (window: Window) => gatherCandidates(window, { topicLimit: 0, perTopicLimit: 100 });

async function refresh() {
  const res = await refreshCache(cache, gather);
  console.log(`[refresh] ${res.refreshed ? "ok" : "skipped"} — ${res.candidates} candidates`);
}

async function main() {
  // Serve immediately; warm in the background. The per-window gather makes many
  // searchPosts calls and can take longer than the start timeout, and an
  // unwarmed cache returns empty-but-valid skeletons rather than erroring.
  const app = createServer(cache);
  app.listen(PORT, () => {
    console.log(`[skread] feed generator on :${PORT} as ${SERVICE_DID}`);
  });

  void refresh();
  setInterval(refresh, REFRESH_INTERVAL_MS);
}

main().catch((err) => {
  console.error("[skread] fatal:", err);
  process.exit(1);
});
