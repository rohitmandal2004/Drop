interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

class TransferWakeLockManager {
  private sentinel: WakeLockSentinelLike | null = null;
  private activeCount = 0;
  private visibilityBound = false;

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === "undefined") return;
    this.visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && this.activeCount > 0 && !this.sentinel) {
        void this.acquireInternal();
      }
    });
  }

  private async acquireInternal(): Promise<void> {
    if (typeof navigator === "undefined") return;
    const wakeLock = (
      navigator as unknown as {
        wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
      }
    ).wakeLock;
    if (!wakeLock?.request || this.sentinel) return;
    try {
      const sentinel = await wakeLock.request("screen");
      this.sentinel = sentinel;
      sentinel.addEventListener?.("release", () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
        }
      });
    } catch {
      // Ignored on unsupported browsers, low battery mode, or background tabs
    }
  }

  setActiveTransfers(count: number): void {
    this.bindVisibility();
    const prev = this.activeCount;
    this.activeCount = Math.max(0, count);
    if (this.activeCount > 0 && prev === 0) {
      void this.acquireInternal();
    } else if (this.activeCount === 0 && this.sentinel) {
      const current = this.sentinel;
      this.sentinel = null;
      void current.release().catch(() => {});
    }
  }
}

export const transferWakeLock = new TransferWakeLockManager();
