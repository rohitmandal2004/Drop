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

export interface PairedPeerInfo {
  deviceId: string;
  name: string;
  platform: string;
}

export interface BeamMessage {
  id: string;
  direction: "sent" | "received";
  text: string;
  sentAt: string;
  isUrl: boolean;
  delivered?: boolean;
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
  mimeType?: string;
  sizeBytes: number;
  downloadUrl: string;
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
  pairedPeer: PairedPeerInfo | null;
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
  setPairedPeer: (peer: PairedPeerInfo | null) => void;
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
  pairedPeer: null,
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
  setActiveSession: (activeSession) => set({ activeSession }),
  setPairedPeer: (pairedPeer) => set({ pairedPeer }),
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
    set((state) => ({
      activeTransfers: {
        ...state.activeTransfers,
        [snap.transferId]: snap,
      },
    })),
  removeTransferSnapshot: (transferId) =>
    set((state) => {
      const next = { ...state.activeTransfers };
      delete next[transferId];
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
      pairedPeer: null,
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
