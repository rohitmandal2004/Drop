import { useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Activity,
  Cloud,
  Compass,
  Download,
  HardDrive,
  History,
  Laptop,
  Link2,
  Lock,
  LogOut,
  QrCode,
  Send,
  Settings,
  Shield,
  User,
} from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { droplinkRuntime } from "../lib/droplinkRuntime";
import { supabase } from "../lib/supabase";
import { useAppStore } from "../stores/appStore";

const navItems = [
  { to: "/dashboard", label: "Dashboard", icon: Activity },
  { to: "/discover", label: "Discovery", icon: Compass },
  { to: "/pair", label: "QR Pairing", icon: QrCode },
  { to: "/send", label: "Send Files", icon: Send },
  { to: "/receive", label: "Receive", icon: Download },
  { to: "/transfers", label: "Transfers", icon: Activity },
  { to: "/history", label: "History", icon: History },
  { to: "/shares", label: "Temp Links", icon: Link2 },
  { to: "/devices", label: "Devices", icon: Laptop },
  { to: "/storage", label: "Storage", icon: HardDrive },
  { to: "/profile", label: "Profile", icon: User },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/security", label: "Security", icon: Shield },
];

export function AppShell({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const {
    userEmail,
    currentDevice,
    wsConnected,
    connectionTransport,
    activeSession,
    pendingPairingPrompt,
    pendingTransferPrompt,
    pendingCloudConsent,
    statusBanner,
    setPendingTransferPrompt,
    setPendingCloudConsent,
    setStatusBanner,
    setAuth,
    resetSessionState,
  } = useAppStore();

  const [encryptE2ee, setEncryptE2ee] = useState(true);
  const isGuest = !userEmail || userEmail === "Guest Device";

  const handleSignOut = async () => {
    droplinkRuntime.disconnect();
    await supabase?.auth.signOut().catch(() => {});
    setAuth({ token: null, userId: null, email: null });
    resetSessionState();
    navigate("/auth");
  };

  return (
    <div className="min-h-screen bg-[#101210] text-[#F4F6F0] flex flex-col md:flex-row">
      {/* Sidebar */}
      <aside className="w-full md:w-60 shrink-0 bg-[#191D19] border-b md:border-b-0 md:border-r border-[#303730] flex flex-col">
        <div className="px-5 py-4 border-b border-[#303730] flex items-center justify-between">
          <NavLink to="/dashboard" className="flex items-center gap-2.5">
            <div className="w-2.5 h-2.5 rounded-sm bg-[#B8F36B]" />
            <span className="font-semibold tracking-tight text-[#F4F6F0]">DropLink</span>
          </NavLink>
          <span
            className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
              wsConnected
                ? "border-[#75D69A]/40 text-[#75D69A] bg-[#75D69A]/10"
                : "border-[#303730] text-[#92998F] bg-[#202520]"
            }`}
          >
            {wsConnected ? "ONLINE" : "OFFLINE"}
          </span>
        </div>

        <nav className="flex-1 px-3 py-3 flex md:flex-col gap-1 overflow-x-auto md:overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    isActive
                      ? "bg-[#202520] text-[#B8F36B] border border-[#303730]"
                      : "text-[#92998F] hover:text-[#F4F6F0] hover:bg-[#202520]/60 border border-transparent"
                  }`
                }
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#303730] space-y-2">
          {currentDevice && (
            <div className="px-3 py-2 rounded-md bg-[#202520] border border-[#303730]">
              <p className="text-[11px] text-[#92998F]">This Device</p>
              <p className="text-xs font-medium truncate">{currentDevice.name}</p>
            </div>
          )}
          {isGuest ? (
            <button
              type="button"
              onClick={() => navigate("/auth")}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs text-[#92998F] hover:text-[#B8F36B] hover:bg-[#202520] border border-[#303730] transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Optional Sign In</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs text-[#92998F] hover:text-[#FF7474] hover:bg-[#202520] border border-[#303730] transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-12 px-6 border-b border-[#303730] bg-[#191D19]/60 flex items-center justify-between text-xs">
          <div className="flex items-center gap-4 text-[#92998F]">
            <span>
              Session:{" "}
              <strong className="text-[#F4F6F0] font-mono">
                {activeSession ? `${activeSession.id.slice(0, 8)} (${activeSession.status})` : "None"}
              </strong>
            </span>
            {connectionTransport && (
              <span className="px-2 py-0.5 rounded bg-[#202520] border border-[#303730] text-[#B8F36B] font-mono uppercase">
                {connectionTransport}
              </span>
            )}
          </div>
          <div className="text-[#92998F] font-mono">
            v0.1.0 · WebRTC DTLS
          </div>
        </header>

        {statusBanner && (
          <div
            className={`mx-6 mt-4 px-4 py-2.5 rounded-md border text-xs flex items-center justify-between ${
              statusBanner.kind === "success"
                ? "bg-[#75D69A]/10 border-[#75D69A]/40 text-[#75D69A]"
                : statusBanner.kind === "error"
                ? "bg-[#FF7474]/10 border-[#FF7474]/40 text-[#FF7474]"
                : "bg-[#202520] border-[#303730] text-[#F4F6F0]"
            }`}
          >
            <span>{statusBanner.message}</span>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="ml-4 underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto">{children}</main>
      </div>

      {/* Receiver Pairing Approval Modal */}
      {pendingPairingPrompt && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#202520] border border-[#303730] rounded-lg p-6 space-y-4">
            <h2 className="text-base font-semibold">Approve Device Pairing?</h2>
            <p className="text-xs text-[#92998F]">
              <strong className="text-[#F4F6F0]">{pendingPairingPrompt.peerDeviceName}</strong> (
              {pendingPairingPrompt.peerPlatform}) wants to pair with this device.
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
                className="px-4 py-2 rounded-md text-xs border border-[#303730] text-[#FF7474] hover:bg-[#191D19]"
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
                className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684]"
              >
                Approve Pairing
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incoming P2P File Transfer Modal */}
      {pendingTransferPrompt && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#202520] border border-[#303730] rounded-lg p-6 space-y-4">
            <h2 className="text-base font-semibold">Incoming File Transfer</h2>
            <p className="text-xs text-[#92998F]">
              Receive{" "}
              <strong className="text-[#F4F6F0]">{pendingTransferPrompt.totalFiles} file(s)</strong>{" "}
              ({formatBytes(pendingTransferPrompt.totalBytes)}) via WebRTC?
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
                Reject
              </button>
              <button
                type="button"
                onClick={() => {
                  pendingTransferPrompt.resolve(true);
                  setPendingTransferPrompt(null);
                }}
                className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
              >
                Accept &amp; Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Cloud Fallback Consent Modal */}
      {pendingCloudConsent && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#202520] border border-[#303730] rounded-lg p-6 space-y-4">
            <div className="flex items-center gap-2 text-[#B8F36B]">
              <Cloud className="w-4 h-4" />
              <h2 className="text-base font-semibold text-[#F4F6F0]">Cloud Fallback Consent</h2>
            </div>
            <p className="text-xs text-[#92998F] leading-relaxed">
              {pendingCloudConsent.reason} DropLink never uploads files to cloud storage without
              your explicit approval.
            </p>
            <label className="flex items-start gap-2.5 p-3 rounded-md bg-[#191D19] border border-[#303730] cursor-pointer">
              <input
                type="checkbox"
                checked={encryptE2ee}
                onChange={(e) => setEncryptE2ee(e.target.checked)}
                className="mt-0.5 accent-[#B8F36B]"
              />
              <span className="text-xs">
                <span className="font-medium text-[#F4F6F0] flex items-center gap-1">
                  <Lock className="w-3 h-3 text-[#75D69A]" />
                  Enable client-side AES-256-GCM encryption
                </span>
                <span className="block text-[#92998F] mt-0.5">
                  Parts are encrypted in your browser before upload; the key never leaves your
                  device or URL fragment.
                </span>
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  pendingCloudConsent.resolve({ approved: false, encryptE2ee: false });
                  setPendingCloudConsent(null);
                }}
                className="px-4 py-2 rounded-md text-xs border border-[#303730] text-[#92998F]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  pendingCloudConsent.resolve({ approved: true, encryptE2ee });
                  setPendingCloudConsent(null);
                }}
                className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
              >
                Consent &amp; Upload
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
