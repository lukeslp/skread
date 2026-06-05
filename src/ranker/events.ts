/**
 * Normalized engagement events, decoupled from the jetstream wire format. The
 * subscriber translates raw jetstream commits into these; the engine and the
 * golden-log replay both consume them. `tsUs` is jetstream's own microsecond
 * cursor timestamp, carried through so replay never reads a wall clock.
 */

export type RankerEvent =
  | { kind: "post"; op: "create"; uri: string; authorDid: string; createdAtMs: number }
  | { kind: "post"; op: "delete"; uri: string }
  | { kind: "like"; op: "create"; recordUri: string; actorDid: string; subjectUri: string }
  | { kind: "like"; op: "delete"; recordUri: string }
  | { kind: "repost"; op: "create"; recordUri: string; actorDid: string; subjectUri: string }
  | { kind: "repost"; op: "delete"; recordUri: string };
