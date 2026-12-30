import {
  expectedTotalChunks,
  fileMetadataSchema,
  sanitizeFilename,
  sanitizeRelativePath,
  transferInitSchema,
} from "@droplink/validation";
import { ReceiverChunkTracker, SenderChunkWindow } from "./ChunkManager.js";
import { IntegrityVerifier } from "./IntegrityVerifier.js";
import {
  decodeFrame,
  encodeChunkFrame,
  encodeControlFrame,
  type ChunkMessage,
  type ControlProtocolMessage,
  type DecodedProtocolFrame,
  type FileMetadataMessage,
  type TransferInitMessage,
} from "./protocol.js";
import { PROTOCOL_VERSION } from "./constants.js";
import { ResumeManager } from "./ResumeManager.js";

export interface DataChannelLike {
  readonly readyState: "connecting" | "open" | "closing" | "closed";
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: string;
  send(data: ArrayBuffer | Uint8Array): void;
  close(): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onopen: ((ev: any) => unknown) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onclose: ((ev: any) => unknown) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onerror: ((ev: any) => unknown) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: ((ev: any) => unknown) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onbufferedamountlow: ((ev: any) => unknown) | null;
}

export interface ChunkSource {
  readonly fileId: string;
  readonly name: string;
  readonly relativePath?: string | undefined;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readSlice(offset: number, length: number): Promise<Uint8Array>;
}

export interface ChunkSink {
  writeChunk(offset: number, data: Uint8Array): Promise<void>;
  finalize(verified: boolean): Promise<void>;
}

export interface WebRTCTransportCallbacks {
  onProgress?: (info: {
    transferId: string;
    fileId: string;
    bytesTransferred: number;
    totalBytes: number;
  }) => void;
  onIncomingTransfer?: (
    init: TransferInitMessage
  ) => Promise<boolean>;
  onIncomingFile?: (
    meta: FileMetadataMessage
  ) => Promise<ChunkSink>;
  onFileCompleted?: (info: {
    transferId: string;
    fileId: string;
    sha256: string;
    verified: boolean;
  }) => void;
  onTransferCompleted?: (transferId: string, elapsedMs: number) => void;
  onControlMessage?: (message: ControlProtocolMessage) => void;
  onError?: (code: string, message: string) => void;
}

interface ActiveReceiveFile {
  meta: FileMetadataMessage;
  tracker: ReceiverChunkTracker;
  sink: ChunkSink;
  expectedSha256?: string;
  computedSha256?: string;
}

export class WebRTCTransport {
  private readonly channel: DataChannelLike;
  private readonly verifier: IntegrityVerifier;
  private readonly resumeManager: ResumeManager;
  private readonly callbacks: WebRTCTransportCallbacks;

  private activeInit: TransferInitMessage | null = null;
  private readonly receiveFiles = new Map<string, ActiveReceiveFile>();
  private readonly senderWindows = new Map<string, SenderChunkWindow>();
  private readonly senderAckResolvers = new Map<string, () => void>();
  private readonly integrityResolvers = new Map<string, (verified: boolean) => void>();

  private paused = false;
  private cancelled = false;
  private pauseWaiters: Array<() => void> = [];
  private bufferWaiters: Array<() => void> = [];
  private receiveChain: Promise<void> = Promise.resolve();

  constructor(params: {
    channel: DataChannelLike;
    verifier?: IntegrityVerifier;
    resumeManager?: ResumeManager;
    callbacks?: WebRTCTransportCallbacks;
  }) {
    this.channel = params.channel;
    this.verifier = params.verifier ?? new IntegrityVerifier();
    this.resumeManager = params.resumeManager ?? new ResumeManager();
    this.callbacks = params.callbacks ?? {};

    this.channel.binaryType = "arraybuffer";
    this.channel.onmessage = (ev) => {
      this.receiveChain = this.receiveChain
        .then(() => this.handleRawMessage(ev.data))
        .catch((err) => {
          const msg = err instanceof Error ? err.message : "Unhandled transport error";
          this.failProtocol("TRANSPORT_INTERNAL_ERROR", msg);
        });
    };
    this.channel.onbufferedamountlow = () => {
      const waiters = this.bufferWaiters.splice(0);
      for (const resolve of waiters) resolve();
    };
  }

  pause(transferId: string, reason = "user_requested"): void {
    this.paused = true;
    this.sendControl({
      version: PROTOCOL_VERSION,
      type: "transfer_pause",
      transferId,
      reason,
      timestamp: new Date().toISOString(),
    });
  }

  resume(): void {
    this.paused = false;
    const waiters = this.pauseWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  cancel(transferId: string, reason = "user_cancelled"): void {
    this.cancelled = true;
    this.resume();
    const bufWaiters = this.bufferWaiters.splice(0);
    for (const resolve of bufWaiters) resolve();
    const ackWaiters = Array.from(this.senderAckResolvers.values());
    this.senderAckResolvers.clear();
    for (const resolve of ackWaiters) resolve();

    if (this.channel.readyState === "open") {
      this.sendControl({
        version: PROTOCOL_VERSION,
        type: "transfer_cancel",
        transferId,
        reason,
        timestamp: new Date().toISOString(),
      });
    }
  }

  sendControl(message: ControlProtocolMessage): void {
    this.channel.send(encodeControlFrame(message));
  }

  async sendFiles(params: {
    transferId: string;
    sessionId: string;
    senderDeviceId: string;
    receiverDeviceId: string;
    files: ChunkSource[];
    chunkSize: number;
    maxInFlight: number;
    resumePlans?: Map<string, { highestContiguousChunk: number; missingChunks: number[] }>;
  }): Promise<void> {
    const startMs = Date.now();
    this.cancelled = false;
    const totalBytes = params.files.reduce((sum, f) => sum + f.sizeBytes, 0);

    this.channel.bufferedAmountLowThreshold = Math.max(
      params.chunkSize,
      Math.floor((params.maxInFlight * params.chunkSize) / 2)
    );

    const initMsg: TransferInitMessage = {
      version: PROTOCOL_VERSION,
      type: "transfer_init",
      transferId: params.transferId,
      sessionId: params.sessionId,
      senderDeviceId: params.senderDeviceId,
      receiverDeviceId: params.receiverDeviceId,
      chunkSize: params.chunkSize,
      maxInFlight: params.maxInFlight,
      totalFiles: params.files.length,
      totalBytes,
      resumeFromManifest: Boolean(params.resumePlans && params.resumePlans.size > 0),
      timestamp: new Date().toISOString(),
    };
    this.sendControl(initMsg);

    let cumulativeTransferred = 0;

    for (let fileIdx = 0; fileIdx < params.files.length; fileIdx++) {
      if (this.cancelled) {
        throw new Error("Transfer cancelled");
      }

      const file = params.files[fileIdx]!;
      const totalChunks = expectedTotalChunks(file.sizeBytes, params.chunkSize);

      const safeRelPath = file.relativePath
        ? sanitizeRelativePath(file.relativePath)
        : undefined;
      const metaMsg: FileMetadataMessage = {
        version: PROTOCOL_VERSION,
        type: "file_metadata",
        transferId: params.transferId,
        fileId: file.fileId,
        fileIndex: fileIdx,
        name: sanitizeFilename(file.name),
        ...(safeRelPath && safeRelPath.includes("/") ? { relativePath: safeRelPath } : {}),
        mimeType: file.mimeType || "application/octet-stream",
        sizeBytes: file.sizeBytes,
        totalChunks,
        timestamp: new Date().toISOString(),
      };
      this.sendControl(metaMsg);

      const resumePlan = params.resumePlans?.get(file.fileId);
      let preAckedChunks: number[] | undefined;
      if (resumePlan) {
        const reconciled = this.resumeManager.reconcilePeerResume({
          fileId: file.fileId,
          fileSizeBytes: file.sizeBytes,
          chunkSize: params.chunkSize,
          highestContiguousChunk: resumePlan.highestContiguousChunk,
          missingChunks: resumePlan.missingChunks,
        });
        const sendSet = new Set(reconciled.chunksToSend);
        preAckedChunks = [];
        for (let i = 0; i < totalChunks; i++) {
          if (!sendSet.has(i)) preAckedChunks.push(i);
        }
      }

      const window = new SenderChunkWindow({
        fileSizeBytes: file.sizeBytes,
        chunkSize: params.chunkSize,
        maxInFlight: params.maxInFlight,
        ...(preAckedChunks ? { preAckedChunks } : {}),
      });
      this.senderWindows.set(file.fileId, window);
      this.verifier.beginFile(file.fileId);

      // Hash any pre-acked prefix sequentially in bounded chunks if resuming,
      // or hash chunks as they are read for normal transfers.
      if (preAckedChunks && preAckedChunks.length > 0) {
        for (const idx of preAckedChunks) {
          const off = idx * params.chunkSize;
          const len = window.chunkLengthFor(idx);
          const preSlice = await file.readSlice(off, len);
          this.verifier.updateFile(file.fileId, preSlice);
        }
      }

      while (!window.isComplete) {
        if (this.cancelled) {
          throw new Error("Transfer cancelled");
        }
        if (this.paused) {
          await new Promise<void>((resolve) => this.pauseWaiters.push(resolve));
          continue;
        }

        while (window.canSend(this.channel.bufferedAmount)) {
          const entry = window.claimNextChunk();
          if (!entry) break;
          const bytes = await file.readSlice(entry.byteOffset, entry.length);
          this.verifier.updateFile(file.fileId, bytes);
          const frame = encodeChunkFrame({
            transferId: params.transferId,
            fileId: file.fileId,
            chunkIndex: entry.chunkIndex,
            byteOffset: entry.byteOffset,
            data: bytes,
          });
          this.channel.send(frame);
        }

        if (!window.isComplete) {
          // Retransmit any unacknowledged in-flight chunks that timed out (e.g. dropped WS relay frame)
          if (this.channel.bufferedAmount <= window.maxInFlight * window.chunkSize) {
            const retries = window.getTimedOutChunks(Date.now(), 4000);
            for (const retry of retries) {
              if (this.cancelled) throw new Error("Transfer cancelled");
              const bytes = await file.readSlice(retry.byteOffset, retry.length);
              const frame = encodeChunkFrame({
                transferId: params.transferId,
                fileId: file.fileId,
                chunkIndex: retry.chunkIndex,
                byteOffset: retry.byteOffset,
                data: bytes,
              });
              this.channel.send(frame);
            }
          }
          await this.waitForAckOrBufferDrain(file.fileId, window);
        }
      }

      cumulativeTransferred += file.sizeBytes;
      this.callbacks.onProgress?.({
        transferId: params.transferId,
        fileId: file.fileId,
        bytesTransferred: cumulativeTransferred,
        totalBytes,
      });

      const sha256 = this.verifier.finalizeFile(file.fileId);
      const verifiedPromise = new Promise<boolean>((resolve) => {
        this.integrityResolvers.set(file.fileId, resolve);
      });

      this.sendControl({
        version: PROTOCOL_VERSION,
        type: "integrity_check",
        transferId: params.transferId,
        fileId: file.fileId,
        sha256,
        timestamp: new Date().toISOString(),
      });

      const verified = await verifiedPromise;
      this.callbacks.onFileCompleted?.({
        transferId: params.transferId,
        fileId: file.fileId,
        sha256,
        verified,
      });

      if (!verified) {
        throw new Error(`Integrity verification failed for ${file.name}`);
      }
      this.senderWindows.delete(file.fileId);
    }

    const elapsedMs = Date.now() - startMs;
    this.sendControl({
      version: PROTOCOL_VERSION,
      type: "transfer_complete",
      transferId: params.transferId,
      totalBytes,
      elapsedMs,
      timestamp: new Date().toISOString(),
    });
    this.callbacks.onTransferCompleted?.(params.transferId, elapsedMs);
  }

  private async waitForAckOrBufferDrain(
    fileId: string,
    window: SenderChunkWindow
  ): Promise<void> {
    if (this.channel.bufferedAmount > window.maxInFlight * window.chunkSize) {
      await new Promise<void>((resolve) => {
        this.bufferWaiters.push(resolve);
        setTimeout(resolve, 25);
      });
    }
    if (!window.isComplete && !window.canSend(this.channel.bufferedAmount)) {
      await new Promise<void>((resolve) => {
        this.senderAckResolvers.set(fileId, resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  private async handleRawMessage(raw: unknown): Promise<void> {
    let data: ArrayBuffer | Uint8Array;
    if (raw instanceof ArrayBuffer || raw instanceof Uint8Array) {
      data = raw;
    } else if (typeof Blob !== "undefined" && raw instanceof Blob) {
      data = await raw.arrayBuffer();
    } else {
      this.failProtocol("INVALID_FRAME_TYPE", "Unsupported DataChannel payload type");
      return;
    }

    let frame: DecodedProtocolFrame;
    try {
      frame = decodeFrame(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Frame decode error";
      this.failProtocol("FRAME_DECODE_ERROR", msg);
      return;
    }

    if (frame.type === "chunk") {
      await this.handleIncomingChunk(frame);
      return;
    }

    await this.handleIncomingControl(frame);
  }

  private async handleIncomingControl(msg: ControlProtocolMessage): Promise<void> {
    switch (msg.type) {
      case "transfer_init": {
        const parsed = transferInitSchema.safeParse(msg);
        if (!parsed.success) {
          this.failProtocol("INVALID_TRANSFER_INIT", parsed.error.message);
          return;
        }
        this.activeInit = msg;
        if (this.callbacks.onIncomingTransfer) {
          const accepted = await this.callbacks.onIncomingTransfer(msg);
          if (!accepted) {
            this.cancel(msg.transferId, "rejected_by_receiver");
            return;
          }
        }
        break;
      }

      case "file_metadata": {
        if (!this.activeInit || msg.transferId !== this.activeInit.transferId) {
          this.failProtocol("UNEXPECTED_FILE_METADATA", "Missing matching transfer_init");
          return;
        }
        const parsed = fileMetadataSchema.safeParse(msg);
        if (!parsed.success) {
          this.failProtocol("INVALID_FILE_METADATA", parsed.error.message);
          return;
        }
        const safeMeta: FileMetadataMessage = {
          ...msg,
          name: sanitizeFilename(msg.name),
          ...(msg.relativePath ? { relativePath: sanitizeRelativePath(msg.relativePath) } : {}),
        };
        if (
          safeMeta.totalChunks !==
          expectedTotalChunks(safeMeta.sizeBytes, this.activeInit.chunkSize)
        ) {
          this.failProtocol("INVALID_CHUNK_COUNT", "totalChunks does not match sizeBytes/chunkSize");
          return;
        }
        if (!this.callbacks.onIncomingFile) {
          this.failProtocol("NO_FILE_SINK", "Receiver has no configured ChunkSink handler");
          return;
        }
        const sink = await this.callbacks.onIncomingFile(safeMeta);
        const tracker = new ReceiverChunkTracker({
          fileSizeBytes: safeMeta.sizeBytes,
          chunkSize: this.activeInit.chunkSize,
        });
        this.verifier.beginFile(safeMeta.fileId);
        this.receiveFiles.set(safeMeta.fileId, {
          meta: safeMeta,
          tracker,
          sink,
        });
        break;
      }

      case "chunk_ack": {
        const win = this.senderWindows.get(msg.fileId);
        if (win) {
          win.acknowledge(msg.ackedChunkIndex, msg.contiguousUpToIndex);
          const resolver = this.senderAckResolvers.get(msg.fileId);
          if (resolver) {
            this.senderAckResolvers.delete(msg.fileId);
            resolver();
          }
        }
        break;
      }

      case "transfer_pause": {
        this.paused = true;
        this.callbacks.onControlMessage?.(msg);
        break;
      }

      case "transfer_resume": {
        this.resume();
        this.callbacks.onControlMessage?.(msg);
        break;
      }

      case "transfer_cancel": {
        this.cancelled = true;
        this.callbacks.onControlMessage?.(msg);
        break;
      }

      case "integrity_check": {
        if (typeof msg.verified === "boolean") {
          const resolver = this.integrityResolvers.get(msg.fileId);
          if (resolver) {
            this.integrityResolvers.delete(msg.fileId);
            resolver(msg.verified);
          }
          return;
        }

        const active = this.receiveFiles.get(msg.fileId);
        if (!active) return;

        active.expectedSha256 = msg.sha256;
        const computed = active.computedSha256 ?? this.verifier.finalizeFile(msg.fileId);
        active.computedSha256 = computed;
        const verified =
          active.tracker.isComplete && this.verifier.verifyDigest(msg.sha256, computed);

        await active.sink.finalize(verified);
        this.sendControl({
          version: PROTOCOL_VERSION,
          type: "integrity_check",
          transferId: msg.transferId,
          fileId: msg.fileId,
          sha256: computed,
          verified,
          timestamp: new Date().toISOString(),
        });
        this.callbacks.onFileCompleted?.({
          transferId: msg.transferId,
          fileId: msg.fileId,
          sha256: computed,
          verified,
        });
        this.receiveFiles.delete(msg.fileId);
        break;
      }

      case "transfer_complete": {
        this.callbacks.onTransferCompleted?.(msg.transferId, msg.elapsedMs);
        break;
      }

      case "transfer_error": {
        this.callbacks.onError?.(msg.code, msg.message);
        break;
      }
    }
  }

  private async handleIncomingChunk(chunk: ChunkMessage): Promise<void> {
    if (!this.activeInit || chunk.transferId !== this.activeInit.transferId) {
      this.failProtocol("UNAUTHORIZED_TRANSFER", "Chunk transferId does not match session");
      return;
    }

    const active = this.receiveFiles.get(chunk.fileId);
    if (!active) {
      this.failProtocol("UNKNOWN_FILE", `No metadata registered for file ${chunk.fileId}`);
      return;
    }

    const result = active.tracker.acceptChunk({
      chunkIndex: chunk.chunkIndex,
      byteOffset: chunk.byteOffset,
      chunkLength: chunk.chunkLength,
    });

    if (!result.accepted && !result.duplicate) {
      this.failProtocol("CHUNK_BOUNDARY_EXCEEDED", result.reason ?? "Invalid chunk bounds");
      return;
    }

    if (result.accepted) {
      await active.sink.writeChunk(chunk.byteOffset, chunk.data);
      this.verifier.updateFile(chunk.fileId, chunk.data);
      this.resumeManager.recordFromReceiver(chunk.fileId, active.tracker);
      this.callbacks.onProgress?.({
        transferId: chunk.transferId,
        fileId: chunk.fileId,
        bytesTransferred: result.bytesReceived,
        totalBytes: active.meta.sizeBytes,
      });
    }

    this.sendControl({
      version: PROTOCOL_VERSION,
      type: "chunk_ack",
      transferId: chunk.transferId,
      fileId: chunk.fileId,
      ackedChunkIndex: chunk.chunkIndex,
      contiguousUpToIndex: result.highestContiguousChunk,
      bytesReceived: result.bytesReceived,
      timestamp: new Date().toISOString(),
    });
  }

  private failProtocol(code: string, message: string): void {
    this.callbacks.onError?.(code, message);
    if (this.activeInit && this.channel.readyState === "open") {
      this.sendControl({
        version: PROTOCOL_VERSION,
        type: "transfer_error",
        transferId: this.activeInit.transferId,
        code,
        message,
        recoverable: false,
        timestamp: new Date().toISOString(),
      });
    }
  }
}
