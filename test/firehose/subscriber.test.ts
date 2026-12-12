import { describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { JetstreamSubscriber } from "../../src/firehose/subscriber";

const sockets = vi.hoisted(() => [] as WebSocket[]);
vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    default: class extends EventEmitter {
      static CONNECTING = 0;
      static OPEN = 1;
      readyState = 1;
      constructor() {
        super();
        sockets.push(this as unknown as WebSocket);
      }
      close() {} // the test delivers the close event later
    },
  };
});

/**
 * The stall rule: jetstream is constant-traffic, so an OPEN socket that has
 * gone silent past the threshold is dead even though it never fired 'close'.
 * isStalled is the pure predicate the watchdog acts on.
 */

const NOW = 1_700_000_000_000;

it("ignores late events from the socket replaced by the watchdog", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const onEvent = vi.fn();
  const sub = new JetstreamSubscriber({ onEvent });
  try {
    sub.start();
    const first = sockets[0]!;
    first.emit("open");
    vi.advanceTimersByTime(90_001);
    const replacement = sockets[1]!;
    replacement.emit("open");
    first.emit("close");
    first.emit("open");
    vi.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(2);
    expect(sub.connects).toBe(2);
    const frame = JSON.stringify({
      kind: "commit", did: "did:plc:a",
      commit: { operation: "delete", collection: "app.bsky.feed.post", rkey: "p" },
    });
    first.emit("message", frame);
    expect(onEvent).not.toHaveBeenCalled();
    replacement.emit("message", frame);
    expect(onEvent).toHaveBeenCalledTimes(1);
  } finally {
    sub.stop();
    sockets.length = 0;
    vi.useRealTimers();
  }
});

function withFakeSocket(sub: JetstreamSubscriber, readyState: number): void {
  // Reach in for the test: the subscriber only consults readyState.
  (sub as unknown as { ws: { readyState: number } }).ws = { readyState };
}

describe("JetstreamSubscriber.isStalled", () => {
  it("is false with no socket at all", () => {
    const sub = new JetstreamSubscriber({ onEvent: () => {} });
    sub.lastMessageMs = NOW - 10 * 60_000;
    expect(sub.isStalled(NOW)).toBe(false);
  });

  it("is false while OPEN and recently active", () => {
    const sub = new JetstreamSubscriber({ onEvent: () => {} });
    withFakeSocket(sub, WebSocket.OPEN);
    sub.lastMessageMs = NOW - 5_000;
    expect(sub.isStalled(NOW)).toBe(false);
  });

  it("is true while OPEN but silent past the threshold", () => {
    const sub = new JetstreamSubscriber({ onEvent: () => {} });
    withFakeSocket(sub, WebSocket.OPEN);
    sub.lastMessageMs = NOW - 61_000;
    expect(sub.isStalled(NOW)).toBe(true);
  });

  it("is false before the first frame ever arrives (lastMessageMs unset)", () => {
    const sub = new JetstreamSubscriber({ onEvent: () => {} });
    withFakeSocket(sub, WebSocket.OPEN);
    expect(sub.isStalled(NOW)).toBe(false);
  });

  it("is false while CONNECTING regardless of silence (not-open path handles that)", () => {
    const sub = new JetstreamSubscriber({ onEvent: () => {} });
    withFakeSocket(sub, WebSocket.CONNECTING);
    sub.lastMessageMs = NOW - 10 * 60_000;
    expect(sub.isStalled(NOW)).toBe(false);
  });
});
