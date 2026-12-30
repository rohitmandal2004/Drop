import { Pause, Play, X } from "lucide-react";
import { formatBytes, formatEta, formatSpeed } from "@droplink/design-system";
import type { TransferProgressSnapshot } from "@droplink/shared-types";
import { droplinkRuntime } from "../lib/droplinkRuntime";

const TRANSPORT_LABEL: Record<TransferProgressSnapshot["transportMode"], string> = {
  p2p: "P2P Direct",
  turn: "TURN Relayed",
  cloud: "Cloud Fallback",
};

export function TransferCard({ transfer }: { transfer: TransferProgressSnapshot }) {
  const isActive = transfer.status === "active";
  const isPaused = transfer.status === "paused";
  const isTerminal =
    transfer.status === "completed" ||
    transfer.status === "failed" ||
    transfer.status === "cancelled";

  return (
    <div className="bg-[#202520] border border-[#303730] rounded-lg p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium truncate">
              {transfer.currentFileName ?? `Transfer ${transfer.transferId.slice(0, 8)}`}
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#191D19] border border-[#303730] text-[#B8F36B]">
              {TRANSPORT_LABEL[transfer.transportMode]}
            </span>
          </div>
          <p className="text-xs text-[#92998F] mt-1 tabular-nums">
            {transfer.direction === "send" ? "Outgoing" : "Incoming"} ·{" "}
            {transfer.completedFiles}/{transfer.totalFiles} files ·{" "}
            {formatBytes(transfer.bytesTransferred)} / {formatBytes(transfer.totalBytes)}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isActive && (
            <button
              type="button"
              onClick={() => droplinkRuntime.manager.pauseTransfer(transfer.transferId)}
              aria-label="Pause transfer"
              className="p-1.5 rounded border border-[#303730] bg-[#191D19] text-[#F4F6F0] hover:border-[#B8F36B]"
            >
              <Pause className="w-3.5 h-3.5" />
            </button>
          )}
          {isPaused && (
            <button
              type="button"
              onClick={() => droplinkRuntime.manager.resumeTransfer(transfer.transferId)}
              aria-label="Resume transfer"
              className="p-1.5 rounded border border-[#303730] bg-[#191D19] text-[#B8F36B] hover:border-[#B8F36B]"
            >
              <Play className="w-3.5 h-3.5" />
            </button>
          )}
          {!isTerminal && (
            <button
              type="button"
              onClick={() => droplinkRuntime.manager.cancelTransfer(transfer.transferId)}
              aria-label="Cancel transfer"
              className="p-1.5 rounded border border-[#303730] bg-[#191D19] text-[#FF7474] hover:border-[#FF7474]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="h-1.5 w-full bg-[#101210] rounded-full overflow-hidden border border-[#303730]">
        <div
          className={`h-full transition-all duration-200 ${
            transfer.status === "failed"
              ? "bg-[#FF7474]"
              : transfer.status === "completed"
              ? "bg-[#75D69A]"
              : "bg-[#B8F36B]"
          }`}
          style={{ width: `${Math.min(100, Math.max(0, transfer.progressPercent))}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-[11px] font-mono text-[#92998F] tabular-nums">
        <span className="uppercase">{transfer.status}</span>
        <span>
          {transfer.progressPercent.toFixed(1)}% · {formatSpeed(transfer.speedBytesPerSec)} · ETA{" "}
          {formatEta(transfer.etaSeconds)}
        </span>
      </div>

      {transfer.errorMessage && (
        <p className="text-xs text-[#FF7474]">{transfer.errorMessage}</p>
      )}
    </div>
  );
}
