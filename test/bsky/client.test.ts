import { describe, expect, it, vi } from "vitest";
import { mapPostView, searchTop, getTrendingTopics, gatherCandidates, getFeedPosts, gatherFromFeeds } from "../../src/bsky/client";

const INDEXED = "2023-11-14T22:13:20.000Z";
const INDEXED_MS = Date.parse(INDEXED);

function postView(over: Record<string, any> = {}) {
  return {
    uri: "at://did:plc:author/app.bsky.feed.post/p1",
    cid: "bafy",
    author: { did: "did:plc:author", handle: "a.bsky.social" },
    record: { $type: "app.bsky.feed.post", text: "hi", createdAt: "2000-01-01T00:00:00Z", langs: ["en"] },
    likeCount: 12,
    repostCount: 3,
    replyCount: 1,
    indexedAt: INDEXED,
    labels: [{ src: "did:plc:mod", val: "spam" }],
    ...over,
  };
}

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

describe("mapPostView", () => {
  it("maps a hydrated postView to a CandidatePost, dated by indexedAt", () => {
    expect(mapPostView(postView())).toEqual({
      uri: "at://did:plc:author/app.bsky.feed.post/p1",
      authorDid: "did:plc:author",
      createdAtMs: INDEXED_MS,
      likeCount: 12,
      repostCount: 3,
      replyCount: 1,
      langs: ["en"],
      labels: ["spam"],
    });
  });

  it("defaults missing counts/langs/labels and survives sparse views", () => {
    const m = mapPostView({ uri: "at://x/p", author: { did: "did:plc:x" }, indexedAt: INDEXED });
    expect(m).toMatchObject({ likeCount: 0, repostCount: 0, replyCount: 0, langs: [], labels: [] });
  });

  it("returns null for a view missing uri / author / indexedAt", () => {
    expect(mapPostView({ author: { did: "d" }, indexedAt: INDEXED })).toBeNull();
    expect(mapPostView({ uri: "at://x", indexedAt: INDEXED })).toBeNull();
    expect(mapPostView({ uri: "at://x", author: { did: "d" } })).toBeNull();
    expect(mapPostView(null)).toBeNull();
  });
});

describe("searchTop", () => {
  it("calls searchPosts with sort=top + since and maps the results", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse({ posts: [postView(), postView({ uri: "at://x/p2" })] }));
    const since = Date.parse("2023-11-14T00:00:00.000Z");
    const out = await searchTop({ q: "caturday", sinceMs: since, limit: 100 }, fetchFn);

    expect(out).toHaveLength(2);
    expect(out[0]!.uri).toBe("at://did:plc:author/app.bsky.feed.post/p1");
    const url = String(fetchFn.mock.calls[0]![0]);
    expect(url).toContain("/xrpc/app.bsky.feed.searchPosts");
    expect(url).toContain("sort=top");
    expect(url).toContain("q=caturday");
    expect(url).toContain(`since=${encodeURIComponent(new Date(since).toISOString())}`);
  });

  it("returns [] on a non-ok response instead of throwing", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }) as Response);
    expect(await searchTop({ q: "x", sinceMs: 0, limit: 10 }, fetchFn)).toEqual([]);
  });
});

describe("getTrendingTopics", () => {
  it("extracts topic strings from the unspecced response", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ topics: [{ topic: "Caturday" }, { topic: "Election" }], suggested: [{ topic: "Ignored" }] }),
    );
    expect(await getTrendingTopics(fetchFn)).toEqual(["Caturday", "Election"]);
  });
});

describe("getFeedPosts", () => {
  it("maps hydrated feed items (item.post) to candidates", async () => {
    const fetchFn = vi.fn(async (_url: string) =>
      jsonResponse({ feed: [{ post: postView() }, { post: postView({ uri: "at://x/p2" }), reason: { $type: "...#skeletonReasonRepost" } }] }),
    );
    const out = await getFeedPosts("at://feed/whats-hot", 50, fetchFn);
    expect(out.map((c) => c.uri)).toEqual(["at://did:plc:author/app.bsky.feed.post/p1", "at://x/p2"]);
    expect(String(fetchFn.mock.calls[0]![0])).toContain("/xrpc/app.bsky.feed.getFeed");
  });
});

describe("gatherFromFeeds", () => {
  it("unions multiple feeds and dedups by uri", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("feed=at%3A%2F%2Ffeed1")) return jsonResponse({ feed: [{ post: postView({ uri: "at://shared" }) }, { post: postView({ uri: "at://only1" }) }] });
      return jsonResponse({ feed: [{ post: postView({ uri: "at://shared" }) }, { post: postView({ uri: "at://only2" }) }] });
    });
    const out = await gatherFromFeeds(["at://feed1", "at://feed2"], 100, fetchFn);
    expect(out.map((c) => c.uri).sort()).toEqual(["at://only1", "at://only2", "at://shared"]);
  });
});

describe("gatherCandidates", () => {
  it("unions searchTop across trending topics and dedups by uri", async () => {
    const fetchFn = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("getTrendingTopics")) return jsonResponse({ topics: [{ topic: "A" }, { topic: "B" }] });
      if (u.includes("q=A")) return jsonResponse({ posts: [postView({ uri: "at://shared" }), postView({ uri: "at://onlyA" })] });
      if (u.includes("q=B")) return jsonResponse({ posts: [postView({ uri: "at://shared" }), postView({ uri: "at://onlyB" })] });
      return jsonResponse({ posts: [] });
    });
    const out = await gatherCandidates("day", { topicLimit: 5, perTopicLimit: 100, throttleMs: 0 }, fetchFn, () => Date.parse(INDEXED));
    const uris = out.map((c) => c.uri).sort();
    expect(uris).toEqual(["at://onlyA", "at://onlyB", "at://shared"]); // shared deduped
  });
});
