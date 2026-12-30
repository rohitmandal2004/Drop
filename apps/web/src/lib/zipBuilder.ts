import { computeCrc32 } from "@droplink/transfer-protocol";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

function deduplicateName(name: string, used: Set<string>): string {
  const clean = name.replace(/^[/\\]+/, "") || "file";
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : "";
  let idx = 2;
  while (used.has(`${stem} (${idx})${ext}`)) {
    idx++;
  }
  const unique = `${stem} (${idx})${ext}`;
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

    // Local file header (30 bytes + filename)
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

    // Central directory header (46 bytes + filename)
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

    localChunks.push(new Uint8Array(localHeader), entry.data);
    centralChunks.push(new Uint8Array(centralHeader));
    offset += 30 + nameBytes.length + size;
  }

  const centralDirSize = centralChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralDirSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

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
  output.set(new Uint8Array(eocd), cursor);
  return output;
}

export async function createZipBlobFromUrls(
  files: Array<{ name: string; downloadUrl: string }>
): Promise<Blob> {
  const entries: ZipEntryInput[] = [];
  for (const f of files) {
    if (!f.downloadUrl) continue;
    const res = await fetch(f.downloadUrl);
    const buf = new Uint8Array(await res.arrayBuffer());
    entries.push({ name: f.name, data: buf });
  }
  const zipBytes = buildZipArchive(entries);
  return new Blob([zipBytes.slice()], { type: "application/zip" });
}
