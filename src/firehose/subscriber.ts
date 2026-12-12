import WebSocket from "ws";
import { translate } from "../jetstream/translate";
import type { RankerEvent } from "../ranker/events";
import { STALL_THRESHOLD_MS } from "./coverage";

/**
 * Jetstream WebSocket subscriber: streams post/like/repost commits, translates
 * each to ranker events, and hands them to a sink (the tracker). Resilience
 * mirrors the proven firehose service: a fixed reconnect delay plus a watchdog
 * that force-restarts on a silently-dead socket. No cursor — on reconnect we
 * resume at the live head (brief gap, never a replay storm).
 */

const JETSTREAM_DEFAULT =
  "wss://jetstream2.us-east.bsky.network/subscribe" +
  "?wantedCollections=app.bsky.feed.post" +
  "&wantedCollections=app.bsky.feed.like" +
  "&wantedCollections=app.bsky.feed.repost";

const RECONNECT_DELAY_MS = 5_000;
const WATCHDOG_INTERVAL_MS = 30_000;

export interface SubscriberOptions {
  url?: string;
  /** Called for every translated event. */
  onEvent: (event: RankerEvent) => void;
}

export class JetstreamSubscriber {
  private ws: WebSocket | null = null;
  private running = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private readonly url: string;
  private readonly onEvent: (event: RankerEvent) => void;

  /** Observability. */
  events = 0;
  messages = 0;
  lastMessageMs = 0;
  connects = 0;

  constructor(opts: SubscriberOptions) {
    this.url = opts.url ?? JETSTREAM_DEFAULT;
    this.onEvent = opts.onEvent;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
    if (!this.watchdogTimer) this.watchdogTimer = setInterval(() => this.watchdog(), WATCHDOG_INTERVAL_MS);
  }

  stop(): void {
    this.running = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.reconnectTimer = null;
    this.watchdogTimer = null;
    this.disconnect();
  }

  private disconnect(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* already closing */
      }
    }
  }

  private connect(): void {
    if (!this.running || this.ws || this.reconnectTimer) return;
    try {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.on("open", () => {
        if (this.ws !== ws) return;
        this.connects++;
        // Start the silence clock from connection-open so a fresh socket isn't
        // judged stalled by the previous connection's last frame time.
        this.lastMessageMs = Date.now();
        console.log(`[jetstream] connected (#${this.connects})`);
      });
      ws.on("message", (data: WebSocket.RawData) => {
        if (this.ws === ws) this.handleMessage(data);
      });
      ws.on("error", (err: Error) => {
        if (this.ws === ws) console.error("[jetstream] error:", err.message);
      });
      ws.on("close", () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.scheduleReconnect();
      });
    } catch (err) {
      console.error("[jetstream] connect threw:", err);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(delayMs = RECONNECT_DELAY_MS): void {
    if (!this.running || this.ws || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  private handleMessage(data: WebSocket.RawData): void {
    this.messages++;
    this.lastMessageMs = Date.now();
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      return; // malformed frame — skip
    }
    const events = translate(parsed);
    for (const e of events) {
      this.events++;
      this.onEvent(e);
    }
  }

  get activeConnection(): number | null {
    return this.ws?.readyState === WebSocket.OPEN ? this.connects : null;
  }

  /** True when the socket claims OPEN but hasn't delivered a frame in too long.
   *  Pure so the stall rule is unit-testable; jetstream never goes quiet. */
  isStalled(nowMs: number): boolean {
    return this.activeConnection !== null && this.lastMessageMs > 0 && nowMs - this.lastMessageMs > STALL_THRESHOLD_MS;
  }

  /** Catch a socket that died without firing 'close' — either not-open with no
   *  reconnect pending, or OPEN-but-silent past the stall threshold. */
  private watchdog(): void {
    if (!this.running) return;
    const open = this.activeConnection !== null;
    const reconnecting = !!this.reconnectTimer;
    const stalled = this.isStalled(Date.now());
    if ((open && !stalled) || reconnecting) return;
    console.warn(
      stalled
        ? "[jetstream] watchdog: socket OPEN but silent past stall threshold — restarting"
        : "[jetstream] watchdog: socket not open and no reconnect pending — restarting",
    );
    this.disconnect();
    this.scheduleReconnect(0);
  }
}
