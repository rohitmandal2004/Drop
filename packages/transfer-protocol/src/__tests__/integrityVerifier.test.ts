import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  IncrementalSha256,
  IntegrityVerifier,
  decryptChunkAesGcm,
  encryptChunkAesGcm,
  generateE2eeKey,
  importE2eeKey,
} from "../index.js";

describe("IncrementalSha256 & IntegrityVerifier", () => {
  it("matches Node crypto SHA-256 across arbitrary chunk splits", () => {
    const data = new Uint8Array(700_005);
    for (let i = 0; i < data.length; i++) {
      data[i] = (i * 31) & 0xff;
    }

    const expected = createHash("sha256").update(data).digest("hex");

    const hasher = new IncrementalSha256();
    hasher.update(data.subarray(0, 17));
    hasher.update(data.subarray(17, 131_073));
    hasher.update(data.subarray(131_073));
    const actual = hasher.digestHex();

    expect(actual).toBe(expected);

    const verifier = new IntegrityVerifier();
    expect(verifier.verifyDigest(expected, actual)).toBe(true);
    expect(verifier.verifyDigest(expected, "0".repeat(64))).toBe(false);
  });
});

describe("AES-256-GCM E2EE chunk encryption", () => {
  it("encrypts and decrypts payloads and rejects tampered ciphertext", async () => {
    const { cryptoKey, rawBase64Url } = await generateE2eeKey();
    const reimported = await importE2eeKey(rawBase64Url);
    const plaintext = new TextEncoder().encode("DropLink confidential payload");

    const encrypted = await encryptChunkAesGcm(cryptoKey, plaintext);
    const decrypted = await decryptChunkAesGcm(reimported, encrypted);
    expect(decrypted).toEqual(plaintext);

    // Tamper with ciphertext
    encrypted[encrypted.length - 1] = encrypted[encrypted.length - 1]! ^ 0xff;
    await expect(decryptChunkAesGcm(reimported, encrypted)).rejects.toThrow();
  });
});
