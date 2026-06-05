import type { RankerEvent } from "../ranker/events";

/**
 * Translate one raw Jetstream message into zero or more normalized ranker
 * events. Pure and defensive: anything unrecognized or malformed yields [],
 * never a throw, because this runs in the hot path on untrusted network input.
 *
 * Design choice: a post's createdAtMs comes from Jetstream's observed `time_us`,
 * NOT the post record's own `createdAt`. The record field is author-controlled
 * and trivially spoofable (set it to "now" to look forever fresh, or far past to
 * dodge a window); the observed time is not. Ranking by observed time defeats
 * that class of age-gaming.
 *
 * Jetstream collections we care about:
 *   app.bsky.feed.post   — the rankable items
 *   app.bsky.feed.like   — engagement (subject.uri points at the post)
 *   app.bsky.feed.repost — engagement
 */

const POST = "app.bsky.feed.post";
const LIKE = "app.bsky.feed.like";
const REPOST = "app.bsky.feed.repost";

function atUri(did: string, collection: string, rkey: string): string {
  return `at://${did}/${collection}/${rkey}`;
}

export function translate(raw: unknown): RankerEvent[] {
  if (!raw || typeof raw !== "object") return [];
  const msg = raw as Record<string, any>;
  if (msg.kind !== "commit") return [];

  const did: unknown = msg.did;
  const timeUs: unknown = msg.time_us;
  const commit = msg.commit;
  if (typeof did !== "string" || !commit || typeof commit !== "object") return [];

  const { operation, collection, rkey, record } = commit as Record<string, any>;
  if (typeof rkey !== "string" || rkey === "") return [];
  if (collection !== POST && collection !== LIKE && collection !== REPOST) return [];
  if (operation !== "create" && operation !== "delete") return []; // ignore updates

  // Deletes carry no record body; the record uri is rebuildable from did+rkey.
  if (operation === "delete") {
    if (collection === POST) return [{ kind: "post", op: "delete", uri: atUri(did, POST, rkey) }];
    if (collection === LIKE) return [{ kind: "like", op: "delete", recordUri: atUri(did, LIKE, rkey) }];
    return [{ kind: "repost", op: "delete", recordUri: atUri(did, REPOST, rkey) }];
  }

  // create
  if (collection === POST) {
    const createdAtMs = typeof timeUs === "number" ? Math.floor(timeUs / 1000) : NaN;
    if (!Number.isFinite(createdAtMs)) return [];
    return [{ kind: "post", op: "create", uri: atUri(did, POST, rkey), authorDid: did, createdAtMs }];
  }

  // like / repost create — need the subject post uri
  const subjectUri: unknown = record?.subject?.uri;
  if (typeof subjectUri !== "string" || !subjectUri.startsWith("at://")) return [];
  const kind = collection === LIKE ? "like" : "repost";
  return [{ kind, op: "create", recordUri: atUri(did, collection, rkey), actorDid: did, subjectUri }];
}
