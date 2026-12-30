import type { TransferStatus, TransportMode } from "@droplink/shared-types";

export interface QueuedTransferItem {
  transferId: string;
  sessionId: string | null;
  direction: "send" | "receive";
  transportMode: TransportMode;
  status: TransferStatus;
  priority: number;
  createdAtMs: number;
  totalBytes: number;
}

export class TransferQueue {
  private readonly items = new Map<string, QueuedTransferItem>();
  private readonly maxConcurrent: number;

  constructor(maxConcurrent = 2) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  enqueue(item: Omit<QueuedTransferItem, "createdAtMs">): QueuedTransferItem {
    const entry: QueuedTransferItem = {
      ...item,
      createdAtMs: Date.now(),
    };
    this.items.set(entry.transferId, entry);
    return entry;
  }

  get(transferId: string): QueuedTransferItem | undefined {
    return this.items.get(transferId);
  }

  updateStatus(transferId: string, status: TransferStatus): QueuedTransferItem | undefined {
    const item = this.items.get(transferId);
    if (!item) return undefined;
    item.status = status;
    return item;
  }

  nextEligible(): QueuedTransferItem | null {
    const activeCount = this.listByStatus("active").length;
    if (activeCount >= this.maxConcurrent) {
      return null;
    }

    const pending = this.listByStatus("pending").sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.createdAtMs - b.createdAtMs;
    });

    return pending[0] ?? null;
  }

  listByStatus(status: TransferStatus): QueuedTransferItem[] {
    return Array.from(this.items.values()).filter((item) => item.status === status);
  }

  listAll(): QueuedTransferItem[] {
    return Array.from(this.items.values());
  }

  remove(transferId: string): boolean {
    return this.items.delete(transferId);
  }
}
