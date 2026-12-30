import { describe, expect, it } from "vitest";
import { computeCrc32 } from "@droplink/transfer-protocol";
import { buildZipArchive } from "../zipBuilder";

describe("buildZipArchive", () => {
  it("creates a valid PKZIP archive with STORE entries, CRC32s, and EOCD", () => {
    const fileA = new TextEncoder().encode("hello droplink");
    const fileB = new Uint8Array([1, 2, 3, 4, 5, 6]);

    const zip = buildZipArchive([
      { name: "readme.txt", data: fileA },
      { name: "bytes.bin", data: fileB },
    ]);

    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

    // Local file header 1 signature
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(14, true)).toBe(computeCrc32(fileA));
    expect(view.getUint32(18, true)).toBe(fileA.byteLength);

    // End of central directory at tail (22 bytes)
    const eocdOffset = zip.byteLength - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    expect(view.getUint16(eocdOffset + 8, true)).toBe(2);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2);
  });

  it("deduplicates colliding filenames cleanly", () => {
    const data1 = new TextEncoder().encode("first");
    const data2 = new TextEncoder().encode("second");

    const zip = buildZipArchive([
      { name: "photo.png", data: data1 },
      { name: "photo.png", data: data2 },
    ]);

    const decoded = new TextDecoder().decode(zip);
    expect(decoded).toContain("photo.png");
    expect(decoded).toContain("photo (2).png");
  });
});
