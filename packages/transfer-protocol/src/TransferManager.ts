import type {
  TransferProgressSnapshot,
  TransferStatus,
  TransportMode,
} from "@droplink/shared-types";
import { DEFAULT_CHUNK_SIZE, DEFAULT_MAX_IN_FLIGHT } from "./constants.js";
import { IntegrityVerifier } from "./IntegrityVerifier.js";
import { ResumeManager } from "./ResumeManager.js";
import { TransferQueue } from "./TransferQueue.js";
import {
  WebRTCTransport,
  type ChunkSink,
  type ChunkSource,
  type DataChannelLike,
} from "./WebRTCTransport.js";

export type ProgressListener = (snapshot: TransferProgressSnapshot) => void;

export interface TransferManagerConfig {
  chunkSize?: number;
  maxInFlight?: number;
  maxConcurrentTransfers?: number;
}

export class TransferManager {
  readonly queue: TransferQueue;
  readonly verifier: IntegrityVerifier;
  readonly resumeManager: ResumeManager;
  readonly chunkSize: number;
  readonly maxInFlight: number;

  private readonly snapshots = new Map<string, TransferProgressSnapshot>();
  private readonly transports = new Map<string, WebRTCTransport>();
  private readonly listeners = new Set<ProgressListener>();
  private readonly lastSample = new Map<string, { timeMs: number; bytes: number; speedBps: number }>();

  constructor(config: TransferManagerConfig = {}) {
    this.chunkSize = config.chunkSize ?? DEFAULT_CHUNK_SIZE;
    this.maxInFlight = config.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
    this.queue = new TransferQueue(config.maxConcurrentTransfers ?? 2);
    this.verifier = new IntegrityVerifier();
    this.resumeManager = new ResumeManager();
  }

  subscribe(listener: ProgressListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(transferId: string): TransferProgressSnapshot | undefined {
    return this.snapshots.get(transferId);
  }

  listSnapshots(): TransferProgressSnapshot[] {
    return Array.from(this.snapshots.values());
  }

  async startP2PSend(params: {
    transferId: string;
    sessionId: string;
    senderDeviceId: string;
    receiverDeviceId: string;
    channel: DataChannelLike;
    files: ChunkSource[];
    transportMode?: Extract<TransportMode, "p2p" | "turn">;
    chunkSize?: number;
    maxInFlight?: number;
  }): Promise<void> {
    const mode = params.transportMode ?? "p2p";
    const totalBytes = params.files.reduce((sum, f) => sum + f.sizeBytes, 0);

    this.queue.enqueue({
      transferId: params.transferId,
      sessionId: params.sessionId,
      direction: "send",
      transportMode: mode,
      status: "active",
      priority: 1,
      totalBytes,
    });

    this.emitSnapshot({
      transferId: params.transferId,
      status: "active",
      transportMode: mode,
      direction: "send",
      currentFileId: params.files[0]?.fileId ?? null,
      currentFileName: params.files[0]?.name ?? null,
      totalFiles: params.files.length,
      completedFiles: 0,
      totalBytes,
      bytesTransferred: 0,
      progressPercent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
    });

    let completedFiles = 0;
    const transport = new WebRTCTransport({
      channel: params.channel,
      verifier: this.verifier,
      resumeManager: this.resumeManager,
      callbacks: {
        onProgress: ({ bytesTransferred, fileId }) => {
          const file = params.files.find((f) => f.fileId === fileId);
          this.updateProgress(params.transferId, bytesTransferred, totalBytes, {
            currentFileId: fileId,
            currentFileName: file?.name ?? null,
            completedFiles,
          });
        },
        onFileCompleted: ({ verified }) => {
          if (verified) completedFiles++;
        },
        onTransferCompleted: () => {
          this.setStatus(params.transferId, "completed", {
            completedFiles: params.files.length,
            bytesTransferred: totalBytes,
            progressPercent: 100,
            etaSeconds: 0,
          });
        },
        onError: (code, message) => {
          this.setStatus(params.transferId, "failed", {
            errorCode: code,
            errorMessage: message,
          });
        },
      },
    });

    this.transports.set(params.transferId, transport);
    try {
      await transport.sendFiles({
        transferId: params.transferId,
        sessionId: params.sessionId,
        senderDeviceId: params.senderDeviceId,
        receiverDeviceId: params.receiverDeviceId,
        files: params.files,
        chunkSize: params.chunkSize ?? this.chunkSize,
        maxInFlight: params.maxInFlight ?? this.maxInFlight,
      });
    } catch (err) {
      const current = this.snapshots.get(params.transferId);
      if (current && current.status !== "cancelled" && current.status !== "failed") {
        this.setStatus(params.transferId, "failed", {
          errorMessage: err instanceof Error ? err.message : "Send failed",
        });
      }
      throw err;
    }
  }

  attachP2PReceiver(params: {
    channel: DataChannelLike;
    transportMode?: Extract<TransportMode, "p2p" | "turn">;
    onApproveTransfer: (transferId: string, totalFiles: number, totalBytes: number) => Promise<boolean>;
    createFileSink: (meta: {
      fileId: string;
      name: string;
      relativePath?: string;
      sizeBytes: number;
    }) => Promise<ChunkSink>;
  }): WebRTCTransport {
    const mode = params.transportMode ?? "p2p";
    let currentTransferId = "";
    let totalBytes = 0;
    let totalFiles = 0;
    let completedFiles = 0;

    const transport = new WebRTCTransport({
      channel: params.channel,
      verifier: this.verifier,
      resumeManager: this.resumeManager,
      callbacks: {
        onIncomingTransfer: async (init) => {
          currentTransferId = init.transferId;
          totalBytes = init.totalBytes;
          totalFiles = init.totalFiles;

          const approved = await params.onApproveTransfer(
            init.transferId,
            init.totalFiles,
            init.totalBytes
          );

          this.queue.enqueue({
            transferId: init.transferId,
            sessionId: init.sessionId,
            direction: "receive",
            transportMode: mode,
            status: approved ? "active" : "cancelled",
            priority: 1,
            totalBytes: init.totalBytes,
          });

          this.emitSnapshot({
            transferId: init.transferId,
            status: approved ? "active" : "cancelled",
            transportMode: mode,
            direction: "receive",
            currentFileId: null,
            currentFileName: null,
            totalFiles: init.totalFiles,
            completedFiles: 0,
            totalBytes: init.totalBytes,
            bytesTransferred: 0,
            progressPercent: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
          });
          return approved;
        },
        onIncomingFile: async (meta) => {
          return params.createFileSink({
            fileId: meta.fileId,
            name: meta.name,
            ...(meta.relativePath ? { relativePath: meta.relativePath } : {}),
            sizeBytes: meta.sizeBytes,
          });
        },
        onProgress: ({ transferId, fileId, bytesTransferred }) => {
          this.updateProgress(transferId, bytesTransferred, totalBytes, {
            currentFileId: fileId,
            completedFiles,
          });
        },
        onFileCompleted: ({ transferId, verified }) => {
          if (verified) {
            completedFiles++;
          } else {
            this.setStatus(transferId, "failed", {
              errorCode: "SHA256_MISMATCH",
              errorMessage: "Received file failed SHA-256 verification",
            });
          }
        },
        onTransferCompleted: (transferId) => {
          this.setStatus(transferId, "completed", {
            completedFiles: totalFiles,
            bytesTransferred: totalBytes,
            progressPercent: 100,
            etaSeconds: 0,
          });
        },
        onError: (code, message) => {
          if (currentTransferId) {
            this.setStatus(currentTransferId, "failed", {
              errorCode: code,
              errorMessage: message,
            });
          }
        },
      },
    });

    return transport;
  }

  pauseTransfer(transferId: string): void {
    this.transports.get(transferId)?.pause(transferId);
    this.setStatus(transferId, "paused");
  }

  resumeTransfer(transferId: string): void {
    this.transports.get(transferId)?.resume();
    this.setStatus(transferId, "active");
  }

  cancelTransfer(transferId: string): void {
    this.transports.get(transferId)?.cancel(transferId);
    this.setStatus(transferId, "cancelled");
  }

  private updateProgress(
    transferId: string,
    bytesTransferred: number,
    totalBytes: number,
    extra: Partial<TransferProgressSnapshot>
  ): void {
    const prev = this.snapshots.get(transferId);
    if (!prev) return;

    const now = Date.now();
    const sample = this.lastSample.get(transferId);
    let speedBps = sample?.speedBps ?? 0;

    if (!sample) {
      this.lastSample.set(transferId, { timeMs: now, bytes: bytesTransferred, speedBps: 0 });
    } else {
      const dt = (now - sample.timeMs) / 1000;
      if (dt >= 0.1) {
        const inst = Math.max(0, (bytesTransferred - sample.bytes) / dt);
        speedBps = sample.speedBps === 0 ? inst : sample.speedBps * 0.65 + inst * 0.35;
        this.lastSample.set(transferId, { timeMs: now, bytes: bytesTransferred, speedBps });
      }
    }

    const remaining = Math.max(0, totalBytes - bytesTransferred);
    const etaSeconds = speedBps > 0 ? remaining / speedBps : null;
    const progressPercent =
      totalBytes > 0 ? Math.min(100, (bytesTransferred / totalBytes) * 100) : 100;

    this.emitSnapshot({
      ...prev,
      ...extra,
      bytesTransferred,
      progressPercent,
      speedBytesPerSec: speedBps,
      etaSeconds,
    });
  }

  private setStatus(
    transferId: string,
    status: TransferStatus,
    extra: Partial<TransferProgressSnapshot> = {}
  ): void {
    this.queue.updateStatus(transferId, status);
    const prev = this.snapshots.get(transferId);
    if (!prev) return;
    this.emitSnapshot({
      ...prev,
      ...extra,
      status,
    });
  }

  private emitSnapshot(snapshot: TransferProgressSnapshot): void {
    this.snapshots.set(snapshot.transferId, snapshot);
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
