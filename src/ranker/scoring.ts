import type { EngagementSnapshot, Window } from "./types";

/**
 * Post ranking score, in the Reddit/Hacker-News tradition: a log-scaled vote
 * count divided by an age term. Three deliberate choices:
 *
 *  - log10 of the engagement makes the first handful of unique accounts matter
 *    far more than the next thousand. This is the anti-brigade primitive: a
 *    late burst of bought likes cannot overpower an organically fast post.
 *  - the inputs are UNIQUE-account counts (the engine dedups by actor), so one
 *    account liking repeatedly is worth one like.
 *  - per-window gravity: an hour feed decays steeply (fresh-only), a month feed
 *    decays gently (lets a genuinely big post persist).
 */

/** A repost is a stronger signal of worth than a like. */
export const REPOST_WEIGHT = 2;

/** HN-style offset so a brand-new post isn't divided by ~0. In hours. */
export const AGE_OFFSET_HOURS = 2;

/** Decay exponent per window. Higher = steeper age penalty = fresher feed. */
export const GRAVITY: Record<Window, number> = {
  hour: 1.8,
  day: 1.2,
  week: 0.8,
  month: 0.5,
};

const MS_PER_HOUR = 3_600_000;

export function score(snapshot: EngagementSnapshot, window: Window, nowMs: number): number {
  const engagement = snapshot.uniqueLikers + REPOST_WEIGHT * snapshot.uniqueReposters;
  if (engagement <= 0) return 0;

  const ageHours = Math.max(0, (nowMs - snapshot.createdAtMs) / MS_PER_HOUR);
  const numerator = Math.log10(1 + engagement);
  const denominator = Math.pow(ageHours + AGE_OFFSET_HOURS, GRAVITY[window]);
  return numerator / denominator;
}
