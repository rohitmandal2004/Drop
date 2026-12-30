import { ApiError, DropLinkApiClient } from "@droplink/api-client";
import type {
  IceServerConfig,
  NearbyDevice,
  PairingSession,
  TransportMode,
} from "@droplink/shared-types";
import {
  CHUNK_SUBHEADER_BYTES,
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
import { useAppStore, type ConnectedPeerEntry } from "../stores/appStore";
import {
  detectDevicePlatform,
  getDefaultDeviceName,
  getOrCreateDeviceFingerprint,
  safeRandomUUID,
  setSavedDeviceName,
} from "./deviceIdentity";
import { getFileRelativePath } from "./droppedFiles";
import { clearAllOpfsTempFiles, createIncomingFileSink } from "./fileSink";
import { discoverPublicIpv4Hint } from "./networkHint";
import { RelayDataChannel } from "./relayDataChannel";
import {
  generatePairKey,
  loadRememberedDevices,
  removeRememberedDevice,
  saveRememberedDevice,
} from "./rememberedDevices";
import { playBeamChime, playConnectedChime, playReceiveChime } from "./soundEffects";

interface SidebandBeamPayload {
  kind: "beam_text";
  id: string;
  text: string;
  sentAt: string;
}

interface SidebandBeamAckPayload {
  kind: "beam_ack";
  id: string;
}

interface SidebandRenamePayload {
  kind: "peer_rename";
  name: string;
}

interface SidebandDisconnectPayload {
  kind: "peer_disconnect";
}

interface SidebandPairRememberPayload {
  kind: "pair_remember";
  pairKey: string;
  deviceName: string;
  platform: string;
}

type SidebandPayload =
  | SidebandBeamPayload
  | SidebandBeamAckPayload
  | SidebandRenamePayload
  | SidebandDisconnectPayload
  | SidebandPairRememberPayload;

interface PeerConnectionSlot {
  sessionId: string;
  remoteDeviceId: string;
  connection: ConnectionManager | null;
  dataChannel: RTCDataChannel | null;
  senderChannel: DataChannelLike | null;
  relayChannel: RelayDataChannel | null;
  relaySenderChannel: DataChannelLike | null;
  rtcOpenPromise: Promise<void> | null;
  transferManager: TransferManager;
  relayTransferManager: TransferManager;
  intentionalDisconnect: boolean;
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
  realChannel: DataChannelLike,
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
  private slots = new Map<string, PeerConnectionSlot>();
  private transferOwners = new Map<string, TransferManager>();
  private activeSenderTransferIds = new Set<string>();
  private seenBeamIds = new Set<string>();
  private fallbackManager: TransferManager | null = null;
  private iceServers: IceServerConfig[] = [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
        "stun:stun.cloudflare.com:3478",
      ],
    },
  ];
  private preferredSaveHandle: FileSystemDirectoryHandle | null = null;
  private bootstrapInFlight: Promise<void> | null = null;
  private opfsCleanedOnStart = false;

  /**
   * Backward-compatible accessor returning the selected peer's TransferManager (or a fallback).
   */
  get manager(): TransferManager {
    const selectedId = useAppStore.getState().selectedPeerSessionId;
    if (selectedId) {
      const slot = this.slots.get(selectedId);
      if (slot) return slot.transferManager;
    }
    const first = this.slots.values().next().value;
    if (first) return first.transferManager;
    if (!this.fallbackManager) {
      this.fallbackManager = this.createTransferManager(false);
    }
    return this.fallbackManager;
  }

  pauseTransfer(transferId: string): void {
    const owner = this.transferOwners.get(transferId) ?? this.manager;
    owner.pauseTransfer(transferId);
  }

  resumeTransfer(transferId: string): void {
    const owner = this.transferOwners.get(transferId) ?? this.manager;
    owner.resumeTransfer(transferId);
  }

  cancelTransfer(transferId: string): void {
    const owner = this.transferOwners.get(transferId) ?? this.manager;
    owner.cancelTransfer(transferId);
  }

  private createTransferManager(isRelay: boolean, maxSctp?: number): TransferManager {
    const { chunkSize, maxInFlight } = useAppStore.getState();
    const mgr = isRelay
      ? new TransferManager({ chunkSize: 64 * 1024, maxInFlight: 4 })
      : new TransferManager({
          chunkSize: Math.max(
            MIN_CHUNK_SIZE,
            Math.min(chunkSize, (maxSctp ?? 262144) - FRAME_HEADER_BYTES - CHUNK_SUBHEADER_BYTES)
          ),
          maxInFlight,
        });
    mgr.subscribe((snapshot) => {
      this.transferOwners.set(snapshot.transferId, mgr);
      useAppStore.getState().upsertTransferSnapshot(snapshot);
    });
    return mgr;
  }

  private getOrCreateSlot(sessionId: string, remoteDeviceId: string): PeerConnectionSlot {
    const existing = this.slots.get(sessionId);
    if (existing) {
      return existing;
    }

    // If we already had an older session with the exact same remoteDeviceId, retire that older slot
    for (const [oldSessionId, oldSlot] of Array.from(this.slots.entries())) {
      if (oldSlot.remoteDeviceId === remoteDeviceId && oldSessionId !== sessionId) {
        this.closeSlot(oldSessionId, false);
      }
    }

    const slot: PeerConnectionSlot = {
      sessionId,
      remoteDeviceId,
      connection: null,
      dataChannel: null,
      senderChannel: null,
      relayChannel: null,
      relaySenderChannel: null,
      rtcOpenPromise: null,
      transferManager: this.createTransferManager(false),
      relayTransferManager: this.createTransferManager(true),
      intentionalDisconnect: false,
    };
    this.slots.set(sessionId, slot);
    return slot;
  }

  private closeSlot(sessionId: string, notifyPeer: boolean): void {
    const slot = this.slots.get(sessionId);
    if (!slot) return;
    slot.intentionalDisconnect = true;

    if (notifyPeer) {
      const bye: SidebandDisconnectPayload = { kind: "peer_disconnect" };
      this.sendSidebandOnSlot(slot, JSON.stringify(bye));
    }

    slot.connection?.close();
    slot.connection = null;
    slot.dataChannel = null;
    slot.senderChannel = null;
    slot.relayChannel?.close();
    slot.relayChannel = null;
    slot.relaySenderChannel = null;
    slot.rtcOpenPromise = null;
    this.slots.delete(sessionId);
  }

  private sendSidebandOnSlot(slot: PeerConnectionSlot, serialized: string): boolean {
    let sent = false;
    if (slot.dataChannel && slot.dataChannel.readyState === "open") {
      try {
        slot.dataChannel.send(serialized);
        sent = true;
      } catch {
        // fall through to signaling relay
      }
    }
    if (slot.relayChannel && slot.relayChannel.readyState === "open") {
      try {
        slot.relayChannel.sendText(serialized);
        sent = true;
      } catch {
        // ignore if primary RTC delivered
      }
    } else if (this.signaling?.isConnected) {
      this.signaling.send({
        type: "transfer_control",
        sessionId: slot.sessionId,
        targetDeviceId: slot.remoteDeviceId,
        payload: { relayKind: "text", text: serialized },
      });
      sent = true;
    }
    return sent;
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

    if (!this.opfsCleanedOnStart) {
      this.opfsCleanedOnStart = true;
      void clearAllOpfsTempFiles();
    }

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
      for (const sessionId of Array.from(this.slots.keys())) {
        const slot = this.slots.get(sessionId);
        if (slot) {
          slot.relayChannel?.close();
          slot.relayChannel = null;
          slot.relaySenderChannel = null;
        }
      }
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

    const syncRooms = (sigClient: SignalingClient) => {
      sendIpv4Hint(sigClient);
      const remembered = loadRememberedDevices();
      if (remembered.length > 0) {
        sigClient.send({
          type: "join_pair_rooms",
          payload: { pairKeys: remembered.map((d) => d.pairKey) },
        });
      }
      const activePubRoom = useAppStore.getState().publicRoomCode;
      if (activePubRoom) {
        sigClient.send({
          type: "join_public_room",
          payload: { roomCode: activePubRoom },
        });
      }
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
          syncRooms(sig);
        }
      },
    });

    sig.on("nearby_devices", (env) => {
      const payload = env.payload as { devices?: NearbyDevice[] };
      if (Array.isArray(payload.devices)) {
        const myId = useAppStore.getState().currentDevice?.id ?? device.id;
        const seenIds = new Set<string>();
        const filtered = payload.devices.filter((d) => {
          if (!d?.deviceId || d.deviceId === myId || seenIds.has(d.deviceId)) {
            return false;
          }
          seenIds.add(d.deviceId);
          return true;
        });
        useAppStore.getState().setNearbyDevices(filtered);
        // Sync updated peer names for already connected peers too
        for (const dev of filtered) {
          useAppStore.getState().updatePeerName(dev.deviceId, dev.name);
        }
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
      if (!env.sessionId) return;

      const payload = env.payload as {
        peerDeviceName?: string;
        peerPlatform?: string;
      };
      const existingPeer = store.connectedPeers.find((p) => p.sessionId === env.sessionId);
      if (existingPeer && this.slots.has(env.sessionId)) {
        return;
      }

      const active = store.activeSession;
      const wasPendingApproval =
        active?.id === env.sessionId && active.status === "pending_approval";

      const peerId = env.fromDeviceId ?? active?.peerDeviceId ?? null;
      if (!peerId) return;

      const nearby = store.nearbyDevices.find((d) => d.deviceId === peerId);
      const peerName = payload.peerDeviceName ?? nearby?.name ?? "Connected Device";
      const peerPlatform = payload.peerPlatform ?? nearby?.platform ?? "web";

      const pairedSession: PairingSession =
        active && active.id === env.sessionId
          ? {
              ...active,
              peerDeviceId: peerId,
              status: "paired",
            }
          : {
              id: env.sessionId,
              creatorUserId: store.currentDevice?.userId ?? "",
              creatorDeviceId: store.currentDevice?.id ?? "",
              peerDeviceId: peerId,
              status: "paired",
              pairingMethod: "direct_invite",
              expiresAt: new Date(Date.now() + 600_000).toISOString(),
              createdAt: new Date().toISOString(),
            };

      // If this consumed our open QR invite, clear qrInviteSession so a fresh one can be generated for additional devices
      if (store.qrInviteSession?.id === env.sessionId) {
        store.setQrInviteSession(null);
      }

      const shouldAutoSelect = store.connectedPeers.length === 0;
      store.upsertConnectedPeer(
        {
          sessionId: env.sessionId,
          session: pairedSession,
          peer: { deviceId: peerId, name: peerName, platform: peerPlatform },
          transport: null,
          isRelayFallback: false,
          connectedAt: new Date().toISOString(),
        },
        shouldAutoSelect
      );

      store.setStatusBanner({
        kind: "success",
        message: `Connected to ${peerName}. Establishing peer-to-peer connection...`,
      });

      this.ensureRelayChannel(env.sessionId, peerId);
      if (wasPendingApproval) {
        void this.openPeerConnection(env.sessionId, peerId, true).catch(() => {});
      } else {
        const slot = this.slots.get(env.sessionId);
        if (!slot?.connection) {
          this.prepareReceiverConnection(env.sessionId, peerId);
        }
      }
    });

    sig.on("pairing_rejected", (env) => {
      const store = useAppStore.getState();
      if (env.sessionId && store.activeSession?.id === env.sessionId) {
        store.removeConnectedPeer(env.sessionId);
        store.setStatusBanner({
          kind: "error",
          message: "Pairing request was declined by the remote device.",
        });
      }
    });

    sig.on("sdp_offer", (env) => {
      if (!env.sessionId || !env.fromDeviceId) return;
      const slot = this.slots.get(env.sessionId);
      if (!slot?.connection) {
        this.prepareReceiverConnection(env.sessionId, env.fromDeviceId);
        const created = this.slots.get(env.sessionId);
        void created?.connection
          ?.acceptOffer(env.payload as { sdp: string; type: RTCSdpType })
          .catch(() => {});
      }
    });

    // Global fallback for paired instant messages, acks, renames & disconnects over signaling WebSocket
    sig.on("transfer_control", (env) => {
      const payload = env.payload as { relayKind?: string; text?: string } | undefined;
      if (payload?.relayKind !== "text" || typeof payload.text !== "string") return;
      if (!env.sessionId || !env.fromDeviceId) return;
      const store = useAppStore.getState();
      const isKnownSession =
        store.connectedPeers.some((p) => p.sessionId === env.sessionId) ||
        (store.activeSession?.status === "paired" && store.activeSession.id === env.sessionId);
      if (!isKnownSession) return;
      this.handleSidebandText(payload.text, {
        sessionId: env.sessionId,
        remoteDeviceId: env.fromDeviceId,
      });
    });

    await sig.connect();
    this.signaling = sig;
    useAppStore.getState().setWsConnected(true);
    useAppStore.getState().setServerWaking(false);
    useAppStore.getState().setConnectionError(null);
    syncRooms(sig);

    // Re-attach relay channels for any existing connected peers after signaling re-bootstrap
    for (const entry of useAppStore.getState().connectedPeers) {
      this.ensureRelayChannel(entry.sessionId, entry.peer.deviceId);
    }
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
      const peerRename: SidebandRenamePayload = { kind: "peer_rename", name: trimmed };
      const serializedRename = JSON.stringify(peerRename);
      for (const slot of this.slots.values()) {
        this.sendSidebandOnSlot(slot, serializedRename);
      }
      state.setStatusBanner({
        kind: "success",
        message: `Device renamed to "${trimmed}".`,
      });
      return;
    }

    await this.bootstrapDeviceAndSignaling();
  }

  refreshNearbyDevices(): void {
    if (this.signaling?.isConnected) {
      this.signaling.send({
        type: "presence_ping",
        payload: {},
      });
    } else if (useAppStore.getState().accessToken) {
      void this.bootstrapDeviceAndSignaling().catch(() => {});
    }
  }

  joinPublicRoom(rawCode: string): string {
    const cleaned = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 16);
    if (cleaned.length < 3) {
      throw new Error("Room code must be at least 3 characters (letters or numbers).");
    }
    const store = useAppStore.getState();
    store.setPublicRoomCode(cleaned);
    if (this.signaling?.isConnected) {
      this.signaling.send({
        type: "join_public_room",
        payload: { roomCode: cleaned },
      });
    }
    store.pushToast(`Joined Public Room ${cleaned}`, "success");
    return cleaned;
  }

  leavePublicRoom(): void {
    const store = useAppStore.getState();
    const prev = store.publicRoomCode;
    store.setPublicRoomCode(null);
    if (prev && this.signaling?.isConnected) {
      this.signaling.send({
        type: "leave_public_room",
        payload: { roomCode: prev },
      });
      store.pushToast(`Left Public Room ${prev}`, "info");
    }
  }

  forgetRememberedDevice(pairKey: string): void {
    const next = removeRememberedDevice(pairKey);
    useAppStore.getState().setRememberedDevices(next);
    useAppStore.getState().pushToast("Device removed from remembered list", "info");
  }

  private rememberPeerAndShareKey(
    sessionId: string,
    peerDeviceId: string,
    peerName: string,
    peerPlatform: string
  ): void {
    const localDevice = useAppStore.getState().currentDevice;
    if (!localDevice) return;
    const existing = loadRememberedDevices().find((d) => d.peerDeviceId === peerDeviceId);
    const pairKey = existing?.pairKey ?? generatePairKey();
    const updated = saveRememberedDevice({
      pairKey,
      peerDeviceId,
      peerName,
      peerPlatform,
      pairedAt: new Date().toISOString(),
    });
    useAppStore.getState().setRememberedDevices(updated);
    if (this.signaling?.isConnected) {
      this.signaling.send({
        type: "join_pair_rooms",
        payload: { pairKeys: [pairKey] },
      });
    }
    const slot = this.slots.get(sessionId);
    if (slot) {
      const payload: SidebandPairRememberPayload = {
        kind: "pair_remember",
        pairKey,
        deviceName: localDevice.name,
        platform: localDevice.platform,
      };
      this.sendSidebandOnSlot(slot, JSON.stringify(payload));
    }
  }

  async approvePairing(sessionId: string, peerDeviceId: string, approved: boolean): Promise<void> {
    const prompt = useAppStore.getState().pendingPairingPrompt;
    const updated = await apiClient.approveSession(sessionId, approved);
    useAppStore.getState().setPendingPairingPrompt(null);
    if (approved) {
      useAppStore.getState().upsertConnectedPeer(
        {
          sessionId,
          session: updated,
          peer: {
            deviceId: peerDeviceId,
            name: prompt?.peerDeviceName ?? "Remote Device",
            platform: prompt?.peerPlatform ?? "web",
          },
          transport: null,
          isRelayFallback: false,
          connectedAt: new Date().toISOString(),
        },
        true
      );
      this.prepareReceiverConnection(sessionId, peerDeviceId);
    }
  }

  async inviteNearbyDevice(targetDeviceId: string): Promise<void> {
    const store = useAppStore.getState();
    const localDevice = store.currentDevice;
    if (!localDevice) return;

    // If already connected to this peer, simply focus them
    const already = store.connectedPeers.find((p) => p.peer.deviceId === targetDeviceId);
    if (already) {
      store.selectConnectedPeer(already.sessionId);
      store.setStatusBanner({
        kind: "info",
        message: `Already connected to ${already.peer.name}.`,
      });
      return;
    }

    const target = store.nearbyDevices.find((d) => d.deviceId === targetDeviceId);
    const session = await apiClient.inviteDevice({
      deviceId: localDevice.id,
      targetDeviceId,
    });
    const peerName = session.peerDeviceName ?? target?.name ?? "Nearby Device";
    const peerPlatform = session.peerPlatform ?? target?.platform ?? "web";

    if (session.status === "paired") {
      store.upsertConnectedPeer(
        {
          sessionId: session.id,
          session,
          peer: { deviceId: targetDeviceId, name: peerName, platform: peerPlatform },
          transport: null,
          isRelayFallback: false,
          connectedAt: new Date().toISOString(),
        },
        true
      );
      this.ensureRelayChannel(session.id, targetDeviceId);
      this.rememberPeerAndShareKey(session.id, targetDeviceId, peerName, peerPlatform);
      store.setStatusBanner({
        kind: "info",
        message: `Connecting directly to ${peerName}...`,
      });
      void this.openPeerConnection(session.id, targetDeviceId, true).catch(() => {});
    } else {
      store.setActiveSession(session);
      store.setPairedPeer({ deviceId: targetDeviceId, name: peerName, platform: peerPlatform });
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

    if (joined.creatorDeviceId) {
      const nearby = store.nearbyDevices.find((d) => d.deviceId === joined.creatorDeviceId);
      const peerName = joined.peerDeviceName ?? nearby?.name ?? "Paired Device";
      const peerPlatform = joined.peerPlatform ?? nearby?.platform ?? "web";

      if (joined.status === "paired") {
        store.upsertConnectedPeer(
          {
            sessionId: joined.id,
            session: joined,
            peer: { deviceId: joined.creatorDeviceId, name: peerName, platform: peerPlatform },
            transport: null,
            isRelayFallback: false,
            connectedAt: new Date().toISOString(),
          },
          true
        );
        this.ensureRelayChannel(joined.id, joined.creatorDeviceId);
        this.rememberPeerAndShareKey(joined.id, joined.creatorDeviceId, peerName, peerPlatform);
        store.setStatusBanner({
          kind: "info",
          message: `Connecting directly to ${peerName}...`,
        });
        void this.openPeerConnection(joined.id, joined.creatorDeviceId, true).catch(() => {});
        return;
      }
      store.setActiveSession(joined);
      store.setPairedPeer({
        deviceId: joined.creatorDeviceId,
        name: peerName,
        platform: peerPlatform,
      });
      this.prepareReceiverConnection(joined.id, joined.creatorDeviceId);
    }
    store.setStatusBanner({
      kind: "info",
      message: "Connected to session. Establishing connection...",
    });
  }

  disconnectSession(sessionId?: string): void {
    const store = useAppStore.getState();
    const targetSessionId =
      sessionId ?? store.selectedPeerSessionId ?? store.activeSession?.id ?? null;

    if (!targetSessionId) {
      this.disconnectAllSessions();
      return;
    }

    const peerEntry = store.connectedPeers.find((p) => p.sessionId === targetSessionId);
    this.closeSlot(targetSessionId, true);
    store.removeConnectedPeer(targetSessionId);

    const remaining = useAppStore.getState().connectedPeers.length;
    if (remaining === 0) {
      store.setAutoAcceptIncoming(false);
      store.setStatusBanner({
        kind: "info",
        message: "Disconnected from peer. Ready to pair again.",
      });
    } else {
      store.setStatusBanner({
        kind: "info",
        message: `Disconnected from ${peerEntry?.peer.name ?? "peer"}. Still connected to ${remaining} ${
          remaining === 1 ? "device" : "devices"
        }.`,
      });
    }
  }

  disconnectAllSessions(): void {
    for (const sessionId of Array.from(this.slots.keys())) {
      this.closeSlot(sessionId, true);
    }
    this.activeSenderTransferIds.clear();
    this.seenBeamIds.clear();
    const store = useAppStore.getState();
    store.clearConnectedPeers();
    store.setAutoAcceptIncoming(false);
    store.setStatusBanner({
      kind: "info",
      message: "Disconnected from all devices. Ready to pair again.",
    });
  }

  private ensureRelayChannel(sessionId: string, remoteDeviceId: string): PeerConnectionSlot {
    const slot = this.getOrCreateSlot(sessionId, remoteDeviceId);
    if (!this.signaling) return slot;
    if (slot.relayChannel && slot.relayChannel.readyState !== "closed") {
      return slot;
    }
    slot.relayChannel?.close();
    const relay = new RelayDataChannel(this.signaling, sessionId, remoteDeviceId);
    slot.relayChannel = relay;
    slot.relaySenderChannel = this.attachMuxChannel(
      slot,
      relay,
      "turn",
      slot.relayTransferManager
    );
    return slot;
  }

  prepareReceiverConnection(sessionId: string, remoteDeviceId: string): void {
    const localDevice = useAppStore.getState().currentDevice;
    if (!localDevice || !this.signaling) return;
    const slot = this.ensureRelayChannel(sessionId, remoteDeviceId);
    if (slot.connection) {
      slot.intentionalDisconnect = true;
      slot.connection.close();
      slot.intentionalDisconnect = false;
    }
    slot.connection = new ConnectionManager({
      sessionId,
      localDeviceId: localDevice.id,
      remoteDeviceId,
      signaling: this.signaling,
      iceServers: this.iceServers,
      connectionTimeoutMs: 8_000,
      onDataChannel: (channel) => {
        this.attachDataChannel(slot, channel, "p2p");
      },
      onStateChange: (connState, mode) => {
        const store = useAppStore.getState();
        if (mode) {
          store.updatePeerTransport(sessionId, mode, false);
        }
        if (connState === "connected_p2p" || connState === "connected_turn") {
          store.setStatusBanner({
            kind: "success",
            message:
              connState === "connected_turn"
                ? "Connected via TURN relay."
                : "Direct peer-to-peer WebRTC DataChannel active.",
          });
          if (store.soundEnabled) {
            playConnectedChime();
          }
        } else if (connState === "fallback_recommended" || connState === "failed") {
          if (!slot.dataChannel || slot.dataChannel.readyState !== "open") {
            store.updatePeerTransport(sessionId, "turn", true);
            store.setStatusBanner({
              kind: "success",
              message: "Direct encrypted relay active. Ready to share files and folders.",
            });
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
    const slot = this.ensureRelayChannel(sessionId, remoteDeviceId);

    if (slot.rtcOpenPromise) {
      return slot.rtcOpenPromise;
    }

    if (slot.connection) {
      slot.intentionalDisconnect = true;
      slot.connection.close();
      slot.intentionalDisconnect = false;
    }

    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("WebRTC connection timed out"));
      }, 9_000);

      slot.connection = new ConnectionManager({
        sessionId,
        localDeviceId: localDevice.id,
        remoteDeviceId,
        signaling: this.signaling!,
        iceServers: this.iceServers,
        connectionTimeoutMs: 8_000,
        onDataChannel: (channel) => {
          this.attachDataChannel(slot, channel, "p2p");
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
          const store = useAppStore.getState();
          if (mode) {
            store.updatePeerTransport(sessionId, mode, false);
          }
          if (connState === "connected_p2p" || connState === "connected_turn") {
            store.setStatusBanner({
              kind: "success",
              message:
                connState === "connected_turn"
                  ? "Connected via TURN relay."
                  : "Direct peer-to-peer WebRTC DataChannel active.",
            });
            if (store.soundEnabled) {
              playConnectedChime();
            }
          } else if (connState === "fallback_recommended" || connState === "failed") {
            clearTimeout(timer);
            if (!slot.dataChannel || slot.dataChannel.readyState !== "open") {
              store.updatePeerTransport(sessionId, "turn", true);
              store.setStatusBanner({
                kind: "success",
                message: "Direct encrypted relay active. Ready to share files and folders.",
              });
            }
            reject(new Error("Direct WebRTC P2P unavailable"));
          }
        },
      });

      if (initiator) {
        void slot.connection.initiateConnection().catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
      }
    }).finally(() => {
      if (slot.rtcOpenPromise === promise) {
        slot.rtcOpenPromise = null;
      }
    });

    slot.rtcOpenPromise = promise;
    return promise;
  }

  private attachDataChannel(
    slot: PeerConnectionSlot,
    channel: RTCDataChannel,
    mode: Extract<TransportMode, "p2p" | "turn">
  ): void {
    slot.dataChannel = channel;
    slot.senderChannel = this.attachMuxChannel(slot, channel, mode, slot.transferManager);

    channel.onclose = () => {
      if (slot.dataChannel !== channel) return;
      slot.dataChannel = null;
      slot.senderChannel = null;
      if (!slot.intentionalDisconnect) {
        const store = useAppStore.getState();
        const stillPaired = store.connectedPeers.some((p) => p.sessionId === slot.sessionId);
        if (stillPaired && slot.relayChannel?.readyState === "open") {
          store.updatePeerTransport(slot.sessionId, "turn", true);
          store.setStatusBanner({
            kind: "info",
            message: "Direct WebRTC closed; switched to direct peer relay.",
          });
        }
      }
    };
  }

  private handleSidebandText(
    rawText: string,
    ctx: { sessionId: string; remoteDeviceId: string }
  ): void {
    try {
      const parsed = JSON.parse(rawText) as Partial<SidebandPayload>;
      if (parsed.kind === "peer_rename" && typeof parsed.name === "string" && parsed.name.trim()) {
        useAppStore.getState().updatePeerName(ctx.remoteDeviceId, parsed.name.trim());
        return;
      }
      if (
        parsed.kind === "pair_remember" &&
        typeof parsed.pairKey === "string" &&
        parsed.pairKey.length >= 16
      ) {
        const store = useAppStore.getState();
        const peerEntry = store.connectedPeers.find(
          (p) => p.sessionId === ctx.sessionId || p.peer.deviceId === ctx.remoteDeviceId
        );
        const updated = saveRememberedDevice({
          pairKey: parsed.pairKey,
          peerDeviceId: ctx.remoteDeviceId,
          peerName:
            (typeof parsed.deviceName === "string" && parsed.deviceName.trim()) ||
            peerEntry?.peer.name ||
            "Paired Device",
          peerPlatform:
            (typeof parsed.platform === "string" && parsed.platform.trim()) ||
            peerEntry?.peer.platform ||
            "web",
          pairedAt: new Date().toISOString(),
        });
        store.setRememberedDevices(updated);
        if (this.signaling?.isConnected) {
          this.signaling.send({
            type: "join_pair_rooms",
            payload: { pairKeys: [parsed.pairKey] },
          });
        }
        return;
      }
      if (parsed.kind === "peer_disconnect") {
        const store = useAppStore.getState();
        const peerEntry = store.connectedPeers.find((p) => p.sessionId === ctx.sessionId);
        this.closeSlot(ctx.sessionId, false);
        store.removeConnectedPeer(ctx.sessionId);
        if (peerEntry) {
          store.setStatusBanner({
            kind: "info",
            message: `${peerEntry.peer.name} disconnected.`,
          });
        }
        return;
      }
      if (parsed.kind === "beam_ack" && typeof parsed.id === "string" && parsed.id) {
        useAppStore.getState().markBeamDelivered(parsed.id);
        return;
      }
      if (parsed.kind === "beam_text" && typeof parsed.text === "string" && parsed.text.trim()) {
        const id = parsed.id ?? safeRandomUUID();
        const store = useAppStore.getState();
        const peerEntry = store.connectedPeers.find(
          (p) => p.sessionId === ctx.sessionId || p.peer.deviceId === ctx.remoteDeviceId
        );
        const alreadySeen =
          this.seenBeamIds.has(id) || store.beamMessages.some((m) => m.id === id);

        if (!alreadySeen) {
          this.seenBeamIds.add(id);
          if (this.seenBeamIds.size > 200) {
            const first = this.seenBeamIds.values().next().value;
            if (first) this.seenBeamIds.delete(first);
          }
          store.addBeamMessage({
            id,
            direction: "received",
            text: parsed.text,
            sentAt: parsed.sentAt ?? new Date().toISOString(),
            isUrl: looksLikeUrl(parsed.text),
            sessionId: ctx.sessionId,
            peerDeviceId: ctx.remoteDeviceId,
            peerName: peerEntry?.peer.name ?? store.pairedPeer?.name ?? "Peer",
          });
          if (store.soundEnabled) {
            playBeamChime();
          }
        }

        // Confirm receipt back to sender over whichever path(s) are open for this peer
        const ackPayload: SidebandBeamAckPayload = { kind: "beam_ack", id };
        const serializedAck = JSON.stringify(ackPayload);
        const slot = this.slots.get(ctx.sessionId);
        if (slot) {
          this.sendSidebandOnSlot(slot, serializedAck);
        } else if (this.signaling?.isConnected) {
          this.signaling.send({
            type: "transfer_control",
            sessionId: ctx.sessionId,
            targetDeviceId: ctx.remoteDeviceId,
            payload: { relayKind: "text", text: serializedAck },
          });
        }
      }
    } catch {
      // ignore malformed sideband frames
    }
  }

  private attachMuxChannel(
    slot: PeerConnectionSlot,
    channel: DataChannelLike,
    mode: Extract<TransportMode, "p2p" | "turn">,
    mgr: TransferManager
  ): DataChannelLike {
    const { senderChannel, receiverChannel } = createDataChannelMux(
      channel,
      () => this.activeSenderTransferIds,
      (rawText) =>
        this.handleSidebandText(rawText, {
          sessionId: slot.sessionId,
          remoteDeviceId: slot.remoteDeviceId,
        })
    );

    mgr.attachP2PReceiver({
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
      createFileSink: async ({ fileId, name, relativePath, sizeBytes }): Promise<ChunkSink> => {
        const inferredMime = inferMimeType(name);
        return createIncomingFileSink({
          fileId,
          name,
          ...(relativePath ? { relativePath } : {}),
          mimeType: inferredMime,
          preferredSaveHandle: this.preferredSaveHandle,
          onFinalized: (result, verified) => {
            const store = useAppStore.getState();
            const statusText =
              result.storageMode === "directory"
                ? verified
                  ? "Saved to folder · SHA-256 matched"
                  : "Verification failed"
                : verified
                ? "SHA-256 matched"
                : "SHA-256 mismatch";

            store.addReceivedFile({
              fileId,
              name: result.savedName ?? name,
              ...(relativePath ? { relativePath } : {}),
              mimeType: inferredMime,
              sizeBytes,
              downloadUrl: result.downloadUrl,
              ...(result.file ? { file: result.file } : {}),
              ...(result.opfsKey ? { opfsKey: result.opfsKey } : {}),
              storageMode: result.storageMode,
              sha256: statusText,
              verified,
              receivedAt: new Date().toISOString(),
            });
            if (verified) {
              store.recordReceivedStats(1, sizeBytes);
              if (store.soundEnabled) playReceiveChime();
            }
          },
        });
      },
    });

    return senderChannel;
  }

  private resolveTargetPeers(explicitSessionIds?: string[]): ConnectedPeerEntry[] {
    const state = useAppStore.getState();
    if (explicitSessionIds && explicitSessionIds.length > 0) {
      const idSet = new Set(explicitSessionIds);
      return state.connectedPeers.filter((p) => idSet.has(p.sessionId));
    }
    if (state.sendToAllPeers && state.connectedPeers.length > 1) {
      return state.connectedPeers;
    }
    const selected =
      state.connectedPeers.find((p) => p.sessionId === state.selectedPeerSessionId) ??
      state.connectedPeers[0];
    return selected ? [selected] : [];
  }

  async sendBeamText(rawText: string, targetSessionIds?: string[]): Promise<void> {
    const text = rawText.trim();
    if (!text) return;
    const state = useAppStore.getState();
    const device = state.currentDevice;
    const targets = this.resolveTargetPeers(targetSessionIds);
    if (!device || targets.length === 0) {
      throw new Error("Connect to a device first to beam text or links.");
    }

    const payload: SidebandBeamPayload = {
      kind: "beam_text",
      id: safeRandomUUID(),
      text,
      sentAt: new Date().toISOString(),
    };
    const serialized = JSON.stringify(payload);

    let sentViaAny = false;
    for (const target of targets) {
      const slot = this.ensureRelayChannel(target.sessionId, target.peer.deviceId);
      if (this.sendSidebandOnSlot(slot, serialized)) {
        sentViaAny = true;
      }
    }

    if (!sentViaAny) {
      throw new Error("Connection is not ready yet.");
    }

    this.seenBeamIds.add(payload.id);
    const singleTarget = targets.length === 1 ? targets[0] : null;
    useAppStore.getState().addBeamMessage({
      id: payload.id,
      direction: "sent",
      text: payload.text,
      sentAt: payload.sentAt,
      isUrl: looksLikeUrl(payload.text),
      delivered: false,
      ...(singleTarget
        ? {
            sessionId: singleTarget.sessionId,
            peerDeviceId: singleTarget.peer.deviceId,
          }
        : {}),
      peerName: singleTarget
        ? singleTarget.peer.name
        : `All (${targets.length}) devices`,
    });
  }

  private async sendFilesToPeerEntry(
    files: File[],
    target: ConnectedPeerEntry,
    localDeviceId: string
  ): Promise<void> {
    const slot = this.ensureRelayChannel(target.sessionId, target.peer.deviceId);

    const sources: ChunkSource[] = files.map((file) => {
      const relPath = getFileRelativePath(file);
      return {
        fileId: safeRandomUUID(),
        name: file.name,
        ...(relPath ? { relativePath: relPath } : {}),
        mimeType: file.type || inferMimeType(file.name),
        sizeBytes: file.size,
        readSlice: async (offset, length) => {
          const buf = await file.slice(offset, offset + length).arrayBuffer();
          return new Uint8Array(buf);
        },
      };
    });

    if ((!slot.dataChannel || slot.dataChannel.readyState !== "open") && slot.rtcOpenPromise) {
      await slot.rtcOpenPromise.catch(() => {});
    } else if (!slot.dataChannel || slot.dataChannel.readyState !== "open") {
      if (!slot.connection) {
        await this.openPeerConnection(target.sessionId, target.peer.deviceId, true).catch(() => {});
      }
    }

    const useRtc =
      slot.dataChannel && slot.senderChannel && slot.dataChannel.readyState === "open";
    const activeChannel = useRtc ? slot.senderChannel : slot.relaySenderChannel;
    const activeMgr = useRtc ? slot.transferManager : slot.relayTransferManager;
    const mode: Extract<TransportMode, "p2p" | "turn"> = useRtc
      ? target.transport === "turn"
        ? "turn"
        : "p2p"
      : "turn";

    if (!activeChannel || activeChannel.readyState !== "open") {
      throw new Error(`Connection to ${target.peer.name} is offline. Reconnect and try again.`);
    }

    if (!useRtc) {
      useAppStore.getState().updatePeerTransport(target.sessionId, "turn", true);
    }

    const transferId = safeRandomUUID();
    this.activeSenderTransferIds.add(transferId);
    const totalSentBytes = files.reduce((sum, f) => sum + f.size, 0);

    // Negotiate a cross-browser safe chunk size (critical for Safari iOS/macOS <-> Chrome/Firefox SCTP)
    let negotiatedChunkSize: number | undefined;
    if (useRtc) {
      const configuredChunk = useAppStore.getState().chunkSize;
      const maxSctp = slot.connection?.maxSctpMessageSize ?? 65536;
      const frameOverhead = FRAME_HEADER_BYTES + CHUNK_SUBHEADER_BYTES;
      const maxPayload = Math.max(MIN_CHUNK_SIZE, maxSctp - frameOverhead);
      const alignedCap = Math.max(MIN_CHUNK_SIZE, Math.floor(maxPayload / 4096) * 4096);
      negotiatedChunkSize = Math.min(configuredChunk, alignedCap);
    }

    try {
      await activeMgr.startP2PSend({
        transferId,
        sessionId: target.sessionId,
        senderDeviceId: localDeviceId,
        receiverDeviceId: target.peer.deviceId,
        channel: activeChannel,
        files: sources,
        transportMode: mode,
        ...(negotiatedChunkSize ? { chunkSize: negotiatedChunkSize } : {}),
      });
      useAppStore.getState().recordSentStats(files.length, totalSentBytes);
    } finally {
      this.activeSenderTransferIds.delete(transferId);
    }
  }

  /**
   * PairDrop-style 1-step instant send: drops or picks files directly for a nearby
   * (even unpaired!) device — auto-connects and streams immediately without extra clicks.
   */
  async sendFilesDirectlyToNearbyDevice(targetDeviceId: string, files: File[]): Promise<void> {
    if (files.length === 0) return;
    const existing = useAppStore
      .getState()
      .connectedPeers.find((p) => p.peer.deviceId === targetDeviceId);
    if (existing) {
      await this.sendFilesToSession(files, { targetSessionIds: [existing.sessionId] });
      return;
    }

    await this.inviteNearbyDevice(targetDeviceId);
    const connected = useAppStore
      .getState()
      .connectedPeers.find((p) => p.peer.deviceId === targetDeviceId);
    if (!connected) {
      throw new Error("Could not connect to target device.");
    }

    // Give WebRTC P2P up to 2.5s to open for maximum speed, then proceed via P2P or instant relay
    const slot = this.slots.get(connected.sessionId);
    if (slot?.rtcOpenPromise) {
      await Promise.race([
        slot.rtcOpenPromise.catch(() => {}),
        new Promise((r) => setTimeout(r, 2_500)),
      ]);
    }
    await this.sendFilesToSession(files, { targetSessionIds: [connected.sessionId] });
  }

  async sendFilesToSession(
    files: File[],
    options?: { forceCloud?: boolean; encryptE2ee?: boolean; targetSessionIds?: string[] }
  ): Promise<void> {
    const state = useAppStore.getState();
    const device = state.currentDevice;
    if (!device) {
      throw new Error("Local device is not registered");
    }
    const targets = this.resolveTargetPeers(options?.targetSessionIds);
    if (targets.length === 0) {
      throw new Error("Connect to a device first before sending files.");
    }

    const results = await Promise.allSettled(
      targets.map((target) => this.sendFilesToPeerEntry(files, target, device.id))
    );
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    );
    if (rejected.length > 0) {
      const firstErr = rejected[0]?.reason;
      throw firstErr instanceof Error ? firstErr : new Error("Failed to send files to peer.");
    }
  }

  disconnect(): void {
    for (const sessionId of Array.from(this.slots.keys())) {
      this.closeSlot(sessionId, false);
    }
    this.activeSenderTransferIds.clear();
    this.seenBeamIds.clear();
    this.signaling?.disconnect();
    this.signaling = null;
    useAppStore.getState().setWsConnected(false);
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
    case "heic":
      return "image/heic";
    case "heif":
      return "image/heif";
    case "avif":
      return "image/avif";
    case "bmp":
      return "image/bmp";
    case "pdf":
      return "application/pdf";
    case "txt":
    case "md":
    case "log":
      return "text/plain";
    case "csv":
      return "text/csv";
    case "html":
    case "htm":
      return "text/html";
    case "json":
      return "application/json";
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "webm":
      return "video/webm";
    case "mkv":
      return "video/x-matroska";
    case "avi":
      return "video/x-msvideo";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    case "wav":
      return "audio/wav";
    case "flac":
      return "audio/flac";
    case "ogg":
      return "audio/ogg";
    case "zip":
      return "application/zip";
    case "gz":
    case "tgz":
      return "application/gzip";
    case "tar":
      return "application/x-tar";
    case "7z":
      return "application/x-7z-compressed";
    case "rar":
      return "application/vnd.rar";
    case "doc":
      return "application/msword";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "xls":
      return "application/vnd.ms-excel";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "ppt":
      return "application/vnd.ms-powerpoint";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "apk":
      return "application/vnd.android.package-archive";
    case "dmg":
      return "application/x-apple-diskimage";
    case "pkg":
      return "application/octet-stream";
    case "exe":
    case "msi":
      return "application/x-msdownload";
    default:
      return "application/octet-stream";
  }
}

export const droplinkRuntime = new DropLinkRuntime();
