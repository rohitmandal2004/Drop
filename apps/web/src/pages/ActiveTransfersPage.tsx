import { TransferCard } from "../components/TransferCard";
import { useAppStore } from "../stores/appStore";

export function ActiveTransfersPage() {
  const activeTransfers = useAppStore((s) => s.activeTransfers);
  const items = Object.values(activeTransfers);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Active Transfers</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Live chunk throughput, transport mode, ETA, and pause/resume/cancel controls.
        </p>
      </div>

      {items.length === 0 ? (
        <div className="bg-[#191D19] border border-[#303730] rounded-xl p-10 text-center text-xs text-[#92998F]">
          No active or recent in-session transfers. Go to Send Files to start one.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((tr) => (
            <TransferCard key={tr.transferId} transfer={tr} />
          ))}
        </div>
      )}
    </div>
  );
}
