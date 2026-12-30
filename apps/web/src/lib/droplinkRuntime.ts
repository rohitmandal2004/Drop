import { ApiError, DropLinkApiClient } from "@droplink/api-client";
import type { IceServerConfig, NearbyDevice, TransportMode } from "@droplink/shared-types";
import {
  CHUNK_SUBHEADER_BYTES,
  CloudTransport,
  ConnectionManager,
  decodeFrame,
  FRAME_HEADER_BYTES,
  MESSAGE_TYPE_CODES,
  MIN_CHUNK_SIZE,
  SignalingClient,
  TransferManager,
  type ChunkSink,
  type ChunkSource,
  type DataChannelLike,
} from "@droplink/transfer-protocol";
import { useAppStore } from "../stores/appStore";
import {
  detectDevicePlatform,
  getDefaultDeviceName,
  getOrCreateDeviceFingerprint,
  setSavedDeviceName,
} from "./deviceIdentity";
import { discoverPublicIpv4Hint } from "./networkHint";
import { playBeamChime, playConnectedChime, playReceiveChime } from "./soundEffects";

interface SidebandBeamPayload {
  kind: "beam_text";
  id: string;
  text: string;
  sentAt: string;
}

interface SidebandRenamePayload {
  kind: "peer_rename";
  name: string;
}

function looksLikeUrl(text: string): boolean {
  try {
    const trimmed = text.trim();
    if (!/^https?:\/\//i.test(trimmed)) return false;
    new URL(trimmed);
    return true;
  } catch {
    return false;
  }
}

export const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) || "http://localhost:8000";
export const WS_BASE_URL =
  (import.meta.env.VITE_WS_BASE_URL as string | undefined) || "ws://localhost:8000";
export const PUBLIC_APP_URL =
  (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined) || "";

export const apiClient = new DropLinkApiClient({
  baseUrl: API_BASE_URL,
  wsUrl: `${WS_BASE_URL}/ws/signaling`,
  getAccessToken: async () => useAppStore.getState().accessToken,
});

function createDataChannelMux(
  realChannel: RTCDataChannel,
  getActiveSenderTransferIds: () => Set<string>,
  onSidebandText: (rawText: string) => void
): { senderChannel: DataChannelLike; receiverChannel: DataChannelLike } {
  const createFacade = (): DataChannelLike => ({
    get readyState() {
      return realChannel.readyState;
    },
    get bufferedAmount() {
      return realChannel.bufferedAmount;
    },
    get bufferedAmountLowThreshold() {
      return realChannel.bufferedAmountLowThreshold;
    },
    set bufferedAmountLowThreshold(value: number) {
      realChannel.bufferedAmountLowThreshold = value;
    },
    get binaryType() {
      return realChannel.binaryType;
    },
    set binaryType(value: string) {
      realChannel.binaryType = value as BinaryType;
    },
    send: (data: ArrayBuffer | Uint8Array) => {
      if (data instanceof ArrayBuffer) {
        realChannel.send(data);
      } else {
        realChannel.send(data.slice());
      }
    },
    close: () => {
      realChannel.close();
    },
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    onbufferedamountlow: null,
  });

  const senderChannel = createFacade();
  const receiverChannel = createFacade();

  realChannel.binaryType = "arraybuffer";
  realChannel.onbufferedamountlow = (ev) => {
    senderChannel.onbufferedamountlow?.(ev);
    receiverChannel.onbufferedamountlow?.(ev);
  };

  let chain = Promise.resolve();
  realChannel.onmessage = (ev) => {
    chain = chain
      .then(async () => {
        const raw = ev.data;
        if (typeof raw === "string") {
          onSidebandText(raw);
          return;
        }
        let bytes: Uint8Array;
        if (raw instanceof ArrayBuffer) {
          bytes = new Uint8Array(raw);
        } else if (raw instanceof Uint8Array) {
          bytes = raw;
        } else if (typeof Blob !== "undefined" && raw instanceof Blob) {
          bytes = new Uint8Array(await raw.arrayBuffer());
        } else {
          receiverChannel.onmessage?.(ev);
          return;
        }

        if (bytes.byteLength < FRAME_HEADER_BYTES) {
          receiverChannel.onmessage?.({ data: bytes });
          return;
        }

        const msgTypeCode = bytes[3];
        // Fast-path for bulk data chunks & standard receiver/sender frames
        if (
          msgTypeCode === MESSAGE_TYPE_CODES.chunk ||
          msgTypeCode === MESSAGE_TYPE_CODES.transfer_init ||
          msgTypeCode === MESSAGE_TYPE_CODES.file_metadata ||
          msgTypeCode === MESSAGE_TYPE_CODES.transfer_complete
        ) {
          receiverChannel.onmessage?.({ data: bytes });
          return;
        }

        if (
          msgTypeCode === MESSAGE_TYPE_CODES.chunk_ack ||
          msgTypeCode === MESSAGE_TYPE_CODES.transfer_resume
        ) {
          senderChannel.onmessage?.({ data: bytes });
          return;
        }

        try {
          const decoded = decodeFrame(bytes);
          if (decoded.type === "integrity_check") {
            if (typeof decoded.verified === "boolean") {
              senderChannel.onmessage?.({ data: bytes });
            } else {
              receiverChannel.onmessage?.({ data: bytes });
            }
            return;
          }

          if (getActiveSenderTransferIds().has(decoded.transferId)) {
            senderChannel.onmessage?.({ data: bytes });
          } else {
            receiverChannel.onmessage?.({ data: bytes });
          }
        } catch {
          receiverChannel.onmessage?.({ data: bytes });
        }
      })
      .catch(() => {});
  };

  return { senderChannel, receiverChannel };
}

class DropLinkRuntime {
  private signaling: SignalingClient | null = null;
  private connection: ConnectionManager | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private senderChannel: DataChannelLike | null = null;
  private activeSenderTransferIds = new Set<string>();
  private transferManager: TransferManager | null = null;
  private intentionalDisconnect = false;
  private cloudTransport = new CloudTransport({
    initiateMultipartUpload: (params) =>
      apiClient.initiateMultipartUpload({
        ...params,
        ...(useAppStore.getState().currentDevice?.id
          ? { senderDeviceId: useAppStore.getState().currentDevice!.id }
          : {}),
      }),
    completeMultipartUpload: (params) => apiClient.completeMultipartUpload(params),
    getPresignedDownloadUrl: (id) => apiClient.getPresignedDownloadUrl(id),
  });
  private iceServers: IceServerConfig[] = [{ urls: ["stun:stun.l.google.com:19302"] }];
  private preferredSaveHandle: FileSystemDirectoryHandle | null = null;
  private bootstrapInFlight: Promise<void> | null = null;

  get manager(): TransferManager {
    const { chunkSize, maxInFlight } = useAppStore.getState();
    const sctpCap =
      (this.connection?.maxSctpMessageSize ?? 262144) -
      FRAME_HEADER_BYTES -
      CHUNK_SUBHEADER_BYTES;
    const effectiveChunkSize = Math.max(MIN_CHUNK_SIZE, Math.min(chunkSize, sctpCap));
    if (
      !this.transferManager ||
      this.transferManager.chunkSize !== effectiveChunkSize ||
      this.transferManager.maxInFlight !== maxInFlight
    ) {
      this.transferManager = new TransferManager({
        chunkSize: effectiveChunkSize,
        maxInFlight,
      });
      this.transferManager.subscribe((snapshot) => {
        useAppStore.getState().upsertTransferSnapshot(snapshot);
      });
    }
    return this.transferManager;
  }

  async setPreferredSaveDirectory(): Promise<string | null> {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    if (!picker) return null;
    const handle = await picker();
    this.preferredSaveHandle = handle;
    useAppStore.getState().setSaveDirectoryName(handle.name);
    return handle.name;
  }

  clearPreferredSaveDirectory(): void {
    this.preferredSaveHandle = null;
    useAppStore.getState().setSaveDirectoryName(null);
  }

  async ensureGuestSessionAndBootstrap(): Promise<void> {
    const state = useAppStore.getState();
    state.setConnectionError(null);

    if (!state.accessToken) {
      const guest = await apiClient.createGuestSession();
      state.setAuth({
        token: guest.accessToken,
        userId: guest.userId,
        email: "Guest Device",
      });
    }

    try {
      await this.bootstrapDeviceAndSignaling();
    } catch (err) {
      // If cached guest JWT in sessionStorage became invalid (e.g. backend secret rotated), refresh once
      if (err instanceof ApiError && err.status === 401) {
        const guest = await apiClient.createGuestSession();
        useAppStore.getState().setAuth({
          token: guest.accessToken,
          userId: guest.userId,
          email: "Guest Device",
        });
        await this.bootstrapDeviceAndSignaling();
        return;
      }
      throw err;
    }
  }

  async bootstrapDeviceAndSignaling(): Promise<void> {
    if (this.bootstrapInFlight) {
      return this.bootstrapInFlight;
    }
    this.bootstrapInFlight = this.doBootstrap().finally(() => {
      this.bootstrapInFlight = null;
    });
    return this.bootstrapInFlight;
  }

  private async doBootstrap(): Promise<void> {
    const state = useAppStore.getState();
    if (!state.accessToken) return;

    const device = await apiClient.registerDevice({
      name: getDefaultDeviceName(),
      platform: detectDevicePlatform(),
      deviceFingerprint: getOrCreateDeviceFingerprint(),
      appVersion: "0.1.0",
    });
    state.setCurrentDevice(device);

    const iceServers = await apiClient
      .getIceServers()
      .catch(() => [{ urls: ["stun:stun.l.google.com:19302"] }]);

    this.iceServers = iceServers;

    if (this.signaling) {
      this.signaling.disconnect();
    }

    let cachedIpv4Hint: string | null = null;
    const sendIpv4Hint = (sigClient: SignalingClient) => {
      if (cachedIpv4Hint) {
        sigClient.send({
          type: "room_hint",
          payload: { publicIpv4: cachedIpv4Hint },
        });
        return;
      }
      void discoverPublicIpv4Hint(this.iceServers).then((ip) => {
        if (!ip || !sigClient.isConnected) return;
        cachedIpv4Hint = ip;
        sigClient.send({
          type: "room_hint",
          payload: { publicIpv4: ip },
        });
      });
    };

    const sig = new SignalingClient({
      wsUrl: `${WS_BASE_URL}/ws/signaling`,
      deviceId: device.id,
      getAccessToken: async () => useAppStore.getState().accessToken,
      onConnectionChange: (connected) => {
        useAppStore.getState().setWsConnected(connected);
        if (connected) {
          useAppStore.getState().setServerWaking(false);
          useAppStore.getState().setConnectionError(null);
          sendIpv4Hint(sig);
        }
      },
    });

    sig.on("nearby_devices", (env) => {
      const payload = env.payload as { devices?: NearbyDevice[] };
      if (Array.isArray(payload.devices)) {
        useAppStore.getState().setNearbyDevices(payload.devices);
      }
    });

    sig.on("pairing_request", (env) => {
      const payload = env.payload as {
        peerDeviceId?: string;
        peerDeviceName?: string;
        peerPlatform?: string;
      };
      if (env.sessionId && payload.peerDeviceId) {
        useAppStore.getState().setPendingPairingPrompt({
          sessionId: env.sessionId,
          peerDeviceId: payload.peerDeviceId,
          peerDeviceName: payload.peerDeviceName ?? "Remote Device",
          peerPlatform: payload.peerPlatform ?? "web",
        });
      }
    });

    sig.on("pairing_approved", (env) => {
      const store = useAppStore.getState();
      const active = store.activeSession;
      if (!env.sessionId) return;

      const payload = env.payload as {
        peerDeviceName?: string;
        peerPlatform?: string;
      };
      const wasPendingApproval =
        active?.id === env.sessionId && active.status === "pending_approval";

      if (active?.id === env.sessionId && active.status === "paired") {
        return;
      }

      const peerId = env.fromDeviceId ?? active?.peerDeviceId ?? null;
      const nearby = peerId
        ? store.nearbyDevices.find((d) => d.deviceId === peerId)
        : undefined;
      const peerName =
        payload.peerDeviceName ?? nearby?.name ?? store.pairedPeer?.name ?? "Connected Device";

      if (active && active.id === env.sessionId) {
        store.setActiveSession({
          ...active,
          peerDeviceId: peerId,
          status: "paired",
        });
      } else {
        store.setActiveSession({
          id: env.sessionId,
          creatorUserId: store.currentDevice?.userId ?? "",
          creatorDeviceId: store.currentDevice?.id ?? "",
          peerDeviceId: peerId,
          status: "paired",
          pairingMethod: "direct_invite",
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          createdAt: new Date().toISOString(),
        });
      }

      if (peerId) {
        store.setPairedPeer({
          deviceId: peerId,
          name: peerName,
          platform:
            payload.peerPlatform ?? nearby?.platform ?? store.pairedPeer?.platform ?? "web",
        });
      }

      store.setStatusBanner({
        kind: "success",
        message: `Connected to ${peerName}. Establishing peer-to-peer connection...`,
      });

      if (peerId) {
        if (wasPendingApproval) {
          void this.openPeerConnection(env.sessionId, peerId, true).catch(() => {});
        } else if (!this.connection || this.connection.sessionId !== env.sessionId) {
          this.prepareReceiverConnection(env.sessionId, peerId);
        }
      }
    });

    sig.on("pairing_rejected", (env) => {
      const store = useAppStore.getState();
      const active = store.activeSession;
      if (active && env.sessionId === active.id) {
        store.setActiveSession(null);
        store.setPairedPeer(null);
        store.setConnectionTransport(null);
        store.setStatusBanner({
          kind: "error",
          message: "Pairing request was declined by the remote device.",
        });
      }
    });

    sig.on("sdp_offer", (env) => {
      if ((!this.connection || this.connection.sessionId !== env.sessionId) && env.sessionId && env.fromDeviceId) {
        this.prepareReceiverConnection(env.sessionId, env.fromDeviceId);
        void this.connection
          ?.acceptOffer(env.payload as { sdp: string; type: RTCSdpType })
          .catch(() => {});
      }
    });

    await sig.connect();
    this.signaling = sig;
    useAppStore.getState().setWsConnected(true);
    useAppStore.getState().setServerWaking(false);
    useAppStore.getState().setConnectionError(null);
    sendIpv4Hint(sig);
  }

  async renameDevice(nextName: string): Promise<void> {
    const trimmed = nextName.trim().slice(0, 40);
    if (!trimmed) return;
    setSavedDeviceName(trimmed);
    const state = useAppStore.getState();
    if (!state.accessToken) return;

    if (this.signaling?.isConnected && state.currentDevice) {
      const updated = await apiClient.registerDevice({
        name: trimmed,
        platform: state.currentDevice.platform ?? detectDevicePlatform(),
        deviceFingerprint: getOrCreateDeviceFingerprint(),
        appVersion: "0.1.0",
      });
      state.setCurrentDevice(updated);
      this.signaling.send({
        type: "device_rename",
        payload: { name: trimmed },
      });
      if (this.dataChannel?.readyState === "open") {
        const peerRename: SidebandRenamePayload = { kind: "peer_rename", name: trimmed };
        this.dataChannel.send(JSON.stringify(peerRename));
      }
      state.setStatusBanner({
        kind: "success",
        message: `Device renamed to "${trimmed}".`,
      });
      return;
    }

    await this.bootstrapDeviceAndSignaling();
  }

  async approvePairing(sessionId: string, peerDeviceId: string, approved: boolean): Promise<void> {
    const prompt = useAppStore.getState().pendingPairingPrompt;
    const updated = await apiClient.approveSession(sessionId, approved);
    useAppStore.getState().setPendingPairingPrompt(null);
    if (approved) {
      useAppStore.getState().setActiveSession(updated);
      useAppStore.getState().setPairedPeer({
        deviceId: peerDeviceId,
        name: prompt?.peerDeviceName ?? "Remote Device",
        platform: prompt?.peerPlatform ?? "web",
      });
      this.prepareReceiverConnection(sessionId, peerDeviceId);
    }
  }

  async inviteNearbyDevice(targetDeviceId: string): Promise<void> {
    const store = useAppStore.getState();
    const localDevice = store.currentDevice;
    if (!localDevice) return;
    const target = store.nearbyDevices.find((d) => d.deviceId === targetDeviceId);
    const session = await apiClient.inviteDevice({
      deviceId: localDevice.id,
      targetDeviceId,
    });
    const peerName = session.peerDeviceName ?? target?.name ?? "Nearby Device";
    store.setActiveSession(session);
    store.setPairedPeer({
      deviceId: targetDeviceId,
      name: peerName,
      platform: session.peerPlatform ?? target?.platform ?? "web",
    });
    if (session.status === "paired") {
      store.setStatusBanner({
        kind: "info",
        message: `Connecting directly to ${peerName}...`,
      });
      void this.openPeerConnection(session.id, targetDeviceId, true).catch(() => {});
    } else {
      this.prepareReceiverConnection(session.id, targetDeviceId);
      store.setStatusBanner({
        kind: "info",
        message: `Invitation sent to ${peerName}. Waiting for approval...`,
      });
    }
  }

  async joinWithQrOrCode(rawInput: string): Promise<void> {
    const store = useAppStore.getState();
    const localDevice = store.currentDevice;
    if (!localDevice) throw new Error("Device not registered yet");

    const raw = rawInput.trim();
    let qrToken: string | undefined;
    let pairingCode: string | undefined;

    if (raw.includes("pair=") || raw.includes("t=")) {
      const parsed = new URL(raw, window.location.origin);
      qrToken = parsed.searchParams.get("pair") ?? parsed.searchParams.get("t") ?? undefined;
    } else if (raw.length > 16) {
      qrToken = raw;
    } else {
      pairingCode = raw.toUpperCase().replace(/[\s-]+/g, "");
    }

    const joined = await apiClient.joinSession({
      deviceId: localDevice.id,
      ...(qrToken ? { qrToken } : {}),
      ...(pairingCode ? { pairingCode } : {}),
    });
    store.setActiveSession(joined);
    if (joined.creatorDeviceId) {
      const nearby = store.nearbyDevices.find((d) => d.deviceId === joined.creatorDeviceId);
      const peerName = joined.peerDeviceName ?? nearby?.name ?? "Paired Device";
      store.setPairedPeer({
        deviceId: joined.creatorDeviceId,
        name: peerName,
        platform: joined.peerPlatform ?? nearby?.platform ?? "web",
      });
      if (joined.status === "paired") {
        store.setStatusBanner({
          kind: "info",
          message: `Connecting directly to ${peerName}...`,
        });
        void this.openPeerConnection(joined.id, joined.creatorDeviceId, true).catch(() => {});
        return;
      }
      this.prepareReceiverConnection(joined.id, joined.creatorDeviceId);
    }
    store.setStatusBanner({
      kind: "info",
      message: "Connected to session. Establishing connection...",
    });
  }

  disconnectSession(): void {
    this.intentionalDisconnect = true;
    this.connection?.close();
    this.connection = null;
    this.dataChannel = null;
    this.senderChannel = null;
    this.activeSenderTransferIds.clear();
    const store = useAppStore.getState();
    store.setActiveSession(null);
    store.setPairedPeer(null);
    store.setAutoAcceptIncoming(false);
    store.setConnectionTransport(null);
    store.setStatusBanner({
      kind: "info",
      message: "Disconnected from peer. Ready to pair again.",
    });
    setTimeout(() => {
      this.intentionalDisconnect = false;
    }, 100);
  }

  prepareReceiverConnection(sessionId: string, remoteDeviceId: string): void {
    const localDevice = useAppStore.getState().currentDevice;
    if (!localDevice || !this.signaling) return;
    if (this.connection) {
      this.intentionalDisconnect = true;
      this.connection.close();
      this.intentionalDisconnect = false;
    }
    this.connection = new ConnectionManager({
      sessionId,
      localDeviceId: localDevice.id,
      remoteDeviceId,
      signaling: this.signaling,
      iceServers: this.iceServers,
      onDataChannel: (channel) => {
        this.attachDataChannel(channel, "p2p");
      },
      onStateChange: (connState, mode) => {
        if (mode) {
          useAppStore.getState().setConnectionTransport(mode);
        }
        if (connState === "connected_p2p" || connState === "connected_turn") {
          useAppStore.getState().setStatusBanner({
            kind: "success",
            message:
              connState === "connected_turn"
                ? "Connected via TURN relay."
                : "Direct peer-to-peer WebRTC DataChannel active.",
          });
          if (useAppStore.getState().soundEnabled) {
            playConnectedChime();
          }
        }
      },
    });
  }

  async openPeerConnection(
    sessionId: string,
    remoteDeviceId: string,
    initiator: boolean
  ): Promise<void> {
    const localDevice = useAppStore.getState().currentDevice;
    if (!localDevice || !this.signaling) {
      throw new Error("Signaling is not connected");
    }
    if (this.connection) {
      this.intentionalDisconnect = true;
      this.connection.close();
      this.intentionalDisconnect = false;
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("WebRTC connection timed out"));
      }, 16_000);

      this.connection = new ConnectionManager({
        sessionId,
        localDeviceId: localDevice.id,
        remoteDeviceId,
        signaling: this.signaling!,
        iceServers: this.iceServers,
        onDataChannel: (channel) => {
          this.attachDataChannel(channel, "p2p");
          if (channel.readyState === "open") {
            clearTimeout(timer);
            resolve();
          } else {
            const prevOnOpen = channel.onopen;
            channel.onopen = (ev) => {
              prevOnOpen?.call(channel, ev);
              clearTimeout(timer);
              resolve();
            };
          }
        },
        onStateChange: (connState, mode) => {
          if (mode) useAppStore.getState().setConnectionTransport(mode);
          if (connState === "connected_p2p" || connState === "connected_turn") {
            useAppStore.getState().setStatusBanner({
              kind: "success",
              message:
                connState === "connected_turn"
                  ? "Connected via TURN relay."
                  : "Direct peer-to-peer WebRTC DataChannel active.",
            });
            if (useAppStore.getState().soundEnabled) {
              playConnectedChime();
            }
          } else if (connState === "fallback_recommended" || connState === "failed") {
            clearTimeout(timer);
            reject(new Error("Direct WebRTC P2P unavailable"));
          }
        },
      });

      if (initiator) {
        void this.connection.initiateConnection().catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
      }
    });
  }

  private attachDataChannel(
    channel: RTCDataChannel,
    mode: Extract<TransportMode, "p2p" | "turn">
  ): void {
    this.dataChannel = channel;
    const { senderChannel, receiverChannel } = createDataChannelMux(
      channel,
      () => this.activeSenderTransferIds,
      (rawText) => {
        try {
          const parsed = JSON.parse(rawText) as Partial<SidebandBeamPayload | SidebandRenamePayload>;
          if (parsed.kind === "peer_rename" && typeof parsed.name === "string" && parsed.name.trim()) {
            const store = useAppStore.getState();
            if (store.pairedPeer) {
              store.setPairedPeer({ ...store.pairedPeer, name: parsed.name.trim() });
            }
            return;
          }
          if (parsed.kind === "beam_text" && typeof parsed.text === "string" && parsed.text.trim()) {
            const store = useAppStore.getState();
            store.addBeamMessage({
              id: parsed.id ?? crypto.randomUUID(),
              direction: "received",
              text: parsed.text,
              sentAt: parsed.sentAt ?? new Date().toISOString(),
              isUrl: looksLikeUrl(parsed.text),
            });
            if (store.soundEnabled) {
              playBeamChime();
            }
          }
        } catch {
          // ignore malformed sideband frames
        }
      }
    );
    this.senderChannel = senderChannel;

    channel.onclose = () => {
      if (this.dataChannel !== channel) return;
      this.dataChannel = null;
      this.senderChannel = null;
      this.activeSenderTransferIds.clear();
      if (!this.intentionalDisconnect) {
        const store = useAppStore.getState();
        if (store.activeSession?.status === "paired") {
          store.setActiveSession(null);
          store.setPairedPeer(null);
          store.setAutoAcceptIncoming(false);
          store.setConnectionTransport(null);
          store.setStatusBanner({
            kind: "info",
            message: "Peer disconnected. Ready to pair with another device.",
          });
        }
      }
    };

    const chunksByFile = new Map<string, Array<{ offset: number; data: Uint8Array }>>();
    const writableByFile = new Map<string, FileSystemWritableFileStream>();
    const mimeByFile = new Map<string, string>();

    this.manager.attachP2PReceiver({
      channel: receiverChannel,
      transportMode: mode,
      onApproveTransfer: async (transferId, totalFiles, totalBytes) => {
        if (useAppStore.getState().autoAcceptIncoming) {
          return true;
        }
        return new Promise<boolean>((resolve) => {
          useAppStore.getState().setPendingTransferPrompt({
            transferId,
            totalFiles,
            totalBytes,
            resolve,
          });
        });
      },
      createFileSink: async ({ fileId, name, sizeBytes }): Promise<ChunkSink> => {
        const inferredMime = inferMimeType(name);
        mimeByFile.set(fileId, inferredMime);

        if (this.preferredSaveHandle) {
          const fh = await this.preferredSaveHandle.getFileHandle(name, { create: true });
          const writable = await fh.createWritable();
          writableByFile.set(fileId, writable);
          return {
            writeChunk: async (offset, data) => {
              await writable.write({ type: "write", position: offset, data: data.slice() });
            },
            finalize: async (verified) => {
              await writable.close();
              writableByFile.delete(fileId);
              mimeByFile.delete(fileId);
              const store = useAppStore.getState();
              store.addReceivedFile({
                fileId,
                name,
                mimeType: inferredMime,
                sizeBytes,
                downloadUrl: "",
                sha256: verified ? "Saved to folder · SHA-256 matched" : "Verification failed",
                verified,
                receivedAt: new Date().toISOString(),
              });
              if (verified) {
                store.recordReceivedStats(1, sizeBytes);
                if (store.soundEnabled) playReceiveChime();
              }
            },
          };
        }

        const list: Array<{ offset: number; data: Uint8Array }> = [];
        chunksByFile.set(fileId, list);
        return {
          writeChunk: async (offset, data) => {
            list.push({ offset, data: data.slice() });
          },
          finalize: async (verified) => {
            const ordered = (chunksByFile.get(fileId) ?? [])
              .sort((a, b) => a.offset - b.offset)
              .map(
                (entry) =>
                  entry.data.buffer.slice(
                    entry.data.byteOffset,
                    entry.data.byteOffset + entry.data.byteLength
                  ) as ArrayBuffer
              );
            chunksByFile.delete(fileId);
            const mime = mimeByFile.get(fileId) ?? "application/octet-stream";
            mimeByFile.delete(fileId);
            const blob = new Blob(ordered, { type: mime });
            const downloadUrl = URL.createObjectURL(blob);
            const store = useAppStore.getState();
            store.addReceivedFile({
              fileId,
              name,
              mimeType: mime,
              sizeBytes,
              downloadUrl,
              sha256: verified ? "SHA-256 matched" : "SHA-256 mismatch",
              verified,
              receivedAt: new Date().toISOString(),
            });
            if (verified) {
              store.recordReceivedStats(1, sizeBytes);
              if (store.soundEnabled) playReceiveChime();
            }
          },
        };
      },
    });
  }

  async sendBeamText(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) return;
    const state = useAppStore.getState();
    const device = state.currentDevice;
    const session = state.activeSession;
    if (!device || !session || session.status !== "paired") {
      throw new Error("Connect to a device first to beam text or links.");
    }

    if (!this.dataChannel || this.dataChannel.readyState !== "open") {
      const targetId =
        session.creatorDeviceId === device.id ? session.peerDeviceId! : session.creatorDeviceId;
      await this.openPeerConnection(session.id, targetId, true);
    }

    if (!this.dataChannel || this.dataChannel.readyState !== "open") {
      throw new Error("Direct peer connection is not open yet.");
    }

    const payload: SidebandBeamPayload = {
      kind: "beam_text",
      id: crypto.randomUUID(),
      text,
      sentAt: new Date().toISOString(),
    };
    this.dataChannel.send(JSON.stringify(payload));
    useAppStore.getState().addBeamMessage({
      id: payload.id,
      direction: "sent",
      text: payload.text,
      sentAt: payload.sentAt,
      isUrl: looksLikeUrl(payload.text),
    });
  }

  async sendFilesToSession(
    files: File[],
    options?: { forceCloud?: boolean; encryptE2ee?: boolean }
  ): Promise<void> {
    const state = useAppStore.getState();
    const device = state.currentDevice;
    const session = state.activeSession;
    if (!device) {
      throw new Error("Local device is not registered");
    }

    const sources: ChunkSource[] = files.map((file) => ({
      fileId: crypto.randomUUID(),
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      readSlice: async (offset, length) => {
        const buf = await file.slice(offset, offset + length).arrayBuffer();
        return new Uint8Array(buf);
      },
    }));

    const canUseP2P =
      !options?.forceCloud &&
      this.dataChannel &&
      this.senderChannel &&
      this.dataChannel.readyState === "open" &&
      session?.peerDeviceId;

    if (canUseP2P && session) {
      const targetId =
        session.creatorDeviceId === device.id ? session.peerDeviceId! : session.creatorDeviceId;
      const transferId = crypto.randomUUID();
      this.activeSenderTransferIds.add(transferId);
      const totalSentBytes = files.reduce((sum, f) => sum + f.size, 0);
      try {
        await this.manager.startP2PSend({
          transferId,
          sessionId: session.id,
          senderDeviceId: device.id,
          receiverDeviceId: targetId,
          channel: this.senderChannel!,
          files: sources,
          transportMode: state.connectionTransport === "turn" ? "turn" : "p2p",
        });
        useAppStore.getState().recordSentStats(files.length, totalSentBytes);
      } finally {
        this.activeSenderTransferIds.delete(transferId);
      }
      return;
    }

    // Attempt P2P connection first if paired session exists and not forcing cloud
    if (!options?.forceCloud && session && session.status === "paired") {
      const targetId =
        session.creatorDeviceId === device.id ? session.peerDeviceId! : session.creatorDeviceId;
      try {
        await this.openPeerConnection(session.id, targetId, true);
        if (this.dataChannel && this.senderChannel && this.dataChannel.readyState === "open") {
          const transferId = crypto.randomUUID();
          this.activeSenderTransferIds.add(transferId);
          const totalSentBytes = files.reduce((sum, f) => sum + f.size, 0);
          try {
            await this.manager.startP2PSend({
              transferId,
              sessionId: session.id,
              senderDeviceId: device.id,
              receiverDeviceId: targetId,
              channel: this.senderChannel,
              files: sources,
              transportMode:
                useAppStore.getState().connectionTransport === "turn" ? "turn" : "p2p",
            });
            useAppStore.getState().recordSentStats(files.length, totalSentBytes);
          } finally {
            this.activeSenderTransferIds.delete(transferId);
          }
          return;
        }
      } catch {
        // Fall through to explicit user-consented cloud fallback prompt
      }
    }

    // Never silently upload to the cloud without user consent
    const consent = await new Promise<{ approved: boolean; encryptE2ee: boolean }>((resolve) => {
      useAppStore.getState().setPendingCloudConsent({
        transferId: crypto.randomUUID(),
        files,
        reason: options?.forceCloud
          ? "Cloud transfer requested"
          : "Direct P2P / TURN connection is unavailable.",
        resolve,
      });
    });

    if (!consent.approved) {
      useAppStore.getState().setStatusBanner({
        kind: "info",
        message: "Cloud upload cancelled by user.",
      });
      return;
    }

    for (const src of sources) {
      const result = await this.cloudTransport.uploadFile({
        source: src,
        ...(session?.id !== undefined ? { sessionId: session.id } : {}),
        consentGranted: true,
        encryptClientSide: consent.encryptE2ee,
        onPartProgress: (uploadedBytes, totalBytes) => {
          useAppStore.getState().upsertTransferSnapshot({
            transferId: src.fileId,
            status: uploadedBytes >= totalBytes ? "completed" : "active",
            transportMode: "cloud",
            direction: "send",
            currentFileId: src.fileId,
            currentFileName: src.name,
            totalFiles: 1,
            completedFiles: uploadedBytes >= totalBytes ? 1 : 0,
            totalBytes,
            bytesTransferred: uploadedBytes,
            progressPercent: totalBytes > 0 ? (uploadedBytes / totalBytes) * 100 : 100,
            speedBytesPerSec: 0,
            etaSeconds: null,
          });
        },
      });
      useAppStore.getState().setStatusBanner({
        kind: "success",
        message: result.e2eeKeyBase64Url
          ? `Encrypted cloud upload ready (transfer ${result.transferId}). Key stays in fragment #k=.`
          : `Cloud upload ready (transfer ${result.transferId}).`,
      });
    }
    const history = await apiClient.listTransfers().catch(() => []);
    useAppStore.getState().setTransferHistory(history);
  }

  disconnect(): void {
    this.intentionalDisconnect = true;
    this.connection?.close();
    this.connection = null;
    this.dataChannel = null;
    this.senderChannel = null;
    this.activeSenderTransferIds.clear();
    this.signaling?.disconnect();
    this.signaling = null;
    useAppStore.getState().setWsConnected(false);
    this.intentionalDisconnect = false;
  }
}

function inferMimeType(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    case "pdf":
      return "application/pdf";
    case "txt":
    case "md":
    case "csv":
      return "text/plain";
    case "json":
      return "application/json";
    case "mp4":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "zip":
      return "application/zip";
    default:
      return "application/octet-stream";
  }
}

export const droplinkRuntime = new DropLinkRuntime();
