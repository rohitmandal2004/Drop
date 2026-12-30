import type { IceServerConfig, TransportMode } from "@droplink/shared-types";
import { DATA_CHANNEL_LABEL } from "./constants.js";
import type { SignalingClient } from "./SignalingClient.js";

export type ConnectionState =
  | "idle"
  | "connecting"
  | "connected_p2p"
  | "connected_turn"
  | "fallback_recommended"
  | "failed"
  | "closed";

export interface ConnectionManagerOptions {
  sessionId: string;
  localDeviceId: string;
  remoteDeviceId: string;
  signaling: SignalingClient;
  iceServers: IceServerConfig[];
  connectionTimeoutMs?: number;
  onDataChannel: (channel: RTCDataChannel) => void;
  onStateChange?: (state: ConnectionState, transportMode: TransportMode | null) => void;
}

export class ConnectionManager {
  private readonly options: ConnectionManagerOptions;
  private peerConnection: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private state: ConnectionState = "idle";
  private unsubscribers: Array<() => void> = [];
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionSet = false;

  constructor(options: ConnectionManagerOptions) {
    this.options = options;
    this.bindSignaling();
  }

  get currentState(): ConnectionState {
    return this.state;
  }

  get sessionId(): string {
    return this.options.sessionId;
  }

  acceptOffer(offer: { sdp: string; type: RTCSdpType }): Promise<void> {
    return this.handleOffer(offer);
  }

  get channel(): RTCDataChannel | null {
    return this.dataChannel;
  }

  get maxSctpMessageSize(): number {
    const raw = this.peerConnection?.sctp?.maxMessageSize;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      // Safe cross-browser baseline when SCTP maxMessageSize isn't reported yet (e.g. Safari/WebKit)
      return 65536;
    }
    // Cap at 256 KiB even if peers like Firefox advertise 1 GiB
    return Math.min(Math.floor(raw), 262144);
  }

  async initiateConnection(): Promise<void> {
    this.setState("connecting", null);
    const pc = this.ensurePeerConnection();
    const channel = pc.createDataChannel(DATA_CHANNEL_LABEL, {
      ordered: true,
    });
    this.attachDataChannel(channel);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    this.options.signaling.send({
      type: "sdp_offer",
      sessionId: this.options.sessionId,
      targetDeviceId: this.options.remoteDeviceId,
      payload: {
        sdp: offer.sdp,
        type: offer.type,
      },
    });

    this.armTimeout();
  }

  async restartIce(): Promise<void> {
    if (!this.peerConnection) return;
    const offer = await this.peerConnection.createOffer({ iceRestart: true });
    await this.peerConnection.setLocalDescription(offer);
    this.options.signaling.send({
      type: "sdp_offer",
      sessionId: this.options.sessionId,
      targetDeviceId: this.options.remoteDeviceId,
      payload: {
        sdp: offer.sdp,
        type: offer.type,
        iceRestart: true,
      },
    });
  }

  close(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];

    if (this.dataChannel) {
      try {
        this.dataChannel.close();
      } catch {
        // ignore
      }
      this.dataChannel = null;
    }
    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.setState("closed", null);
  }

  private ensurePeerConnection(): RTCPeerConnection {
    if (this.peerConnection) return this.peerConnection;

    const pc = new RTCPeerConnection({
      iceServers: this.options.iceServers as RTCIceServer[],
    });

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.options.signaling.send({
        type: "ice_candidate",
        sessionId: this.options.sessionId,
        targetDeviceId: this.options.remoteDeviceId,
        payload: {
          candidate: event.candidate.toJSON(),
        },
      });
    };

    pc.ondatachannel = (event) => {
      this.attachDataChannel(event.channel);
    };

    const handleConnected = () => {
      if (this.state === "connected_p2p" || this.state === "connected_turn") {
        return;
      }
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      void this.detectTransportMode(pc);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        handleConnected();
      } else if (pc.connectionState === "failed") {
        this.setState("fallback_recommended", null);
      } else if (pc.connectionState === "disconnected") {
        void this.restartIce().catch(() => {
          this.setState("fallback_recommended", null);
        });
      }
    };

    // Safari / WebKit (iOS & macOS) can fire iceConnectionState before connectionState
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        handleConnected();
      } else if (pc.iceConnectionState === "failed") {
        this.setState("fallback_recommended", null);
      }
    };

    this.peerConnection = pc;
    return pc;
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    channel.binaryType = "arraybuffer";
    this.dataChannel = channel;
    this.options.onDataChannel(channel);
  }

  private bindSignaling(): void {
    this.unsubscribers.push(
      this.options.signaling.on("sdp_offer", (env) => {
        if (env.sessionId !== this.options.sessionId) return;
        void this.handleOffer(env.payload as { sdp: string; type: RTCSdpType });
      }),
      this.options.signaling.on("sdp_answer", (env) => {
        if (env.sessionId !== this.options.sessionId) return;
        void this.handleAnswer(env.payload as { sdp: string; type: RTCSdpType });
      }),
      this.options.signaling.on("ice_candidate", (env) => {
        if (env.sessionId !== this.options.sessionId) return;
        const candidate = (env.payload as { candidate?: RTCIceCandidateInit }).candidate;
        if (candidate) {
          void this.handleCandidate(candidate);
        }
      })
    );
  }

  private async handleOffer(offer: { sdp: string; type: RTCSdpType }): Promise<void> {
    this.setState("connecting", null);
    const pc = this.ensurePeerConnection();
    const polite = this.options.localDeviceId < this.options.remoteDeviceId;
    if (pc.signalingState !== "stable") {
      if (!polite) {
        return;
      }
      await pc.setLocalDescription({ type: "rollback" });
    }
    await pc.setRemoteDescription(offer);
    this.remoteDescriptionSet = true;
    await this.flushCandidates();

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.options.signaling.send({
      type: "sdp_answer",
      sessionId: this.options.sessionId,
      targetDeviceId: this.options.remoteDeviceId,
      payload: {
        sdp: answer.sdp,
        type: answer.type,
      },
    });
    this.armTimeout();
  }

  private async handleAnswer(answer: { sdp: string; type: RTCSdpType }): Promise<void> {
    const pc = this.ensurePeerConnection();
    if (pc.signalingState !== "have-local-offer") {
      return;
    }
    await pc.setRemoteDescription(answer);
    this.remoteDescriptionSet = true;
    await this.flushCandidates();
  }

  private async handleCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.remoteDescriptionSet || !this.peerConnection) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try {
      await this.peerConnection.addIceCandidate(candidate);
    } catch {
      // Ignore stale or incompatible ICE candidates
    }
  }

  private async flushCandidates(): Promise<void> {
    if (!this.peerConnection) return;
    while (this.pendingCandidates.length > 0) {
      const cand = this.pendingCandidates.shift();
      if (cand) {
        try {
          await this.peerConnection.addIceCandidate(cand);
        } catch {
          // Ignore stale or incompatible ICE candidates
        }
      }
    }
  }

  private async detectTransportMode(pc: RTCPeerConnection): Promise<void> {
    try {
      const stats = await pc.getStats();
      let isRelay = false;
      stats.forEach((report) => {
        if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) {
          const local = stats.get(report.localCandidateId) as { candidateType?: string } | undefined;
          const remote = stats.get(report.remoteCandidateId) as { candidateType?: string } | undefined;
          if (local?.candidateType === "relay" || remote?.candidateType === "relay") {
            isRelay = true;
          }
        }
      });
      this.setState(isRelay ? "connected_turn" : "connected_p2p", isRelay ? "turn" : "p2p");
    } catch {
      this.setState("connected_p2p", "p2p");
    }
  }

  private armTimeout(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    const timeoutMs = this.options.connectionTimeoutMs ?? 8_000;
    this.connectTimer = setTimeout(() => {
      if (this.state === "connecting" || this.state === "idle") {
        this.setState("fallback_recommended", null);
      }
    }, timeoutMs);
  }

  private setState(next: ConnectionState, mode: TransportMode | null): void {
    this.state = next;
    this.options.onStateChange?.(next, mode);
  }
}
