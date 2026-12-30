import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHUNK_SIZE,
  ReceiverChunkTracker,
  ResumeManager,
} from "../index.js";

describe("ResumeManager", () => {
  it("records partial receiver state and reconciles missing chunks", () => {
    const fileId = "22222222-2222-4222-8222-222222222222";
    const fileSizeBytes = DEFAULT_CHUNK_SIZE * 5;
    const tracker = new ReceiverChunkTracker({
      fileSizeBytes,
      chunkSize: DEFAULT_CHUNK_SIZE,
    });

    // Receive chunks 0, 1, and 3 (2 and 4 missing)
    tracker.acceptChunk({ chunkIndex: 0, byteOffset: 0, chunkLength: DEFAULT_CHUNK_SIZE });
    tracker.acceptChunk({
      chunkIndex: 1,
      byteOffset: DEFAULT_CHUNK_SIZE,
      chunkLength: DEFAULT_CHUNK_SIZE,
    });
    tracker.acceptChunk({
      chunkIndex: 3,
      byteOffset: DEFAULT_CHUNK_SIZE * 3,
      chunkLength: DEFAULT_CHUNK_SIZE,
    });

    const resume = new ResumeManager();
    const manifest = resume.recordFromReceiver(fileId, tracker);
    expect(manifest.highestContiguousChunk).toBe(1);
    expect(manifest.missingChunks).toEqual([2, 4]);

    const plan = resume.reconcilePeerResume({
      fileId,
      fileSizeBytes,
      chunkSize: DEFAULT_CHUNK_SIZE,
      highestContiguousChunk: manifest.highestContiguousChunk,
      missingChunks: manifest.missingChunks,
    });
    expect(plan.chunksToSend).toEqual([2, 4]);
    expect(plan.alreadyAckedBytes).toBe(DEFAULT_CHUNK_SIZE * 3);
  });

  it("ignores malicious out-of-range missing chunk indices", () => {
    const resume = new ResumeManager();
    const plan = resume.reconcilePeerResume({
      fileId: "22222222-2222-4222-8222-222222222222",
      fileSizeBytes: DEFAULT_CHUNK_SIZE * 3,
      chunkSize: DEFAULT_CHUNK_SIZE,
      highestContiguousChunk: 1,
      missingChunks: [-5, 0, 999, 2],
    });
    expect(plan.chunksToSend).toEqual([2]);
  });
});
