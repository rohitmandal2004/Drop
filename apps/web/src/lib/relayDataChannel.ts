import type { DataChannelLike, SignalingClient } from "@droplink/transfer-protocol";

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    parts.push(String.fromCharCode.apply(null, Array.from(slice)));
  }
  return btoa(parts.join(""));
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

// Stay safely below backend WS_RELAY_RATE_LIMIT_MAX_MSGS (4000 / 10s) even with concurrent ACKs
const MAX_FRAMES_PER_WINDOW = 1600;
const RATE_WINDOW_MS = 10_000;
const VIRTUAL_BACKPRESSURE_BYTES = 16 * 1024 * 1024;

/**
 * Ephemeral direct-relay DataChannel adapter over the signaling WebSocket.
 * Used automatically when WebRTC direct P2P / TURN is blocked by NAT/router firewalls,
 * avoiding any cloud upload or server disk storage.
 * Exposes real WebSocket socket backpressure + rate-limit pacing to prevent dropped chunks.
 */
export class RelayDataChannel implements DataChannelLike {
  readonly sessionId: string;
  readonly remoteDeviceId: string;
  private readonly signaling: SignalingClient;
  private unsub: (() => void) | null = null;
  private closed = false;
  private readonly sentTimestamps: number[] = [];
  private drainTimer: ReturnType<typeof setTimeout> | null = null;

  bufferedAmountLowThreshold = 0;
  binaryType = "arraybuffer";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onopen: ((ev: any) => unknown) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onclose: ((ev: any) => unknown) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((ev: any) => unknown) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: ((ev: any) => unknown) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onbufferedamountlow: ((ev: any) => unknown) | null = null;

  constructor(signaling: SignalingClient, sessionId: string, remoteDeviceId: string) {
    this.signaling = signaling;
    this.sessionId = sessionId;
    this.remoteDeviceId = remoteDeviceId;

    this.unsub = signaling.on("transfer_control", (env) => {
      if (this.closed) return;
      if (env.sessionId !== this.sessionId || env.fromDeviceId !== this.remoteDeviceId) {
        return;
      }
      const payload = env.payload as {
        relayKind?: string;
        b64?: string;
        text?: string;
      };
      if (payload.relayKind === "bin" && typeof payload.b64 === "string") {
        const bytes = base64ToUint8(payload.b64);
        this.onmessage?.({ data: bytes });
      } else if (payload.relayKind === "text" && typeof payload.text === "string") {
        this.onmessage?.({ data: payload.text });
      }
    });
  }

  get readyState(): "connecting" | "open" | "closing" | "closed" {
    if (this.closed) return "closed";
    return this.signaling.isConnected ? "open" : "connecting";
  }

  private pruneWindow(now: number): void {
    const cutoff = now - RATE_WINDOW_MS;
    while (this.sentTimestamps.length > 0 && this.sentTimestamps[0]! <= cutoff) {
      this.sentTimestamps.shift();
    }
  }

  private scheduleDrainCheck(): void {
    if (this.drainTimer || this.closed) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      if (this.closed) return;
      if (this.bufferedAmount <= this.bufferedAmountLowThreshold) {
        this.onbufferedamountlow?.({});
      } else {
        this.scheduleDrainCheck();
      }
    }, 30);
  }

  get bufferedAmount(): number {
    const now = Date.now();
    this.pruneWindow(now);
    const socketBuffered = this.signaling.bufferedAmount;
    if (this.sentTimestamps.length >= MAX_FRAMES_PER_WINDOW) {
      return Math.max(socketBuffered, VIRTUAL_BACKPRESSURE_BYTES);
    }
    return socketBuffered;
  }

  send(data: ArrayBuffer | Uint8Array): void {
    if (this.closed) {
      throw new Error("Relay channel is closed");
    }
    const now = Date.now();
    this.pruneWindow(now);
    this.sentTimestamps.push(now);

    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.signaling.send({
      type: "transfer_control",
      sessionId: this.sessionId,
      targetDeviceId: this.remoteDeviceId,
      payload: {
        relayKind: "bin",
        b64: uint8ToBase64(bytes),
      },
    });

    if (this.bufferedAmount > this.bufferedAmountLowThreshold) {
      this.scheduleDrainCheck();
    }
  }

  sendText(text: string): void {
    if (this.closed) {
      throw new Error("Relay channel is closed");
    }
    this.signaling.send({
      type: "transfer_control",
      sessionId: this.sessionId,
      targetDeviceId: this.remoteDeviceId,
      payload: {
        relayKind: "text",
        text,
      },
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    this.sentTimestamps.length = 0;
    this.unsub?.();
    this.unsub = null;
    this.onclose?.({});
  }
}
