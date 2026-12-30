import { computeCrc32, updateCrc32 } from "@droplink/transfer-protocol";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

export interface StreamingZipSource {
  name: string;
  relativePath?: string;
  downloadUrl: string;
  file?: File;
}

// Standard 32-bit PKZIP format ceiling (~3.8 GiB safety threshold below 4 GiB uint32 limit)
export const MAX_STANDARD_ZIP_BYTES = Math.floor(3.8 * 1024 * 1024 * 1024);
const CRC_SLICE_BYTES = 1024 * 1024; // 1 MiB slices -> O(1) RAM during CRC32

function deduplicateName(name: string, used: Set<string>): string {
  const clean = name.replace(/^[/\\]+/, "").replace(/\\/g, "/") || "file";
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  const slash = clean.lastIndexOf("/");
  const dir = slash >= 0 ? clean.slice(0, slash + 1) : "";
  const base = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let idx = 2;
  while (used.has(`${dir}${stem} (${idx})${ext}`)) {
    idx++;
  }
  const unique = `${dir}${stem} (${idx})${ext}`;
  used.add(unique);
  return unique;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const hours = date.getHours();
  const mins = date.getMinutes();
  const secs = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (mins << 5) | secs;

  const year = Math.max(1980, date.getFullYear()) - 1980;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const dosDate = (year << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function makeLocalHeader(
  nameBytes: Uint8Array,
  crc: number,
  size: number,
  dosTime: number,
  dosDate: number
): Uint8Array<ArrayBuffer> {
  const localHeader = new ArrayBuffer(30 + nameBytes.length);
  const lv = new DataView(localHeader);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(6, 0x0800, true); // UTF-8 filename
  lv.setUint16(8, 0, true); // STORE
  lv.setUint16(10, dosTime, true);
  lv.setUint16(12, dosDate, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, size, true);
  lv.setUint32(22, size, true);
  lv.setUint16(26, nameBytes.length, true);
  lv.setUint16(28, 0, true);
  new Uint8Array(localHeader, 30).set(nameBytes);
  return new Uint8Array(localHeader);
}

function makeCentralHeader(
  nameBytes: Uint8Array,
  crc: number,
  size: number,
  offset: number,
  dosTime: number,
  dosDate: number
): Uint8Array<ArrayBuffer> {
  const centralHeader = new ArrayBuffer(46 + nameBytes.length);
  const cv = new DataView(centralHeader);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, 0, true);
  cv.setUint16(12, dosTime, true);
  cv.setUint16(14, dosDate, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, size, true);
  cv.setUint32(24, size, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint16(30, 0, true);
  cv.setUint16(32, 0, true);
  cv.setUint16(34, 0, true);
  cv.setUint16(36, 0, true);
  cv.setUint32(38, 0, true);
  cv.setUint32(42, offset, true);
  new Uint8Array(centralHeader, 46).set(nameBytes);
  return new Uint8Array(centralHeader);
}

function makeEocd(
  entryCount: number,
  centralDirSize: number,
  centralDirOffset: number
): Uint8Array<ArrayBuffer> {
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entryCount, true);
  ev.setUint16(10, entryCount, true);
  ev.setUint32(12, centralDirSize, true);
  ev.setUint32(16, centralDirOffset, true);
  ev.setUint16(20, 0, true);
  return new Uint8Array(eocd);
}

async function computeBlobCrc32Streaming(blob: Blob): Promise<number> {
  let crc = 0xffffffff;
  for (let offset = 0; offset < blob.size; offset += CRC_SLICE_BYTES) {
    const slice = blob.slice(offset, Math.min(offset + CRC_SLICE_BYTES, blob.size));
    const buf = new Uint8Array(await slice.arrayBuffer());
    crc = updateCrc32(crc, buf);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a standard uncompressed (STORE) PKZIP archive in-memory using CRC32.
 */
export function buildZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const usedNames = new Set<string>();
  const { dosTime, dosDate } = toDosTimeDate(new Date());

  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = deduplicateName(entry.name, usedNames);
    const nameBytes = encoder.encode(safeName);
    const crc = computeCrc32(entry.data);
    const size = entry.data.byteLength;

    localChunks.push(makeLocalHeader(nameBytes, crc, size, dosTime, dosDate), entry.data);
    centralChunks.push(makeCentralHeader(nameBytes, crc, size, offset, dosTime, dosDate));
    offset += 30 + nameBytes.length + size;
  }

  const centralDirSize = centralChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const eocd = makeEocd(entries.length, centralDirSize, offset);

  const totalLength = offset + centralDirSize + 22;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const chunk of localChunks) {
    output.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  for (const chunk of centralChunks) {
    output.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  output.set(eocd, cursor);
  return output;
}

/**
 * Builds a disk-backed streaming PKZIP Blob directly from OPFS/File Blobs
 * without copying entire file payloads into RAM (O(1) 1 MiB CRC32 slicing).
 * Preserves subfolder paths when `relativePath` is provided.
 */
export async function createZipBlobFromUrls(files: StreamingZipSource[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const usedNames = new Set<string>();
  const { dosTime, dosDate } = toDosTimeDate(new Date());

  const blobParts: BlobPart[] = [];
  const centralChunks: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let entryCount = 0;

  for (const f of files) {
    let payloadBlob: Blob | null = f.file ?? null;
    if (!payloadBlob && f.downloadUrl) {
      const res = await fetch(f.downloadUrl);
      payloadBlob = await res.blob();
    }
    if (!payloadBlob) continue;

    const entryPath = f.relativePath || f.name;
    const safeName = deduplicateName(entryPath, usedNames);
    const nameBytes = encoder.encode(safeName);
    const size = payloadBlob.size;

    if (offset + 30 + nameBytes.length + size > MAX_STANDARD_ZIP_BYTES) {
      throw new Error(
        "Bundle exceeds the 3.8 GB standard ZIP limit. Use Save or Share on individual files instead."
      );
    }

    const crc = await computeBlobCrc32Streaming(payloadBlob);
    blobParts.push(makeLocalHeader(nameBytes, crc, size, dosTime, dosDate), payloadBlob);
    centralChunks.push(makeCentralHeader(nameBytes, crc, size, offset, dosTime, dosDate));
    offset += 30 + nameBytes.length + size;
    entryCount++;
  }

  const centralDirSize = centralChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const eocd = makeEocd(entryCount, centralDirSize, offset);

  return new Blob([...blobParts, ...centralChunks, eocd], { type: "application/zip" });
}
