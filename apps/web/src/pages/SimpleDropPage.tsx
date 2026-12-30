import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Laptop,
  QrCode,
  Send,
  Smartphone,
  UploadCloud,
  Wifi,
} from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { QrScannerModal } from "../components/QrScannerModal";
import { TransferCard } from "../components/TransferCard";
import { apiClient, droplinkRuntime } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function SimpleDropPage() {
  const {
    currentDevice,
    nearbyDevices,
    activeSession,
    wsConnected,
    connectionTransport,
    activeTransfers,
    receivedFiles,
    pendingPairingPrompt,
    pendingTransferPrompt,
    statusBanner,
    setActiveSession,
    setPendingTransferPrompt,
    setStatusBanner,
  } = useAppStore();

  const [codeInput, setCodeInput] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoJoinedRef = useRef(false);

  // Auto-generate a QR pairing session as soon as the device connects
  useEffect(() => {
    if (!currentDevice || !wsConnected || activeSession) return;
    void apiClient
      .createSession({
        deviceId: currentDevice.id,
        pairingMethod: "qr",
      })
      .then(setActiveSession)
      .catch(() => {});
  }, [currentDevice, wsConnected, activeSession, setActiveSession]);

  // If opened by scanning a QR code with the phone's native Camera (`?pair=...`), auto-join
  useEffect(() => {
    if (!currentDevice || !wsConnected || autoJoinedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("pair") ?? params.get("t");
    if (!token) return;
    autoJoinedRef.current = true;
    window.history.replaceState({}, "", window.location.pathname);
    void droplinkRuntime.joinWithQrOrCode(token).catch((err) => {
      setError(err instanceof Error ? err.message : "Failed to join QR session");
    });
  }, [currentDevice, wsConnected]);

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!codeInput.trim()) return;
    setError(null);
    setBusy(true);
    try {
      await droplinkRuntime.joinWithQrOrCode(codeInput.trim());
      setCodeInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid or expired code");
    } finally {
      setBusy(false);
    }
  };

  const handleScanDetected = (value: string) => {
    setScannerOpen(false);
    setError(null);
    void droplinkRuntime.joinWithQrOrCode(value).catch((err) => {
      setError(err instanceof Error ? err.message : "QR code invalid or expired");
    });
  };

  const handleSendFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    if (!activeSession || activeSession.status !== "paired") {
      setError("Connect to a device first (tap a device on Same Wi-Fi or scan QR code).");
      return;
    }
    try {
      await droplinkRuntime.sendFilesToSession(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transfer failed");
    }
  };

  const onFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    void handleSendFiles(files);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    void handleSendFiles(files);
  };

  const qrUrl = activeSession?.qrToken
    ? `${window.location.origin}/?pair=${encodeURIComponent(activeSession.qrToken)}`
    : "";

  const isPaired = activeSession?.status === "paired";
  const transferList = Object.values(activeTransfers);

  return (
    <div className="min-h-screen bg-[#101210] text-[#F4F6F0] flex flex-col">
      {/* Minimal Header */}
      <header className="border-b border-[#303730] bg-[#191D19]/80">
        <div className="max-w-5xl mx-auto px-5 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-2.5 h-2.5 rounded-sm bg-[#B8F36B]" />
            <span className="font-semibold tracking-tight">DropLink</span>
            <span className="hidden sm:inline text-xs text-[#92998F]">
              · Direct device-to-device sharing
            </span>
          </div>

          <div className="flex items-center gap-2.5 text-xs">
            {currentDevice && (
              <span className="hidden sm:inline text-[#92998F]">{currentDevice.name}</span>
            )}
            <span
              className={`font-mono px-2 py-0.5 rounded border ${
                wsConnected
                  ? "border-[#75D69A]/40 text-[#75D69A] bg-[#75D69A]/10"
                  : "border-[#303730] text-[#92998F] bg-[#202520]"
              }`}
            >
              {wsConnected ? "ONLINE" : "CONNECTING"}
            </span>
            {isPaired && (
              <span className="font-mono px-2 py-0.5 rounded bg-[#B8F36B]/15 border border-[#B8F36B]/40 text-[#B8F36B] uppercase">
                {connectionTransport ?? "PAIRED"}
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-5 py-6 space-y-6">
        {(statusBanner || error) && (
          <div
            className={`px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between ${
              error
                ? "bg-[#FF7474]/10 border-[#FF7474]/40 text-[#FF7474]"
                : statusBanner?.kind === "success"
                ? "bg-[#75D69A]/10 border-[#75D69A]/40 text-[#75D69A]"
                : "bg-[#202520] border-[#303730] text-[#F4F6F0]"
            }`}
          >
            <span>{error ?? statusBanner?.message}</span>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStatusBanner(null);
              }}
              className="ml-4 underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Step 1: Connect Device (Same Wi-Fi OR QR Code) */}
        <div className="grid md:grid-cols-2 gap-5">
          {/* Same Wi-Fi / LAN Auto-Discovery */}
          <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wifi className="w-4 h-4 text-[#B8F36B]" />
                <h2 className="text-sm font-semibold">Devices on Same Wi-Fi</h2>
              </div>
              <span className="text-[11px] font-mono text-[#92998F]">
                {nearbyDevices.length} nearby
              </span>
            </div>

            {nearbyDevices.length === 0 ? (
              <div className="p-6 rounded-lg bg-[#202520] border border-[#303730] text-center space-y-1.5">
                <p className="text-xs text-[#F4F6F0]">Looking for nearby devices...</p>
                <p className="text-[11px] text-[#92998F]">
                  Open DropLink on another phone or computer on the same Wi-Fi, or scan the QR
                  code.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {nearbyDevices.map((dev) => (
                  <button
                    key={dev.deviceId}
                    type="button"
                    onClick={() => void droplinkRuntime.inviteNearbyDevice(dev.deviceId)}
                    className="w-full p-3 rounded-lg bg-[#202520] border border-[#303730] hover:border-[#B8F36B] flex items-center justify-between text-left transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {dev.platform === "android" ? (
                        <Smartphone className="w-4 h-4 text-[#B8F36B] shrink-0" />
                      ) : (
                        <Laptop className="w-4 h-4 text-[#B8F36B] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{dev.name}</p>
                        <p className="text-[11px] font-mono text-[#92998F] uppercase">
                          {dev.platform} · Click to pair
                        </p>
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-[#B8F36B] shrink-0">Connect</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* QR Code & Camera Scanner */}
          <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-[#B8F36B]" />
                <h2 className="text-sm font-semibold">Pair via QR or Code</h2>
              </div>
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684]"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Scan QR</span>
              </button>
            </div>

            {activeSession?.pairingCode ? (
              <div className="flex items-center gap-4 p-3.5 rounded-lg bg-[#202520] border border-[#303730]">
                {qrUrl && (
                  <div className="p-2 bg-[#F4F6F0] rounded-md shrink-0">
                    <QRCodeSVG value={qrUrl} size={96} />
                  </div>
                )}
                <div className="space-y-1.5 min-w-0">
                  <p className="text-[11px] text-[#92998F]">Scan QR or enter code on other device</p>
                  <div className="flex items-center gap-2">
                    <span
                      data-testid="pairing-code-value"
                      className="text-lg font-mono font-semibold tracking-widest text-[#B8F36B]"
                    >
                      {activeSession.pairingCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(activeSession.pairingCode ?? "");
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }}
                      className="p-1 rounded border border-[#303730] text-[#92998F] hover:text-[#F4F6F0]"
                    >
                      {copied ? (
                        <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      currentDevice &&
                      void apiClient
                        .createSession({ deviceId: currentDevice.id, pairingMethod: "qr" })
                        .then(setActiveSession)
                    }
                    className="text-[11px] text-[#92998F] hover:text-[#F4F6F0] underline"
                  >
                    New QR code
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-5 rounded-lg bg-[#202520] border border-[#303730] text-xs text-[#92998F]">
                Generating QR invite...
              </div>
            )}

            <form onSubmit={(e) => void handleJoinSubmit(e)} className="flex gap-2">
              <input
                type="text"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="Enter 8-char code (e.g. 9X4K2M7P)"
                className="flex-1 rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#B8F36B]"
              />
              <button
                type="submit"
                disabled={busy || !codeInput.trim()}
                className="px-4 py-2 rounded-md text-xs font-semibold border border-[#303730] bg-[#202520] hover:border-[#B8F36B] disabled:opacity-50"
              >
                Join
              </button>
            </form>
          </section>
        </div>

        {/* Step 2: Drop & Send Files */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`rounded-xl border-2 border-dashed p-10 text-center cursor-pointer transition-colors ${
            dragging
              ? "border-[#B8F36B] bg-[#B8F36B]/5"
              : isPaired
              ? "border-[#B8F36B]/60 bg-[#191D19] hover:border-[#B8F36B]"
              : "border-[#303730] bg-[#191D19] hover:border-[#92998F]"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={onFileInput}
            className="hidden"
          />
          <UploadCloud className="w-8 h-8 text-[#B8F36B] mx-auto mb-2.5" />
          <p className="text-sm font-medium">
            {isPaired
              ? "Drop files here or click to send immediately"
              : "Connect to a device above, then drop files here to share"}
          </p>
          <p className="text-xs text-[#92998F] mt-1">
            Direct peer-to-peer WebRTC transfer · Nothing stored in any database
          </p>
          <div className="mt-4">
            <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]">
              <Send className="w-3.5 h-3.5" />
              <span>Choose Files</span>
            </span>
          </div>
        </section>

        {/* Live Transfers & Received Files */}
        {(transferList.length > 0 || receivedFiles.length > 0) && (
          <div className="grid md:grid-cols-2 gap-5">
            {transferList.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold">Live Transfers</h2>
                {transferList.map((tr) => (
                  <TransferCard key={tr.transferId} transfer={tr} />
                ))}
              </section>
            )}

            {receivedFiles.length > 0 && (
              <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
                <h2 className="text-sm font-semibold">Received Files</h2>
                <div className="space-y-2">
                  {receivedFiles.map((file) => (
                    <div
                      key={file.fileId}
                      className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{file.name}</p>
                        <p className="text-[11px] font-mono text-[#75D69A] flex items-center gap-1 mt-0.5">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>
                            {formatBytes(file.sizeBytes)} · {file.sha256}
                          </span>
                        </p>
                      </div>
                      {file.downloadUrl && (
                        <a
                          href={file.downloadUrl}
                          download={file.name}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold bg-[#B8F36B] text-[#101210] shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Save</span>
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </main>

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={handleScanDetected}
      />

      {/* Receiver Pairing Approval Modal */}
      {pendingPairingPrompt && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#202520] border border-[#303730] rounded-lg p-6 space-y-4">
            <h2 className="text-base font-semibold">Accept Device Connection?</h2>
            <p className="text-xs text-[#92998F]">
              <strong className="text-[#F4F6F0]">{pendingPairingPrompt.peerDeviceName}</strong> (
              {pendingPairingPrompt.peerPlatform}) wants to connect and share files with you.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() =>
                  void droplinkRuntime.approvePairing(
                    pendingPairingPrompt.sessionId,
                    pendingPairingPrompt.peerDeviceId,
                    false
                  )
                }
                className="px-4 py-2 rounded-md text-xs border border-[#303730] text-[#FF7474]"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={() =>
                  void droplinkRuntime.approvePairing(
                    pendingPairingPrompt.sessionId,
                    pendingPairingPrompt.peerDeviceId,
                    true
                  )
                }
                className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
              >
                Approve
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incoming File Prompt */}
      {pendingTransferPrompt && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#202520] border border-[#303730] rounded-lg p-6 space-y-4">
            <h2 className="text-base font-semibold">Incoming File Transfer</h2>
            <p className="text-xs text-[#92998F]">
              Accept{" "}
              <strong className="text-[#F4F6F0]">{pendingTransferPrompt.totalFiles} file(s)</strong>{" "}
              ({formatBytes(pendingTransferPrompt.totalBytes)})?
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  pendingTransferPrompt.resolve(false);
                  setPendingTransferPrompt(null);
                }}
                className="px-4 py-2 rounded-md text-xs border border-[#303730] text-[#FF7474]"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={() => {
                  pendingTransferPrompt.resolve(true);
                  setPendingTransferPrompt(null);
                }}
                className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
              >
                Accept &amp; Receive
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
