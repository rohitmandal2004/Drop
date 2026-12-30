import type { SignalingEnvelope, SignalingMessageType } from "@droplink/shared-types";

export interface WebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type SignalingHandler = (envelope: SignalingEnvelope) => void;

export interface SignalingClientOptions {
  wsUrl: string;
  deviceId: string;
  getAccessToken: () => Promise<string | null>;
  createWebSocket?: (url: string) => WebSocketLike;
  heartbeatIntervalMs?: number;
  maxReconnectDelayMs?: number;
  onConnectionChange?: (connected: boolean) => void;
}

const WS_OPEN = 1;

function createMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class SignalingClient {
  private readonly options: SignalingClientOptions;
  private readonly handlers = new Map<SignalingMessageType | "*", Set<SignalingHandler>>();
  private ws: WebSocketLike | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private manuallyClosed = false;
  private readonly outboundQueue: string[] = [];

  constructor(options: SignalingClientOptions) {
    this.options = options;
  }

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WS_OPEN;
  }

  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  on(type: SignalingMessageType | "*", handler: SignalingHandler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  async connect(): Promise<void> {
    this.manuallyClosed = false;
    const token = await this.options.getAccessToken();
    if (!token) {
      throw new Error("Cannot connect signaling WebSocket without access token");
    }

    const separator = this.options.wsUrl.includes("?") ? "&" : "?";
    const fullUrl = `${this.options.wsUrl}${separator}token=${encodeURIComponent(
      token
    )}&device_id=${encodeURIComponent(this.options.deviceId)}`;

    const factory =
      this.options.createWebSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = factory(fullUrl);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempts = 0;
        this.startHeartbeat();
        this.flushQueue();
        this.options.onConnectionChange?.(true);
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      socket.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        try {
          const parsed = JSON.parse(ev.data) as SignalingEnvelope;
          this.dispatch(parsed);
        } catch {
          // Ignore malformed JSON frames
        }
      };

      socket.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error("Signaling WebSocket connection failed"));
        }
      };

      socket.onclose = (ev) => {
        this.stopHeartbeat();
        this.ws = null;
        this.options.onConnectionChange?.(false);
        if (!settled) {
          settled = true;
          reject(new Error("Signaling WebSocket closed before open"));
        }
        // Code 4000 means a newer tab on the same device superseded this socket
        if (!this.manuallyClosed && ev?.code !== 4000) {
          this.scheduleReconnect();
        }
      };
    });
  }

  send(envelope: Omit<SignalingEnvelope, "messageId" | "timestamp">): void {
    const full: SignalingEnvelope = {
      ...envelope,
      fromDeviceId: envelope.fromDeviceId ?? this.options.deviceId,
      messageId: createMessageId(),
      timestamp: new Date().toISOString(),
    };
    const serialized = JSON.stringify(full);
    if (this.isConnected && this.ws) {
      this.ws.send(serialized);
    } else {
      this.outboundQueue.push(serialized);
    }
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.outboundQueue.length = 0;
    if (this.ws) {
      this.ws.close(1000, "client_disconnect");
      this.ws = null;
    }
    this.options.onConnectionChange?.(false);
  }

  private dispatch(envelope: SignalingEnvelope): void {
    const exact = this.handlers.get(envelope.type);
    if (exact) {
      for (const fn of Array.from(exact)) fn(envelope);
    }
    const wild = this.handlers.get("*");
    if (wild) {
      for (const fn of Array.from(wild)) fn(envelope);
    }
  }

  private flushQueue(): void {
    if (!this.isConnected || !this.ws) return;
    while (this.outboundQueue.length > 0) {
      const msg = this.outboundQueue.shift();
      if (msg) this.ws.send(msg);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const interval = this.options.heartbeatIntervalMs ?? 20_000;
    this.heartbeatTimer = setInterval(() => {
      if (this.isConnected) {
        this.send({
          type: "heartbeat",
          payload: { deviceId: this.options.deviceId },
        });
      }
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manuallyClosed) return;
    const maxDelay = this.options.maxReconnectDelayMs ?? 30_000;
    const delay = Math.min(maxDelay, 1000 * 2 ** Math.min(this.reconnectAttempts, 5));
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, delay);
  }
}
