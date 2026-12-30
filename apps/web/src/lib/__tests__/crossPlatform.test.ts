import { describe, expect, it } from "vitest";
import { isMobilePlatform, safeRandomUUID } from "../deviceIdentity";
import { createIncomingFileSink, type IncomingFileResult } from "../fileSink";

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
});
