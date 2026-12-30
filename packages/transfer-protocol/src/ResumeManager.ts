import { expectedTotalChunks } from "@droplink/validation";
import { ReceiverChunkTracker } from "./ChunkManager.js";

export interface ResumeFileManifest {
  fileId: string;
  sizeBytes: number;
  chunkSize: number;
  totalChunks: number;
  highestContiguousChunk: number;
  missingChunks: number[];
  bytesReceived: number;
}

export interface ReconciledResumePlan {
  fileId: string;
  highestContiguousChunk: number;
  chunksToSend: number[];
  alreadyAckedBytes: number;
}

export class ResumeManager {
  private readonly manifests = new Map<string, ResumeFileManifest>();

  recordFromReceiver(fileId: string, tracker: ReceiverChunkTracker): ResumeFileManifest {
    const manifest: ResumeFileManifest = {
      fileId,
      sizeBytes: tracker.fileSizeBytes,
      chunkSize: tracker.chunkSize,
      totalChunks: tracker.totalChunks,
      highestContiguousChunk: tracker.highestContiguousChunk,
      missingChunks: tracker.getMissingChunks(),
      bytesReceived: tracker.totalBytesReceived,
    };
    this.manifests.set(fileId, manifest);
    return manifest;
  }

  getManifest(fileId: string): ResumeFileManifest | undefined {
    return this.manifests.get(fileId);
  }

  clearManifest(fileId: string): void {
    this.manifests.delete(fileId);
  }

  /**
   * Validates an untrusted peer's `transfer_resume` payload and computes
   * the exact list of chunks still required.
   */
  reconcilePeerResume(params: {
    fileId: string;
    fileSizeBytes: number;
    chunkSize: number;
    highestContiguousChunk: number;
    missingChunks: number[];
  }): ReconciledResumePlan {
    const totalChunks = expectedTotalChunks(params.fileSizeBytes, params.chunkSize);
    if (totalChunks === 0) {
      return {
        fileId: params.fileId,
        highestContiguousChunk: -1,
        chunksToSend: [],
        alreadyAckedBytes: 0,
      };
    }

    const safeContiguous = Math.max(
      -1,
      Math.min(Math.trunc(params.highestContiguousChunk), totalChunks - 1)
    );

    const validatedMissing = new Set<number>();
    for (const idx of params.missingChunks) {
      if (Number.isInteger(idx) && idx > safeContiguous && idx < totalChunks) {
        validatedMissing.add(idx);
      }
    }

    // Include everything beyond the contiguous watermark unless already explicitly held by receiver.
    // Since the receiver sends `missingChunks` for holes above `highestContiguousChunk` OR
    // when no holes were received above `highestContiguousChunk`, we safely resume from `safeContiguous + 1`.
    const chunksToSend: number[] = [];
    if (validatedMissing.size > 0) {
      const sorted = Array.from(validatedMissing).sort((a, b) => a - b);
      const maxMissing = sorted[sorted.length - 1]!;
      for (const idx of sorted) {
        chunksToSend.push(idx);
      }
      for (let i = maxMissing + 1; i < totalChunks; i++) {
        chunksToSend.push(i);
      }
    } else {
      for (let i = safeContiguous + 1; i < totalChunks; i++) {
        chunksToSend.push(i);
      }
    }

    const sendSet = new Set(chunksToSend);
    let alreadyAckedBytes = 0;
    for (let i = 0; i < totalChunks; i++) {
      if (!sendSet.has(i)) {
        const len =
          i === totalChunks - 1
            ? params.fileSizeBytes - i * params.chunkSize
            : params.chunkSize;
        alreadyAckedBytes += len;
      }
    }

    return {
      fileId: params.fileId,
      highestContiguousChunk: safeContiguous,
      chunksToSend,
      alreadyAckedBytes,
    };
  }
}
