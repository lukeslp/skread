import { WINDOW_MS, type Window } from "../ranker/types";

/** The subscriber restarts an open socket after this much silence. */
export const STALL_THRESHOLD_MS = 60_000;

type Interval = [startMs: number, lastEventMs: number];

/** Only translated events on the same live connection can extend an interval.
 *  The end of the last interval is the latest processed event time. */
export class StreamCoverage {
  private intervals: Interval[] = [];
  private connection: number | null = null;

  observe(nowMs: number, connection: number): void {
    const last = this.intervals.at(-1);
    if (last && nowMs < last[1]) return;
    if (last && this.connection === connection && nowMs - last[1] <= STALL_THRESHOLD_MS) {
      last[1] = nowMs;
    } else {
      this.intervals.push([nowMs, nowMs]);
      this.connection = connection;
    }
  }

  coveredMs(window: Window, nowMs: number, connection: number | null): number {
    const last = this.intervals.at(-1);
    if (!last || connection === null || connection !== this.connection) return 0;
    if (nowMs < last[1] || nowMs - last[1] > STALL_THRESHOLD_MS) return 0;
    const cutoff = nowMs - WINDOW_MS[window];
    let total = 0;
    for (const [start, end] of this.intervals) {
      if (end > cutoff) total += end - Math.max(start, cutoff);
    }
    return total;
  }

  serialize(savedAtMs: number): string {
    this.intervals = this.intervals.filter(([, end]) => end >= savedAtMs - WINDOW_MS.month);
    return JSON.stringify({ savedAtMs, intervals: this.intervals });
  }

  restore(raw: string, savedAtMs: number, nowMs: number): void {
    const data = JSON.parse(raw);
    if (data?.savedAtMs !== savedAtMs || !Number.isFinite(savedAtMs) || savedAtMs > nowMs) return;
    if (!Array.isArray(data.intervals)) return;
    const intervals: Interval[] = [];
    let previous = 0;
    for (const row of data.intervals) {
      if (!Array.isArray(row) || row.length !== 2) return;
      const [start, end] = row;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < previous || end < start || end > savedAtMs) return;
      if (end >= nowMs - WINDOW_MS.month) intervals.push([start, end]);
      previous = end;
    }
    this.intervals = intervals;
    this.connection = null; // require a new event and never bridge the restart
  }
}
