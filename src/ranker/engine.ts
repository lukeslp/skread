import type { RankerEvent } from "./events";
import { score } from "./scoring";
import { WINDOW_MS, type Window } from "./types";

interface PostState {
  uri: string;
  authorDid: string;
  createdAtMs: number;
  /** like-record-uri -> liker did. Dedups redelivery and lets a delete decrement. */
  likeRecords: Map<string, string>;
  /** liker did -> how many of their like records we hold. size = unique likers. */
  likerCounts: Map<string, number>;
  repostRecords: Map<string, string>;
  reposterCounts: Map<string, number>;
}

export interface RankedPost {
  uri: string;
  authorDid: string;
  score: number;
}

/**
 * In-memory ranking core. Counts UNIQUE accounts per post (the anti-gaming
 * primitive) from a stream of normalized events, and returns the top-K post
 * URIs for a window. Pure and deterministic: every read takes an explicit
 * `now`, so it is fully replayable and testable. Persistence and the jetstream
 * subscriber wrap this; they never reach inside it.
 */
export class RankingEngine {
  private readonly posts = new Map<string, PostState>();
  /** like-record-uri -> subject post uri, so a bare delete event can be routed. */
  private readonly likeIndex = new Map<string, string>();
  private readonly repostIndex = new Map<string, string>();

  apply(event: RankerEvent): void {
    switch (event.kind) {
      case "post":
        if (event.op === "create") this.onPostCreate(event.uri, event.authorDid, event.createdAtMs);
        else this.onPostDelete(event.uri);
        return;
      case "like":
        if (event.op === "create") this.onEngage("like", event.recordUri, event.actorDid, event.subjectUri);
        else this.onDisengage("like", event.recordUri);
        return;
      case "repost":
        if (event.op === "create") this.onEngage("repost", event.recordUri, event.actorDid, event.subjectUri);
        else this.onDisengage("repost", event.recordUri);
        return;
    }
  }

  private onPostCreate(uri: string, authorDid: string, createdAtMs: number): void {
    if (this.posts.has(uri)) return; // idempotent
    this.posts.set(uri, {
      uri,
      authorDid,
      createdAtMs,
      likeRecords: new Map(),
      likerCounts: new Map(),
      repostRecords: new Map(),
      reposterCounts: new Map(),
    });
  }

  private onPostDelete(uri: string): void {
    // Tombstone: drop the post so it leaves every feed immediately. Dangling
    // engagement-index entries self-clean when their delete arrives, or expire
    // via gc(); they route to a missing post and become no-ops meanwhile.
    this.posts.delete(uri);
  }

  private onEngage(kind: "like" | "repost", recordUri: string, actorDid: string, subjectUri: string): void {
    const index = kind === "like" ? this.likeIndex : this.repostIndex;
    if (index.has(recordUri)) return; // redelivery — already counted

    const post = this.posts.get(subjectUri);
    if (!post) return; // orphan: engagement for a post we never saw created

    index.set(recordUri, subjectUri);
    const records = kind === "like" ? post.likeRecords : post.repostRecords;
    const counts = kind === "like" ? post.likerCounts : post.reposterCounts;
    records.set(recordUri, actorDid);
    counts.set(actorDid, (counts.get(actorDid) ?? 0) + 1);
  }

  private onDisengage(kind: "like" | "repost", recordUri: string): void {
    const index = kind === "like" ? this.likeIndex : this.repostIndex;
    const subjectUri = index.get(recordUri);
    if (subjectUri === undefined) return; // unknown record — already removed or never seen
    index.delete(recordUri);

    const post = this.posts.get(subjectUri);
    if (!post) return;
    const records = kind === "like" ? post.likeRecords : post.repostRecords;
    const counts = kind === "like" ? post.likerCounts : post.reposterCounts;
    const actorDid = records.get(recordUri);
    if (actorDid === undefined) return;
    records.delete(recordUri);
    const remaining = (counts.get(actorDid) ?? 0) - 1;
    if (remaining <= 0) counts.delete(actorDid);
    else counts.set(actorDid, remaining);
  }

  uniqueLikers(uri: string): number {
    return this.posts.get(uri)?.likerCounts.size ?? 0;
  }

  uniqueReposters(uri: string): number {
    return this.posts.get(uri)?.reposterCounts.size ?? 0;
  }

  /** Top-K post URIs for a window, highest score first. */
  topK(window: Window, k: number, nowMs: number): RankedPost[] {
    const cutoff = nowMs - WINDOW_MS[window];
    const ranked: RankedPost[] = [];
    for (const post of this.posts.values()) {
      if (post.createdAtMs < cutoff) continue; // outside the window
      const s = score(
        { createdAtMs: post.createdAtMs, uniqueLikers: post.likerCounts.size, uniqueReposters: post.reposterCounts.size },
        window,
        nowMs,
      );
      if (s > 0) ranked.push({ uri: post.uri, authorDid: post.authorDid, score: s });
    }
    ranked.sort((a, b) => b.score - a.score || (a.uri < b.uri ? -1 : 1));
    return ranked.slice(0, k);
  }

  /** Drop posts older than the longest window, plus their dangling index rows. */
  gc(nowMs: number, maxWindow: Window = "month"): void {
    const cutoff = nowMs - WINDOW_MS[maxWindow];
    for (const [uri, post] of this.posts) {
      if (post.createdAtMs >= cutoff) continue;
      for (const recordUri of post.likeRecords.keys()) this.likeIndex.delete(recordUri);
      for (const recordUri of post.repostRecords.keys()) this.repostIndex.delete(recordUri);
      this.posts.delete(uri);
    }
  }

  /** Number of posts currently tracked (for tests/observability). */
  get size(): number {
    return this.posts.size;
  }
}
