import type { RankerEvent } from "../ranker/events";
import type { RankedCandidate } from "../ranker/candidates";
import { REPOST_WEIGHT } from "../ranker/scoring";
import { WINDOW_MS, type Window } from "../ranker/types";
import { StreamCoverage } from "./coverage";

/**
 * Memory-bounded engagement tracker fed by the live jetstream. Unlike the
 * precise RankingEngine (which stores every like/repost record per actor for
 * unique-account dedup — unbounded), this keeps only INTEGER counts per post so
 * it can hold the whole network within a fixed memory budget and persist cheaply.
 *
 * Bounding has three mechanisms:
 *  - probation: a freshly-created post is kept only briefly; if it never crosses
 *    `promoteThreshold` engagements it is evicted (most posts never go viral).
 *  - promotion: a post that crosses the threshold is retained up to the longest
 *    window (month) so week/month feeds are accurate.
 *  - cap: retain up to `maxPosts` promoted posts by engagement and independently
 *    up to `maxPosts` probationary posts by recency.
 *
 * Tradeoff vs RankingEngine: no unique-account dedup (a Bluesky like is already
 * one-per-account at the protocol level) and like/repost deletes are routed via
 * a bounded index. Once full, only recent overflow records are remembered for
 * redelivery and deletes, so older counts can drift slightly high.
 */

interface TrackedPost {
  authorDid: string;
  createdAtMs: number;
  likes: number;
  reposts: number;
  /** True once likes+reposts crossed the promote threshold (kept long-term). */
  promoted: boolean;
}

export interface TrackerOptions {
  /** Engagement (likes + reposts) at which a probation post graduates to long-term. */
  promoteThreshold?: number;
  /** How long an un-promoted post is kept before eviction (ms). */
  probationMs?: number;
  /** Cap per pool at collection time (promoted and probationary). */
  maxPosts?: number;
  /** Hard cap on the main like/repost delete-routing indexes combined. */
  maxIndexEntries?: number;
}

export interface TrackerStats {
  posts: number;
  promoted: number;
  indexEntries: number;
}

export interface RankedPostDetail {
  uri: string;
  authorDid: string;
  likes: number;
  reposts: number;
  score: number;
  createdAtMs: number;
}

/** Compact on-disk form: positional rows keep the snapshot small. */
export interface TrackerSnapshot {
  v: 1;
  savedAtMs: number;
  /** [uri, authorDid, createdAtMs, likes, reposts, promoted(0|1)] */
  posts: [string, string, number, number, number, 0 | 1][];
}

const DEFAULTS: Required<TrackerOptions> = {
  promoteThreshold: 5,
  probationMs: 90 * 60 * 1000, // 90 min
  maxPosts: 200_000,
  maxIndexEntries: 8_000_000,
};

const RECENT_OVERFLOW_LIMIT = 10_000;

export class FirehoseTracker {
  readonly coverage = new StreamCoverage();
  private readonly posts = new Map<string, TrackedPost>();
  /** like-record-uri -> subject post uri, so a delete can be routed. Bounded. */
  private readonly likeIndex = new Map<string, string>();
  private readonly repostIndex = new Map<string, string>();
  private readonly recent = { like: new Map<string, string>(), repost: new Map<string, string>() };
  private readonly opts: Required<TrackerOptions>;

  constructor(opts: TrackerOptions = {}) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  apply(event: RankerEvent): void {
    switch (event.kind) {
      case "post":
        if (event.op === "create") this.onPostCreate(event.uri, event.authorDid, event.createdAtMs);
        else this.posts.delete(event.uri);
        return;
      case "like":
        if (event.op === "create") this.onEngage("like", event.recordUri, event.subjectUri, +1);
        else this.onDisengage("like", event.recordUri);
        return;
      case "repost":
        if (event.op === "create") this.onEngage("repost", event.recordUri, event.subjectUri, +1);
        else this.onDisengage("repost", event.recordUri);
        return;
    }
  }

  private onPostCreate(uri: string, authorDid: string, createdAtMs: number): void {
    if (this.posts.has(uri)) return; // idempotent
    this.posts.set(uri, { authorDid, createdAtMs, likes: 0, reposts: 0, promoted: false });
  }

  private onEngage(kind: "like" | "repost", recordUri: string, subjectUri: string, delta: 1): void {
    const post = this.posts.get(subjectUri);
    if (!post) return; // orphan: engagement for a post we never saw created (pre-start)

    const index = kind === "like" ? this.likeIndex : this.repostIndex;
    const recent = this.recent[kind];
    if (index.has(recordUri) || recent.has(recordUri)) return;

    if (kind === "like") post.likes += delta;
    else post.reposts += delta;

    if (!post.promoted && post.likes + post.reposts >= this.opts.promoteThreshold) post.promoted = true;

    if (this.likeIndex.size + this.repostIndex.size < this.opts.maxIndexEntries) {
      index.set(recordUri, subjectUri);
    } else {
      if (recent.size >= RECENT_OVERFLOW_LIMIT) {
        // Retire the oldest half in a batch to keep insertion amortized O(1).
        for (const uri of recent.keys()) {
          recent.delete(uri);
          if (recent.size <= RECENT_OVERFLOW_LIMIT / 2) break;
        }
      }
      recent.set(recordUri, subjectUri);
    }
  }

  private onDisengage(kind: "like" | "repost", recordUri: string): void {
    const index = kind === "like" ? this.likeIndex : this.repostIndex;
    const recent = this.recent[kind];
    const subjectUri = index.get(recordUri) ?? recent.get(recordUri);
    if (subjectUri === undefined) return; // not indexed (full/evicted) — leave count as-is
    index.delete(recordUri);
    recent.delete(recordUri);
    const post = this.posts.get(subjectUri);
    if (!post) return;
    if (kind === "like") post.likes = Math.max(0, post.likes - 1);
    else post.reposts = Math.max(0, post.reposts - 1);
  }

  /** Top-K post URIs for a window by raw weighted engagement, highest first. */
  topK(window: Window, k: number, nowMs: number): RankedCandidate[] {
    return this.topKDetailed(window, k, nowMs).map((r) => ({ uri: r.uri, authorDid: r.authorDid, score: r.score }));
  }

  /** Like topK but with the underlying counts and post time, for dataset export. */
  topKDetailed(window: Window, k: number, nowMs: number): RankedPostDetail[] {
    const cutoff = nowMs - WINDOW_MS[window];
    const ranked: RankedPostDetail[] = [];
    for (const [uri, post] of this.posts) {
      if (post.createdAtMs < cutoff) continue;
      const score = post.likes + REPOST_WEIGHT * post.reposts;
      if (score > 0) {
        ranked.push({ uri, authorDid: post.authorDid, likes: post.likes, reposts: post.reposts, score, createdAtMs: post.createdAtMs });
      }
    }
    ranked.sort((a, b) => b.score - a.score || (a.uri < b.uri ? -1 : 1));
    return ranked.slice(0, k);
  }

  /**
   * Evict to stay bounded: drop posts past the month window, un-promoted posts
   * past probation, then cap each pool separately.
   * Cleans index rows pointing at evicted posts.
   */
  gc(nowMs: number): void {
    const monthCutoff = nowMs - WINDOW_MS.month;
    const probationCutoff = nowMs - this.opts.probationMs;
    const promoted: [string, TrackedPost][] = [];
    const probation: [string, TrackedPost][] = [];

    for (const entry of this.posts) {
      const [uri, post] = entry;
      const tooOld = post.createdAtMs < monthCutoff;
      const probationExpired = !post.promoted && post.createdAtMs < probationCutoff;
      if (tooOld || probationExpired) this.posts.delete(uri);
      else if (post.promoted) promoted.push(entry);
      else probation.push(entry);
    }

    if (promoted.length > this.opts.maxPosts) {
      promoted.sort(
        (a, b) => a[1].likes + REPOST_WEIGHT * a[1].reposts - (b[1].likes + REPOST_WEIGHT * b[1].reposts),
      );
      for (let i = 0; i < promoted.length - this.opts.maxPosts; i++) this.posts.delete(promoted[i]![0]);
    }
    if (probation.length > this.opts.maxPosts) {
      probation.sort((a, b) => a[1].createdAtMs - b[1].createdAtMs);
      for (let i = 0; i < probation.length - this.opts.maxPosts; i++) this.posts.delete(probation[i]![0]);
    }

    this.pruneIndex(this.likeIndex);
    this.pruneIndex(this.repostIndex);
    this.pruneIndex(this.recent.like);
    this.pruneIndex(this.recent.repost);
  }

  private pruneIndex(index: Map<string, string>): void {
    for (const [recordUri, subjectUri] of index) {
      if (!this.posts.has(subjectUri)) index.delete(recordUri);
    }
  }

  stats(): TrackerStats {
    let promoted = 0;
    for (const p of this.posts.values()) if (p.promoted) promoted++;
    return { posts: this.posts.size, promoted, indexEntries: this.likeIndex.size + this.repostIndex.size };
  }

  /** Count of posts in a window (for cold-start / fallback decisions). */
  windowSize(window: Window, nowMs: number): number {
    const cutoff = nowMs - WINDOW_MS[window];
    let n = 0;
    for (const post of this.posts.values()) if (post.createdAtMs >= cutoff && post.likes + post.reposts > 0) n++;
    return n;
  }

  get size(): number {
    return this.posts.size;
  }

  /** Oldest tracked post time (ms), or null if empty. */
  oldestPostMs(): number | null {
    let oldest: number | null = null;
    for (const post of this.posts.values()) {
      if (oldest === null || post.createdAtMs < oldest) oldest = post.createdAtMs;
    }
    return oldest;
  }

  /** Serialize post counts only (indexes are rebuilt live; old-like deletes after
   *  a reload simply become no-ops). */
  serialize(nowMs: number): TrackerSnapshot {
    const posts: TrackerSnapshot["posts"] = [];
    for (const [uri, p] of this.posts) {
      posts.push([uri, p.authorDid, p.createdAtMs, p.likes, p.reposts, p.promoted ? 1 : 0]);
    }
    return { v: 1, savedAtMs: nowMs, posts };
  }

  /** Restore from a snapshot, dropping anything already past the month window. */
  load(snap: TrackerSnapshot, nowMs: number): void {
    if (snap.v !== 1) return;
    const monthCutoff = nowMs - WINDOW_MS.month;
    for (const [uri, authorDid, createdAtMs, likes, reposts, promoted] of snap.posts) {
      if (createdAtMs < monthCutoff) continue;
      this.posts.set(uri, { authorDid, createdAtMs, likes, reposts, promoted: promoted === 1 });
    }
  }
}
