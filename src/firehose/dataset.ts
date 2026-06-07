import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FirehoseTracker } from "./tracker";
import { WINDOWS, type Window } from "../ranker/types";
import { REPOST_WEIGHT } from "../ranker/scoring";

/**
 * Periodic dataset export of the firehose's engagement rankings — the piece the
 * prior anonymized post dataset (lukeslp/bsky-firehose-anonymized-dec-2025)
 * deliberately left out. Two outputs per run:
 *   <dir>/viz/top-<window>.json  — real URIs, drops straight into the D3 viz
 *   <dir>/hf/posts.jsonl         — anonymized (SHA-256 hashed), HuggingFace-ready
 * plus a one-time dataset card + data dictionary under <dir>/hf.
 */

const TOP_N = 200;

/** Match the prior dataset's anonymization: SHA-256, first 16 hex chars. */
function hash16(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 16);
}

interface VizPost {
  rank: number;
  uri: string;
  authorDid: string;
  likes: number;
  reposts: number;
  score: number;
  createdAt: string;
}

export async function exportDataset(tracker: FirehoseTracker, dir: string, nowMs: number): Promise<void> {
  const vizDir = join(dir, "viz");
  const hfDir = join(dir, "hf");
  await mkdir(vizDir, { recursive: true });
  await mkdir(hfDir, { recursive: true });

  const iso = new Date(nowMs).toISOString();
  const hfRows: string[] = [];

  for (const window of WINDOWS) {
    const ranked = tracker.topKDetailed(window, TOP_N, nowMs);
    const posts: VizPost[] = ranked.map((r, i) => ({
      rank: i + 1,
      uri: r.uri,
      authorDid: r.authorDid,
      likes: r.likes,
      reposts: r.reposts,
      score: r.score,
      createdAt: new Date(r.createdAtMs).toISOString(),
    }));

    await writeFile(
      join(vizDir, `top-${window}.json`),
      JSON.stringify(
        {
          metadata: {
            title: `Bluesky Top Posts — ${window}`,
            window,
            generated_at: iso,
            count: posts.length,
            ranking: "weighted engagement (likes + 2*reposts), from the live firehose",
          },
          posts,
        },
        null,
        2,
      ),
      "utf8",
    );

    for (const p of posts) {
      hfRows.push(
        JSON.stringify({
          window,
          rank: p.rank,
          uri_hash: hash16(p.uri),
          author_hash: hash16(p.authorDid),
          likes: p.likes,
          reposts: p.reposts,
          score: p.score,
          created_at: p.createdAt,
          generated_at: iso,
        }),
      );
    }
  }

  await writeFile(join(hfDir, "posts.jsonl"), hfRows.join("\n") + "\n", "utf8");
}
