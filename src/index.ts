import { RankCache } from "./feed/cache";
import { refreshCache } from "./feed/refresh";
import { createServer } from "./server";
import { gatherCandidates } from "./bsky/client";
import { FirehoseTracker } from "./firehose/tracker";
import { JetstreamSubscriber } from "./firehose/subscriber";
import { loadState, saveState } from "./firehose/persistence";
import { exportDataset } from "./firehose/dataset";
import { WINDOWS, WINDOW_MS, type Window } from "./ranker/types";
import {
  PORT, REFRESH_INTERVAL_MS, SERVICE_DID,
  FIREHOSE_ENABLED, STATE_PATH, DATASET_DIR, TOP_K,
  SNAPSHOT_INTERVAL_MS, PERSIST_INTERVAL_MS, GC_INTERVAL_MS, DATASET_INTERVAL_MS,
  MIN_FIREHOSE_POSTS, FIREHOSE_COVERAGE,
} from "./feed/config";

const cache = new RankCache();
const tracker = new FirehoseTracker();

/**
 * Search-based candidate gather (throttled). Two roles now:
 *  - cold-start seed so the feed isn't empty before the firehose warms;
 *  - ongoing fallback for any window the firehose hasn't filled yet (week/month
 *    take real uptime to accumulate from the stream).
 */
const gather = (window: Window) => gatherCandidates(window, { topicLimit: 0, perTopicLimit: 100 });

async function searchRefresh() {
  try {
    const res = await refreshCache(cache, gather);
    console.log(`[search] ${res.refreshed ? "ok" : "skipped"} — ${res.candidates} candidates`);
  } catch (err) {
    console.error("[search] failed:", err);
  }
}

/**
 * Push the firehose tracker's rankings into the served cache, per window. A
 * window only takes over from the search seed once it has enough engaged posts.
 * No server-side label gate here (jetstream commits carry no moderation labels);
 * the consuming AppView applies per-viewer moderation when it hydrates the
 * skeleton, which is the real protection either way.
 */
function snapshotToCache() {
  const now = Date.now();
  const oldest = tracker.oldestPostMs();
  for (const window of WINDOWS) {
    if (tracker.windowSize(window, now) < MIN_FIREHOSE_POSTS) continue; // too few engaged posts
    // Only take over once the stream covers enough of the window's span; until
    // then the search seed (which genuinely spans it) keeps serving.
    const coverageMs = oldest === null ? 0 : now - oldest;
    if (coverageMs < WINDOW_MS[window] * FIREHOSE_COVERAGE) continue;
    cache.set(window, tracker.topK(window, TOP_K, now), now);
  }
}

async function startFirehose() {
  const restored = await loadState(tracker, STATE_PATH, Date.now());
  console.log(`[firehose] restored ${restored} posts from ${STATE_PATH}`);

  const sub = new JetstreamSubscriber({ onEvent: (e) => tracker.apply(e) });
  sub.start();

  setInterval(snapshotToCache, SNAPSHOT_INTERVAL_MS);
  setInterval(() => tracker.gc(Date.now()), GC_INTERVAL_MS);
  setInterval(() => {
    saveState(tracker, STATE_PATH, Date.now()).catch((err) => console.error("[firehose] persist failed:", err));
  }, PERSIST_INTERVAL_MS);
  setInterval(() => {
    exportDataset(tracker, DATASET_DIR, Date.now()).catch((err) => console.error("[dataset] export failed:", err));
  }, DATASET_INTERVAL_MS);
  setInterval(() => {
    const s = sub.events, st = tracker.stats();
    console.log(`[firehose] events=${s} posts=${st.posts} promoted=${st.promoted} idx=${st.indexEntries}`);
  }, 5 * 60 * 1000);
}

async function main() {
  const app = createServer(cache);
  const host = process.env.HOST || '127.0.0.1';
  app.listen(PORT, host, () => {
    console.log(`[skread] feed generator on ${host}:${PORT} as ${SERVICE_DID}`);
  });

  // Seed/fallback via search (also the only source if the firehose is disabled).
  void searchRefresh();
  setInterval(searchRefresh, REFRESH_INTERVAL_MS);

  if (FIREHOSE_ENABLED) {
    startFirehose().catch((err) => console.error("[firehose] start failed:", err));
  }
}

main().catch((err) => {
  console.error("[skread] fatal:", err);
  process.exit(1);
});
