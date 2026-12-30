import type {
  CloudUploadInitResponse,
  DeviceInfo,
  DevicePlatform,
  DeviceRegistrationRequest,
  IceServerConfig,
  PairingSession,
  ShareLinkRecord,
  TransferRecord,
} from "@droplink/shared-types";
import type { CloudApiAdapter, CompletedCloudPart } from "@droplink/transfer-protocol";

export interface ApiClientConfig {
  baseUrl: string;
  wsUrl: string;
  getAccessToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`API error (${status}): ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

export class DropLinkApiClient implements CloudApiAdapter {
  private readonly baseUrl: string;
  readonly wsUrl: string;
  private readonly getAccessToken: () => Promise<string | null>;
  private readonly fetchFn: typeof fetch;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.wsUrl = config.wsUrl.replace(/\/+$/, "");
    this.getAccessToken = config.getAccessToken;
    this.fetchFn = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getAccessToken();
    const headers = new Headers(init.headers);
    if (!headers.has("Content-Type") && init.body) {
      headers.set("Content-Type", "application/json");
    }
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!res.ok) {
      let detail = res.statusText;
      try {
        const body = (await res.json()) as { detail?: string };
        if (body.detail) detail = body.detail;
      } catch {
        // ignore parse failure
      }
      throw new ApiError(res.status, detail);
    }

    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }

  async createGuestSession(): Promise<{ accessToken: string; userId: string }> {
    const res = await this.request<{
      access_token: string;
      user_id: string;
    }>("/api/v1/auth/guest", {
      method: "POST",
    });
    return {
      accessToken: res.access_token,
      userId: res.user_id,
    };
  }

  async getIceServers(): Promise<IceServerConfig[]> {
    const res = await this.request<{ ice_servers: IceServerConfig[] }>("/api/v1/ice-servers");
    return res.ice_servers;
  }

  async registerDevice(payload: DeviceRegistrationRequest): Promise<DeviceInfo> {
    const r = await this.request<{
      id: string;
      user_id: string;
      device_name: string;
      platform: DeviceInfo["platform"];
      device_fingerprint: string;
      is_trusted: boolean;
      online: boolean;
      last_seen_at: string;
    }>("/api/v1/devices/register", {
      method: "POST",
      body: JSON.stringify({
        name: payload.name,
        platform: payload.platform,
        device_fingerprint: payload.deviceFingerprint,
        app_version: payload.appVersion,
        public_key_jwk: payload.publicKeyJwk,
      }),
    });
    return {
      id: r.id,
      userId: r.user_id,
      name: r.device_name,
      platform: r.platform,
      deviceFingerprint: r.device_fingerprint,
      isTrusted: r.is_trusted,
      online: r.online,
      lastSeenAt: r.last_seen_at,
    };
  }

  async listDevices(): Promise<DeviceInfo[]> {
    const rows = await this.request<
      Array<{
        id: string;
        user_id: string;
        device_name: string;
        platform: DeviceInfo["platform"];
        device_fingerprint: string;
        is_trusted: boolean;
        online: boolean;
        last_seen_at: string;
      }>
    >("/api/v1/devices");
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.device_name,
      platform: r.platform,
      deviceFingerprint: r.device_fingerprint,
      isTrusted: r.is_trusted,
      online: r.online,
      lastSeenAt: r.last_seen_at,
    }));
  }

  async deleteDevice(deviceId: string): Promise<void> {
    await this.request<void>(`/api/v1/devices/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
    });
  }

  async createSession(params: {
    deviceId: string;
    pairingMethod: "code" | "qr" | "direct_invite";
    ttlSeconds?: number;
  }): Promise<PairingSession> {
    const r = await this.request<{
      id: string;
      creator_user_id: string;
      creator_device_id: string;
      peer_user_id?: string | null;
      peer_device_id?: string | null;
      status: PairingSession["status"];
      pairing_method: PairingSession["pairingMethod"];
      pairing_code?: string;
      qr_token?: string;
      expires_at: string;
      created_at: string;
    }>("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify({
        device_id: params.deviceId,
        pairing_method: params.pairingMethod,
        ttl_seconds: params.ttlSeconds ?? 300,
      }),
    });
    return {
      id: r.id,
      creatorUserId: r.creator_user_id,
      creatorDeviceId: r.creator_device_id,
      peerUserId: r.peer_user_id,
      peerDeviceId: r.peer_device_id,
      status: r.status,
      pairingMethod: r.pairing_method,
      pairingCode: r.pairing_code,
      qrToken: r.qr_token,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  }

  async joinSession(params: {
    deviceId: string;
    pairingCode?: string;
    qrToken?: string;
  }): Promise<PairingSession> {
    const r = await this.request<{
      id: string;
      creator_user_id: string;
      creator_device_id: string;
      peer_user_id?: string | null;
      peer_device_id?: string | null;
      peer_device_name?: string | null;
      peer_platform?: DevicePlatform | null;
      status: PairingSession["status"];
      pairing_method: PairingSession["pairingMethod"];
      expires_at: string;
      created_at: string;
    }>("/api/v1/sessions/join", {
      method: "POST",
      body: JSON.stringify({
        device_id: params.deviceId,
        pairing_code: params.pairingCode,
        qr_token: params.qrToken,
      }),
    });
    return {
      id: r.id,
      creatorUserId: r.creator_user_id,
      creatorDeviceId: r.creator_device_id,
      peerUserId: r.peer_user_id,
      peerDeviceId: r.peer_device_id,
      peerDeviceName: r.peer_device_name ?? null,
      peerPlatform: r.peer_platform ?? null,
      status: r.status,
      pairingMethod: r.pairing_method,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  }

  async inviteDevice(params: {
    deviceId: string;
    targetDeviceId: string;
  }): Promise<PairingSession> {
    const r = await this.request<{
      id: string;
      creator_user_id: string;
      creator_device_id: string;
      peer_user_id?: string | null;
      peer_device_id?: string | null;
      peer_device_name?: string | null;
      peer_platform?: DevicePlatform | null;
      status: PairingSession["status"];
      pairing_method: PairingSession["pairingMethod"];
      expires_at: string;
      created_at: string;
    }>("/api/v1/sessions/invite", {
      method: "POST",
      body: JSON.stringify({
        device_id: params.deviceId,
        target_device_id: params.targetDeviceId,
      }),
    });
    return {
      id: r.id,
      creatorUserId: r.creator_user_id,
      creatorDeviceId: r.creator_device_id,
      peerUserId: r.peer_user_id,
      peerDeviceId: r.peer_device_id,
      peerDeviceName: r.peer_device_name ?? null,
      peerPlatform: r.peer_platform ?? null,
      status: r.status,
      pairingMethod: r.pairing_method,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  }

  async approveSession(sessionId: string, approved: boolean): Promise<PairingSession> {
    const r = await this.request<{
      id: string;
      creator_user_id: string;
      creator_device_id: string;
      peer_user_id?: string | null;
      peer_device_id?: string | null;
      status: PairingSession["status"];
      pairing_method: PairingSession["pairingMethod"];
      expires_at: string;
      created_at: string;
    }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/approve`, {
      method: "POST",
      body: JSON.stringify({ approved }),
    });
    return {
      id: r.id,
      creatorUserId: r.creator_user_id,
      creatorDeviceId: r.creator_device_id,
      peerUserId: r.peer_user_id,
      peerDeviceId: r.peer_device_id,
      status: r.status,
      pairingMethod: r.pairing_method,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  }

  async listTransfers(): Promise<TransferRecord[]> {
    const rows = await this.request<
      Array<{
        id: string;
        session_id: string | null;
        sender_user_id: string;
        sender_device_id: string | null;
        receiver_user_id: string | null;
        receiver_device_id: string | null;
        transport_mode: TransferRecord["transportMode"];
        status: TransferRecord["status"];
        total_files: number;
        total_bytes: number;
        bytes_transferred: number;
        chunk_size: number;
        file_manifest: TransferRecord["files"];
        is_e2ee: boolean;
        cloud_object_key?: string | null;
        expires_at?: string | null;
        created_at: string;
        updated_at: string;
      }>
    >("/api/v1/transfers");

    return rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      senderUserId: r.sender_user_id,
      senderDeviceId: r.sender_device_id,
      receiverUserId: r.receiver_user_id,
      receiverDeviceId: r.receiver_device_id,
      transportMode: r.transport_mode,
      status: r.status,
      totalFiles: r.total_files,
      totalBytes: r.total_bytes,
      bytesTransferred: r.bytes_transferred,
      chunkSize: r.chunk_size,
      files: r.file_manifest,
      isE2ee: r.is_e2ee,
      cloudObjectKey: r.cloud_object_key,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async initiateMultipartUpload(params: {
    sessionId?: string;
    senderDeviceId?: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    isE2ee: boolean;
    consentGranted: true;
  }): Promise<CloudUploadInitResponse> {
    const r = await this.request<{
      transfer_id: string;
      upload_id: string;
      object_key: string;
      part_size_bytes: number;
      parts: Array<{ part_number: number; presigned_url: string }>;
      expires_at: string;
    }>("/api/v1/uploads/initiate", {
      method: "POST",
      body: JSON.stringify({
        session_id: params.sessionId,
        sender_device_id: params.senderDeviceId ?? "unknown-device",
        file_name: params.fileName,
        mime_type: params.mimeType,
        size_bytes: params.sizeBytes,
        is_e2ee: params.isE2ee,
        consent_granted: params.consentGranted,
      }),
    });

    return {
      transferId: r.transfer_id,
      uploadId: r.upload_id,
      objectKey: r.object_key,
      partSizeBytes: r.part_size_bytes,
      parts: r.parts.map((p) => ({
        partNumber: p.part_number,
        presignedUrl: p.presigned_url,
      })),
      expiresAt: r.expires_at,
    };
  }

  async completeMultipartUpload(params: {
    uploadId: string;
    objectKey: string;
    transferId: string;
    parts: CompletedCloudPart[];
    sha256: string;
  }): Promise<{ downloadUrl: string }> {
    const r = await this.request<{ download_url: string }>(
      `/api/v1/uploads/${encodeURIComponent(params.transferId)}/complete`,
      {
        method: "POST",
        body: JSON.stringify({
          parts: params.parts.map((p) => ({ part_number: p.partNumber, etag: p.etag })),
          sha256: params.sha256,
        }),
      }
    );
    return { downloadUrl: r.download_url };
  }

  async getPresignedDownloadUrl(transferId: string): Promise<{
    downloadUrl: string;
    fileName: string;
    sizeBytes: number;
    isE2ee: boolean;
    sha256?: string;
  }> {
    const r = await this.request<{
      download_url: string;
      file_name: string;
      size_bytes: number;
      is_e2ee: boolean;
      sha256?: string;
    }>(`/api/v1/uploads/${encodeURIComponent(transferId)}/download`, {
      method: "POST",
    });
    return {
      downloadUrl: r.download_url,
      fileName: r.file_name,
      sizeBytes: r.size_bytes,
      isE2ee: r.is_e2ee,
      ...(r.sha256 !== undefined ? { sha256: r.sha256 } : {}),
    };
  }

  async createShareLink(params: {
    transferId: string;
    expiresInHours?: number;
    maxDownloads?: number | null;
    isE2ee?: boolean;
  }): Promise<ShareLinkRecord> {
    const r = await this.request<{
      id: string;
      transfer_id: string;
      share_token?: string;
      share_path?: string;
      is_e2ee: boolean;
      max_downloads: number | null;
      download_count: number;
      expires_at: string;
      revoked_at: string | null;
      created_at: string;
    }>("/api/v1/shares", {
      method: "POST",
      body: JSON.stringify({
        transfer_id: params.transferId,
        expires_in_hours: params.expiresInHours ?? 24,
        max_downloads: params.maxDownloads ?? null,
        is_e2ee: params.isE2ee ?? false,
      }),
    });

    return {
      id: r.id,
      transferId: r.transfer_id,
      shareUrl: r.share_path ?? "",
      isE2ee: r.is_e2ee,
      maxDownloads: r.max_downloads,
      downloadCount: r.download_count,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
    };
  }

  async listShareLinks(): Promise<ShareLinkRecord[]> {
    const rows = await this.request<
      Array<{
        id: string;
        transfer_id: string;
        is_e2ee: boolean;
        max_downloads: number | null;
        download_count: number;
        expires_at: string;
        revoked_at: string | null;
        created_at: string;
      }>
    >("/api/v1/shares");
    return rows.map((r) => ({
      id: r.id,
      transferId: r.transfer_id,
      shareUrl: "",
      isE2ee: r.is_e2ee,
      maxDownloads: r.max_downloads,
      downloadCount: r.download_count,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
    }));
  }

  async revokeShareLink(shareId: string): Promise<void> {
    await this.request<void>(`/api/v1/shares/${encodeURIComponent(shareId)}`, {
      method: "DELETE",
    });
  }
}
