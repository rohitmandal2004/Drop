import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHUNK_SIZE,
  PROTOCOL_VERSION,
  computeCrc32,
  decodeFrame,
  encodeChunkFrame,
  encodeControlFrame,
  type TransferInitMessage,
} from "../index.js";

const TRANSFER_ID = "11111111-1111-4111-8111-111111111111";
const FILE_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const SENDER_ID = "44444444-4444-4444-8444-444444444444";
const RECEIVER_ID = "55555555-5555-4555-8555-555555555555";

describe("Wire protocol framing", () => {
  it("round-trips control messages", () => {
    const init: TransferInitMessage = {
      version: PROTOCOL_VERSION,
      type: "transfer_init",
      transferId: TRANSFER_ID,
      sessionId: SESSION_ID,
      senderDeviceId: SENDER_ID,
      receiverDeviceId: RECEIVER_ID,
      chunkSize: DEFAULT_CHUNK_SIZE,
      maxInFlight: 8,
      totalFiles: 2,
      totalBytes: 512000,
      resumeFromManifest: false,
      timestamp: "2026-12-30T00:00:00.000Z",
    };
    const encoded = encodeControlFrame(init, 1);
    const decoded = decodeFrame(encoded);
    expect(decoded).toEqual(init);
  });

  it("round-trips binary chunk frames with CRC32", () => {
    const payload = new Uint8Array(1024);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;

    const frame = encodeChunkFrame({
      transferId: TRANSFER_ID,
      fileId: FILE_ID,
      chunkIndex: 3,
      byteOffset: 3 * DEFAULT_CHUNK_SIZE,
      data: payload,
    });
    const decoded = decodeFrame(frame);
    expect(decoded.type).toBe("chunk");
    if (decoded.type === "chunk") {
      expect(decoded.transferId).toBe(TRANSFER_ID);
      expect(decoded.fileId).toBe(FILE_ID);
      expect(decoded.chunkIndex).toBe(3);
      expect(decoded.byteOffset).toBe(3 * DEFAULT_CHUNK_SIZE);
      expect(decoded.chunkLength).toBe(1024);
      expect(decoded.chunkCrc32).toBe(computeCrc32(payload));
      expect(decoded.data).toEqual(payload);
    }
  });

  it("rejects corrupted chunk bytes via CRC32", () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const frame = encodeChunkFrame({
      transferId: TRANSFER_ID,
      fileId: FILE_ID,
      chunkIndex: 0,
      byteOffset: 0,
      data: payload,
    });
    // Flip a bit in the payload
    frame[frame.length - 1] = frame[frame.length - 1]! ^ 0x01;
    expect(() => decodeFrame(frame)).toThrow(/CRC32 mismatch/);
  });

  it("rejects invalid magic header and unsupported version", () => {
    const badMagic = new Uint8Array(20);
    badMagic[0] = 0x00;
    expect(() => decodeFrame(badMagic)).toThrow(/magic/i);

    const badVer = encodeControlFrame({
      version: PROTOCOL_VERSION,
      type: "transfer_pause",
      transferId: TRANSFER_ID,
      reason: "test",
      timestamp: "2026-12-30T00:00:00.000Z",
    });
    badVer[2] = 99;
    expect(() => decodeFrame(badVer)).toThrow(/version/i);
  });
});
