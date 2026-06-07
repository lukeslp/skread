#!/usr/bin/env node
/**
 * Publish (or update) skread's feed-generator records to the creator account's
 * repo so they become discoverable and pinnable in any Bluesky client.
 *
 * Idempotent: uses com.atproto.repo.putRecord keyed by rkey, so re-running
 * overwrites in place rather than duplicating.
 *
 * Credentials come from the environment, never the file:
 *   BSKY_HANDLE=coolhand.bsky.social BSKY_PASSWORD=... node scripts/publish-feeds.mjs
 *
 * Optional: SKREAD_DID (defaults to the production did:web).
 */

const HANDLE = process.env.BSKY_HANDLE;
const PASSWORD = process.env.BSKY_PASSWORD;
const SERVICE_DID = process.env.SKREAD_DID ?? "did:web:skymarshal.blue:skread";
const ENTRYWAY = "https://bsky.social";

if (!HANDLE || !PASSWORD) {
  console.error("Set BSKY_HANDLE and BSKY_PASSWORD in the environment.");
  process.exit(1);
}

/** rkey must match src/feed/config.ts WINDOW_FEEDS so getFeedSkeleton resolves. */
const FEEDS = [
  {
    rkey: "top-hour",
    displayName: "Top Posts: Past Hour",
    description:
      "The best posts on Bluesky from the past hour, ranked by engagement velocity on a log scale so a fast organic post beats a late pile-on. Refreshed every few minutes.",
  },
  {
    rkey: "top-day",
    displayName: "Top Posts: Past Day",
    description:
      "The best posts on Bluesky from the past day, ranked by likes and reposts with a gentle time decay. Refreshed every few minutes.",
  },
  {
    rkey: "top-week",
    displayName: "Top Posts: Past Week",
    description:
      "The best posts on Bluesky from the past week, ranked by engagement with a slow decay so durable posts surface. Refreshed every few minutes.",
  },
  {
    rkey: "top-month",
    displayName: "Top Posts: Past Month",
    description:
      "The best posts on Bluesky from the past month, ranked by engagement with the gentlest decay so the genuinely big posts stay up. Refreshed every few minutes.",
  },
];

async function xrpc(host, method, body, token) {
  const res = await fetch(`${host}/xrpc/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${method} -> ${res.status} ${JSON.stringify(json)}`);
  }
  return json;
}

/** Resolve the account's real PDS host from its DID document (entryway proxies otherwise). */
function pdsFromSession(session) {
  const svc = session?.didDoc?.service?.find((s) => s.id === "#atproto_pds");
  return svc?.serviceEndpoint ?? ENTRYWAY;
}

async function main() {
  const session = await xrpc(ENTRYWAY, "com.atproto.server.createSession", {
    identifier: HANDLE,
    password: PASSWORD,
  });
  const pds = pdsFromSession(session);
  const createdAt = new Date().toISOString();
  console.log(`Logged in as ${session.handle} (${session.did}) via ${pds}`);
  console.log(`Publishing ${FEEDS.length} feeds for ${SERVICE_DID}\n`);

  for (const f of FEEDS) {
    const out = await xrpc(
      pds,
      "com.atproto.repo.putRecord",
      {
        repo: session.did,
        collection: "app.bsky.feed.generator",
        rkey: f.rkey,
        record: {
          $type: "app.bsky.feed.generator",
          did: SERVICE_DID,
          displayName: f.displayName,
          description: f.description,
          createdAt,
        },
      },
      session.accessJwt,
    );
    console.log(`  ${f.rkey.padEnd(10)} -> ${out.uri}`);
  }

  console.log(`\nDone. Pinnable at:`);
  console.log(`  https://bsky.app/profile/${session.handle}/feed/top-day`);
}

main().catch((err) => {
  console.error("\nFailed:", err.message);
  process.exit(1);
});
