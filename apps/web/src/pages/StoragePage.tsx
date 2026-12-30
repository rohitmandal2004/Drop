import { HardDrive } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { useAppStore } from "../stores/appStore";

export function StoragePage() {
  const { transferHistory } = useAppStore();
  const cloudObjects = transferHistory.filter(
    (t) => t.transportMode === "cloud" && t.status !== "expired"
  );
  const usedBytes = cloudObjects.reduce((sum, t) => sum + t.totalBytes, 0);
  const quotaBytes = 10 * 1024 * 1024 * 1024;
  const pct = Math.min(100, (usedBytes / quotaBytes) * 100);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Storage Management</h1>
        <p className="text-xs text-[#92998F] mt-1">
          S3 cloud fallback objects expire automatically after their TTL window. Direct P2P
          transfers consume zero cloud quota.
        </p>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-2 font-medium">
            <HardDrive className="w-4 h-4 text-[#B8F36B]" />
            Cloud Fallback Usage
          </span>
          <span className="font-mono tabular-nums text-[#92998F]">
            {formatBytes(usedBytes)} / {formatBytes(quotaBytes)}
          </span>
        </div>
        <div className="h-2 rounded-full bg-[#101210] border border-[#303730] overflow-hidden">
          <div className="h-full bg-[#B8F36B]" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold">Active Cloud Objects</h2>
        {cloudObjects.length === 0 ? (
          <p className="text-xs text-[#92998F]">No active cloud objects.</p>
        ) : (
          <div className="space-y-2">
            {cloudObjects.map((obj) => (
              <div
                key={obj.id}
                className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between text-xs"
              >
                <span className="font-medium truncate">
                  {obj.files[0]?.name ?? obj.cloudObjectKey ?? obj.id}
                </span>
                <span className="font-mono text-[#92998F]">
                  {formatBytes(obj.totalBytes)} ·{" "}
                  {obj.expiresAt ? `Exp ${new Date(obj.expiresAt).toLocaleDateString()}` : "Active"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
