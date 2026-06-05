import { describe, expect, it } from "vitest";
import { rankCandidates, type CandidatePost } from "../../src/ranker/candidates";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function cand(p: Partial<CandidatePost> & { uri: string }): CandidatePost {
  return {
    authorDid: "did:plc:a",
    createdAtMs: NOW - HOUR,
    likeCount: 0,
    repostCount: 0,
    replyCount: 0,
    langs: ["en"],
    labels: [],
    ...p,
  };
}

const uris = (rs: { uri: string }[]) => rs.map((r) => r.uri);

describe("rankCandidates", () => {
  it("ranks by score — more unique likes wins", () => {
    const posts = [
      cand({ uri: "at://lo", likeCount: 5 }),
      cand({ uri: "at://hi", likeCount: 500 }),
    ];
    expect(uris(rankCandidates(posts, "day", NOW))).toEqual(["at://hi", "at://lo"]);
  });

  it("drops posts carrying a blocked moderation label", () => {
    const posts = [
      cand({ uri: "at://clean", likeCount: 10 }),
      cand({ uri: "at://porn", likeCount: 9999, labels: ["porn"] }),
      cand({ uri: "at://takedown", likeCount: 9999, labels: ["!takedown"] }),
    ];
    const ranked = rankCandidates(posts, "day", NOW, { blockedLabels: ["porn", "!takedown", "!hide"] });
    expect(uris(ranked)).toEqual(["at://clean"]);
  });

  it("excludes posts older than the window", () => {
    const posts = [
      cand({ uri: "at://fresh", likeCount: 10, createdAtMs: NOW - HOUR }),
      cand({ uri: "at://old", likeCount: 9999, createdAtMs: NOW - 3 * DAY }),
    ];
    expect(uris(rankCandidates(posts, "day", NOW))).toEqual(["at://fresh"]);
  });

  it("filters by language when a lang is requested", () => {
    const posts = [
      cand({ uri: "at://en", likeCount: 10, langs: ["en"] }),
      cand({ uri: "at://ja", likeCount: 9999, langs: ["ja"] }),
      cand({ uri: "at://multi", likeCount: 50, langs: ["fr", "en"] }),
    ];
    const ranked = rankCandidates(posts, "day", NOW, { lang: "en" });
    expect(uris(ranked)).toEqual(["at://multi", "at://en"]);
  });

  it("respects the limit", () => {
    const posts = Array.from({ length: 10 }, (_, i) => cand({ uri: `at://${i}`, likeCount: i + 1 }));
    expect(rankCandidates(posts, "day", NOW, { limit: 3 })).toHaveLength(3);
  });

  it("drops zero-engagement posts", () => {
    const posts = [cand({ uri: "at://empty", likeCount: 0, repostCount: 0 })];
    expect(rankCandidates(posts, "day", NOW)).toEqual([]);
  });

  it("weights reposts above likes (reuses the scoring core)", () => {
    const posts = [
      cand({ uri: "at://likes", likeCount: 2, repostCount: 0 }),
      cand({ uri: "at://reposts", likeCount: 0, repostCount: 2 }),
    ];
    expect(uris(rankCandidates(posts, "day", NOW))).toEqual(["at://reposts", "at://likes"]);
  });
});
