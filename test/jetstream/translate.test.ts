import { describe, expect, it } from "vitest";
import { translate } from "../../src/jetstream/translate";

const TIME_US = 1_700_000_000_000_000; // microseconds
const TIME_MS = 1_700_000_000_000;

function commit(did: string, c: Record<string, unknown>) {
  return { did, time_us: TIME_US, kind: "commit", commit: c };
}

describe("translate", () => {
  it("turns a post create into a post event, dated by observed time (not the record's createdAt)", () => {
    const raw = commit("did:plc:alice", {
      operation: "create",
      collection: "app.bsky.feed.post",
      rkey: "abc",
      record: { $type: "app.bsky.feed.post", text: "hi", createdAt: "2000-01-01T00:00:00Z", langs: ["en"] },
    });
    expect(translate(raw)).toEqual([
      { kind: "post", op: "create", uri: "at://did:plc:alice/app.bsky.feed.post/abc", authorDid: "did:plc:alice", createdAtMs: TIME_MS },
    ]);
  });

  it("turns a like create into a like event keyed by the like record uri", () => {
    const raw = commit("did:plc:liker", {
      operation: "create",
      collection: "app.bsky.feed.like",
      rkey: "lk1",
      record: { $type: "app.bsky.feed.like", subject: { uri: "at://did:plc:author/app.bsky.feed.post/p1", cid: "bafy" } },
    });
    expect(translate(raw)).toEqual([
      { kind: "like", op: "create", recordUri: "at://did:plc:liker/app.bsky.feed.like/lk1", actorDid: "did:plc:liker", subjectUri: "at://did:plc:author/app.bsky.feed.post/p1" },
    ]);
  });

  it("turns a repost create into a repost event", () => {
    const raw = commit("did:plc:rp", {
      operation: "create",
      collection: "app.bsky.feed.repost",
      rkey: "rp1",
      record: { $type: "app.bsky.feed.repost", subject: { uri: "at://did:plc:author/app.bsky.feed.post/p2" } },
    });
    expect(translate(raw)).toEqual([
      { kind: "repost", op: "create", recordUri: "at://did:plc:rp/app.bsky.feed.repost/rp1", actorDid: "did:plc:rp", subjectUri: "at://did:plc:author/app.bsky.feed.post/p2" },
    ]);
  });

  it("reconstructs the record uri on a like delete (no record body present)", () => {
    const raw = commit("did:plc:liker", { operation: "delete", collection: "app.bsky.feed.like", rkey: "lk1" });
    expect(translate(raw)).toEqual([
      { kind: "like", op: "delete", recordUri: "at://did:plc:liker/app.bsky.feed.like/lk1" },
    ]);
  });

  it("turns a post delete into a post delete event", () => {
    const raw = commit("did:plc:alice", { operation: "delete", collection: "app.bsky.feed.post", rkey: "abc" });
    expect(translate(raw)).toEqual([
      { kind: "post", op: "delete", uri: "at://did:plc:alice/app.bsky.feed.post/abc" },
    ]);
  });

  it("ignores non-commit messages, unrelated collections, and updates", () => {
    expect(translate({ did: "did:plc:x", time_us: TIME_US, kind: "identity" })).toEqual([]);
    expect(translate({ did: "did:plc:x", time_us: TIME_US, kind: "account" })).toEqual([]);
    expect(translate(commit("did:plc:x", { operation: "create", collection: "app.bsky.graph.follow", rkey: "f1", record: {} }))).toEqual([]);
    expect(translate(commit("did:plc:x", { operation: "update", collection: "app.bsky.feed.post", rkey: "abc", record: {} }))).toEqual([]);
  });

  it("defensively drops malformed commits rather than throwing", () => {
    expect(translate(null)).toEqual([]);
    expect(translate({})).toEqual([]);
    expect(translate(commit("did:plc:x", { operation: "create", collection: "app.bsky.feed.like", rkey: "lk", record: {} }))).toEqual([]); // no subject.uri
    expect(translate(commit("did:plc:x", { operation: "create", collection: "app.bsky.feed.post", rkey: "" }))).toEqual([]); // empty rkey
  });
});
