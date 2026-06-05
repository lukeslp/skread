import { RankCache } from "./feed/cache";
import { refreshCache } from "./feed/refresh";
import { createServer } from "./server";
import { gatherFromFeeds, DEFAULT_FEEDS } from "./bsky/client";
import { PORT, PER_FEED_LIMIT, REFRESH_INTERVAL_MS, SERVICE_DID } from "./feed/config";

const cache = new RankCache();
const gather = () => gatherFromFeeds(DEFAULT_FEEDS, PER_FEED_LIMIT);

async function refresh() {
  const res = await refreshCache(cache, gather);
  console.log(`[refresh] ${res.refreshed ? "ok" : "skipped"} — ${res.candidates} candidates`);
}

async function main() {
  await refresh(); // warm the cache before serving
  setInterval(refresh, REFRESH_INTERVAL_MS);

  const app = createServer(cache);
  app.listen(PORT, () => {
    console.log(`[skread] feed generator on :${PORT} as ${SERVICE_DID}`);
  });
}

main().catch((err) => {
  console.error("[skread] fatal:", err);
  process.exit(1);
});
