import { describe, expect, it } from "vitest";
import { FirehoseTracker } from "../../src/firehose/tracker";
import type { RankerEvent } from "../../src/ranker/events";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const post = (uri: string, createdAtMs = NOW - HOUR, authorDid = "did:plc:a"): RankerEvent => ({
  kind: "post",
  op: "create",
  uri,
  authorDid,
  createdAtMs,
});
const like = (recordUri: string, subjectUri: string): RankerEvent => ({
  kind: "like",
  op: "create",
  recordUri,
  actorDid: "did:plc:liker",
  subjectUri,
});
const repost = (recordUri: string, subjectUri: string): RankerEvent => ({
  kind: "repost",
  op: "create",
  recordUri,
  actorDid: "did:plc:reposter",
  subjectUri,
});
const uris = (rs: { uri: string }[]) => rs.map((r) => r.uri);

describe("FirehoseTracker", () => {
  it("counts likes/reposts and ranks by weighted engagement, high to low", () => {
    const t = new FirehoseTracker();
    t.apply(post("at://lo"));
    t.apply(post("at://hi"));
    t.apply(like("at://l1", "at://lo"));
    for (let i = 0; i < 10; i++) t.apply(like(`at://h${i}`, "at://hi"));
    expect(uris(t.topK("day", 10, NOW))).toEqual(["at://hi", "at://lo"]);
  });

  it("weights reposts above likes (2x)", () => {
    const t = new FirehoseTracker();
    t.apply(post("at://likes"));
    t.apply(post("at://reposts"));
    t.apply(like("at://l1", "at://likes"));
    t.apply(like("at://l2", "at://likes")); // 2 likes -> score 2
    t.apply(repost("at://r1", "at://reposts")); // 1 repost -> score 2
    t.apply(repost("at://r2", "at://reposts")); // 2 reposts -> score 4
    expect(uris(t.topK("day", 10, NOW))).toEqual(["at://reposts", "at://likes"]);
  });

  it("excludes posts outside the window", () => {
    const t = new FirehoseTracker();
    t.apply(post("at://fresh", NOW - HOUR));
    t.apply(post("at://old", NOW - 3 * DAY));
    t.apply(like("at://l1", "at://fresh"));
    t.apply(like("at://l2", "at://old"));
    expect(uris(t.topK("day", 10, NOW))).toEqual(["at://fresh"]);
  });

  it("drops zero-engagement posts from the feed", () => {
    const t = new FirehoseTracker();
    t.apply(post("at://empty"));
    expect(t.topK("day", 10, NOW)).toEqual([]);
  });

  it("routes a like delete to decrement the right post", () => {
    const t = new FirehoseTracker();
    t.apply(post("at://p"));
    t.apply(like("at://l1", "at://p"));
    t.apply(like("at://l2", "at://p"));
    t.apply({ kind: "like", op: "delete", recordUri: "at://l1" });
    expect(t.topK("day", 10, NOW)[0]).toMatchObject({ uri: "at://p", score: 1 });
  });

  it("ignores engagement for posts it never saw created (orphans)", () => {
    const t = new FirehoseTracker();
    t.apply(like("at://l1", "at://unseen"));
    expect(t.topK("day", 10, NOW)).toEqual([]);
    expect(t.size).toBe(0);
  });

  it("evicts un-promoted posts past probation but keeps promoted ones", () => {
    const t = new FirehoseTracker({ promoteThreshold: 3, probationMs: 30 * 60 * 1000 });
    // promoted: 3 likes, created 2h ago
    t.apply(post("at://viral", NOW - 2 * HOUR));
    for (let i = 0; i < 3; i++) t.apply(like(`at://v${i}`, "at://viral"));
    // un-promoted: 1 like, created 2h ago (past 30m probation)
    t.apply(post("at://dud", NOW - 2 * HOUR));
    t.apply(like("at://d1", "at://dud"));
    t.gc(NOW);
    expect(t.size).toBe(1);
    expect(uris(t.topK("week", 10, NOW))).toEqual(["at://viral"]);
  });

  it("caps the tracked set, evicting lowest engagement first", () => {
    const t = new FirehoseTracker({ maxPosts: 2, promoteThreshold: 1 });
    for (const [uri, n] of [["at://a", 1], ["at://b", 5], ["at://c", 3]] as const) {
      t.apply(post(uri));
      for (let i = 0; i < n; i++) t.apply(like(`at://${uri}-${i}`, uri));
    }
    t.gc(NOW);
    expect(t.size).toBe(2);
    expect(uris(t.topK("day", 10, NOW))).toEqual(["at://b", "at://c"]); // "a" (lowest) evicted
  });

  it("survives a serialize/load round-trip", () => {
    const t = new FirehoseTracker();
    t.apply(post("at://p", NOW - HOUR, "did:plc:author"));
    for (let i = 0; i < 4; i++) t.apply(like(`at://l${i}`, "at://p"));
    const snap = t.serialize(NOW);

    const t2 = new FirehoseTracker();
    t2.load(snap, NOW);
    expect(t2.topK("day", 10, NOW)[0]).toMatchObject({ uri: "at://p", authorDid: "did:plc:author", score: 4 });
  });

  it("drops snapshot posts already past the month window on load", () => {
    const t = new FirehoseTracker();
    const snap = {
      v: 1 as const,
      savedAtMs: NOW,
      posts: [["at://old", "did:plc:a", NOW - 40 * DAY, 100, 0, 1]] as [string, string, number, number, number, 0 | 1][],
    };
    t.load(snap, NOW);
    expect(t.size).toBe(0);
  });
});
