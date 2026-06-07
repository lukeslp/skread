import type { CandidatePost } from "../ranker/candidates";
import { WINDOW_MS, type Window } from "../ranker/types";

/**
 * Thin read-only client over the public Bluesky AppView. No auth, no firehose:
 * the v1 candidate source. searchPosts needs a query term, so sitewide breadth
 * comes from seeding searches with the network's own trending topics and
 * unioning the hydrated results — each of which already carries like/repost/
 * reply counts and moderation labels.
 */

// The canonical public AppView. Use api.bsky.app (not public.api.bsky.app):
// the latter 403s app.bsky.feed.searchPosts, which is the window-scoped
// candidate source. api.bsky.app serves getFeed/getPosts/searchPosts/trending
// unauthenticated.
const APPVIEW = "https://api.bsky.app";

/**
 * Evergreen high-frequency terms searched alongside trending topics. Ultra-common
 * words match almost every English post, so a sort=top search over them
 * approximates the network's actual top for the window. (English-skewed — a
 * known v1 limitation.) Kept SHORT on purpose: api.bsky.app hard-403s after
 * ~10 rapid searchPosts calls, so the per-refresh call budget is tiny.
 */
export const BROAD_TERMS: readonly string[] = ["the", "a"];

/** Spacing between searchPosts calls to stay under api.bsky.app's burst limit. */
export const SEARCH_THROTTLE_MS = 2500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Injectable fetch so the network layer is unit-testable. */
export type FetchFn = (url: string) => Promise<Response>;

const defaultFetch: FetchFn = (url) => fetch(url);

/** Map a hydrated AppView postView to our CandidatePost, or null if unusable.
 *  Dated by indexedAt (when the AppView saw it) rather than the author-claimed
 *  record.createdAt, which is spoofable to dodge age-decay. */
export function mapPostView(pv: any): CandidatePost | null {
  if (!pv || typeof pv !== "object") return null;
  const uri: unknown = pv.uri;
  const authorDid: unknown = pv.author?.did;
  const indexedAt: unknown = pv.indexedAt;
  if (typeof uri !== "string" || typeof authorDid !== "string" || typeof indexedAt !== "string") return null;
  const createdAtMs = Date.parse(indexedAt);
  if (!Number.isFinite(createdAtMs)) return null;

  return {
    uri,
    authorDid,
    createdAtMs,
    likeCount: Number(pv.likeCount) || 0,
    repostCount: Number(pv.repostCount) || 0,
    replyCount: Number(pv.replyCount) || 0,
    langs: Array.isArray(pv.record?.langs) ? pv.record.langs.filter((l: unknown) => typeof l === "string") : [],
    labels: Array.isArray(pv.labels)
      ? pv.labels.map((l: any) => l?.val).filter((v: unknown): v is string => typeof v === "string")
      : [],
  };
}

async function getJson(url: string, fetchFn: FetchFn): Promise<any | null> {
  try {
    const res = await fetchFn(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export interface SearchTopParams {
  q: string;
  sinceMs: number;
  limit: number;
}

/** searchPosts with sort=top over a time window; returns hydrated candidates. */
export async function searchTop(params: SearchTopParams, fetchFn: FetchFn = defaultFetch): Promise<CandidatePost[]> {
  const qs = new URLSearchParams({
    q: params.q,
    sort: "top",
    since: new Date(params.sinceMs).toISOString(),
    limit: String(Math.min(Math.max(params.limit, 1), 100)),
  });
  const body = await getJson(`${APPVIEW}/xrpc/app.bsky.feed.searchPosts?${qs}`, fetchFn);
  const posts: unknown = body?.posts;
  if (!Array.isArray(posts)) return [];
  return posts.map(mapPostView).filter((c): c is CandidatePost => c !== null);
}

/** The network's current trending topic strings (public, no auth). */
export async function getTrendingTopics(fetchFn: FetchFn = defaultFetch): Promise<string[]> {
  const body = await getJson(`${APPVIEW}/xrpc/app.bsky.unspecced.getTrendingTopics`, fetchFn);
  const topics: unknown = body?.topics;
  if (!Array.isArray(topics)) return [];
  return topics.map((t: any) => t?.topic).filter((t: unknown): t is string => typeof t === "string" && t.length > 0);
}

/**
 * Broad public feeds used as the v1 candidate source. getFeed is public (no
 * auth), and each item arrives already hydrated with engagement counts and
 * labels — so skread re-ranks these by its own window/decay rather than
 * counting the firehose. "Sitewide" here means the union of these feeds; add
 * more for breadth. (searchPosts would be truly sitewide but requires auth.)
 */
export const DEFAULT_FEEDS: readonly string[] = [
  "at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/whats-hot", // Discover / What's Hot
  "at://did:plc:tenurhgjptubkk5zf5qhi3og/app.bsky.feed.generator/catch-up", // Catch Up (top of last 24h)
];

/** Pull one public feed and map its hydrated items to candidates. */
export async function getFeedPosts(feedUri: string, limit: number, fetchFn: FetchFn = defaultFetch): Promise<CandidatePost[]> {
  const qs = new URLSearchParams({ feed: feedUri, limit: String(Math.min(Math.max(limit, 1), 100)) });
  const body = await getJson(`${APPVIEW}/xrpc/app.bsky.feed.getFeed?${qs}`, fetchFn);
  const feed: unknown = body?.feed;
  if (!Array.isArray(feed)) return [];
  return feed.map((item: any) => mapPostView(item?.post)).filter((c): c is CandidatePost => c !== null);
}

/** Union of several public feeds, deduped by post uri. The no-auth v1 gatherer. */
export async function gatherFromFeeds(
  feedUris: readonly string[],
  perFeedLimit: number,
  fetchFn: FetchFn = defaultFetch,
): Promise<CandidatePost[]> {
  const byUri = new Map<string, CandidatePost>();
  for (const feedUri of feedUris) {
    const posts = await getFeedPosts(feedUri, perFeedLimit, fetchFn);
    for (const c of posts) if (!byUri.has(c.uri)) byUri.set(c.uri, c);
  }
  return [...byUri.values()];
}

export interface GatherOptions {
  /** How many trending topics to seed searches with. */
  topicLimit: number;
  /** searchPosts limit per topic (≤100). */
  perTopicLimit: number;
  /** Delay between searchPosts calls (ms). Defaults to SEARCH_THROTTLE_MS; pass 0 in tests. */
  throttleMs?: number;
}

/**
 * Build a deduped, hydrated candidate set for a window: pull trending topics,
 * run a top-sorted search for each within the window, union by post uri. The
 * caller then ranks the result with rankCandidates. `now` is injected so the
 * since-window is deterministic under test.
 */
export async function gatherCandidates(
  window: Window,
  opts: GatherOptions,
  fetchFn: FetchFn = defaultFetch,
  now: () => number = Date.now,
): Promise<CandidatePost[]> {
  const sinceMs = now() - WINDOW_MS[window];
  // Trending topics for timeliness (only if requested — each costs a call against
  // the tight rate budget) + broad terms for sitewide reach, deduped.
  const topics = opts.topicLimit > 0 ? (await getTrendingTopics(fetchFn)).slice(0, opts.topicLimit) : [];
  const seeds = [...new Set([...topics, ...BROAD_TERMS])];

  const throttleMs = opts.throttleMs ?? SEARCH_THROTTLE_MS;
  const byUri = new Map<string, CandidatePost>();
  for (const q of seeds) {
    if (throttleMs > 0) await sleep(throttleMs); // api.bsky.app 403s on bursts
    const found = await searchTop({ q, sinceMs, limit: opts.perTopicLimit }, fetchFn);
    for (const c of found) if (!byUri.has(c.uri)) byUri.set(c.uri, c);
  }
  return [...byUri.values()];
}
