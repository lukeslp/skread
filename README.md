# skread

A sitewide top-posts feed generator for Bluesky. It ranks the best posts on the
network over a selectable window — past hour, day, week, or month — and serves
them as AT-Protocol custom feeds you can pin in any Bluesky client.

## How it works

skread ranks by a **memory-bounded firehose engagement tracker** as the primary
source, with a throttled search path as the cold-start seed and fallback.

**Firehose (primary).** A jetstream subscriber streams `app.bsky.feed.post`/
`like`/`repost` commits; the tracker counts likes and reposts per post and ranks
each window by raw weighted engagement (`likes + 2·reposts`), highest first — a
true "Top of <window>" board. It stays bounded by evicting un-promoted posts past
a short probation, capping the promoted set, and garbage-collecting past the
month window. State persists to disk so week/month feeds survive restarts. Posts
are dated by jetstream's observed `time_us`, not the spoofable record `createdAt`.

**Search (seed + fallback).** Before the stream warms — and for any window it
hasn't filled yet — skread seeds from `searchPosts?sort=top&since=<window>`
(window-scoped, on `api.bsky.app`; throttled because it hard-403s on bursts).

The legacy time-decayed score (a "hot/rising" ranking) remains available:

```
score = log10(1 + likes + 2·reposts) / (ageHours + 2)^gravity[window]
```

The feed generator returns post URIs only — the consuming client hydrates them
and applies that viewer's blocks, mutes, and labels.

## Layout

| Path | What |
|------|------|
| `src/firehose/tracker.ts` | memory-bounded engagement tracker (counts, eviction, top-K, snapshot) |
| `src/firehose/subscriber.ts` | jetstream WebSocket subscriber (reconnect + watchdog) |
| `src/firehose/persistence.ts` | atomic save/load of tracker state |
| `src/firehose/dataset.ts` | periodic engagement dataset export (viz + HuggingFace) |
| `src/ranker/scoring.ts` | the pure scoring function |
| `src/ranker/candidates.ts` | rank a hydrated candidate set for a window (search path) |
| `src/ranker/engine.ts` | precise unique-account counting engine (reference / golden-replay) |
| `src/jetstream/translate.ts` | jetstream commit → normalized ranker event |
| `src/bsky/client.ts` | read-only public AppView client (`getFeed`, `searchPosts`, trending) |
| `src/feed/` | config, the ranked-cache, and the search refresh loop |
| `src/server.ts` | `getFeedSkeleton` / `describeFeedGenerator` / `did:web` / health |
| `src/index.ts` | boot: server + firehose subscriber + snapshot/persist/gc/export loops |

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

skread is hosted under a path on a shared host: `https://skymarshal.blue/skread`.
Caddy strips the `/skread` prefix, so the app still serves from `/`.

1. Caddy: inside the `skymarshal.blue` block, `handle_path /skread/*` →
   `reverse_proxy localhost:5054`. This makes
   `https://skymarshal.blue/skread/.well-known/did.json` resolve, which is how
   `did:web:skymarshal.blue:skread` is looked up.
2. Publish the four feed records (`top-hour`/`top-day`/`top-week`/`top-month`)
   under `did:web:skymarshal.blue:skread` to the creator account's repo so they
   appear and become pinnable. This is the only step that needs a Bluesky session.

To host at a bare host instead (e.g. if `skread.blue` is ever acquired), set
`SKREAD_HOSTNAME=skread.blue` and `SKREAD_PATH_PREFIX=` (empty).

Author: Luke Steuber · MIT.
