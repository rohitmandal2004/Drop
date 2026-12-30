import { Laptop, Trash2 } from "lucide-react";
import { apiClient } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function DevicesPage() {
  const { devices, currentDevice, setDevices } = useAppStore();

  const handleRevoke = async (id: string) => {
    await apiClient.deleteDevice(id);
    setDevices(await apiClient.listDevices());
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Device Management</h1>
        <p className="text-xs text-[#92998F] mt-1">
          View registered devices across Web, Windows, and Android and revoke lost devices.
        </p>
      </div>

      <div className="space-y-3">
        {devices.map((dev) => (
          <div
            key={dev.id}
            className="bg-[#191D19] border border-[#303730] rounded-xl p-4 flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Laptop className="w-5 h-5 text-[#B8F36B] shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">
                  {dev.name} {dev.id === currentDevice?.id ? "(Current)" : ""}
                </p>
                <p className="text-[11px] font-mono text-[#92998F] truncate">
                  {dev.platform.toUpperCase()} · {dev.deviceFingerprint}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleRevoke(dev.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs border border-[#303730] text-[#FF7474] hover:bg-[#202520]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Revoke</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
