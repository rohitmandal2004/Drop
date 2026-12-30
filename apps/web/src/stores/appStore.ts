import { create } from "zustand";
import type {
  DeviceInfo,
  NearbyDevice,
  PairingSession,
  ShareLinkRecord,
  TransferProgressSnapshot,
  TransferRecord,
  TransportMode,
} from "@droplink/shared-types";
import { DEFAULT_CHUNK_SIZE, DEFAULT_MAX_IN_FLIGHT } from "@droplink/transfer-protocol";
import { safeRandomUUID } from "../lib/deviceIdentity";
import { removeOpfsTempFile } from "../lib/fileSink";
import { loadRememberedDevices, type RememberedDevice } from "../lib/rememberedDevices";
import { transferWakeLock } from "../lib/wakeLock";

export interface ToastNotice {
  id: string;
  kind: "info" | "success" | "error";
  message: string;
}

export interface PairedPeerInfo {
  deviceId: string;
  name: string;
  platform: string;
}

export interface ConnectedPeerEntry {
  sessionId: string;
  session: PairingSession;
  peer: PairedPeerInfo;
  transport: TransportMode | null;
  isRelayFallback: boolean;
  connectedAt: string;
}

export interface BeamMessage {
  id: string;
  direction: "sent" | "received";
  text: string;
  sentAt: string;
  isUrl: boolean;
  delivered?: boolean;
  sessionId?: string;
  peerDeviceId?: string;
  peerName?: string;
}

export interface SessionStats {
  filesSent: number;
  filesReceived: number;
  bytesSent: number;
  bytesReceived: number;
}

export interface IncomingPairingPrompt {
  sessionId: string;
  peerDeviceId: string;
  peerDeviceName: string;
  peerPlatform: string;
}

export interface IncomingTransferPrompt {
  transferId: string;
  totalFiles: number;
  totalBytes: number;
  resolve: (approved: boolean) => void;
}

export interface ReceivedFileResult {
  fileId: string;
  name: string;
  relativePath?: string;
  mimeType?: string;
  sizeBytes: number;
  downloadUrl: string;
  file?: File;
  opfsKey?: string;
  storageMode?: "directory" | "opfs" | "memory";
  sha256: string;
  verified: boolean;
  receivedAt: string;
}

export interface CloudConsentPrompt {
  transferId: string;
  files: File[];
  reason: string;
  resolve: (decision: { approved: boolean; encryptE2ee: boolean }) => void;
}

interface AppState {
  accessToken: string | null;
  userId: string | null;
  userEmail: string | null;
  currentDevice: DeviceInfo | null;
  devices: DeviceInfo[];
  nearbyDevices: NearbyDevice[];
  activeSession: PairingSession | null;
  qrInviteSession: PairingSession | null;
  pairedPeer: PairedPeerInfo | null;
  connectedPeers: ConnectedPeerEntry[];
  selectedPeerSessionId: string | null;
  sendToAllPeers: boolean;
  publicRoomCode: string | null;
  rememberedDevices: RememberedDevice[];
  toasts: ToastNotice[];
  wsConnected: boolean;
  serverWaking: boolean;
  connectionError: string | null;
  connectionTransport: TransportMode | null;
  isRelayFallback: boolean;
  saveDirectoryName: string | null;
  autoAcceptIncoming: boolean;
  soundEnabled: boolean;
  beamMessages: BeamMessage[];
  sessionStats: SessionStats;
  activeTransfers: Record<string, TransferProgressSnapshot>;
  transferHistory: TransferRecord[];
  shareLinks: ShareLinkRecord[];
  receivedFiles: ReceivedFileResult[];
  pendingPairingPrompt: IncomingPairingPrompt | null;
  pendingTransferPrompt: IncomingTransferPrompt | null;
  pendingCloudConsent: CloudConsentPrompt | null;
  blockedFingerprints: string[];
  chunkSize: number;
  maxInFlight: number;
  requireCloudConsent: boolean;
  statusBanner: { kind: "info" | "success" | "error"; message: string } | null;

  setAuth: (auth: { token: string | null; userId: string | null; email: string | null }) => void;
  setCurrentDevice: (device: DeviceInfo | null) => void;
  setDevices: (devices: DeviceInfo[]) => void;
  setNearbyDevices: (devices: NearbyDevice[]) => void;
  setActiveSession: (session: PairingSession | null) => void;
  setQrInviteSession: (session: PairingSession | null) => void;
  setPairedPeer: (peer: PairedPeerInfo | null) => void;
  upsertConnectedPeer: (entry: ConnectedPeerEntry, select?: boolean) => void;
  updatePeerTransport: (
    sessionId: string,
    transport: TransportMode | null,
    isRelayFallback: boolean
  ) => void;
  updatePeerName: (deviceId: string, name: string) => void;
  selectConnectedPeer: (sessionId: string | null) => void;
  setSendToAllPeers: (enabled: boolean) => void;
  removeConnectedPeer: (sessionId: string) => void;
  clearConnectedPeers: () => void;
  setPublicRoomCode: (code: string | null) => void;
  setRememberedDevices: (devices: RememberedDevice[]) => void;
  pushToast: (message: string, kind?: "info" | "success" | "error") => void;
  dismissToast: (id: string) => void;
  setWsConnected: (connected: boolean) => void;
  setServerWaking: (waking: boolean) => void;
  setConnectionError: (error: string | null) => void;
  setConnectionTransport: (mode: TransportMode | null) => void;
  setRelayFallback: (relay: boolean) => void;
  setSaveDirectoryName: (name: string | null) => void;
  setAutoAcceptIncoming: (enabled: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  addBeamMessage: (msg: BeamMessage) => void;
  markBeamDelivered: (id: string) => void;
  clearBeamMessages: () => void;
  recordSentStats: (files: number, bytes: number) => void;
  recordReceivedStats: (files: number, bytes: number) => void;
  upsertTransferSnapshot: (snap: TransferProgressSnapshot) => void;
  removeTransferSnapshot: (transferId: string) => void;
  clearFinishedTransfers: () => void;
  setTransferHistory: (items: TransferRecord[]) => void;
  setShareLinks: (items: ShareLinkRecord[]) => void;
  addReceivedFile: (file: ReceivedFileResult) => void;
  clearReceivedFiles: () => void;
  setPendingPairingPrompt: (prompt: IncomingPairingPrompt | null) => void;
  setPendingTransferPrompt: (prompt: IncomingTransferPrompt | null) => void;
  setPendingCloudConsent: (prompt: CloudConsentPrompt | null) => void;
  toggleBlockedFingerprint: (fp: string) => void;
  updateSettings: (patch: {
    chunkSize?: number;
    maxInFlight?: number;
    requireCloudConsent?: boolean;
  }) => void;
  setStatusBanner: (banner: { kind: "info" | "success" | "error"; message: string } | null) => void;
  resetSessionState: () => void;
}

const TOKEN_STORAGE_KEY = "droplink.access_token";
const USER_STORAGE_KEY = "droplink.user_meta";
const SOUND_STORAGE_KEY = "droplink.sound_enabled";

function loadInitialSound(): boolean {
  try {
    const raw = localStorage.getItem(SOUND_STORAGE_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

function loadInitialAuth(): { token: string | null; userId: string | null; email: string | null } {
  const token =
    localStorage.getItem(TOKEN_STORAGE_KEY) ?? sessionStorage.getItem(TOKEN_STORAGE_KEY);
  const rawMeta =
    localStorage.getItem(USER_STORAGE_KEY) ?? sessionStorage.getItem(USER_STORAGE_KEY);
  if (!token || !rawMeta) return { token: null, userId: null, email: null };
  try {
    const parsed = JSON.parse(rawMeta) as { userId?: string; email?: string | null };
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
    localStorage.setItem(USER_STORAGE_KEY, rawMeta);
    return { token, userId: parsed.userId ?? null, email: parsed.email ?? null };
  } catch {
    return { token: null, userId: null, email: null };
  }
}

const initialAuth = loadInitialAuth();

export const useAppStore = create<AppState>((set) => ({
  accessToken: initialAuth.token,
  userId: initialAuth.userId,
  userEmail: initialAuth.email,
  currentDevice: null,
  devices: [],
  nearbyDevices: [],
  activeSession: null,
  qrInviteSession: null,
  pairedPeer: null,
  connectedPeers: [],
  selectedPeerSessionId: null,
  sendToAllPeers: false,
  publicRoomCode: null,
  rememberedDevices: loadRememberedDevices(),
  toasts: [],
  wsConnected: false,
  serverWaking: false,
  connectionError: null,
  connectionTransport: null,
  isRelayFallback: false,
  saveDirectoryName: null,
  autoAcceptIncoming: false,
  soundEnabled: loadInitialSound(),
  beamMessages: [],
  sessionStats: { filesSent: 0, filesReceived: 0, bytesSent: 0, bytesReceived: 0 },
  activeTransfers: {},
  transferHistory: [],
  shareLinks: [],
  receivedFiles: [],
  pendingPairingPrompt: null,
  pendingTransferPrompt: null,
  pendingCloudConsent: null,
  blockedFingerprints: [],
  chunkSize: DEFAULT_CHUNK_SIZE,
  maxInFlight: DEFAULT_MAX_IN_FLIGHT,
  requireCloudConsent: true,
  statusBanner: null,

  setAuth: ({ token, userId, email }) => {
    if (token && userId) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify({ userId, email }));
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      localStorage.removeItem(USER_STORAGE_KEY);
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(USER_STORAGE_KEY);
    }
    set({ accessToken: token, userId, userEmail: email });
  },

  setCurrentDevice: (currentDevice) => set({ currentDevice }),
  setDevices: (devices) => set({ devices }),
  setNearbyDevices: (nearbyDevices) => set({ nearbyDevices }),
  setActiveSession: (activeSession) =>
    set((state) => ({
      activeSession,
      ...(activeSession?.status === "open" ? { qrInviteSession: activeSession } : {}),
      ...(activeSession === null && state.connectedPeers.length === 0
        ? { qrInviteSession: null }
        : {}),
    })),
  setQrInviteSession: (qrInviteSession) =>
    set((state) => ({
      qrInviteSession,
      // When unpaired, also mirror open QR invite into activeSession for legacy selectors
      ...(state.connectedPeers.length === 0 ? { activeSession: qrInviteSession } : {}),
    })),
  setPairedPeer: (pairedPeer) => set({ pairedPeer }),
  upsertConnectedPeer: (entry, select = false) =>
    set((state) => {
      // Deduplicate by sessionId OR remote peer deviceId (replace older session with same peer)
      const filtered = state.connectedPeers.filter(
        (p) => p.sessionId !== entry.sessionId && p.peer.deviceId !== entry.peer.deviceId
      );
      const existing = state.connectedPeers.find(
        (p) => p.sessionId === entry.sessionId || p.peer.deviceId === entry.peer.deviceId
      );
      const merged: ConnectedPeerEntry = existing
        ? {
            ...existing,
            ...entry,
            transport: entry.transport ?? existing.transport,
            isRelayFallback: entry.isRelayFallback,
          }
        : entry;
      const nextPeers = [...filtered, merged];
      const nextSelectedId =
        select || !state.selectedPeerSessionId || !nextPeers.some((p) => p.sessionId === state.selectedPeerSessionId)
          ? merged.sessionId
          : state.selectedPeerSessionId;
      const selected = nextPeers.find((p) => p.sessionId === nextSelectedId) ?? merged;
      return {
        connectedPeers: nextPeers,
        selectedPeerSessionId: selected.sessionId,
        activeSession: selected.session,
        pairedPeer: selected.peer,
        connectionTransport: selected.transport,
        isRelayFallback: selected.isRelayFallback,
      };
    }),
  updatePeerTransport: (sessionId, transport, isRelayFallback) =>
    set((state) => {
      const nextPeers = state.connectedPeers.map((p) =>
        p.sessionId === sessionId ? { ...p, transport, isRelayFallback } : p
      );
      const selected = nextPeers.find((p) => p.sessionId === state.selectedPeerSessionId) ?? nextPeers[0];
      return {
        connectedPeers: nextPeers,
        ...(selected && selected.sessionId === sessionId
          ? { connectionTransport: transport, isRelayFallback }
          : {}),
      };
    }),
  updatePeerName: (deviceId, name) =>
    set((state) => {
      const nextPeers = state.connectedPeers.map((p) =>
        p.peer.deviceId === deviceId ? { ...p, peer: { ...p.peer, name } } : p
      );
      const selected = nextPeers.find((p) => p.sessionId === state.selectedPeerSessionId) ?? nextPeers[0];
      return {
        connectedPeers: nextPeers,
        ...(selected ? { pairedPeer: selected.peer } : {}),
      };
    }),
  selectConnectedPeer: (sessionId) =>
    set((state) => {
      const found = state.connectedPeers.find((p) => p.sessionId === sessionId) ?? state.connectedPeers[0] ?? null;
      if (!found) {
        return {
          selectedPeerSessionId: null,
          activeSession: state.qrInviteSession,
          pairedPeer: null,
          connectionTransport: null,
          isRelayFallback: false,
        };
      }
      return {
        selectedPeerSessionId: found.sessionId,
        activeSession: found.session,
        pairedPeer: found.peer,
        connectionTransport: found.transport,
        isRelayFallback: found.isRelayFallback,
      };
    }),
  setSendToAllPeers: (sendToAllPeers) => set({ sendToAllPeers }),
  removeConnectedPeer: (sessionId) =>
    set((state) => {
      const nextPeers = state.connectedPeers.filter((p) => p.sessionId !== sessionId);
      const nextSelected =
        nextPeers.find((p) => p.sessionId === state.selectedPeerSessionId) ??
        nextPeers[0] ??
        null;
      return {
        connectedPeers: nextPeers,
        selectedPeerSessionId: nextSelected?.sessionId ?? null,
        sendToAllPeers: nextPeers.length > 1 ? state.sendToAllPeers : false,
        activeSession: nextSelected ? nextSelected.session : state.qrInviteSession,
        pairedPeer: nextSelected?.peer ?? null,
        connectionTransport: nextSelected?.transport ?? null,
        isRelayFallback: nextSelected?.isRelayFallback ?? false,
      };
    }),
  clearConnectedPeers: () =>
    set((state) => ({
      connectedPeers: [],
      selectedPeerSessionId: null,
      sendToAllPeers: false,
      activeSession: state.qrInviteSession,
      pairedPeer: null,
      connectionTransport: null,
      isRelayFallback: false,
    })),
  setPublicRoomCode: (publicRoomCode) => set({ publicRoomCode }),
  setRememberedDevices: (rememberedDevices) => set({ rememberedDevices }),
  pushToast: (message, kind = "info") => {
    const id = safeRandomUUID();
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, kind, message }],
    }));
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        set((state) => ({
          toasts: state.toasts.filter((t) => t.id !== id),
        }));
      }, 3600);
    }
  },
  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setServerWaking: (serverWaking) => set({ serverWaking }),
  setConnectionError: (connectionError) => set({ connectionError }),
  setConnectionTransport: (connectionTransport) => set({ connectionTransport }),
  setRelayFallback: (isRelayFallback) => set({ isRelayFallback }),
  setSaveDirectoryName: (saveDirectoryName) => set({ saveDirectoryName }),
  setAutoAcceptIncoming: (autoAcceptIncoming) => set({ autoAcceptIncoming }),
  setSoundEnabled: (soundEnabled) => {
    try {
      localStorage.setItem(SOUND_STORAGE_KEY, String(soundEnabled));
    } catch {
      // ignore storage failure
    }
    set({ soundEnabled });
  },
  addBeamMessage: (msg) =>
    set((state) => {
      if (state.beamMessages.some((existing) => existing.id === msg.id)) {
        return state;
      }
      return {
        beamMessages: [msg, ...state.beamMessages].slice(0, 100),
      };
    }),
  markBeamDelivered: (id) =>
    set((state) => ({
      beamMessages: state.beamMessages.map((m) =>
        m.id === id ? { ...m, delivered: true } : m
      ),
    })),
  clearBeamMessages: () => set({ beamMessages: [] }),
  recordSentStats: (files, bytes) =>
    set((state) => ({
      sessionStats: {
        ...state.sessionStats,
        filesSent: state.sessionStats.filesSent + files,
        bytesSent: state.sessionStats.bytesSent + bytes,
      },
    })),
  recordReceivedStats: (files, bytes) =>
    set((state) => ({
      sessionStats: {
        ...state.sessionStats,
        filesReceived: state.sessionStats.filesReceived + files,
        bytesReceived: state.sessionStats.bytesReceived + bytes,
      },
    })),
  upsertTransferSnapshot: (snap) =>
    set((state) => {
      const next = {
        ...state.activeTransfers,
        [snap.transferId]: snap,
      };
      const activeCount = Object.values(next).filter((t) => t.status === "active").length;
      transferWakeLock.setActiveTransfers(activeCount);
      return { activeTransfers: next };
    }),
  removeTransferSnapshot: (transferId) =>
    set((state) => {
      const next = { ...state.activeTransfers };
      delete next[transferId];
      const activeCount = Object.values(next).filter((t) => t.status === "active").length;
      transferWakeLock.setActiveTransfers(activeCount);
      return { activeTransfers: next };
    }),
  clearFinishedTransfers: () =>
    set((state) => {
      const next: Record<string, TransferProgressSnapshot> = {};
      for (const [id, snap] of Object.entries(state.activeTransfers)) {
        if (
          snap.status !== "completed" &&
          snap.status !== "failed" &&
          snap.status !== "cancelled"
        ) {
          next[id] = snap;
        }
      }
      const activeCount = Object.values(next).filter((t) => t.status === "active").length;
      transferWakeLock.setActiveTransfers(activeCount);
      return { activeTransfers: next };
    }),
  setTransferHistory: (transferHistory) => set({ transferHistory }),
  setShareLinks: (shareLinks) => set({ shareLinks }),
  addReceivedFile: (file) =>
    set((state) => ({
      receivedFiles: [file, ...state.receivedFiles],
    })),
  clearReceivedFiles: () =>
    set((state) => {
      for (const f of state.receivedFiles) {
        if (f.downloadUrl.startsWith("blob:")) {
          URL.revokeObjectURL(f.downloadUrl);
        }
        if (f.opfsKey) {
          void removeOpfsTempFile(f.opfsKey);
        }
      }
      return { receivedFiles: [] };
    }),
  setPendingPairingPrompt: (pendingPairingPrompt) => set({ pendingPairingPrompt }),
  setPendingTransferPrompt: (pendingTransferPrompt) => set({ pendingTransferPrompt }),
  setPendingCloudConsent: (pendingCloudConsent) => set({ pendingCloudConsent }),
  toggleBlockedFingerprint: (fp) =>
    set((state) => ({
      blockedFingerprints: state.blockedFingerprints.includes(fp)
        ? state.blockedFingerprints.filter((item) => item !== fp)
        : [...state.blockedFingerprints, fp],
    })),
  updateSettings: (patch) =>
    set((state) => ({
      chunkSize: patch.chunkSize ?? state.chunkSize,
      maxInFlight: patch.maxInFlight ?? state.maxInFlight,
      requireCloudConsent: patch.requireCloudConsent ?? state.requireCloudConsent,
    })),
  setStatusBanner: (statusBanner) => set({ statusBanner }),
  resetSessionState: () =>
    set({
      currentDevice: null,
      devices: [],
      activeSession: null,
      qrInviteSession: null,
      pairedPeer: null,
      connectedPeers: [],
      selectedPeerSessionId: null,
      sendToAllPeers: false,
      autoAcceptIncoming: false,
      beamMessages: [],
      sessionStats: { filesSent: 0, filesReceived: 0, bytesSent: 0, bytesReceived: 0 },
      wsConnected: false,
      connectionTransport: null,
      isRelayFallback: false,
      pendingPairingPrompt: null,
      pendingTransferPrompt: null,
      pendingCloudConsent: null,
    }),
}));
