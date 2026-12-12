# skread

A sitewide top-posts feed generator for Bluesky. It ranks posts on the
network over a selectable window (past hour, day, week, or month) and serves
them as AT-Protocol custom feeds you can pin in any Bluesky client.

## How it works

skread ranks by a **memory-bounded firehose engagement tracker** as the primary
source, with a throttled search path as the cold-start seed and fallback.

**Firehose (primary).** A jetstream subscriber streams `app.bsky.feed.post`/
`like`/`repost` commits; the tracker counts likes and reposts per post and ranks
each window by raw weighted engagement (`likes + 2·reposts`), highest first,
without time decay. It stays bounded by evicting un-promoted posts past
a short probation, capping the promoted set, and garbage-collecting past the
month window. State persists to disk so week/month feeds survive restarts. Posts
are dated by jetstream's observed `time_us`, not the spoofable record `createdAt`.

**Search (seed + fallback).** Before the stream warms, and for any window it
hasn't filled yet, skread seeds from `searchPosts?sort=top&since=<window>`
(window-scoped, on `api.bsky.app`; throttled because it hard-403s on bursts).

The legacy time-decayed score (a "hot/rising" ranking) remains available in
the ranking library, but the running feed uses raw weighted engagement:

```
score = log10(1 + likes + 2·reposts) / (ageHours + 2)^gravity[window]
```

The feed generator returns post URIs only; the consuming client hydrates them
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

Use Node.js 22 and pnpm 10, the versions configured in CI. Development and
building require the dev dependencies, including TypeScript and tsx.

```bash
pnpm install --frozen-lockfile
pnpm test       # vitest
pnpm check      # tsc --noEmit
pnpm dev        # boots the server with live reload
```

## Run

Build and start the compiled bundle in production:

```bash
NODE_ENV=production PORT=5054 ./start.sh
# GET /xrpc/app.bsky.feed.getFeedSkeleton?feed=at://<creator-did>/app.bsky.feed.generator/top-day
```

`pnpm dev` runs TypeScript with live reload; `pnpm start` runs TypeScript once
through tsx. A service manager can run `./start.sh`, which changes to the project
directory, builds, and replaces itself with Node. The launcher currently finds
esbuild through pnpm's transitive dependency layout. An explicit build command
and direct esbuild declaration need a separate tooling review. Keep
`node_modules` alongside the bundle because Express and ws remain external
dependencies.
A port conflict exits with `EADDRINUSE`; the service manager handles restarts
without terminating the process already holding the port.

Settings come from the process environment. The app does not load `.env` files.

| Variable | Default | Purpose |
|----------|---------|---------|
| `HOST` | `127.0.0.1` | Bind address; use a reverse proxy for public HTTPS access. |
| `PORT` | `5054` | HTTP listen port. |
| `SKREAD_HOSTNAME` | `skread.skymarshal.blue` | Public hostname used for the endpoint and DID defaults. |
| `SKREAD_PATH_PREFIX` | empty | Leave empty for the supported bare-host setup. |
| `SKREAD_SERVICE_ENDPOINT` | `https://<SKREAD_HOSTNAME>` | Override the public service URL. |
| `SKREAD_SERVICE_DID` | `did:web:<SKREAD_HOSTNAME>` | Override the service identity; keep it a bare-host DID. |
| `SKREAD_FIREHOSE` | `1` | Set to `0` for search-only operation. |
| `SKREAD_STATE_PATH` | `data/firehose-state.json` | Tracker snapshot, relative to the working directory. |
| `SKREAD_DATASET_DIR` | `data/dataset` | Hourly dataset exports, relative to the working directory. |

Keep the state and dataset directories writable and persistent across restarts.

## Deploy (one-time)

The configured public endpoint is `https://skread.skymarshal.blue`, with
`did:web:skread.skymarshal.blue` as the service identity. The Bluesky identity
resolver does not support a path-bearing DID such as `did:web:host:skread`.
Use a dedicated hostname at its root and leave `SKREAD_PATH_PREFIX` empty.

1. Point the hostname at the server and configure HTTPS. For Caddy, proxy the
   host root without stripping a path prefix:

   ```caddyfile
   skread.skymarshal.blue {
       reverse_proxy 127.0.0.1:5054
   }
   ```

2. Start the service and check `/.well-known/did.json`,
   `/xrpc/app.bsky.feed.describeFeedGenerator`, and `/health` on the public host.
   The DID document must identify the same bare-host DID and HTTPS endpoint.
3. Set `BSKY_HANDLE` and `BSKY_PASSWORD` in the environment for the creator
   account, then publish the four feed records:

   ```bash
   SKREAD_DID=did:web:skread.skymarshal.blue node scripts/publish-feeds.mjs
   ```

   The script logs in and creates or updates `top-hour`, `top-day`, `top-week`,
   and `top-month` in that account's repository. Their `did` field points to the
   service DID. Feed URIs use the creator account's DID:
   `at://<creator-did>/app.bsky.feed.generator/top-day`.
   Rerun the script to update published names and descriptions.

For another hostname, set `SKREAD_HOSTNAME` on the running service and use the
matching `SKREAD_DID` when publishing. The publication script uses `SKREAD_DID`,
not `SKREAD_SERVICE_DID`. Only publication needs account credentials; the
running feed reads public AppView and Jetstream data.

## Current limits

The tracker is memory-bounded and retains only a subset of posts. Each feed
keeps up to 100 posts. Search is a throttled fallback and can return incomplete
results. A firehose window takes over only after at least 10 engaged posts and
85% coverage of that window, so week and month feeds need sustained uptime or
a matching coverage file. Jetstream reconnects at the live head without
replaying gaps.
Health reports cache freshness, not complete network coverage.

### Firehose recovery

On the service host, `src/firehose/persistence.ts` saves observed intervals
beside `SKREAD_STATE_PATH` with the suffix `.coverage.json`. A missing or
mismatched file leaves the v1 counts usable while coverage warms from live
events. Rolling back the code requires no conversion. Older versions ignore
the extra file.

Collection retains up to 200,000 recent probationary posts separately from
200,000 promoted posts. When the main index fills, the tracker remembers up
to 10,000 additional records per engagement type. Older overflow records can
lose duplicate and delete tracking.

## License

[MIT](LICENSE).
