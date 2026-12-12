import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { FirehoseTracker, TrackerSnapshot } from "./tracker";

/**
 * Disk persistence for the tracker so week/month feeds survive restarts. Writes
 * are atomic (temp file + rename) so a crash mid-write can't corrupt the state.
 */

export async function saveState(tracker: FirehoseTracker, path: string, nowMs: number): Promise<void> {
  const snap = tracker.serialize(nowMs);
  // Capture both before yielding. A mismatched pair restores counts only.
  const coverage = tracker.coverage.serialize(nowMs);
  await mkdir(dirname(path), { recursive: true });
  await atomicWrite(path, JSON.stringify(snap));
  await atomicWrite(`${path}.coverage.json`, coverage);
}

async function atomicWrite(path: string, data: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, data, "utf8");
  await rename(tmp, path); // atomic on POSIX
}

/** Load persisted state into the tracker. Returns posts restored (0 if none/unreadable). */
export async function loadState(tracker: FirehoseTracker, path: string, nowMs: number): Promise<number> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return 0; // first run / no state yet
  }
  let snap: TrackerSnapshot;
  try {
    snap = JSON.parse(raw) as TrackerSnapshot;
  } catch {
    return 0; // corrupt — start fresh
  }
  tracker.load(snap, nowMs);
  if (snap.v === 1) {
    try {
      const rawCoverage = await readFile(`${path}.coverage.json`, "utf8");
      tracker.coverage.restore(rawCoverage, snap.savedAtMs, nowMs);
    } catch {
      // Legacy snapshots and missing/corrupt coverage must warm from live events.
    }
  }
  return tracker.size;
}
