import { describe, expect, it, vi } from "vitest";
import { windowForFeedUri } from "../../src/feed/config";
import { RankCache } from "../../src/feed/cache";
import { refreshCache } from "../../src/feed/refresh";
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
});

describe("refreshCache", () => {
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
