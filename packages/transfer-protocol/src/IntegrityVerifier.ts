// Pure TypeScript streaming incremental SHA-256 (FIPS 180-4) for O(1)-memory multi-GB hashing,
// plus Web Crypto AES-256-GCM helpers for optional client-side cloud encryption.

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export class IncrementalSha256 {
  private readonly state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLength = 0;
  private totalBytes = 0;
  private finalized = false;

  update(chunk: Uint8Array): this {
    if (this.finalized) {
      throw new Error("Cannot update finalized SHA-256 hasher");
    }
    let offset = 0;
    this.totalBytes += chunk.length;

    if (this.blockLength > 0) {
      const needed = 64 - this.blockLength;
      const copyLen = Math.min(needed, chunk.length);
      this.block.set(chunk.subarray(0, copyLen), this.blockLength);
      this.blockLength += copyLen;
      offset += copyLen;

      if (this.blockLength === 64) {
        this.compress(this.block, 0);
        this.blockLength = 0;
      }
    }

    while (offset + 64 <= chunk.length) {
      this.compress(chunk, offset);
      offset += 64;
    }

    if (offset < chunk.length) {
      const rem = chunk.length - offset;
      this.block.set(chunk.subarray(offset), 0);
      this.blockLength = rem;
    }

    return this;
  }

  digestHex(): string {
    if (this.finalized) {
      throw new Error("SHA-256 hasher already finalized");
    }
    this.finalized = true;

    const bitLen = BigInt(this.totalBytes) * 8n;
    this.block[this.blockLength++] = 0x80;

    if (this.blockLength > 56) {
      this.block.fill(0, this.blockLength, 64);
      this.compress(this.block, 0);
      this.blockLength = 0;
    }

    this.block.fill(0, this.blockLength, 56);
    const view = new DataView(this.block.buffer);
    view.setBigUint64(56, bitLen, false);
    this.compress(this.block, 0);

    let hex = "";
    for (let i = 0; i < 8; i++) {
      hex += this.state[i]!.toString(16).padStart(8, "0");
    }
    return hex;
  }

  private compress(data: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] =
        ((data[idx]! << 24) |
          (data[idx + 1]! << 16) |
          (data[idx + 2]! << 8) |
          data[idx + 3]!) >>>
        0;
    }

    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = this.state[0]!;
    let b = this.state[1]!;
    let c = this.state[2]!;
    let d = this.state[3]!;
    let e = this.state[4]!;
    let f = this.state[5]!;
    let g = this.state[6]!;
    let h = this.state[7]!;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0]! + a) >>> 0;
    this.state[1] = (this.state[1]! + b) >>> 0;
    this.state[2] = (this.state[2]! + c) >>> 0;
    this.state[3] = (this.state[3]! + d) >>> 0;
    this.state[4] = (this.state[4]! + e) >>> 0;
    this.state[5] = (this.state[5]! + f) >>> 0;
    this.state[6] = (this.state[6]! + g) >>> 0;
    this.state[7] = (this.state[7]! + h) >>> 0;
  }
}

export class IntegrityVerifier {
  private readonly hashers = new Map<string, IncrementalSha256>();

  beginFile(fileId: string): void {
    this.hashers.set(fileId, new IncrementalSha256());
  }

  updateFile(fileId: string, chunk: Uint8Array): void {
    let hasher = this.hashers.get(fileId);
    if (!hasher) {
      hasher = new IncrementalSha256();
      this.hashers.set(fileId, hasher);
    }
    hasher.update(chunk);
  }

  finalizeFile(fileId: string): string {
    const hasher = this.hashers.get(fileId);
    if (!hasher) {
      return new IncrementalSha256().digestHex();
    }
    this.hashers.delete(fileId);
    return hasher.digestHex();
  }

  verifyDigest(expectedHex: string, actualHex: string): boolean {
    if (expectedHex.length !== 64 || actualHex.length !== 64) {
      return false;
    }
    const a = expectedHex.toLowerCase();
    const b = actualHex.toLowerCase();
    let diff = 0;
    for (let i = 0; i < 64; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }
}

// ============================================================================
// Optional Client-Side AES-256-GCM Encryption for E2EE Cloud Fallback
// ============================================================================

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (encoded.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function generateE2eeKey(): Promise<{
  cryptoKey: CryptoKey;
  rawBase64Url: string;
}> {
  const cryptoKey = await globalThis.crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const raw = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", cryptoKey));
  return { cryptoKey, rawBase64Url: toBase64Url(raw) };
}

export async function importE2eeKey(rawBase64Url: string): Promise<CryptoKey> {
  const raw = fromBase64Url(rawBase64Url);
  if (raw.byteLength !== 32) {
    throw new Error("Invalid AES-256 key length");
  }
  return globalThis.crypto.subtle.importKey(
    "raw",
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Encrypts a single part/chunk with AES-256-GCM using a fresh 96-bit random IV.
 * Output format: [12-byte IV][ciphertext + 16-byte GCM auth tag]
 */
export async function encryptChunkAesGcm(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad?: Uint8Array
): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const ptBuf = toArrayBuffer(plaintext);
  const params: AesGcmParams = aad
    ? {
        name: "AES-GCM",
        iv: iv.buffer,
        additionalData: toArrayBuffer(aad),
      }
    : { name: "AES-GCM", iv: iv.buffer };

  const encrypted = new Uint8Array(await globalThis.crypto.subtle.encrypt(params, key, ptBuf));
  const out = new Uint8Array(iv.length + encrypted.length);
  out.set(iv, 0);
  out.set(encrypted, iv.length);
  return out;
}

export async function decryptChunkAesGcm(
  key: CryptoKey,
  ivAndCiphertext: Uint8Array,
  aad?: Uint8Array
): Promise<Uint8Array> {
  if (ivAndCiphertext.byteLength < 12 + 16) {
    throw new Error("Encrypted chunk too short for IV and GCM tag");
  }
  const iv = toArrayBuffer(ivAndCiphertext.subarray(0, 12));
  const ctBuf = toArrayBuffer(ivAndCiphertext.subarray(12));
  const params: AesGcmParams = aad
    ? {
        name: "AES-GCM",
        iv,
        additionalData: toArrayBuffer(aad),
      }
    : { name: "AES-GCM", iv };

  const decrypted = await globalThis.crypto.subtle.decrypt(params, key, ctBuf);
  return new Uint8Array(decrypted);
}
