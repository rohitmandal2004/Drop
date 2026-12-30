import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHUNK_SIZE,
  devicePlatformSchema,
  expectedTotalChunks,
  MIN_CHUNK_SIZE,
  pairingCodeSchema,
  sanitizeFilename,
  sanitizeRelativePath,
  transferInitSchema,
  validateChunkBoundaries,
} from "../index.js";

describe("sanitizeFilename", () => {
  it("strips path traversal and control characters", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("C:\\Users\\bob\\..\\secret\x00.txt")).toBe("secret_.txt");
    expect(sanitizeFilename("...hidden")).toBe("hidden");
  });

  it("prefixes Windows reserved device names", () => {
    expect(sanitizeFilename("CON")).toBe("_CON");
    expect(sanitizeFilename("lpt1.txt")).toBe("_lpt1.txt");
  });

  it("preserves extension when truncating long names", () => {
    const longName = `${"a".repeat(300)}.tar.gz`;
    const sanitized = sanitizeFilename(longName);
    expect(sanitized.length).toBeLessThanOrEqual(255);
    expect(sanitized.endsWith(".gz")).toBe(true);
  });
});

describe("pairingCodeSchema", () => {
  it("normalizes hyphenated lowercase codes", () => {
    const parsed = pairingCodeSchema.parse("ab3d-ef9g");
    expect(parsed).toBe("AB3DEF9G");
  });

  it("rejects ambiguous or invalid characters", () => {
    expect(() => pairingCodeSchema.parse("ABCD-ILOU")).toThrow();
    expect(() => pairingCodeSchema.parse("ABC")).toThrow();
  });
});

describe("validateChunkBoundaries", () => {
  it("accepts valid full and final partial chunks", () => {
    const fileSize = DEFAULT_CHUNK_SIZE * 2 + 1234;
    expect(expectedTotalChunks(fileSize, DEFAULT_CHUNK_SIZE)).toBe(3);

    expect(
      validateChunkBoundaries({
        chunkIndex: 0,
        byteOffset: 0,
        chunkLength: DEFAULT_CHUNK_SIZE,
        fileSizeBytes: fileSize,
        chunkSize: DEFAULT_CHUNK_SIZE,
      })
    ).toEqual({ valid: true });

    expect(
      validateChunkBoundaries({
        chunkIndex: 2,
        byteOffset: DEFAULT_CHUNK_SIZE * 2,
        chunkLength: 1234,
        fileSizeBytes: fileSize,
        chunkSize: DEFAULT_CHUNK_SIZE,
      })
    ).toEqual({ valid: true });
  });

  it("rejects offset mismatch and out-of-bounds chunks", () => {
    const fileSize = DEFAULT_CHUNK_SIZE * 2;
    const badOffset = validateChunkBoundaries({
      chunkIndex: 1,
      byteOffset: 100,
      chunkLength: DEFAULT_CHUNK_SIZE,
      fileSizeBytes: fileSize,
      chunkSize: DEFAULT_CHUNK_SIZE,
    });
    expect(badOffset.valid).toBe(false);

    const outOfBounds = validateChunkBoundaries({
      chunkIndex: 2,
      byteOffset: DEFAULT_CHUNK_SIZE * 2,
      chunkLength: DEFAULT_CHUNK_SIZE,
      fileSizeBytes: fileSize,
      chunkSize: DEFAULT_CHUNK_SIZE,
    });
    expect(outOfBounds.valid).toBe(false);
  });
});

describe("transferInitSchema", () => {
  it("validates chunkSize and maxInFlight bounds", () => {
    const valid = transferInitSchema.parse({
      version: 1,
      type: "transfer_init",
      transferId: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      senderDeviceId: "33333333-3333-4333-8333-333333333333",
      receiverDeviceId: "44444444-4444-4444-8444-444444444444",
      chunkSize: DEFAULT_CHUNK_SIZE,
      maxInFlight: 8,
      totalFiles: 1,
      totalBytes: 1024,
      resumeFromManifest: false,
      timestamp: new Date().toISOString(),
    });
    expect(valid.chunkSize).toBe(262144);

    // Safari / cross-browser smaller SCTP chunk size (e.g. 16 KiB or 60 KiB)
    const safariChunk = transferInitSchema.parse({
      version: 1,
      type: "transfer_init",
      transferId: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      senderDeviceId: "33333333-3333-4333-8333-333333333333",
      receiverDeviceId: "44444444-4444-4444-8444-444444444444",
      chunkSize: MIN_CHUNK_SIZE,
      maxInFlight: 8,
      totalFiles: 1,
      totalBytes: 65536,
      resumeFromManifest: false,
      timestamp: new Date().toISOString(),
    });
    expect(safariChunk.chunkSize).toBe(16384);
  });
});

describe("devicePlatformSchema", () => {
  it("accepts ios, android, windows, macos, and web", () => {
    for (const p of ["ios", "android", "windows", "macos", "web"]) {
      expect(devicePlatformSchema.parse(p)).toBe(p);
    }
  });
});

describe("sanitizeRelativePath", () => {
  it("preserves clean subfolder hierarchy while neutralizing traversal and reserved names", () => {
    expect(sanitizeRelativePath("Photos/2026/beach.jpg")).toBe("Photos/2026/beach.jpg");
    expect(sanitizeRelativePath("../../etc/passwd")).toBe("etc/passwd");
    expect(sanitizeRelativePath("Folder\\CON\\..\\report.pdf")).toBe("Folder/_CON/report.pdf");
  });
});
