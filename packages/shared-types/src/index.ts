export type DevicePlatform = "web" | "windows" | "macos" | "android" | "ios";

export type TransportMode = "p2p" | "turn" | "cloud";

export type TransferStatus =
  | "pending"
  | "negotiating"
  | "awaiting_consent"
  | "active"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

export type SessionStatus =
  | "open"
  | "pending_approval"
  | "paired"
  | "closed"
  | "expired";

export type PairingMethod = "code" | "qr" | "direct_invite";

export interface UserProfile {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  storageQuotaBytes: number;
  storageUsedBytes: number;
  defaultChunkSize: number;
  defaultMaxInFlight: number;
  requireCloudConsent: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceInfo {
  id: string;
  userId: string;
  name: string;
  platform: DevicePlatform;
  deviceFingerprint: string;
  appVersion?: string | undefined;
  isTrusted: boolean;
  online: boolean;
  lastSeenAt: string;
  revokedAt?: string | null | undefined;
}

export interface DeviceRegistrationRequest {
  name: string;
  platform: DevicePlatform;
  deviceFingerprint: string;
  appVersion?: string | undefined;
  publicKeyJwk?: Record<string, unknown> | undefined;
}

export interface PairingSession {
  id: string;
  creatorUserId: string;
  creatorDeviceId: string;
  peerUserId?: string | null | undefined;
  peerDeviceId?: string | null | undefined;
  peerDeviceName?: string | null | undefined;
  peerPlatform?: DevicePlatform | null | undefined;
  status: SessionStatus;
  pairingMethod: PairingMethod;
  pairingCode?: string | undefined;
  qrToken?: string | undefined;
  invitationUrl?: string | undefined;
  expiresAt: string;
  createdAt: string;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string | undefined;
  credential?: string | undefined;
}

export interface TransferFileDescriptor {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  totalChunks: number;
  sha256?: string | undefined;
}

export interface TransferProgressSnapshot {
  transferId: string;
  status: TransferStatus;
  transportMode: TransportMode;
  direction: "send" | "receive";
  currentFileId: string | null;
  currentFileName: string | null;
  totalFiles: number;
  completedFiles: number;
  totalBytes: number;
  bytesTransferred: number;
  progressPercent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
}

export interface TransferRecord {
  id: string;
  sessionId: string | null;
  senderUserId: string;
  senderDeviceId: string | null;
  receiverUserId: string | null;
  receiverDeviceId: string | null;
  transportMode: TransportMode;
  status: TransferStatus;
  totalFiles: number;
  totalBytes: number;
  bytesTransferred: number;
  chunkSize: number;
  files: TransferFileDescriptor[];
  isE2ee: boolean;
  cloudObjectKey?: string | null | undefined;
  expiresAt?: string | null | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface CloudUploadInitResponse {
  transferId: string;
  uploadId: string;
  objectKey: string;
  partSizeBytes: number;
  parts: Array<{
    partNumber: number;
    presignedUrl: string;
  }>;
  expiresAt: string;
}

export interface ShareLinkRecord {
  id: string;
  transferId: string;
  shareUrl: string;
  isE2ee: boolean;
  maxDownloads: number | null;
  downloadCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export type SignalingMessageType =
  | "presence_ping"
  | "presence_update"
  | "nearby_devices"
  | "pairing_request"
  | "pairing_approved"
  | "pairing_rejected"
  | "sdp_offer"
  | "sdp_answer"
  | "ice_candidate"
  | "transfer_control"
  | "heartbeat"
  | "heartbeat_ack"
  | "device_rename"
  | "room_hint"
  | "join_public_room"
  | "leave_public_room"
  | "join_pair_rooms"
  | "error";

export interface NearbyDevice {
  deviceId: string;
  name: string;
  platform: DevicePlatform;
  online: boolean;
  discoverySource?: "lan" | "room" | "paired" | undefined;
}

export interface SignalingEnvelope<TPayload = Record<string, unknown>> {
  type: SignalingMessageType;
  sessionId?: string | undefined;
  fromDeviceId?: string | undefined;
  targetDeviceId?: string | undefined;
  messageId: string;
  timestamp: string;
  payload: TPayload;
}
