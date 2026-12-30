import { Lock, ShieldCheck, ShieldOff } from "lucide-react";
import { useAppStore } from "../stores/appStore";

export function SecurityPage() {
  const { blockedFingerprints, toggleBlockedFingerprint } = useAppStore();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Privacy &amp; Security</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Transparent encryption boundaries and blocked device controls.
        </p>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-[#75D69A] text-sm font-semibold">
            <ShieldCheck className="w-4 h-4" />
            <span>P2P &amp; TURN Transport Security</span>
          </div>
          <p className="text-xs text-[#92998F] leading-relaxed">
            WebRTC DataChannels enforce DTLS 1.2+ end-to-end between paired peers. TURN relay uses
            short-lived HMAC credentials and never decrypts DTLS payloads. Full-file SHA-256 digests
            are verified before saving.
          </p>
        </div>

        <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-[#B8F36B] text-sm font-semibold">
            <Lock className="w-4 h-4" />
            <span>Cloud Fallback Encryption Disclosure</span>
          </div>
          <p className="text-xs text-[#92998F] leading-relaxed">
            Standard cloud transfers use HTTPS and S3 server-side encryption (server-readable
            metadata). When client-side E2EE is enabled, files are encrypted locally with
            AES-256-GCM and the key remains strictly in the `#k=` URL fragment—never sent to
            FastAPI or stored in PostgreSQL.
          </p>
        </div>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold">Blocked Devices</h2>
        {blockedFingerprints.length === 0 ? (
          <p className="text-xs text-[#92998F]">No devices are currently blocked.</p>
        ) : (
          <div className="space-y-2">
            {blockedFingerprints.map((fp) => (
              <div
                key={fp}
                className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between text-xs font-mono"
              >
                <span>{fp}</span>
                <button
                  type="button"
                  onClick={() => toggleBlockedFingerprint(fp)}
                  className="inline-flex items-center gap-1 text-[#75D69A]"
                >
                  <ShieldOff className="w-3.5 h-3.5" />
                  <span>Unblock</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
