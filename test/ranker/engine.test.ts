import { describe, expect, it } from "vitest";
import { RankingEngine } from "../../src/ranker/engine";
import type { RankerEvent } from "../../src/ranker/events";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

function post(uri: string, createdAtMs = NOW - HOUR, authorDid = "did:plc:auth"): RankerEvent {
  return { kind: "post", op: "create", uri, authorDid, createdAtMs };
}
function like(recordUri: string, actorDid: string, subjectUri: string): RankerEvent {
  return { kind: "like", op: "create", recordUri, actorDid, subjectUri };
}
function unlike(recordUri: string): RankerEvent {
  return { kind: "like", op: "delete", recordUri };
}

function feed(engine: RankingEngine): string[] {
  return engine.topK("day", 10, NOW).map((r) => r.uri);
}

describe("RankingEngine", () => {
  it("ranks a post with more unique likers above one with fewer", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/a"));
    e.apply(post("at://p/b"));
    e.apply(like("at://l/1", "did:plc:x1", "at://p/a"));
    e.apply(like("at://l/2", "did:plc:x2", "at://p/a"));
    e.apply(like("at://l/3", "did:plc:y1", "at://p/b"));
    expect(feed(e)).toEqual(["at://p/a", "at://p/b"]);
  });

  // GATE G6 — anti-gaming: N likes from ONE account must not beat N distinct accounts.
  it("counts unique accounts, not raw likes (one account spamming is worth one like)", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/whale"));
    e.apply(post("at://p/organic"));
    // whale: same account likes 5 times via 5 like records
    for (let i = 0; i < 5; i++) e.apply(like(`at://l/w${i}`, "did:plc:whale", "at://p/whale"));
    // organic: 2 distinct accounts
    e.apply(like("at://l/o1", "did:plc:a", "at://p/organic"));
    e.apply(like("at://l/o2", "did:plc:b", "at://p/organic"));
    expect(e.uniqueLikers("at://p/whale")).toBe(1);
    expect(e.uniqueLikers("at://p/organic")).toBe(2);
    expect(feed(e)[0]).toBe("at://p/organic");
  });

  // GATE G3a — unlike decrements.
  it("decrements on unlike", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/a"));
    e.apply(like("at://l/1", "did:plc:x", "at://p/a"));
    expect(e.uniqueLikers("at://p/a")).toBe(1);
    e.apply(unlike("at://l/1"));
    expect(e.uniqueLikers("at://p/a")).toBe(0);
  });

  // GATE G3b — redelivery (same like record twice) must not double-count.
  it("is idempotent on a redelivered like record", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/a"));
    e.apply(like("at://l/1", "did:plc:x", "at://p/a"));
    e.apply(like("at://l/1", "did:plc:x", "at://p/a"));
    expect(e.uniqueLikers("at://p/a")).toBe(1);
  });

  it("never goes negative on a doubled unlike", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/a"));
    e.apply(like("at://l/1", "did:plc:x", "at://p/a"));
    e.apply(unlike("at://l/1"));
    e.apply(unlike("at://l/1"));
    expect(e.uniqueLikers("at://p/a")).toBe(0);
  });

  it("drops engagement for a post it never saw created (orphan)", () => {
    const e = new RankingEngine();
    e.apply(like("at://l/1", "did:plc:x", "at://p/unknown"));
    expect(e.uniqueLikers("at://p/unknown")).toBe(0);
    expect(feed(e)).toEqual([]);
  });

  it("excludes a post older than the requested window", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/fresh", NOW - HOUR));
    e.apply(post("at://p/old", NOW - 48 * HOUR));
    e.apply(like("at://l/1", "did:plc:x", "at://p/old"));
    e.apply(like("at://l/2", "did:plc:y", "at://p/fresh"));
    expect(feed(e)).toEqual(["at://p/fresh"]); // old is outside the "day" window
  });

  it("evicts a post from the feed when it is deleted (tombstone)", () => {
    const e = new RankingEngine();
    e.apply(post("at://p/a"));
    e.apply(like("at://l/1", "did:plc:x", "at://p/a"));
    expect(feed(e)).toEqual(["at://p/a"]);
    e.apply({ kind: "post", op: "delete", uri: "at://p/a" });
    expect(feed(e)).toEqual([]);
  });

  it("respects the k limit and orders by score descending", () => {
    const e = new RankingEngine();
    for (let i = 0; i < 5; i++) {
      e.apply(post(`at://p/${i}`));
      // post i gets i+1 distinct likers
      for (let j = 0; j <= i; j++) e.apply(like(`at://l/${i}-${j}`, `did:plc:u${i}-${j}`, `at://p/${i}`));
    }
    const top3 = e.topK("day", 3, NOW).map((r) => r.uri);
    expect(top3).toEqual(["at://p/4", "at://p/3", "at://p/2"]);
  });
});
