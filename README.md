# skread

A sitewide top-posts feed generator for Bluesky. It ranks the best posts on the
network over a selectable window — past hour, day, week, or month — and serves
them as AT-Protocol custom feeds you can pin in any Bluesky client.

## How it works

skread does not run a firehose. It builds a candidate set from existing broad
public feeds (the AppView's `getFeed` is public and returns posts already
hydrated with engagement counts), then re-ranks that set with its own scoring:

```
score = log10(1 + likes + 2·reposts) / (ageHours + 2)^gravity[window]
```

- The **log scale** means the first handful of engagements matter far more than
  the next thousand, so a late burst can't easily overpower an organically fast
  post.
- **Per-window gravity** decays steeply for the hour feed and gently for the
  month feed, so each window surfaces genuinely different posts.
- Posts are dated by the AppView's observed `indexedAt`, not the author-claimed
  `createdAt`, which is spoofable.
- A coarse server-side label gate drops the worst categories; per-viewer
  moderation is applied by the consuming AppView when it hydrates the skeleton.

The feed generator returns post URIs only — the consuming client hydrates them
and applies that viewer's blocks, mutes, and labels.

## Layout

| Path | What |
|------|------|
| `src/ranker/scoring.ts` | the pure scoring function |
| `src/ranker/candidates.ts` | rank a hydrated candidate set for a window |
| `src/bsky/client.ts` | read-only public AppView client (`getFeed`, `searchPosts`, trending) |
| `src/feed/` | config, the ranked-cache, and the refresh loop |
| `src/server.ts` | `getFeedSkeleton` / `describeFeedGenerator` / `did:web` / health |
| `src/index.ts` | boot + periodic refresh |
| `src/ranker/engine.ts`, `src/jetstream/` | firehose-counting path — the real-time / long-tail fallback, not wired into v1 |

## Develop

```bash
pnpm install
pnpm test       # vitest
pnpm check      # tsc --noEmit
pnpm dev        # boots the server with live reload
```

## Run

```bash
PORT=5054 pnpm start
# GET /xrpc/app.bsky.feed.getFeedSkeleton?feed=at://<did>/app.bsky.feed.generator/top-day
```

## Deploy (one-time)

1. Serve the service at `https://skread.blue` (Caddy → port 5054); the
   `/.well-known/did.json` route makes `did:web:skread.blue` resolve.
2. Publish the four feed records (`top-hour`/`top-day`/`top-week`/`top-month`)
   to the creator account's repo so they appear and become pinnable. This is the
   only step that needs a Bluesky session.

Author: Luke Steuber · MIT.
