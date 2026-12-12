import { describe, expect, it, vi } from "vitest";
import { windowForFeedUri } from "../../src/feed/config";
import { RankCache } from "../../src/feed/cache";
import { refreshCache, snapshotToCache } from "../../src/feed/refresh";
import { FirehoseTracker } from "../../src/firehose/tracker";
import type { CandidatePost } from "../../src/ranker/candidates";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

function cand(uri: string, likeCount: number): CandidatePost {
  return { uri, authorDid: "did:plc:a", createdAtMs: NOW - HOUR, likeCount, repostCount: 0, replyCount: 0, langs: ["en"], labels: [] };
}

describe("windowForFeedUri", () => {
  it("resolves a feed AT-URI to its window by rkey", () => {
    expect(windowForFeedUri("at://did:web:skread.blue/app.bsky.feed.generator/top-day")).toBe("day");
    expect(windowForFeedUri("at://did:web:skread.blue/app.bsky.feed.generator/top-hour")).toBe("hour");
  });
  it("returns null for an unknown feed", () => {
    expect(windowForFeedUri("at://x/app.bsky.feed.generator/nope")).toBeNull();
  });
});

describe("RankCache", () => {
  it("serves a URIs-only skeleton and paginates by offset cursor", () => {
    const c = new RankCache();
    c.set("day", [
      { uri: "at://1", authorDid: "d", score: 3 },
      { uri: "at://2", authorDid: "d", score: 2 },
      { uri: "at://3", authorDid: "d", score: 1 },
    ], NOW);

    const page1 = c.skeleton("day", 2);
    expect(page1.feed).toEqual([{ post: "at://1" }, { post: "at://2" }]);
    expect(page1.cursor).toBe("2");

    const page2 = c.skeleton("day", 2, page1.cursor);
    expect(page2.feed).toEqual([{ post: "at://3" }]);
    expect(page2.cursor).toBeUndefined(); // exhausted
  });

  it("serves an empty but valid skeleton for an unpopulated window", () => {
    expect(new RankCache().skeleton("month", 30)).toEqual({ feed: [] });
  });

  it("keeps the last good snapshot until a stale search seed can refresh", async () => {
    const c = new RankCache();
    c.set("day", [{ uri: "at://stale", authorDid: "d", score: 1 }], NOW - HOUR);
    c.setFirehose("day", [{ uri: "at://last", authorDid: "d", score: 1 }], NOW);
    c.setFirehose("day", null, NOW + 61_000);
    expect(c.skeleton("day", 1).feed).toEqual([{ post: "at://last" }]);
    expect(c.updatedAtMs("day")).toBe(NOW);
    await refreshCache(c, async () => [cand("at://fresh", 2)], () => NOW + 62_000);
    expect(c.skeleton("day", 1).feed).toEqual([{ post: "at://fresh" }]);
  });
});

describe("snapshotToCache", () => {
  it("requires current activity and observed coverage even with enough restored posts", () => {
    const c = new RankCache();
    const t = new FirehoseTracker();
    const savedAtMs = NOW - 6 * 24 * HOUR;
    t.load({
      v: 1, savedAtMs,
      posts: Array.from({ length: 10 }, (_, i) => [`at://old${i}`, "d", savedAtMs, 5, 0, 1]),
    }, NOW);
    const seed = [{ uri: "at://search", authorDid: "d", score: 1 }];
    c.set("week", seed, NOW);
    c.set("hour", seed, NOW);
    for (let i = 0; i < 10; i++) {
      const uri = `at://p${i}`;
      t.apply({ kind: "post", op: "create", uri, authorDid: "d", createdAtMs: NOW });
      t.apply({ kind: "like", op: "create", recordUri: `at://l${i}`, subjectUri: uri, actorDid: "a" });
    }
    for (let at = NOW - HOUR; at <= NOW; at += 60_000) t.coverage.observe(at, 1);
    snapshotToCache(c, t, 1, NOW);
    expect(c.skeleton("week", 1).feed).toEqual([{ post: "at://search" }]);
    expect(c.skeleton("hour", 1).feed).toEqual([{ post: "at://p0" }]);
    snapshotToCache(c, t, 1, NOW + 61_000);
    expect(c.skeleton("hour", 1).feed).toEqual([{ post: "at://search" }]);
    expect(c.updatedAtMs("hour")).toBe(NOW);
  });
});

describe("refreshCache", () => {
  it("skips covered windows and does not overwrite a takeover during search", async () => {
    const c = new RankCache();
    const live = [{ uri: "at://live", authorDid: "d", score: 10 }];
    c.setFirehose("hour", live, NOW);
    c.set("day", [{ uri: "at://seed", authorDid: "d", score: 1 }], NOW - 1);
    const gather = vi.fn(async (window: string) => {
      if (window === "day") c.setFirehose("day", live, NOW);
      return [cand("at://search", 2)];
    });
    await refreshCache(c, gather, () => NOW + 1);
    expect(gather.mock.calls).toEqual([["day"], ["week"], ["month"]]);
    expect(c.skeleton("day", 10).feed).toEqual([{ post: "at://live" }]);
    expect(c.updatedAtMs("day")).toBe(NOW);
    expect(c.skeleton("week", 10).feed).toEqual([{ post: "at://search" }]);

    c.setFirehose("day", null, NOW + 2);
    expect(c.skeleton("day", 10).feed).toEqual([{ post: "at://seed" }]);
    expect(c.updatedAtMs("day")).toBe(NOW - 1);
    expect(c.stalenessMs(NOW + 2)).toBe(3);
  });

  it("ranks every window from the gathered candidates and populates the cache", async () => {
    const c = new RankCache();
    const gather = vi.fn(async () => [cand("at://lo", 5), cand("at://hi", 500)]);
    const res = await refreshCache(c, gather, () => NOW);

    expect(res).toEqual({ candidates: 2, refreshed: true });
    expect(c.skeleton("day", 10).feed).toEqual([{ post: "at://hi" }, { post: "at://lo" }]);
    expect(c.skeleton("hour", 10).feed.length).toBeGreaterThan(0);
  });

  it("keeps the last-known ranking when a refresh gathers nothing (no blanking)", async () => {
    const c = new RankCache();
    await refreshCache(c, async () => [cand("at://keep", 10)], () => NOW);
    const before = c.skeleton("day", 10);

    const res = await refreshCache(c, async () => [], () => NOW + 1000);
    expect(res.refreshed).toBe(false);
    expect(c.skeleton("day", 10)).toEqual(before); // untouched
  });

  it("treats a thrown gather as an empty refresh, not a crash", async () => {
    const c = new RankCache();
    const res = await refreshCache(c, async () => { throw new Error("network down"); }, () => NOW);
    expect(res.refreshed).toBe(false);
  });
});
