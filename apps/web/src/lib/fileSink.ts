import type { ChunkSink } from "@droplink/transfer-protocol";

const OPFS_DIR_NAME = "droplink-received";

export interface IncomingFileResult {
  downloadUrl: string;
  file?: File;
  opfsKey?: string;
  storageMode: "directory" | "opfs" | "memory";
}

interface OpfsWorkerSession {
  write: (offset: number, data: Uint8Array) => Promise<void>;
  close: (keep: boolean) => Promise<void>;
}

/**
 * Inline OPFS SyncAccessHandle worker for Safari 15.2–16.x (iOS & macOS) where
 * `FileSystemFileHandle.createWritable()` is not available on the main thread.
 */
function createOpfsWorkerSession(dirName: string, fileName: string): OpfsWorkerSession | null {
  if (typeof Worker === "undefined" || typeof Blob === "undefined") {
    return null;
  }

  const workerSource = `
    let syncHandle = null;
    let dirHandle = null;
    let targetName = null;

    self.onmessage = async (event) => {
      const msg = event.data;
      try {
        if (msg.type === "open") {
          const root = await navigator.storage.getDirectory();
          dirHandle = await root.getDirectoryHandle(msg.dirName, { create: true });
          targetName = msg.fileName;
          const fileHandle = await dirHandle.getFileHandle(targetName, { create: true });
          syncHandle = await fileHandle.createSyncAccessHandle();
          syncHandle.truncate(0);
          self.postMessage({ id: msg.id, ok: true });
        } else if (msg.type === "write") {
          const view = new Uint8Array(msg.buffer);
          syncHandle.write(view, { at: msg.offset });
          self.postMessage({ id: msg.id, ok: true });
        } else if (msg.type === "close") {
          if (syncHandle) {
            try { syncHandle.flush(); } catch (_) {}
            try { syncHandle.close(); } catch (_) {}
            syncHandle = null;
          }
          if (!msg.keep && dirHandle && targetName) {
            try { await dirHandle.removeEntry(targetName); } catch (_) {}
          }
          self.postMessage({ id: msg.id, ok: true });
        }
      } catch (err) {
        self.postMessage({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err) });
      }
    };
  `;

  let workerUrl: string;
  let worker: Worker;
  try {
    workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "application/javascript" }));
    worker = new Worker(workerUrl);
  } catch {
    return null;
  }

  let seq = 0;
  const pending = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();

  worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; error?: string }>) => {
    const entry = pending.get(ev.data.id);
    if (!entry) return;
    pending.delete(ev.data.id);
    if (ev.data.ok) {
      entry.resolve();
    } else {
      entry.reject(new Error(ev.data.error ?? "OPFS worker write failed"));
    }
  };

  worker.onerror = (ev) => {
    const err = new Error(ev.message || "OPFS worker error");
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  };

  const call = (payload: Record<string, unknown>, transfer?: Transferable[]) =>
    new Promise<void>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      if (transfer && transfer.length > 0) {
        worker.postMessage({ ...payload, id }, transfer);
      } else {
        worker.postMessage({ ...payload, id });
      }
    });

  const openPromise = call({ type: "open", dirName, fileName });

  return {
    write: async (offset: number, data: Uint8Array) => {
      await openPromise;
      const copy = data.slice();
      await call({ type: "write", offset, buffer: copy.buffer }, [copy.buffer]);
    },
    close: async (keep: boolean) => {
      try {
        await openPromise;
        await call({ type: "close", keep });
      } finally {
        worker.terminate();
        URL.revokeObjectURL(workerUrl);
      }
    },
  };
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (
      typeof navigator === "undefined" ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== "function"
    ) {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
  } catch {
    return null;
  }
}

export async function removeOpfsTempFile(opfsKey: string): Promise<void> {
  try {
    const dir = await getOpfsDir();
    if (!dir) return;
    await dir.removeEntry(opfsKey);
  } catch {
    // ignore already-removed or unsupported
  }
}

export async function clearAllOpfsTempFiles(): Promise<void> {
  try {
    if (
      typeof navigator === "undefined" ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== "function"
    ) {
      return;
    }
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR_NAME, { recursive: true });
  } catch {
    // ignore if directory doesn't exist or private mode
  }
}

/**
 * Creates a progressive 3-tier ChunkSink for incoming files:
 *  1. Direct-to-folder File System Access API (Windows/macOS Chrome/Edge when Save Folder is chosen)
 *  2. Origin Private File System (OPFS) disk streaming (iOS Safari, macOS Safari, Android Chrome/Firefox, Windows/macOS)
 *     — streams chunks straight to disk in O(1) RAM and produces a zero-copy disk-backed File/Blob URL.
 *  3. Optimized in-memory Blob fallback (Private Browsing / older browsers) without redundant buffer copies.
 */
export async function createIncomingFileSink(params: {
  fileId: string;
  name: string;
  mimeType: string;
  preferredSaveHandle: FileSystemDirectoryHandle | null;
  onFinalized: (result: IncomingFileResult, verified: boolean) => void;
}): Promise<ChunkSink> {
  const { fileId, name, mimeType, preferredSaveHandle, onFinalized } = params;

  // Tier 1: Direct Save Folder (File System Access API)
  if (preferredSaveHandle) {
    const fh = await preferredSaveHandle.getFileHandle(name, { create: true });
    const writable = await fh.createWritable();
    return {
      writeChunk: async (offset, data) => {
        await writable.write({ type: "write", position: offset, data: data.slice() });
      },
      finalize: async (verified) => {
        await writable.close();
        onFinalized({ downloadUrl: "", storageMode: "directory" }, verified);
      },
    };
  }

  // Tier 2: Origin Private File System (OPFS) disk-backed streaming sink
  const opfsDir = await getOpfsDir();
  if (opfsDir) {
    const opfsKey = `${fileId.replace(/[^a-zA-Z0-9_-]/g, "")}.bin`;
    try {
      const opfsHandle = await opfsDir.getFileHandle(opfsKey, { create: true });

      if (typeof opfsHandle.createWritable === "function") {
        const writable = await opfsHandle.createWritable();
        return {
          writeChunk: async (offset, data) => {
            await writable.write({ type: "write", position: offset, data: data.slice() });
          },
          finalize: async (verified) => {
            await writable.close();
            if (!verified) {
              await removeOpfsTempFile(opfsKey);
              onFinalized({ downloadUrl: "", storageMode: "opfs" }, false);
              return;
            }
            const rawFile = await opfsHandle.getFile();
            // Wrap in a File with the real filename & MIME type while preserving disk backing via Blob slice
            const typedFile = new File([rawFile], name, {
              type: mimeType,
              lastModified: Date.now(),
            });
            const downloadUrl = URL.createObjectURL(typedFile);
            onFinalized(
              { downloadUrl, file: typedFile, opfsKey, storageMode: "opfs" },
              true
            );
          },
        };
      }

      // Safari 15.2–16.x fallback: Worker SyncAccessHandle
      const workerSession = createOpfsWorkerSession(OPFS_DIR_NAME, opfsKey);
      if (workerSession) {
        // Test opening immediately so we gracefully fall back to memory if blocked
        try {
          await workerSession.write(0, new Uint8Array(0));
          return {
            writeChunk: async (offset, data) => {
              await workerSession.write(offset, data);
            },
            finalize: async (verified) => {
              await workerSession.close(verified);
              if (!verified) {
                onFinalized({ downloadUrl: "", storageMode: "opfs" }, false);
                return;
              }
              const freshHandle = await opfsDir.getFileHandle(opfsKey);
              const rawFile = await freshHandle.getFile();
              const typedFile = new File([rawFile], name, {
                type: mimeType,
                lastModified: Date.now(),
              });
              const downloadUrl = URL.createObjectURL(typedFile);
              onFinalized(
                { downloadUrl, file: typedFile, opfsKey, storageMode: "opfs" },
                true
              );
            },
          };
        } catch {
          await workerSession.close(false).catch(() => {});
        }
      }
    } catch {
      await removeOpfsTempFile(opfsKey);
      // Fall through cleanly to Tier 3 in-memory Blob sink
    }
  }

  // Tier 3: Optimized in-memory Blob sink (zero extra copy during finalize)
  const chunks: Array<{ offset: number; data: Uint8Array<ArrayBuffer> }> = [];
  return {
    writeChunk: async (offset, data) => {
      const owned = new Uint8Array(data.byteLength);
      owned.set(data);
      chunks.push({ offset, data: owned });
    },
    finalize: async (verified) => {
      chunks.sort((a, b) => a.offset - b.offset);
      const parts = chunks.map((entry) => entry.data);
      chunks.length = 0;
      const typedFile = new File(parts, name, {
        type: mimeType,
        lastModified: Date.now(),
      });
      const downloadUrl = URL.createObjectURL(typedFile);
      onFinalized({ downloadUrl, file: typedFile, storageMode: "memory" }, verified);
    },
  };
}
