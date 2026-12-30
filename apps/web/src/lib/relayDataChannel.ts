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

/**
 * Ephemeral direct-relay DataChannel adapter over the signaling WebSocket.
 * Used automatically when WebRTC direct P2P / TURN is blocked by NAT/router firewalls,
 * avoiding any cloud upload or server disk storage.
 */
export class RelayDataChannel implements DataChannelLike {
  readonly sessionId: string;
  readonly remoteDeviceId: string;
  private readonly signaling: SignalingClient;
  private unsub: (() => void) | null = null;
  private closed = false;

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

  get bufferedAmount(): number {
    return 0;
  }

  send(data: ArrayBuffer | Uint8Array): void {
    if (this.closed) {
      throw new Error("Relay channel is closed");
    }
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
    this.unsub?.();
    this.unsub = null;
    this.onclose?.({});
  }
}
