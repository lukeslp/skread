import { score, REPOST_WEIGHT } from "./scoring";
import { WINDOW_MS, type Window } from "./types";

/**
 * A post already hydrated by the Bluesky AppView (via searchPosts / getFeed /
 * getPosts). Engagement counts arrive pre-aggregated — and a Bluesky like is
 * one-per-account, so likeCount IS a unique-account count. This is the v1
 * ranking input: no firehose, no per-account dedup, just the numbers the
 * AppView already computed.
 */
export interface CandidatePost {
  uri: string;
  authorDid: string;
  createdAtMs: number;
  likeCount: number;
  repostCount: number;
  replyCount: number;
  langs: string[];
  /** Moderation label values attached to the post by hydration (e.g. "porn", "!takedown"). */
  labels: string[];
}

export interface RankOptions {
  /** Max posts to return. Default 50. */
  limit?: number;
  /** Label values that exclude a post outright (a coarse server-side decency gate;
   *  per-viewer moderation is still applied by the consuming AppView). */
  blockedLabels?: Iterable<string>;
  /** If set, keep only posts whose langs include this BCP-47 code. */
  lang?: string;
  /**
   * Ordering. "score" (default) is the time-decayed Hacker-News-style score —
   * a "hot/rising" feed. "engagement" orders by raw weighted engagement
   * (likes + REPOST_WEIGHT·reposts), highest first, with no log compression or
   * age decay — a true "Top of <window>" board sorted high-to-low.
   */
  sort?: "score" | "engagement";
}

export interface RankedCandidate {
  uri: string;
  authorDid: string;
  score: number;
}

const DEFAULT_LIMIT = 50;

/**
 * Score and order a hydrated candidate set for a window. Filters first (blocked
 * labels, out-of-window, language), then scores with the shared core, drops
 * zero-engagement, and returns the top-K URIs highest-first.
 */
export function rankCandidates(
  posts: CandidatePost[],
  window: Window,
  nowMs: number,
  opts: RankOptions = {},
): RankedCandidate[] {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const blocked = opts.blockedLabels ? new Set(opts.blockedLabels) : null;
  const cutoff = nowMs - WINDOW_MS[window];

  const ranked: RankedCandidate[] = [];
  for (const post of posts) {
    if (post.createdAtMs < cutoff) continue;
    if (opts.lang && !post.langs.includes(opts.lang)) continue;
    if (blocked && post.labels.some((l) => blocked.has(l))) continue;

    const s =
      opts.sort === "engagement"
        ? post.likeCount + REPOST_WEIGHT * post.repostCount
        : score(
            { createdAtMs: post.createdAtMs, uniqueLikers: post.likeCount, uniqueReposters: post.repostCount },
            window,
            nowMs,
          );
    if (s > 0) ranked.push({ uri: post.uri, authorDid: post.authorDid, score: s });
  }

  ranked.sort((a, b) => b.score - a.score || (a.uri < b.uri ? -1 : 1));
  return ranked.slice(0, limit);
}
