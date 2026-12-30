import { CheckCircle2, Pause, Play, X, AlertCircle } from "lucide-react";
import { formatBytes, formatEta, formatSpeed } from "@droplink/design-system";
import type { TransferProgressSnapshot } from "@droplink/shared-types";
import { droplinkRuntime } from "../lib/droplinkRuntime";

const TRANSPORT_LABEL: Record<TransferProgressSnapshot["transportMode"], string> = {
  p2p: "P2P Direct",
  turn: "TURN Relayed",
  cloud: "Cloud Fallback",
};

interface TransferCardProps {
  transfer: TransferProgressSnapshot;
  onDismiss?: () => void;
}

export function TransferCard({ transfer, onDismiss }: TransferCardProps) {
  const isActive = transfer.status === "active";
  const isPaused = transfer.status === "paused";
  const isCompleted = transfer.status === "completed";
  const isFailed = transfer.status === "failed";
  const isTerminal = isCompleted || isFailed || transfer.status === "cancelled";

  return (
    <div className="bg-[#202520] border border-[#303730] rounded-xl p-4 space-y-3 transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {isCompleted && <CheckCircle2 className="w-4 h-4 text-[#75D69A] shrink-0" />}
            {isFailed && <AlertCircle className="w-4 h-4 text-[#FF7474] shrink-0" />}
            <span className="text-sm font-medium truncate">
              {transfer.currentFileName ?? `Transfer ${transfer.transferId.slice(0, 8)}`}
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#191D19] border border-[#303730] text-[#B8F36B]">
              {TRANSPORT_LABEL[transfer.transportMode]}
            </span>
          </div>
          <p className="text-xs text-[#9AA297] mt-1 tabular-nums">
            {transfer.direction === "send" ? "Outgoing" : "Incoming"} ·{" "}
            {transfer.completedFiles}/{transfer.totalFiles}{" "}
            {transfer.totalFiles === 1 ? "file" : "files"} ·{" "}
            {formatBytes(transfer.bytesTransferred)} / {formatBytes(transfer.totalBytes)}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isActive && (
            <button
              type="button"
              onClick={() => droplinkRuntime.manager.pauseTransfer(transfer.transferId)}
              aria-label="Pause transfer"
              title="Pause"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-md border border-[#303730] bg-[#191D19] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
            >
              <Pause className="w-3.5 h-3.5" />
            </button>
          )}
          {isPaused && (
            <button
              type="button"
              onClick={() => droplinkRuntime.manager.resumeTransfer(transfer.transferId)}
              aria-label="Resume transfer"
              title="Resume"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-md border border-[#303730] bg-[#191D19] text-[#B8F36B] hover:border-[#B8F36B] transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
            </button>
          )}
          {!isTerminal && (
            <button
              type="button"
              onClick={() => droplinkRuntime.manager.cancelTransfer(transfer.transferId)}
              aria-label="Cancel transfer"
              title="Cancel"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-md border border-[#303730] bg-[#191D19] text-[#FF7474] hover:border-[#FF7474] transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          {isTerminal && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss transfer"
              title="Dismiss"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#424B42] transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="h-1.5 w-full bg-[#101210] rounded-full overflow-hidden border border-[#303730]">
        <div
          className={`h-full transition-all duration-200 ${
            isFailed
              ? "bg-[#FF7474]"
              : isCompleted
              ? "bg-[#75D69A]"
              : isPaused
              ? "bg-[#E8C568]"
              : "bg-[#B8F36B]"
          }`}
          style={{ width: `${Math.min(100, Math.max(0, transfer.progressPercent))}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] font-mono text-[#9AA297] tabular-nums">
        <span
          className={`uppercase ${
            isCompleted
              ? "text-[#75D69A]"
              : isFailed
              ? "text-[#FF7474]"
              : isPaused
              ? "text-[#E8C568]"
              : ""
          }`}
        >
          {transfer.status}
        </span>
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
