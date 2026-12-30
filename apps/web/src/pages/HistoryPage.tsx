import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { apiClient } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function HistoryPage() {
  const { transferHistory, setTransferHistory } = useAppStore();
  const [filter, setFilter] = useState<"all" | "p2p" | "turn" | "cloud">("all");
  const [loading, setLoading] = useState(false);

  const reload = async () => {
    setLoading(true);
    try {
      setTransferHistory(await apiClient.listTransfers());
    } finally {
      setLoading(false);
    }
  };

  const rows = transferHistory.filter((t) =>
    filter === "all" ? true : t.transportMode === filter
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Transfer History</h1>
          <p className="text-xs text-[#92998F] mt-1">
            Metadata log persisted in PostgreSQL (file contents are never stored in DB).
          </p>
        </div>
        <div className="flex items-center gap-2">
          {(["all", "p2p", "turn", "cloud"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setFilter(mode)}
              className={`px-3 py-1.5 rounded text-xs font-mono uppercase border ${
                filter === mode
                  ? "border-[#B8F36B] bg-[#202520] text-[#B8F36B]"
                  : "border-[#303730] bg-[#191D19] text-[#92998F]"
              }`}
            >
              {mode}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void reload()}
            className="p-2 rounded border border-[#303730] bg-[#191D19]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#202520] border-b border-[#303730] text-[#92998F]">
            <tr>
              <th className="py-3 px-4 font-medium">File</th>
              <th className="py-3 px-4 font-medium">Size</th>
              <th className="py-3 px-4 font-medium">Transport</th>
              <th className="py-3 px-4 font-medium">Status</th>
              <th className="py-3 px-4 font-medium">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#303730]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-[#92998F]">
                  No transfers found for filter &ldquo;{filter}&rdquo;.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="hover:bg-[#202520]/60">
                  <td className="py-3 px-4 font-medium">
                    {row.files[0]?.name ?? row.id.slice(0, 8)}
                    {row.isE2ee && (
                      <span className="ml-2 text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#75D69A]/15 text-[#75D69A]">
                        E2EE
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums">
                    {formatBytes(row.totalBytes)}
                  </td>
                  <td className="py-3 px-4 font-mono uppercase text-[#B8F36B]">
                    {row.transportMode}
                  </td>
                  <td className="py-3 px-4 font-mono uppercase">{row.status}</td>
                  <td className="py-3 px-4 text-[#92998F]">
                    {new Date(row.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
