import { formatBytes } from "@droplink/design-system";
import { useAppStore } from "../stores/appStore";

export function SettingsPage() {
  const { chunkSize, maxInFlight, requireCloudConsent, updateSettings, setStatusBanner } =
    useAppStore();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Transfer Engine Settings</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Tune WebRTC chunk size, in-flight sliding window, and fallback consent rules.
        </p>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-5 max-w-xl">
        <div className="space-y-2">
          <div className="flex justify-between text-xs">
            <span>Chunk Size (default 256 KB)</span>
            <span className="font-mono text-[#B8F36B]">{formatBytes(chunkSize)}</span>
          </div>
          <select
            value={chunkSize}
            onChange={(e) => {
              updateSettings({ chunkSize: Number(e.target.value) });
              setStatusBanner({ kind: "success", message: "Updated transfer chunk size." });
            }}
            className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs font-mono"
          >
            <option value={65536}>64 KB (65,536 bytes)</option>
            <option value={131072}>128 KB (131,072 bytes)</option>
            <option value={262144}>256 KB (262,144 bytes — Recommended)</option>
            <option value={524288}>512 KB (524,288 bytes)</option>
            <option value={1048576}>1 MB (1,048,576 bytes)</option>
          </select>
        </div>

        <div className="space-y-2">
          <div className="flex justify-between text-xs">
            <span>Maximum In-Flight Chunks (default 8)</span>
            <span className="font-mono text-[#B8F36B]">{maxInFlight}</span>
          </div>
          <input
            type="range"
            min={1}
            max={32}
            value={maxInFlight}
            onChange={(e) => updateSettings({ maxInFlight: Number(e.target.value) })}
            className="w-full accent-[#B8F36B]"
          />
        </div>

        <label className="flex items-start gap-2.5 pt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={requireCloudConsent}
            onChange={(e) => updateSettings({ requireCloudConsent: e.target.checked })}
            className="mt-0.5 accent-[#B8F36B]"
          />
          <span className="text-xs">
            <span className="font-medium block">Always ask before uploading to Cloud Fallback</span>
            <span className="text-[#92998F]">
              Prevents automatic cloud uploads when direct P2P or TURN fails.
            </span>
          </span>
        </label>
      </div>
    </div>
  );
}
