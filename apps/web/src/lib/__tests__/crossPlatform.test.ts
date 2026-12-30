import { describe, expect, it } from "vitest";
import { isMobilePlatform, safeRandomUUID } from "../deviceIdentity";
import { createIncomingFileSink, type IncomingFileResult } from "../fileSink";
import { createZipBlobFromUrls } from "../zipBuilder";

describe("cross-platform helpers", () => {
  it("generates RFC 4122 v4 UUIDs via safeRandomUUID", () => {
    const id = safeRandomUUID();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
  });

  it("identifies mobile platforms (iOS & Android) vs desktop (Windows & macOS)", () => {
    expect(isMobilePlatform("ios")).toBe(true);
    expect(isMobilePlatform("android")).toBe(true);
    expect(isMobilePlatform("windows")).toBe(false);
    expect(isMobilePlatform("macos")).toBe(false);
    expect(isMobilePlatform("web")).toBe(false);
  });

  it("reassembles out-of-order chunks cleanly in createIncomingFileSink", async () => {
    let finalizedResult: IncomingFileResult | null = null;
    let wasVerified = false;

    const sink = await createIncomingFileSink({
      fileId: "file-test-1",
      name: "clip.mov",
      mimeType: "video/quicktime",
      preferredSaveHandle: null,
      onFinalized: (res, verified) => {
        finalizedResult = res;
        wasVerified = verified;
      },
    });

    const part2 = new TextEncoder().encode("WORLD");
    const part1 = new TextEncoder().encode("HELLO-");

    // Write out of order to ensure offset sorting works
    await sink.writeChunk(part1.byteLength, part2);
    await sink.writeChunk(0, part1);
    await sink.finalize(true);

    expect(wasVerified).toBe(true);
    expect(finalizedResult).not.toBeNull();
    expect(finalizedResult!.file).toBeDefined();
    expect(finalizedResult!.file!.name).toBe("clip.mov");
    expect(finalizedResult!.file!.type).toBe("video/quicktime");
    const text = await finalizedResult!.file!.text();
    expect(text).toBe("HELLO-WORLD");
  });

  it("creates subfolders and deduplicates colliding filenames in Save Folder mode", async () => {
    const filesWritten = new Map<string, Uint8Array>();

    const makeMockDir = (prefix = ""): FileSystemDirectoryHandle =>
      ({
        getDirectoryHandle: async (name: string) => makeMockDir(prefix ? `${prefix}/${name}` : name),
        getFileHandle: async (name: string, opts?: { create?: boolean }) => {
          const fullPath = prefix ? `${prefix}/${name}` : name;
          if (!opts?.create && !filesWritten.has(fullPath)) {
            throw new Error("NotFoundError");
          }
          return {
            createWritable: async () => ({
              write: async (chunk: { data: Uint8Array }) => {
                filesWritten.set(fullPath, chunk.data);
              },
              close: async () => {},
            }),
          } as unknown as FileSystemFileHandle;
        },
      }) as unknown as FileSystemDirectoryHandle;

    const rootDir = makeMockDir();
    // Seed an existing file to force deduplication
    filesWritten.set("Trip/photo.jpg", new Uint8Array([1]));

    let savedName = "";
    const sink = await createIncomingFileSink({
      fileId: "file-dup-1",
      name: "photo.jpg",
      relativePath: "Trip/photo.jpg",
      mimeType: "image/jpeg",
      preferredSaveHandle: rootDir,
      onFinalized: (res) => {
        savedName = res.savedName ?? "";
      },
    });

    await sink.writeChunk(0, new Uint8Array([9, 8, 7]));
    await sink.finalize(true);

    expect(savedName).toBe("Trip/photo (2).jpg");
    expect(filesWritten.get("Trip/photo.jpg")).toEqual(new Uint8Array([1]));
    expect(filesWritten.get("Trip/photo (2).jpg")).toEqual(new Uint8Array([9, 8, 7]));
  });

  it("builds streaming Blob ZIP archives preserving subfolder paths", async () => {
    const fileA = new File(["alpha"], "a.txt", { type: "text/plain" });
    const fileB = new File(["beta"], "b.txt", { type: "text/plain" });
    const zipBlob = await createZipBlobFromUrls([
      { name: "a.txt", relativePath: "Docs/Sub/a.txt", downloadUrl: "", file: fileA },
      { name: "b.txt", relativePath: "Docs/Sub/b.txt", downloadUrl: "", file: fileB },
    ]);
    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const decoded = new TextDecoder().decode(zipBytes);
    expect(decoded).toContain("Docs/Sub/a.txt");
    expect(decoded).toContain("Docs/Sub/b.txt");
  });
});
