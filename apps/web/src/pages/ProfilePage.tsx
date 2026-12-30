import { useState } from "react";
import { User } from "lucide-react";
import { getDefaultDeviceName, setSavedDeviceName } from "../lib/deviceIdentity";
import { useAppStore } from "../stores/appStore";

export function ProfilePage() {
  const { userId, userEmail, currentDevice, setStatusBanner } = useAppStore();
  const [deviceLabel, setDeviceLabel] = useState(getDefaultDeviceName());

  const saveLabel = () => {
    setSavedDeviceName(deviceLabel);
    setStatusBanner({ kind: "success", message: "Saved local device display name." });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">User Profile</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Account identity and local device presentation.
        </p>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-4 max-w-xl">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-center">
            <User className="w-5 h-5 text-[#B8F36B]" />
          </div>
          <div>
            <p className="text-sm font-medium">{userEmail ?? "Authenticated User"}</p>
            <p className="text-[11px] font-mono text-[#92998F]">UID: {userId}</p>
          </div>
        </div>

        <div className="space-y-1.5 pt-2">
          <label className="text-xs text-[#92998F]">Local Device Name</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              className="flex-1 rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={saveLabel}
              className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
            >
              Save
            </button>
          </div>
          {currentDevice && (
            <p className="text-[11px] font-mono text-[#92998F]">
              Device ID: {currentDevice.id}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
