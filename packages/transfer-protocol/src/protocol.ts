import {
  CHUNK_SUBHEADER_BYTES,
  FRAME_HEADER_BYTES,
  FRAME_MAGIC_0,
  FRAME_MAGIC_1,
  MAX_CHUNK_SIZE,
  MAX_CONTROL_FRAME_BYTES,
  PROTOCOL_VERSION,
} from "./constants.js";

export type ProtocolMessageType =
  | "transfer_init"
  | "file_metadata"
  | "chunk"
  | "chunk_ack"
  | "transfer_pause"
  | "transfer_resume"
  | "transfer_cancel"
  | "transfer_complete"
  | "transfer_error"
  | "integrity_check";

export const MESSAGE_TYPE_CODES: Record<ProtocolMessageType, number> = {
  transfer_init: 0x01,
  file_metadata: 0x02,
  chunk: 0x03,
  chunk_ack: 0x04,
  transfer_pause: 0x05,
  transfer_resume: 0x06,
  transfer_cancel: 0x07,
  transfer_complete: 0x08,
  transfer_error: 0x09,
  integrity_check: 0x0a,
};

const CODE_TO_MESSAGE_TYPE = new Map<number, ProtocolMessageType>(
  (Object.entries(MESSAGE_TYPE_CODES) as Array<[ProtocolMessageType, number]>).map(
    ([type, code]) => [code, type]
  )
);

export interface BaseProtocolMessage {
  version: typeof PROTOCOL_VERSION;
  type: ProtocolMessageType;
  transferId: string;
  timestamp: string;
}

export interface TransferInitMessage extends BaseProtocolMessage {
  type: "transfer_init";
  sessionId: string;
  senderDeviceId: string;
  receiverDeviceId: string;
  chunkSize: number;
  maxInFlight: number;
  totalFiles: number;
  totalBytes: number;
  resumeFromManifest: boolean;
}

export interface FileMetadataMessage extends BaseProtocolMessage {
  type: "file_metadata";
  fileId: string;
  fileIndex: number;
  name: string;
  relativePath?: string | undefined;
  mimeType: string;
  sizeBytes: number;
  totalChunks: number;
  sha256?: string | undefined;
}

export interface ChunkMessage {
  version: typeof PROTOCOL_VERSION;
  type: "chunk";
  transferId: string;
  fileId: string;
  chunkIndex: number;
  byteOffset: number;
  chunkLength: number;
  chunkCrc32: number;
  data: Uint8Array;
}

export interface ChunkAckMessage extends BaseProtocolMessage {
  type: "chunk_ack";
  fileId: string;
  ackedChunkIndex: number;
  contiguousUpToIndex: number;
  bytesReceived: number;
}

export interface TransferPauseMessage extends BaseProtocolMessage {
  type: "transfer_pause";
  reason: string;
}

export interface TransferResumeMessage extends BaseProtocolMessage {
  type: "transfer_resume";
  fileId: string;
  highestContiguousChunk: number;
  missingChunks: number[];
}

export interface TransferCancelMessage extends BaseProtocolMessage {
  type: "transfer_cancel";
  reason: string;
}

export interface TransferCompleteMessage extends BaseProtocolMessage {
  type: "transfer_complete";
  totalBytes: number;
  elapsedMs: number;
}

export interface TransferErrorMessage extends BaseProtocolMessage {
  type: "transfer_error";
  code: string;
  message: string;
  recoverable: boolean;
}

export interface IntegrityCheckMessage extends BaseProtocolMessage {
  type: "integrity_check";
  fileId: string;
  sha256: string;
  verified?: boolean | undefined;
}

export type ControlProtocolMessage =
  | TransferInitMessage
  | FileMetadataMessage
  | ChunkAckMessage
  | TransferPauseMessage
  | TransferResumeMessage
  | TransferCancelMessage
  | TransferCompleteMessage
  | TransferErrorMessage
  | IntegrityCheckMessage;

export type DecodedProtocolFrame = ControlProtocolMessage | ChunkMessage;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function updateCrc32(crc: number, bytes: Uint8Array): number {
  let c = crc >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    c = CRC32_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  }
  return c >>> 0;
}

export function computeCrc32(bytes: Uint8Array): number {
  return (updateCrc32(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

export function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(`Invalid UUID format: ${uuid}`);
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToUuid(bytes: Uint8Array, offset = 0): string {
  if (bytes.length - offset < 16) {
    throw new Error("Insufficient bytes for UUID");
  }
  const hex: string[] = [];
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[offset + i]!.toString(16).padStart(2, "0"));
  }
  const joined = hex.join("");
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20)}`;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function encodeControlFrame(
  message: ControlProtocolMessage,
  sequence = 0
): Uint8Array {
  const jsonBytes = textEncoder.encode(JSON.stringify(message));
  if (jsonBytes.length > MAX_CONTROL_FRAME_BYTES) {
    throw new Error(
      `Control frame exceeds maximum size (${jsonBytes.length} > ${MAX_CONTROL_FRAME_BYTES})`
    );
  }

  const buffer = new ArrayBuffer(FRAME_HEADER_BYTES + jsonBytes.length);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);

  view.setUint8(0, FRAME_MAGIC_0);
  view.setUint8(1, FRAME_MAGIC_1);
  view.setUint8(2, PROTOCOL_VERSION);
  view.setUint8(3, MESSAGE_TYPE_CODES[message.type]);
  view.setUint32(4, jsonBytes.length, false);
  view.setUint32(8, 0, false);
  view.setUint32(12, sequence >>> 0, false);

  out.set(jsonBytes, FRAME_HEADER_BYTES);
  return out;
}

export function encodeChunkFrame(params: {
  transferId: string;
  fileId: string;
  chunkIndex: number;
  byteOffset: number;
  data: Uint8Array;
  sequence?: number;
}): Uint8Array {
  const { transferId, fileId, chunkIndex, byteOffset, data, sequence = chunkIndex } = params;
  if (data.length > MAX_CHUNK_SIZE) {
    throw new Error(`Chunk length ${data.length} exceeds MAX_CHUNK_SIZE (${MAX_CHUNK_SIZE})`);
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
    throw new Error(`Invalid chunkIndex: ${chunkIndex}`);
  }
  if (!Number.isSafeInteger(byteOffset) || byteOffset < 0) {
    throw new Error(`Invalid byteOffset: ${byteOffset}`);
  }

  const payloadLength = CHUNK_SUBHEADER_BYTES + data.length;
  const buffer = new ArrayBuffer(FRAME_HEADER_BYTES + payloadLength);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);

  view.setUint8(0, FRAME_MAGIC_0);
  view.setUint8(1, FRAME_MAGIC_1);
  view.setUint8(2, PROTOCOL_VERSION);
  view.setUint8(3, MESSAGE_TYPE_CODES.chunk);
  view.setUint32(4, payloadLength, false);
  view.setUint32(8, 0, false);
  view.setUint32(12, sequence >>> 0, false);

  const transferBytes = uuidToBytes(transferId);
  const fileBytes = uuidToBytes(fileId);
  out.set(transferBytes, FRAME_HEADER_BYTES);
  out.set(fileBytes, FRAME_HEADER_BYTES + 16);

  const subOffset = FRAME_HEADER_BYTES;
  view.setUint32(subOffset + 32, chunkIndex >>> 0, false);
  view.setBigUint64(subOffset + 36, BigInt(byteOffset), false);
  view.setUint32(subOffset + 44, data.length >>> 0, false);
  view.setUint32(subOffset + 48, computeCrc32(data), false);
  // Bytes 52..63 remain zeroed (reserved)

  out.set(data, FRAME_HEADER_BYTES + CHUNK_SUBHEADER_BYTES);
  return out;
}

export function decodeFrame(raw: ArrayBuffer | Uint8Array): DecodedProtocolFrame {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < FRAME_HEADER_BYTES) {
    throw new Error(`Frame too short: ${bytes.byteLength} bytes`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic0 = view.getUint8(0);
  const magic1 = view.getUint8(1);
  if (magic0 !== FRAME_MAGIC_0 || magic1 !== FRAME_MAGIC_1) {
    throw new Error("Invalid DropLink frame magic");
  }

  const version = view.getUint8(2);
  if (version !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported protocol version: ${version}`);
  }

  const msgCode = view.getUint8(3);
  const msgType = CODE_TO_MESSAGE_TYPE.get(msgCode);
  if (!msgType) {
    throw new Error(`Unknown protocol message type code: 0x${msgCode.toString(16)}`);
  }

  const payloadLength = view.getUint32(4, false);
  if (FRAME_HEADER_BYTES + payloadLength !== bytes.byteLength) {
    throw new Error(
      `Frame length mismatch: header declares ${payloadLength}, actual payload is ${
        bytes.byteLength - FRAME_HEADER_BYTES
      }`
    );
  }

  if (msgType === "chunk") {
    if (payloadLength < CHUNK_SUBHEADER_BYTES) {
      throw new Error("Chunk frame missing 64-byte subheader");
    }
    const subOffset = FRAME_HEADER_BYTES;
    const transferId = bytesToUuid(bytes, subOffset);
    const fileId = bytesToUuid(bytes, subOffset + 16);
    const chunkIndex = view.getUint32(subOffset + 32, false);
    const byteOffsetBig = view.getBigUint64(subOffset + 36, false);
    if (byteOffsetBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Chunk byteOffset exceeds MAX_SAFE_INTEGER");
    }
    const byteOffset = Number(byteOffsetBig);
    const chunkLength = view.getUint32(subOffset + 44, false);
    const declaredCrc32 = view.getUint32(subOffset + 48, false);

    if (chunkLength > MAX_CHUNK_SIZE) {
      throw new Error(`Chunk length ${chunkLength} exceeds MAX_CHUNK_SIZE`);
    }
    if (CHUNK_SUBHEADER_BYTES + chunkLength !== payloadLength) {
      throw new Error(
        `Chunk subheader length ${chunkLength} mismatches payload ${payloadLength - CHUNK_SUBHEADER_BYTES}`
      );
    }

    const data = bytes.subarray(
      FRAME_HEADER_BYTES + CHUNK_SUBHEADER_BYTES,
      FRAME_HEADER_BYTES + CHUNK_SUBHEADER_BYTES + chunkLength
    );

    const actualCrc32 = computeCrc32(data);
    if (actualCrc32 !== declaredCrc32) {
      throw new Error(
        `Chunk ${chunkIndex} CRC32 mismatch (expected 0x${declaredCrc32.toString(
          16
        )}, got 0x${actualCrc32.toString(16)})`
      );
    }

    return {
      version: PROTOCOL_VERSION,
      type: "chunk",
      transferId,
      fileId,
      chunkIndex,
      byteOffset,
      chunkLength,
      chunkCrc32: declaredCrc32,
      data,
    };
  }

  if (payloadLength > MAX_CONTROL_FRAME_BYTES) {
    throw new Error(`Control frame exceeds max size: ${payloadLength}`);
  }

  const jsonPayload = bytes.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + payloadLength);
  const parsed = JSON.parse(textDecoder.decode(jsonPayload)) as ControlProtocolMessage;

  if (!parsed || typeof parsed !== "object" || parsed.type !== msgType) {
    throw new Error(`Control frame payload type mismatch: expected ${msgType}`);
  }
  if (parsed.version !== PROTOCOL_VERSION) {
    throw new Error(`Control message version mismatch: ${parsed.version}`);
  }

  return parsed;
}
