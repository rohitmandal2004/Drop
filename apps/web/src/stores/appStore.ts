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
  saveDirectoryName: string | null;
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
  setSaveDirectoryName: (name: string | null) => void;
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

function loadInitialAuth(): { token: string | null; userId: string | null; email: string | null } {
  const token = sessionStorage.getItem(TOKEN_STORAGE_KEY);
  const rawMeta = sessionStorage.getItem(USER_STORAGE_KEY);
  if (!token || !rawMeta) return { token: null, userId: null, email: null };
  try {
    const parsed = JSON.parse(rawMeta) as { userId?: string; email?: string | null };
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
  saveDirectoryName: null,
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
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
      sessionStorage.setItem(USER_STORAGE_KEY, JSON.stringify({ userId, email }));
    } else {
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
  setSaveDirectoryName: (saveDirectoryName) => set({ saveDirectoryName }),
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
      wsConnected: false,
      connectionTransport: null,
      pendingPairingPrompt: null,
      pendingTransferPrompt: null,
      pendingCloudConsent: null,
    }),
}));
