import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { JetstreamSubscriber } from "../../src/firehose/subscriber";

/**
 * The stall rule: jetstream is constant-traffic, so an OPEN socket that has
 * gone silent past the threshold is dead even though it never fired 'close'.
 * isStalled is the pure predicate the watchdog acts on.
 */

const NOW = 1_700_000_000_000;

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
