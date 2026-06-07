import express, { type Express, type Request, type Response } from "express";
import { RankCache } from "./feed/cache";
import { windowForFeedUri, SERVICE_DID, SERVICE_ENDPOINT, WINDOW_FEEDS } from "./feed/config";
import { WINDOWS } from "./ranker/types";

/**
 * The feed-generator HTTP surface. getFeedSkeleton returns URIs only; the
 * consuming AppView hydrates them and applies each viewer's moderation. The
 * skeleton route is wrapped so it can never 5xx — a broken internal state
 * degrades to an empty (valid) feed, because the AppView marks a feed that
 * errors as broken for every user.
 */
export function createServer(cache: RankCache, now: () => number = Date.now): Express {
  const app = express();
  app.disable("x-powered-by");

  // did:web document — identifies this service so the published feed records resolve.
  app.get("/.well-known/did.json", (_req: Request, res: Response) => {
    res.json({
      "@context": ["https://www.w3.org/ns/did/v1"],
      id: SERVICE_DID,
      service: [{ id: "#bsky_fg", type: "BskyFeedGenerator", serviceEndpoint: SERVICE_ENDPOINT }],
    });
  });

  app.get("/xrpc/app.bsky.feed.describeFeedGenerator", (_req: Request, res: Response) => {
    res.json({
      did: SERVICE_DID,
      feeds: WINDOW_FEEDS.map((f) => ({ uri: `at://${SERVICE_DID}/app.bsky.feed.generator/${f.rkey}` })),
    });
  });

  app.get("/xrpc/app.bsky.feed.getFeedSkeleton", (req: Request, res: Response) => {
    try {
      const feed = String(req.query.feed ?? "");
      const window = windowForFeedUri(feed);
      if (!window) {
        // Unknown feed: stay lenient and valid rather than erroring the AppView.
        return res.json({ feed: [] });
      }
      const limit = clampLimit(req.query.limit);
      const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
      return res.json(cache.skeleton(window, limit, cursor));
    } catch {
      return res.json({ feed: [] }); // never 5xx on the AppView's critical path
    }
  });

  app.get("/health", (_req: Request, res: Response) => {
    const windows = Object.fromEntries(
      WINDOWS.map((w) => [w, { skeleton: cache.skeleton(w, 1).feed.length, updatedAt: cache.updatedAtMs(w) }]),
    );
    const staleness = cache.stalenessMs(now());
    res.json({ status: staleness === null ? "warming" : "ok", stalenessMs: staleness, windows });
  });

  return app;
}

function clampLimit(raw: unknown): number {
  const n = typeof raw === "string" ? Number.parseInt(raw, 10) : 30;
  if (!Number.isFinite(n)) return 30;
  return Math.min(Math.max(n, 1), 100);
}
