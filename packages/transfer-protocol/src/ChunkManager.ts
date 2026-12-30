import {
  expectedTotalChunks,
  validateChunkBoundaries,
} from "@droplink/validation";
import { DEFAULT_CHUNK_SIZE, DEFAULT_MAX_IN_FLIGHT } from "./constants.js";

export interface SenderWindowEntry {
  chunkIndex: number;
  byteOffset: number;
  length: number;
  sentAtMs: number;
}

export class SenderChunkWindow {
  readonly chunkSize: number;
  readonly maxInFlight: number;
  readonly totalChunks: number;
  readonly fileSizeBytes: number;

  private readonly inFlight = new Map<number, SenderWindowEntry>();
  private readonly acked = new Set<number>();
  private nextChunkToSend = 0;
  private ackedBytes = 0;

  constructor(params: {
    fileSizeBytes: number;
    chunkSize?: number;
    maxInFlight?: number;
    preAckedChunks?: Iterable<number>;
    highestContiguousChunk?: number;
  }) {
    this.fileSizeBytes = params.fileSizeBytes;
    this.chunkSize = params.chunkSize ?? DEFAULT_CHUNK_SIZE;
    this.maxInFlight = params.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
    this.totalChunks = expectedTotalChunks(this.fileSizeBytes, this.chunkSize);

    if (params.highestContiguousChunk !== undefined && params.highestContiguousChunk >= 0) {
      const cap = Math.min(params.highestContiguousChunk, this.totalChunks - 1);
      for (let i = 0; i <= cap; i++) {
        this.markPreAcked(i);
      }
    }

    if (params.preAckedChunks) {
      for (const idx of params.preAckedChunks) {
        if (idx >= 0 && idx < this.totalChunks) {
          this.markPreAcked(idx);
        }
      }
    }
  }

  private markPreAcked(chunkIndex: number): void {
    if (this.acked.has(chunkIndex)) return;
    this.acked.add(chunkIndex);
    this.ackedBytes += this.chunkLengthFor(chunkIndex);
  }

  chunkLengthFor(chunkIndex: number): number {
    const offset = chunkIndex * this.chunkSize;
    return chunkIndex === this.totalChunks - 1
      ? this.fileSizeBytes - offset
      : this.chunkSize;
  }

  canSend(bufferedAmountBytes = 0): boolean {
    if (this.inFlight.size >= this.maxInFlight) {
      return false;
    }
    if (bufferedAmountBytes > this.maxInFlight * this.chunkSize) {
      return false;
    }
    return this.peekNextChunkIndex() !== null;
  }

  peekNextChunkIndex(): number | null {
    while (this.nextChunkToSend < this.totalChunks) {
      if (!this.acked.has(this.nextChunkToSend) && !this.inFlight.has(this.nextChunkToSend)) {
        return this.nextChunkToSend;
      }
      this.nextChunkToSend++;
    }
    return null;
  }

  claimNextChunk(nowMs = Date.now()): SenderWindowEntry | null {
    const idx = this.peekNextChunkIndex();
    if (idx === null) return null;
    const entry: SenderWindowEntry = {
      chunkIndex: idx,
      byteOffset: idx * this.chunkSize,
      length: this.chunkLengthFor(idx),
      sentAtMs: nowMs,
    };
    this.inFlight.set(idx, entry);
    this.nextChunkToSend = idx + 1;
    return entry;
  }

  acknowledge(chunkIndex: number, contiguousUpToIndex?: number): number {
    let newlyAckedBytes = 0;
    const applyAck = (idx: number) => {
      if (idx < 0 || idx >= this.totalChunks || this.acked.has(idx)) return;
      this.acked.add(idx);
      this.inFlight.delete(idx);
      const len = this.chunkLengthFor(idx);
      this.ackedBytes += len;
      newlyAckedBytes += len;
    };

    applyAck(chunkIndex);
    if (contiguousUpToIndex !== undefined && contiguousUpToIndex >= 0) {
      const limit = Math.min(contiguousUpToIndex, this.totalChunks - 1);
      for (let i = 0; i <= limit; i++) {
        if (!this.acked.has(i)) {
          applyAck(i);
        }
      }
    }
    return newlyAckedBytes;
  }

  resetInFlight(): void {
    this.inFlight.clear();
    this.nextChunkToSend = 0;
  }

  /**
   * Returns in-flight chunks that have gone unacknowledged for at least `timeoutMs`
   * and updates their `sentAtMs` timestamp so they are retransmitted cleanly.
   */
  getTimedOutChunks(nowMs = Date.now(), timeoutMs = 4000): SenderWindowEntry[] {
    const timedOut: SenderWindowEntry[] = [];
    for (const entry of this.inFlight.values()) {
      if (nowMs - entry.sentAtMs >= timeoutMs) {
        entry.sentAtMs = nowMs;
        timedOut.push(entry);
      }
    }
    return timedOut;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  get totalAckedBytes(): number {
    return this.ackedBytes;
  }

  get isComplete(): boolean {
    return this.acked.size === this.totalChunks;
  }
}

export interface ReceiverChunkResult {
  accepted: boolean;
  duplicate: boolean;
  reason?: string;
  highestContiguousChunk: number;
  bytesReceived: number;
}

export class ReceiverChunkTracker {
  readonly chunkSize: number;
  readonly fileSizeBytes: number;
  readonly totalChunks: number;

  private readonly receivedBitmap: Uint8Array;
  private highestContiguous = -1;
  private bytesReceived = 0;
  private receivedCount = 0;

  constructor(params: {
    fileSizeBytes: number;
    chunkSize?: number;
  }) {
    this.fileSizeBytes = params.fileSizeBytes;
    this.chunkSize = params.chunkSize ?? DEFAULT_CHUNK_SIZE;
    this.totalChunks = expectedTotalChunks(this.fileSizeBytes, this.chunkSize);
    this.receivedBitmap = new Uint8Array(Math.ceil(this.totalChunks / 8));
  }

  private hasChunk(index: number): boolean {
    const byteIdx = index >>> 3;
    const bitMask = 1 << (index & 7);
    return (this.receivedBitmap[byteIdx]! & bitMask) !== 0;
  }

  private setChunk(index: number): void {
    const byteIdx = index >>> 3;
    const bitMask = 1 << (index & 7);
    this.receivedBitmap[byteIdx] = this.receivedBitmap[byteIdx]! | bitMask;
  }

  acceptChunk(params: {
    chunkIndex: number;
    byteOffset: number;
    chunkLength: number;
  }): ReceiverChunkResult {
    const check = validateChunkBoundaries({
      ...params,
      fileSizeBytes: this.fileSizeBytes,
      chunkSize: this.chunkSize,
    });
    if (!check.valid) {
      return {
        accepted: false,
        duplicate: false,
        ...(check.reason !== undefined ? { reason: check.reason } : {}),
        highestContiguousChunk: this.highestContiguous,
        bytesReceived: this.bytesReceived,
      };
    }

    if (this.hasChunk(params.chunkIndex)) {
      return {
        accepted: false,
        duplicate: true,
        highestContiguousChunk: this.highestContiguous,
        bytesReceived: this.bytesReceived,
      };
    }

    this.setChunk(params.chunkIndex);
    this.receivedCount++;
    this.bytesReceived += params.chunkLength;

    while (
      this.highestContiguous + 1 < this.totalChunks &&
      this.hasChunk(this.highestContiguous + 1)
    ) {
      this.highestContiguous++;
    }

    return {
      accepted: true,
      duplicate: false,
      highestContiguousChunk: this.highestContiguous,
      bytesReceived: this.bytesReceived,
    };
  }

  getMissingChunks(maxCount = 1024): number[] {
    const missing: number[] = [];
    for (let i = this.highestContiguous + 1; i < this.totalChunks; i++) {
      if (!this.hasChunk(i)) {
        missing.push(i);
        if (missing.length >= maxCount) break;
      }
    }
    return missing;
  }

  get highestContiguousChunk(): number {
    return this.highestContiguous;
  }

  get totalBytesReceived(): number {
    return this.bytesReceived;
  }

  get isComplete(): boolean {
    return this.receivedCount === this.totalChunks;
  }
}
