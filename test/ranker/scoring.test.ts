import { describe, expect, it } from "vitest";
import { score } from "../../src/ranker/scoring";
import { WINDOWS, type EngagementSnapshot, type Window } from "../../src/ranker/types";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

function snap(p: Partial<EngagementSnapshot>): EngagementSnapshot {
  return { createdAtMs: NOW, uniqueLikers: 0, uniqueReposters: 0, ...p };
}

describe("score", () => {
  it("is 0 for a post with no engagement", () => {
    for (const w of WINDOWS) {
      expect(score(snap({}), w, NOW)).toBe(0);
    }
  });

  it("is deterministic — no hidden clock reads", () => {
    const s = snap({ uniqueLikers: 10, createdAtMs: NOW - HOUR });
    expect(score(s, "day", NOW)).toBe(score(s, "day", NOW));
  });

  it("decreases monotonically as a post ages, for every window", () => {
    for (const w of WINDOWS) {
      const ages = [0, 1, 6, 24, 72].map((h) => score(snap({ uniqueLikers: 50, createdAtMs: NOW - h * HOUR }), w, NOW));
      for (let i = 1; i < ages.length; i++) {
        expect(ages[i]!).toBeLessThan(ages[i - 1]!);
      }
    }
  });

  it("increases monotonically with engagement, for every window", () => {
    for (const w of WINDOWS) {
      const likes = [1, 10, 100, 1000].map((n) => score(snap({ uniqueLikers: n, createdAtMs: NOW - HOUR }), w, NOW));
      for (let i = 1; i < likes.length; i++) {
        expect(likes[i]!).toBeGreaterThan(likes[i - 1]!);
      }
    }
  });

  it("uses a log scale — marginal gain shrinks as engagement grows (anti-brigade)", () => {
    const at = (n: number) => score(snap({ uniqueLikers: n, createdAtMs: NOW - HOUR }), "day", NOW);
    const lowDelta = at(20) - at(10);
    const highDelta = at(1010) - at(1000);
    expect(highDelta).toBeLessThan(lowDelta);
  });

  it("weights a repost more heavily than a like", () => {
    const oneLike = score(snap({ uniqueLikers: 1, createdAtMs: NOW - HOUR }), "day", NOW);
    const oneRepost = score(snap({ uniqueReposters: 1, createdAtMs: NOW - HOUR }), "day", NOW);
    expect(oneRepost).toBeGreaterThan(oneLike);
  });

  it("decays slower in longer windows (an older post ranks relatively higher in month than hour)", () => {
    const old = snap({ uniqueLikers: 100, createdAtMs: NOW - 48 * HOUR });
    const byWindow = (w: Window) => score(old, w, NOW);
    expect(byWindow("month")).toBeGreaterThan(byWindow("week"));
    expect(byWindow("week")).toBeGreaterThan(byWindow("day"));
    expect(byWindow("day")).toBeGreaterThan(byWindow("hour"));
  });
});
