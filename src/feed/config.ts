import type { Window } from "../ranker/types";

/**
 * Runtime config, env-overridable. The publisher DID is the did:web of the
 * host (skread.blue); it identifies the feed-generator service and namespaces
 * the published feed records.
 */
export const HOSTNAME = process.env.SKREAD_HOSTNAME ?? "skread.blue";
export const SERVICE_DID = process.env.SKREAD_SERVICE_DID ?? `did:web:${HOSTNAME}`;
export const PORT = Number(process.env.PORT ?? 5054);

/** One feed record per window. The rkey is the public feed identifier. */
export const WINDOW_FEEDS: { rkey: string; window: Window; name: string }[] = [
  { rkey: "top-hour", window: "hour", name: "Top — Past Hour" },
  { rkey: "top-day", window: "day", name: "Top — Past Day" },
  { rkey: "top-week", window: "week", name: "Top — Past Week" },
  { rkey: "top-month", window: "month", name: "Top — Past Month" },
];

const RKEY_TO_WINDOW = new Map(WINDOW_FEEDS.map((f) => [f.rkey, f.window]));

/** Resolve a getFeedSkeleton `feed` AT-URI to the window it ranks, or null. */
export function windowForFeedUri(feedUri: string): Window | null {
  const rkey = feedUri.split("/").pop() ?? "";
  return RKEY_TO_WINDOW.get(rkey) ?? null;
}

/** Coarse server-side decency gate. Per-viewer moderation is still applied by
 *  the consuming AppView; these never enter any skeleton. */
export const BLOCKED_LABELS: readonly string[] = [
  "porn",
  "sexual",
  "nudity",
  "graphic-media",
  "!hide",
  "!takedown",
  "!warn",
];

/** How many posts to keep per window, and how widely to sample candidates. */
export const TOP_K = 100;
export const PER_FEED_LIMIT = 100;
/** Refresh cadence (ms). getFeed is cheap, but 5 min is plenty fresh for a window feed. */
export const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
