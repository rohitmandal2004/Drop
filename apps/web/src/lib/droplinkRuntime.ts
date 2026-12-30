import { DropLinkApiClient } from "@droplink/api-client";
import type { IceServerConfig, NearbyDevice, TransportMode } from "@droplink/shared-types";
import {
  CHUNK_SUBHEADER_BYTES,
  CloudTransport,
  ConnectionManager,
  FRAME_HEADER_BYTES,
  MIN_CHUNK_SIZE,
  SignalingClient,
  TransferManager,
  type ChunkSink,
  type ChunkSource,
} from "@droplink/transfer-protocol";
import { useAppStore } from "../stores/appStore";
import { getDefaultDeviceName, getOrCreateDeviceFingerprint } from "./deviceIdentity";

export const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) || "http://localhost:8000";
export const WS_BASE_URL =
  (import.meta.env.VITE_WS_BASE_URL as string | undefined) || "ws://localhost:8000";

export const apiClient = new DropLinkApiClient({
  baseUrl: API_BASE_URL,
  wsUrl: `${WS_BASE_URL}/ws/signaling`,
  getAccessToken: async () => useAppStore.getState().accessToken,
});

class DropLinkRuntime {
  private signaling: SignalingClient | null = null;
  private connection: ConnectionManager | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private transferManager: TransferManager | null = null;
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
    const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> })
      .showDirectoryPicker;
    if (!picker) return null;
    const handle = await picker();
    this.preferredSaveHandle = handle;
    return handle.name;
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
      platform: "web",
      deviceFingerprint: getOrCreateDeviceFingerprint(),
      appVersion: "0.1.0",
    });
    state.setCurrentDevice(device);

    const [devices, iceServers, history, shares] = await Promise.all([
      apiClient.listDevices(),
      apiClient.getIceServers().catch(() => [{ urls: ["stun:stun.l.google.com:19302"] }]),
      apiClient.listTransfers().catch(() => []),
      apiClient.listShareLinks().catch(() => []),
    ]);

    this.iceServers = iceServers;
    state.setDevices(devices);
    state.setTransferHistory(history);
    state.setShareLinks(shares);

    if (this.signaling) {
      this.signaling.disconnect();
    }

    const sig = new SignalingClient({
      wsUrl: `${WS_BASE_URL}/ws/signaling`,
      deviceId: device.id,
      getAccessToken: async () => useAppStore.getState().accessToken,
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
      const active = useAppStore.getState().activeSession;
      if (active && env.sessionId === active.id) {
        useAppStore.getState().setActiveSession({ ...active, status: "paired" });
        useAppStore.getState().setStatusBanner({
          kind: "success",
          message: "Pairing approved. Establishing peer-to-peer connection...",
        });
        if (env.fromDeviceId) {
          void this.openPeerConnection(active.id, env.fromDeviceId, true);
        }
      }
    });

    sig.on("pairing_rejected", (env) => {
      const active = useAppStore.getState().activeSession;
      if (active && env.sessionId === active.id) {
        useAppStore.getState().setActiveSession({ ...active, status: "closed" });
        useAppStore.getState().setStatusBanner({
          kind: "error",
          message: "Pairing request was declined by the remote device.",
        });
      }
    });

    sig.on("sdp_offer", (env) => {
      if (!this.connection && env.sessionId && env.fromDeviceId) {
        this.prepareReceiverConnection(env.sessionId, env.fromDeviceId);
      }
    });

    await sig.connect();
    this.signaling = sig;
    useAppStore.getState().setWsConnected(true);
  }

  async approvePairing(sessionId: string, peerDeviceId: string, approved: boolean): Promise<void> {
    const updated = await apiClient.approveSession(sessionId, approved);
    useAppStore.getState().setPendingPairingPrompt(null);
    if (approved) {
      useAppStore.getState().setActiveSession(updated);
      this.prepareReceiverConnection(sessionId, peerDeviceId);
    }
  }

  async inviteNearbyDevice(targetDeviceId: string): Promise<void> {
    const localDevice = useAppStore.getState().currentDevice;
    if (!localDevice) return;
    const session = await apiClient.inviteDevice({
      deviceId: localDevice.id,
      targetDeviceId,
    });
    useAppStore.getState().setActiveSession(session);
    this.prepareReceiverConnection(session.id, targetDeviceId);
    useAppStore.getState().setStatusBanner({
      kind: "info",
      message: "Invitation sent. Waiting for the other device to accept...",
    });
  }

  async joinWithQrOrCode(rawInput: string): Promise<void> {
    const localDevice = useAppStore.getState().currentDevice;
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
    useAppStore.getState().setActiveSession(joined);
    if (joined.creatorDeviceId) {
      this.prepareReceiverConnection(joined.id, joined.creatorDeviceId);
    }
    useAppStore.getState().setStatusBanner({
      kind: "info",
      message: "Connected to session. Waiting for the other device to tap Approve...",
    });
  }

  prepareReceiverConnection(sessionId: string, remoteDeviceId: string): void {
    const localDevice = useAppStore.getState().currentDevice;
    if (!localDevice || !this.signaling) return;
    if (this.connection) {
      this.connection.close();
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
      this.connection.close();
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

  private attachDataChannel(channel: RTCDataChannel, mode: Extract<TransportMode, "p2p" | "turn">): void {
    this.dataChannel = channel;
    const chunksByFile = new Map<string, Array<{ offset: number; data: Uint8Array }>>();
    const writableByFile = new Map<string, FileSystemWritableFileStream>();

    const transport = this.manager.attachP2PReceiver({
      channel,
      transportMode: mode,
      onApproveTransfer: async (transferId, totalFiles, totalBytes) => {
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
              useAppStore.getState().addReceivedFile({
                fileId,
                name,
                sizeBytes,
                downloadUrl: "",
                sha256: verified ? "Verified" : "Verification failed",
                verified,
                receivedAt: new Date().toISOString(),
              });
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
              .map((entry) => entry.data.buffer.slice(entry.data.byteOffset, entry.data.byteOffset + entry.data.byteLength) as ArrayBuffer);
            chunksByFile.delete(fileId);
            const blob = new Blob(ordered);
            const downloadUrl = URL.createObjectURL(blob);
            useAppStore.getState().addReceivedFile({
              fileId,
              name,
              sizeBytes,
              downloadUrl,
              sha256: verified ? "SHA-256 matched" : "SHA-256 mismatch",
              verified,
              receivedAt: new Date().toISOString(),
            });
          },
        };
      },
    });
    void transport;
  }

  async sendFilesToSession(files: File[], options?: { forceCloud?: boolean; encryptE2ee?: boolean }): Promise<void> {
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
      this.dataChannel.readyState === "open" &&
      session?.peerDeviceId;

    if (canUseP2P && session) {
      const targetId =
        session.creatorDeviceId === device.id ? session.peerDeviceId! : session.creatorDeviceId;
      await this.manager.startP2PSend({
        transferId: crypto.randomUUID(),
        sessionId: session.id,
        senderDeviceId: device.id,
        receiverDeviceId: targetId,
        channel: this.dataChannel!,
        files: sources,
        transportMode: state.connectionTransport === "turn" ? "turn" : "p2p",
      });
      return;
    }

    // Attempt P2P connection first if paired session exists and not forcing cloud
    if (!options?.forceCloud && session && session.status === "paired") {
      const targetId =
        session.creatorDeviceId === device.id ? session.peerDeviceId! : session.creatorDeviceId;
      try {
        await this.openPeerConnection(session.id, targetId, true);
        if (this.dataChannel && this.dataChannel.readyState === "open") {
          await this.manager.startP2PSend({
            transferId: crypto.randomUUID(),
            sessionId: session.id,
            senderDeviceId: device.id,
            receiverDeviceId: targetId,
            channel: this.dataChannel,
            files: sources,
            transportMode:
              useAppStore.getState().connectionTransport === "turn" ? "turn" : "p2p",
          });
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
    this.connection?.close();
    this.connection = null;
    this.dataChannel = null;
    this.signaling?.disconnect();
    this.signaling = null;
    useAppStore.getState().setWsConnected(false);
  }
}

export const droplinkRuntime = new DropLinkRuntime();
