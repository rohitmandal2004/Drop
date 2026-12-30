import { useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, QrCode } from "lucide-react";
import { normalizePairingCode } from "@droplink/validation";
import { apiClient, droplinkRuntime } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function PairingPage() {
  const { currentDevice, activeSession, setActiveSession, setStatusBanner } = useAppStore();
  const [joinInput, setJoinInput] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async () => {
    if (!currentDevice) return;
    setError(null);
    setBusy(true);
    try {
      const session = await apiClient.createSession({
        deviceId: currentDevice.id,
        pairingMethod: "qr",
      });
      setActiveSession(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create pairing session");
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async (e: FormEvent) => {
    e.preventDefault();
    if (!currentDevice) return;
    setError(null);
    setBusy(true);
    try {
      const raw = joinInput.trim();
      let qrToken: string | undefined;
      let pairingCode: string | undefined;

      if (raw.includes("t=")) {
        const parsed = new URL(raw, window.location.origin);
        qrToken = parsed.searchParams.get("t") ?? undefined;
      } else if (raw.length > 16) {
        qrToken = raw;
      } else {
        pairingCode = normalizePairingCode(raw);
      }

      const joined = await apiClient.joinSession({
        deviceId: currentDevice.id,
        ...(qrToken ? { qrToken } : {}),
        ...(pairingCode ? { pairingCode } : {}),
      });
      setActiveSession(joined);
      if (joined.creatorDeviceId) {
        droplinkRuntime.prepareReceiverConnection(joined.id, joined.creatorDeviceId);
      }
      setStatusBanner({
        kind: "info",
        message: "Joined session. Waiting for receiver approval on the creator device.",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join session");
    } finally {
      setBusy(false);
    }
  };

  const invitationUrl = activeSession?.qrToken
    ? `${window.location.origin}/pair?t=${encodeURIComponent(activeSession.qrToken)}`
    : "";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">QR &amp; Code Pairing</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Invitations are single-use and expire automatically. Permanent auth tokens are never
          embedded.
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-md bg-[#FF7474]/10 border border-[#FF7474]/40 text-xs text-[#FF7474]">
          {error}
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Host / Generator */}
        <section className="bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Create Temporary Invitation</h2>
            <button
              type="button"
              disabled={busy || !currentDevice}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] disabled:opacity-50"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>Generate Invite</span>
            </button>
          </div>

          {activeSession?.pairingCode ? (
            <div className="flex flex-col sm:flex-row items-center gap-6 p-4 rounded-lg bg-[#202520] border border-[#303730]">
              {invitationUrl && (
                <div className="p-3 bg-[#F4F6F0] rounded-lg shrink-0">
                  <QRCodeSVG value={invitationUrl} size={140} />
                </div>
              )}
              <div className="space-y-2 min-w-0">
                <p className="text-xs text-[#92998F]">One-Time Pairing Code</p>
                <div className="flex items-center gap-2">
                  <span
                    data-testid="pairing-code-value"
                    className="text-2xl font-mono font-semibold tracking-widest text-[#B8F36B]"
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
                    className="p-1.5 rounded border border-[#303730] text-[#92998F] hover:text-[#F4F6F0]"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-[#75D69A]" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <p className="text-[11px] text-[#92998F] font-mono">
                  Status: {activeSession.status} · Expires:{" "}
                  {new Date(activeSession.expiresAt).toLocaleTimeString()}
                </p>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center rounded-lg bg-[#202520] border border-[#303730] text-xs text-[#92998F]">
              Click &ldquo;Generate Invite&rdquo; to mint a 5-minute single-use QR &amp; pairing code.
            </div>
          )}
        </section>

        {/* Joiner */}
        <section className="bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-4">
          <h2 className="text-sm font-semibold">Join Existing Session</h2>
          <form onSubmit={(e) => void handleJoin(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs text-[#92998F]">
                Enter 8-character pairing code or paste QR invitation URL/token
              </label>
              <input
                type="text"
                required
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="e.g. 9X4K2M7P or https://.../pair?t=..."
                className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#B8F36B]"
              />
            </div>
            <button
              type="submit"
              disabled={busy || !currentDevice}
              className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] disabled:opacity-50"
            >
              Request Pairing Approval
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
