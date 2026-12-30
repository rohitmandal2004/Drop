import { describe, expect, it } from "vitest";
import {
  computeCrc32,
  DEFAULT_CHUNK_SIZE,
  ReceiverChunkTracker,
  SenderChunkWindow,
  updateCrc32,
} from "../index.js";

describe("SenderChunkWindow", () => {
  it("enforces maxInFlight = 8 and backpressure limit", () => {
    const fileSizeBytes = DEFAULT_CHUNK_SIZE * 12;
    const window = new SenderChunkWindow({
      fileSizeBytes,
      chunkSize: DEFAULT_CHUNK_SIZE,
      maxInFlight: 8,
    });

    for (let i = 0; i < 8; i++) {
      expect(window.canSend(0)).toBe(true);
      const entry = window.claimNextChunk();
      expect(entry?.chunkIndex).toBe(i);
    }

    // 9th chunk blocked until an ack arrives
    expect(window.inFlightCount).toBe(8);
    expect(window.canSend(0)).toBe(false);

    // High bufferedAmount also blocks sending even after ack
    window.acknowledge(0);
    expect(window.inFlightCount).toBe(7);
    expect(window.canSend(9 * DEFAULT_CHUNK_SIZE)).toBe(false);
    expect(window.canSend(0)).toBe(true);
  });

  it("identifies timed-out in-flight chunks for stall retransmission", () => {
    const window = new SenderChunkWindow({
      fileSizeBytes: DEFAULT_CHUNK_SIZE * 2,
      chunkSize: DEFAULT_CHUNK_SIZE,
      maxInFlight: 4,
    });

    const c0 = window.claimNextChunk(1000);
    expect(c0?.chunkIndex).toBe(0);
    expect(window.getTimedOutChunks(2500, 4000)).toEqual([]);

    const timedOut = window.getTimedOutChunks(5100, 4000);
    expect(timedOut.map((e) => e.chunkIndex)).toEqual([0]);
    // Immediately after retransmission, timer is reset
    expect(window.getTimedOutChunks(5200, 4000)).toEqual([]);
  });

  it("matches streaming updateCrc32 with one-shot computeCrc32", () => {
    const full = new TextEncoder().encode("DropLink streaming ZIP CRC32 verification");
    const oneShot = computeCrc32(full);
    let state = 0xffffffff;
    state = updateCrc32(state, full.subarray(0, 12));
    state = updateCrc32(state, full.subarray(12));
    expect((state ^ 0xffffffff) >>> 0).toBe(oneShot);
  });
});

describe("ReceiverChunkTracker", () => {
  it("tracks out-of-order chunks, detects duplicates, and rejects bad boundaries", () => {
    const fileSizeBytes = DEFAULT_CHUNK_SIZE * 2 + 500;
    const tracker = new ReceiverChunkTracker({
      fileSizeBytes,
      chunkSize: DEFAULT_CHUNK_SIZE,
    });

    // Out-of-order chunk 2 arrives first
    const c2 = tracker.acceptChunk({
      chunkIndex: 2,
      byteOffset: DEFAULT_CHUNK_SIZE * 2,
      chunkLength: 500,
    });
    expect(c2.accepted).toBe(true);
    expect(c2.highestContiguousChunk).toBe(-1);

    // Duplicate chunk 2 ignored without double counting
    const dup = tracker.acceptChunk({
      chunkIndex: 2,
      byteOffset: DEFAULT_CHUNK_SIZE * 2,
      chunkLength: 500,
    });
    expect(dup.accepted).toBe(false);
    expect(dup.duplicate).toBe(true);
    expect(dup.bytesReceived).toBe(500);

    // Invalid boundary rejected
    const bad = tracker.acceptChunk({
      chunkIndex: 1,
      byteOffset: 123,
      chunkLength: DEFAULT_CHUNK_SIZE,
    });
    expect(bad.accepted).toBe(false);
    expect(bad.duplicate).toBe(false);

    // Fill chunks 0 and 1
    tracker.acceptChunk({
      chunkIndex: 0,
      byteOffset: 0,
      chunkLength: DEFAULT_CHUNK_SIZE,
    });
    const c1 = tracker.acceptChunk({
      chunkIndex: 1,
      byteOffset: DEFAULT_CHUNK_SIZE,
      chunkLength: DEFAULT_CHUNK_SIZE,
    });
    expect(c1.highestContiguousChunk).toBe(2);
    expect(tracker.isComplete).toBe(true);
  });
});
