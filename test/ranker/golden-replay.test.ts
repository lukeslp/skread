import { describe, expect, it } from "vitest";
import { RankingEngine } from "../../src/ranker/engine";
import type { RankerEvent } from "../../src/ranker/events";

/**
 * GATE G1 — golden-log replay. A fixed, hand-derivable scenario replayed
 * through the engine with a frozen clock, asserting the exact ordered top-K per
 * window. Built deterministically (explicit loops, no randomness, no wall
 * clock) so every expected output below is verifiable on paper from the scoring
 * formula. If this test changes, the diff must be reviewed by a human.
 *
 * Scenario (NOW frozen), unique-account counts after all events:
 *   p/viral  : created 3h ago, 30 distinct likers + 5 reposters  (eng 40)
 *   p/fresh  : created 20m ago, 3 distinct likers                 (eng 3)
 *   p/steady : created 45m ago, 5 likers then 1 unlike            (eng 4)
 *   p/whale  : created 45m ago, 8 likes all from ONE account      (eng 1)  <- gaming attempt
 *   p/old    : created 5d ago, 40 distinct likers                 (eng 40)
 *   p/ghost  : never created; receives an orphan like             (dropped)
 *   plus one redelivered like on p/viral (must not double-count).
 */

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function buildLog(): RankerEvent[] {
  const ev: RankerEvent[] = [];
  const create = (uri: string, ageMs: number) =>
    ev.push({ kind: "post", op: "create", uri, authorDid: `did:plc:author-${uri}`, createdAtMs: NOW - ageMs });
  const like = (rec: string, actor: string, subject: string) =>
    ev.push({ kind: "like", op: "create", recordUri: rec, actorDid: actor, subjectUri: subject });
  const repost = (rec: string, actor: string, subject: string) =>
    ev.push({ kind: "repost", op: "create", recordUri: rec, actorDid: actor, subjectUri: subject });

  create("at://p/viral", 3 * HOUR);
  create("at://p/fresh", 20 * MIN);
  create("at://p/steady", 45 * MIN);
  create("at://p/whale", 45 * MIN);
  create("at://p/old", 5 * DAY);

  // viral: 30 distinct likers + 5 distinct reposters
  for (let i = 0; i < 30; i++) like(`at://l/v${i}`, `did:plc:vu${i}`, "at://p/viral");
  for (let i = 0; i < 5; i++) repost(`at://r/v${i}`, `did:plc:vr${i}`, "at://p/viral");
  // redelivery of one viral like — must be ignored (idempotency)
  like("at://l/v0", "did:plc:vu0", "at://p/viral");

  // fresh: 3 distinct likers
  for (let i = 0; i < 3; i++) like(`at://l/f${i}`, `did:plc:fu${i}`, "at://p/fresh");

  // steady: 5 distinct likers, then one unlikes -> 4
  for (let i = 0; i < 5; i++) like(`at://l/s${i}`, `did:plc:su${i}`, "at://p/steady");
  ev.push({ kind: "like", op: "delete", recordUri: "at://l/s4" });

  // whale: 8 like records, ALL from the same account -> 1 unique liker
  for (let i = 0; i < 8; i++) like(`at://l/w${i}`, "did:plc:whale", "at://p/whale");

  // old: 40 distinct likers
  for (let i = 0; i < 40; i++) like(`at://l/o${i}`, `did:plc:ou${i}`, "at://p/old");

  // orphan: like for a post never created -> dropped
  like("at://l/g0", "did:plc:gu0", "at://p/ghost");

  return ev;
}

function replay(): RankingEngine {
  const e = new RankingEngine();
  for (const event of buildLog()) e.apply(event);
  return e;
}

const uris = (e: RankingEngine, w: Parameters<RankingEngine["topK"]>[0]) =>
  e.topK(w, 10, NOW).map((r) => r.uri);

describe("golden-log replay (gate G1)", () => {
  it("produces the exact day-window ranking (organic beats the whale, old is out of window)", () => {
    expect(uris(replay(), "day")).toEqual([
      "at://p/viral",
      "at://p/fresh",
      "at://p/steady",
      "at://p/whale",
    ]);
  });

  it("produces the exact hour-window ranking (viral and old aged out)", () => {
    expect(uris(replay(), "hour")).toEqual(["at://p/fresh", "at://p/steady", "at://p/whale"]);
  });

  it("includes the 5-day-old post only in week/month, never in hour/day", () => {
    const e = replay();
    expect(uris(e, "hour")).not.toContain("at://p/old");
    expect(uris(e, "day")).not.toContain("at://p/old");
    expect(uris(e, "week")).toContain("at://p/old");
    const month = uris(e, "month");
    expect(month).toContain("at://p/old");
    expect(month[0]).toBe("at://p/viral"); // still the strongest post overall
    expect(month.at(-1)).toBe("at://p/old"); // gentle decay, but lowest of the live set
  });

  it("counts unique accounts: redelivery doesn't inflate viral, the whale is worth one like", () => {
    const e = replay();
    expect(e.uniqueLikers("at://p/viral")).toBe(30); // 31 like events, one a redelivery
    expect(e.uniqueReposters("at://p/viral")).toBe(5);
    expect(e.uniqueLikers("at://p/whale")).toBe(1); // 8 events, one account
    expect(e.uniqueLikers("at://p/steady")).toBe(4); // 5 likes minus 1 unlike
  });

  it("never surfaces a post it didn't see created", () => {
    for (const w of ["hour", "day", "week", "month"] as const) {
      expect(uris(replay(), w)).not.toContain("at://p/ghost");
    }
  });
});
