import { useEffect, useState } from "react";
import { FolderOpen, Laptop, Power, Send, ShieldCheck } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { DropLinkApiClient } from "@droplink/api-client";
import {
  getLaunchOnStartup,
  isTauriRuntime,
  notifyDesktop,
  pickNativeSaveDirectory,
  pickNativeSendFiles,
  setLaunchOnStartup,
  type ScopedFileHandle,
} from "./desktopBridge";

const API_URL = "http://localhost:8000";
const WS_URL = "ws://localhost:8000/ws/signaling";

export function DesktopApp() {
  const [token, setToken] = useState("");
  const [apiClient] = useState(
    () =>
      new DropLinkApiClient({
        baseUrl: API_URL,
        wsUrl: WS_URL,
        getAccessToken: async () => token || null,
      })
  );
  const [saveDir, setSaveDir] = useState<string | null>(null);
  const [queuedHandles, setQueuedHandles] = useState<ScopedFileHandle[]>([]);
  const [launchOnStartup, setLaunchState] = useState(false);
  const [status, setStatus] = useState("Ready (Tauri 2 Scoped IPC)");

  useEffect(() => {
    void getLaunchOnStartup()
      .then(setLaunchState)
      .catch(() => setLaunchState(false));
  }, []);

  const handlePickFiles = async () => {
    const handles = await pickNativeSendFiles();
    if (handles.length > 0) {
      setQueuedHandles((prev) => [...prev, ...handles]);
      setStatus(`Queued ${handles.length} scoped file handle(s).`);
    }
  };

  const handlePickSaveDir = async () => {
    const dir = await pickNativeSaveDirectory();
    if (dir) {
      setSaveDir(dir);
      setStatus(`Save folder authorized: ${dir}`);
    }
  };

  const handleToggleStartup = async (next: boolean) => {
    const updated = await setLaunchOnStartup(next);
    setLaunchState(updated);
    await notifyDesktop(
      "DropLink Desktop",
      updated ? "Launch on startup enabled." : "Launch on startup disabled."
    );
  };

  const handleRegisterDesktop = async () => {
    if (!token.trim()) return;
    const device = await apiClient.registerDevice({
      name: "Windows Workstation",
      platform: "windows",
      deviceFingerprint: `win-${crypto.randomUUID().slice(0, 16)}`,
      appVersion: "0.1.0",
    });
    setStatus(`Registered Windows device ${device.id.slice(0, 8)} (${device.name})`);
  };

  return (
    <div className="min-h-screen bg-[#101210] text-[#F4F6F0] p-6 space-y-6">
      <header className="flex items-center justify-between border-b border-[#303730] pb-4">
        <div className="flex items-center gap-3">
          <div className="w-3 h-3 rounded-sm bg-[#B8F36B]" />
          <div>
            <h1 className="text-lg font-semibold">DropLink Windows Desktop</h1>
            <p className="text-xs text-[#92998F]">
              One network. Every device. Share without limits.
            </p>
          </div>
        </div>
        <span className="text-xs font-mono px-2.5 py-1 rounded bg-[#191D19] border border-[#303730] text-[#B8F36B]">
          {isTauriRuntime() ? "TAURI IPC ACTIVE" : "WEBVIEW PREVIEW"}
        </span>
      </header>

      <div className="grid md:grid-cols-2 gap-5">
        <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Laptop className="w-4 h-4 text-[#B8F36B]" />
            <span>Authentication &amp; Device Binding</span>
          </div>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Paste Supabase Access JWT"
            className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs font-mono"
          />
          <button
            type="button"
            onClick={() => void handleRegisterDesktop()}
            className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
          >
            Register Windows Device
          </button>
        </section>

        <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="w-4 h-4 text-[#75D69A]" />
            <span>Scoped Native Filesystem &amp; Startup</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handlePickFiles()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Select Files to Send</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePickSaveDir()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs border border-[#303730] bg-[#202520]"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#B8F36B]" />
              <span>{saveDir ? "Change Save Folder" : "Authorize Save Folder"}</span>
            </button>
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={launchOnStartup}
              onChange={(e) => void handleToggleStartup(e.target.checked)}
              className="accent-[#B8F36B]"
            />
            <Power className="w-3.5 h-3.5 text-[#92998F]" />
            <span>Launch DropLink on Windows startup (disabled by default)</span>
          </label>
        </section>
      </div>

      <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold">Queued Scoped File Handles</h2>
        {queuedHandles.length === 0 ? (
          <p className="text-xs text-[#92998F]">
            No files selected. Frontend JavaScript receives opaque handle IDs only—never arbitrary
            filesystem paths.
          </p>
        ) : (
          <div className="space-y-2">
            {queuedHandles.map((h) => (
              <div
                key={h.handleId}
                className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between text-xs"
              >
                <span className="font-medium">{h.name}</span>
                <span className="font-mono text-[#92998F]">{formatBytes(h.sizeBytes)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="text-xs font-mono text-[#92998F]">{status}</footer>
    </div>
  );
}
