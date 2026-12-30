import { useState } from "react";
import { RefreshCw, Send, ShieldBan } from "lucide-react";
import { apiClient } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function DiscoveryPage() {
  const {
    devices,
    currentDevice,
    blockedFingerprints,
    setDevices,
    setActiveSession,
    toggleBlockedFingerprint,
    setStatusBanner,
  } = useAppStore();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    try {
      setDevices(await apiClient.listDevices());
    } finally {
      setRefreshing(false);
    }
  };

  const inviteDevice = async (targetName: string) => {
    if (!currentDevice) return;
    const session = await apiClient.createSession({
      deviceId: currentDevice.id,
      pairingMethod: "direct_invite",
    });
    setActiveSession(session);
    setStatusBanner({
      kind: "info",
      message: `Created pairing code ${session.pairingCode} for ${targetName}.`,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Device Discovery</h1>
          <p className="text-xs text-[#92998F] mt-1">
            Live device presence backed by Redis heartbeats.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs border border-[#303730] bg-[#191D19] hover:bg-[#202520]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        {devices.map((dev) => {
          const isSelf = dev.id === currentDevice?.id;
          const isBlocked = blockedFingerprints.includes(dev.deviceFingerprint);
          return (
            <div
              key={dev.id}
              className="bg-[#191D19] border border-[#303730] rounded-xl p-4 flex items-center justify-between gap-4"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium truncate">{dev.name}</span>
                  {isSelf && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#202520] text-[#B8F36B]">
                      THIS DEVICE
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#92998F] font-mono mt-1">
                  {dev.platform} · {dev.online ? "online" : "offline"}
                </p>
              </div>
              {!isSelf && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void inviteDevice(dev.name)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold bg-[#B8F36B] text-[#101210]"
                  >
                    <Send className="w-3 h-3" />
                    <span>Invite</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleBlockedFingerprint(dev.deviceFingerprint)}
                    title={isBlocked ? "Unblock" : "Block"}
                    className="p-1.5 rounded border border-[#303730] text-[#FF7474] hover:bg-[#202520]"
                  >
                    <ShieldBan className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
