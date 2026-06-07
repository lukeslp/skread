import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { FirehoseTracker, TrackerSnapshot } from "./tracker";

/**
 * Disk persistence for the tracker so week/month feeds survive restarts. Writes
 * are atomic (temp file + rename) so a crash mid-write can't corrupt the state.
 */

export async function saveState(tracker: FirehoseTracker, path: string, nowMs: number): Promise<void> {
  const snap = tracker.serialize(nowMs);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(snap), "utf8");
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
  return tracker.size;
}
