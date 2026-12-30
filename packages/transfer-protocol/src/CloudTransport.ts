import type { CloudUploadInitResponse } from "@droplink/shared-types";
import {
  decryptChunkAesGcm,
  encryptChunkAesGcm,
  generateE2eeKey,
  importE2eeKey,
  IncrementalSha256,
} from "./IntegrityVerifier.js";
import type { ChunkSink, ChunkSource } from "./WebRTCTransport.js";

export interface CompletedCloudPart {
  partNumber: number;
  etag: string;
}

export interface CloudApiAdapter {
  initiateMultipartUpload(params: {
    sessionId?: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    isE2ee: boolean;
    consentGranted: true;
  }): Promise<CloudUploadInitResponse>;

  completeMultipartUpload(params: {
    uploadId: string;
    objectKey: string;
    transferId: string;
    parts: CompletedCloudPart[];
    sha256: string;
  }): Promise<{ downloadUrl: string }>;

  getPresignedDownloadUrl(transferId: string): Promise<{
    downloadUrl: string;
    fileName: string;
    sizeBytes: number;
    isE2ee: boolean;
    sha256?: string;
  }>;
}

export interface CloudUploadOptions {
  source: ChunkSource;
  sessionId?: string;
  consentGranted: boolean;
  encryptClientSide: boolean;
  alreadyUploadedParts?: Map<number, string>;
  onPartProgress?: (uploadedBytes: number, totalBytes: number) => void;
  fetchImpl?: typeof fetch;
}

export interface CloudUploadResult {
  transferId: string;
  uploadId: string;
  objectKey: string;
  sha256: string;
  downloadUrl: string;
  e2eeKeyBase64Url?: string;
}

export class CloudTransport {
  private readonly api: CloudApiAdapter;
  private readonly fetchFn: typeof fetch;

  constructor(api: CloudApiAdapter, fetchImpl?: typeof fetch) {
    this.api = api;
    this.fetchFn = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async uploadFile(options: CloudUploadOptions): Promise<CloudUploadResult> {
    if (!options.consentGranted) {
      throw new Error(
        "Cloud fallback requires explicit user consent before uploading file data."
      );
    }

    const init = await this.api.initiateMultipartUpload({
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      fileName: options.source.name,
      mimeType: options.source.mimeType,
      sizeBytes: options.source.sizeBytes,
      isE2ee: options.encryptClientSide,
      consentGranted: true,
    });

    let cryptoKey: CryptoKey | undefined;
    let rawBase64Url: string | undefined;
    if (options.encryptClientSide) {
      const generated = await generateE2eeKey();
      cryptoKey = generated.cryptoKey;
      rawBase64Url = generated.rawBase64Url;
    }

    const hasher = new IncrementalSha256();
    const completedParts: CompletedCloudPart[] = [];
    let uploadedBytes = 0;

    for (const part of init.parts) {
      const offset = (part.partNumber - 1) * init.partSizeBytes;
      const length = Math.min(init.partSizeBytes, options.source.sizeBytes - offset);
      if (length <= 0) break;

      const plaintext = await options.source.readSlice(offset, length);
      hasher.update(plaintext);

      const existingEtag = options.alreadyUploadedParts?.get(part.partNumber);
      if (existingEtag) {
        completedParts.push({ partNumber: part.partNumber, etag: existingEtag });
        uploadedBytes += length;
        options.onPartProgress?.(uploadedBytes, options.source.sizeBytes);
        continue;
      }

      const bodyBytes = cryptoKey
        ? await encryptChunkAesGcm(cryptoKey, plaintext)
        : plaintext;

      const response = await this.fetchFn(part.presignedUrl, {
        method: "PUT",
        body: bodyBytes.buffer.slice(
          bodyBytes.byteOffset,
          bodyBytes.byteOffset + bodyBytes.byteLength
        ) as ArrayBuffer,
      });

      if (!response.ok) {
        throw new Error(`Cloud part ${part.partNumber} upload failed (${response.status})`);
      }

      const etag = response.headers.get("ETag")?.replace(/"/g, "") ?? `part-${part.partNumber}`;
      completedParts.push({ partNumber: part.partNumber, etag });
      uploadedBytes += length;
      options.onPartProgress?.(uploadedBytes, options.source.sizeBytes);
    }

    const sha256 = hasher.digestHex();
    const completed = await this.api.completeMultipartUpload({
      uploadId: init.uploadId,
      objectKey: init.objectKey,
      transferId: init.transferId,
      parts: completedParts,
      sha256,
    });

    return {
      transferId: init.transferId,
      uploadId: init.uploadId,
      objectKey: init.objectKey,
      sha256,
      downloadUrl: completed.downloadUrl,
      ...(rawBase64Url !== undefined ? { e2eeKeyBase64Url: rawBase64Url } : {}),
    };
  }

  async downloadFile(params: {
    transferId: string;
    sink: ChunkSink;
    e2eeKeyBase64Url?: string;
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
  }): Promise<{ sha256: string; verified: boolean }> {
    const info = await this.api.getPresignedDownloadUrl(params.transferId);
    const response = await this.fetchFn(info.downloadUrl);
    if (!response.ok) {
      throw new Error(`Cloud download failed (${response.status})`);
    }

    const rawBytes = new Uint8Array(await response.arrayBuffer());
    let finalBytes: Uint8Array = rawBytes;

    if (info.isE2ee) {
      if (!params.e2eeKeyBase64Url) {
        throw new Error("Missing E2EE decryption key for encrypted cloud download");
      }
      const key = await importE2eeKey(params.e2eeKeyBase64Url);
      finalBytes = await decryptChunkAesGcm(key, rawBytes);
    }

    const hasher = new IncrementalSha256();
    hasher.update(finalBytes);
    const sha256 = hasher.digestHex();

    await params.sink.writeChunk(0, finalBytes);
    params.onProgress?.(finalBytes.byteLength, info.sizeBytes || finalBytes.byteLength);

    const verified = info.sha256 ? info.sha256.toLowerCase() === sha256 : true;
    await params.sink.finalize(verified);
    return { sha256, verified };
  }
}
