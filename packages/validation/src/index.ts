import { z } from "zod";

export const MAX_FILENAME_LENGTH = 255;
export const MIN_CHUNK_SIZE = 16 * 1024;
export const MAX_CHUNK_SIZE = 1024 * 1024;
export const DEFAULT_CHUNK_SIZE = 256 * 1024;
export const MIN_IN_FLIGHT_CHUNKS = 1;
export const MAX_IN_FLIGHT_CHUNKS = 32;
export const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024 * 1024; // 50 GiB safety ceiling

const WINDOWS_RESERVED_BASENAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

/**
 * Sanitizes an untrusted peer-supplied filename against path traversal,
 * control characters, Windows reserved names, and excessive length.
 */
export function sanitizeFilename(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() ?? "";
  let cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[\s.]+$/, "")
    .trim();

  if (!cleaned) {
    return "untitled";
  }

  const dotIdx = cleaned.indexOf(".");
  const stem = (dotIdx === -1 ? cleaned : cleaned.slice(0, dotIdx)).toUpperCase();
  if (WINDOWS_RESERVED_BASENAMES.has(stem)) {
    cleaned = `_${cleaned}`;
  }

  if (cleaned.length > MAX_FILENAME_LENGTH) {
    const extIdx = cleaned.lastIndexOf(".");
    if (extIdx > 0 && cleaned.length - extIdx <= 16) {
      const ext = cleaned.slice(extIdx);
      cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH - ext.length) + ext;
    } else {
      cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH);
    }
  }

  return cleaned || "untitled";
}

/**
 * Sanitizes an optional peer-supplied relative folder path (e.g. "Photos/2026/beach.jpg"),
 * neutralizing path traversal segments ("..", "."), control chars, and Windows reserved names
 * on every path component while preserving subfolder structure.
 */
export function sanitizeRelativePath(rawPath: string): string {
  const segments = rawPath
    .split(/[/\\]+/)
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..")
    .slice(0, 16)
    .map((seg) => sanitizeFilename(seg))
    .filter((seg) => seg.length > 0);

  if (segments.length === 0) {
    return "untitled";
  }

  return segments.join("/");
}

export function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, "");
}

export const pairingCodeSchema = z
  .string()
  .transform(normalizePairingCode)
  .pipe(
    z
      .string()
      .regex(
        /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{8}$/,
        "Pairing code must be 8 valid Crockford Base32 characters"
      )
  );

export const devicePlatformSchema = z.enum(["web", "windows", "macos", "android", "ios"]);

export const deviceRegistrationSchema = z.object({
  name: z.string().trim().min(1).max(100),
  platform: devicePlatformSchema,
  deviceFingerprint: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{16,128}$/, "Invalid device fingerprint"),
  appVersion: z.string().trim().max(32).optional(),
  publicKeyJwk: z.record(z.unknown()).optional(),
});

export const uuidSchema = z.string().uuid();

export const transferInitSchema = z.object({
  version: z.literal(1),
  type: z.literal("transfer_init"),
  transferId: uuidSchema,
  sessionId: uuidSchema,
  senderDeviceId: uuidSchema,
  receiverDeviceId: uuidSchema,
  chunkSize: z.number().int().min(MIN_CHUNK_SIZE).max(MAX_CHUNK_SIZE),
  maxInFlight: z.number().int().min(MIN_IN_FLIGHT_CHUNKS).max(MAX_IN_FLIGHT_CHUNKS),
  totalFiles: z.number().int().min(1).max(10000),
  totalBytes: z.number().int().min(0).max(MAX_SINGLE_FILE_BYTES * 10),
  resumeFromManifest: z.boolean().default(false),
  timestamp: z.string().min(1),
});

export function expectedTotalChunks(sizeBytes: number, chunkSize: number): number {
  if (sizeBytes === 0) return 0;
  return Math.ceil(sizeBytes / chunkSize);
}

export const fileMetadataSchema = z.object({
  version: z.literal(1),
  type: z.literal("file_metadata"),
  transferId: uuidSchema,
  fileId: uuidSchema,
  fileIndex: z.number().int().min(0),
  name: z.string().min(1).max(1024),
  relativePath: z.string().min(1).max(1024).optional(),
  mimeType: z.string().trim().min(1).max(255).default("application/octet-stream"),
  sizeBytes: z.number().int().min(0).max(MAX_SINGLE_FILE_BYTES),
  totalChunks: z.number().int().min(0),
  sha256: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
  timestamp: z.string().min(1),
});

export interface ChunkBoundaryValidationResult {
  valid: boolean;
  reason?: string;
}

export function validateChunkBoundaries(params: {
  chunkIndex: number;
  byteOffset: number;
  chunkLength: number;
  fileSizeBytes: number;
  chunkSize: number;
}): ChunkBoundaryValidationResult {
  const { chunkIndex, byteOffset, chunkLength, fileSizeBytes, chunkSize } = params;
  const totalChunks = expectedTotalChunks(fileSizeBytes, chunkSize);

  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return {
      valid: false,
      reason: `chunkIndex ${chunkIndex} out of bounds [0, ${totalChunks - 1}]`,
    };
  }

  const expectedOffset = chunkIndex * chunkSize;
  if (byteOffset !== expectedOffset) {
    return {
      valid: false,
      reason: `byteOffset ${byteOffset} does not match expected ${expectedOffset}`,
    };
  }

  const expectedLength =
    chunkIndex === totalChunks - 1 ? fileSizeBytes - expectedOffset : chunkSize;

  if (chunkLength !== expectedLength || chunkLength <= 0) {
    return {
      valid: false,
      reason: `chunkLength ${chunkLength} does not match expected ${expectedLength}`,
    };
  }

  if (byteOffset + chunkLength > fileSizeBytes) {
    return {
      valid: false,
      reason: "chunk exceeds declared file size",
    };
  }

  return { valid: true };
}

export const shareLinkCreateSchema = z.object({
  transferId: uuidSchema,
  expiresInHours: z.number().int().min(1).max(168).default(24),
  maxDownloads: z.number().int().min(1).max(1000).nullable().default(null),
  isE2ee: z.boolean().default(false),
  password: z.string().min(6).max(128).optional(),
});
