import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { ChunkSink, ChunkSource } from "@droplink/transfer-protocol";

export interface ScopedFileHandle {
  handleId: string;
  name: string;
  sizeBytes: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function pickNativeSendFiles(): Promise<ScopedFileHandle[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({ multiple: true, directory: false });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  return invoke<ScopedFileHandle[]>("register_send_paths", { paths });
}

export async function pickNativeSaveDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({ multiple: false, directory: true });
  return typeof selected === "string" ? selected : null;
}

export function createDesktopChunkSource(handle: ScopedFileHandle): ChunkSource {
  return {
    fileId: crypto.randomUUID(),
    name: handle.name,
    mimeType: "application/octet-stream",
    sizeBytes: handle.sizeBytes,
    readSlice: async (offset: number, length: number) => {
      const bytes = await invoke<number[]>("read_file_chunk", {
        handleId: handle.handleId,
        offset,
        length,
      });
      return new Uint8Array(bytes);
    },
  };
}

export async function createDesktopChunkSink(
  saveDirectory: string,
  filename: string
): Promise<ChunkSink> {
  const handleId = await invoke<string>("prepare_save_target", {
    directory: saveDirectory,
    filename,
  });

  return {
    writeChunk: async (offset: number, data: Uint8Array) => {
      await invoke<void>("write_file_chunk", {
        handleId,
        offset,
        bytes: Array.from(data),
      });
    },
    finalize: async (verified: boolean) => {
      await invoke<string | null>("finalize_saved_file", {
        handleId,
        commit: verified,
      });
    },
  };
}

export async function notifyDesktop(title: string, body: string): Promise<void> {
  if (!isTauriRuntime()) return;
  let granted = await isPermissionGranted();
  if (!granted) {
    const res = await requestPermission();
    granted = res === "granted";
  }
  if (granted) {
    sendNotification({ title, body });
  }
}

export async function getLaunchOnStartup(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("get_launch_on_startup");
}

export async function setLaunchOnStartup(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("set_launch_on_startup", { enabled });
}
