import { useState, type FormEvent } from "react";
import { Copy, Link2, Trash2 } from "lucide-react";
import { apiClient } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function SharesPage() {
  const { transferHistory, shareLinks, setShareLinks } = useAppStore();
  const cloudTransfers = transferHistory.filter(
    (t) => t.transportMode === "cloud" && t.status === "completed"
  );

  const [selectedTransferId, setSelectedTransferId] = useState(cloudTransfers[0]?.id ?? "");
  const [expiresHours, setExpiresHours] = useState(24);
  const [maxDownloads, setMaxDownloads] = useState<string>("5");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await apiClient.createShareLink({
        transferId: selectedTransferId,
        expiresInHours: expiresHours,
        maxDownloads: maxDownloads ? Number(maxDownloads) : null,
      });
      setCreatedUrl(`${window.location.origin}${created.shareUrl}`);
      setShareLinks(await apiClient.listShareLinks());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create share link");
    }
  };

  const handleRevoke = async (id: string) => {
    await apiClient.revokeShareLink(id);
    setShareLinks(await apiClient.listShareLinks());
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Temporary Sharing</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Generate expiring download links with download limits and instant revocation.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="bg-[#191D19] border border-[#303730] rounded-xl p-5 grid sm:grid-cols-4 gap-4 items-end"
      >
        <div className="sm:col-span-2 space-y-1.5">
          <label className="text-xs text-[#92998F]">Completed Cloud Transfer</label>
          <select
            required
            value={selectedTransferId}
            onChange={(e) => setSelectedTransferId(e.target.value)}
            className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs"
          >
            <option value="">Select cloud transfer...</option>
            {cloudTransfers.map((tr) => (
              <option key={tr.id} value={tr.id}>
                {tr.files[0]?.name ?? tr.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-[#92998F]">Expires (hours)</label>
          <input
            type="number"
            min={1}
            max={168}
            value={expiresHours}
            onChange={(e) => setExpiresHours(Number(e.target.value))}
            className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs font-mono"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-[#92998F]">Max Downloads</label>
          <input
            type="number"
            min={1}
            max={1000}
            value={maxDownloads}
            onChange={(e) => setMaxDownloads(e.target.value)}
            className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs font-mono"
          />
        </div>

        <div className="sm:col-span-4 flex items-center justify-between pt-2">
          {error ? <p className="text-xs text-[#FF7474]">{error}</p> : <span />}
          <button
            type="submit"
            disabled={!selectedTransferId}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] disabled:opacity-50"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Create Share Link</span>
          </button>
        </div>
      </form>

      {createdUrl && (
        <div className="p-4 rounded-xl bg-[#202520] border border-[#B8F36B]/50 flex items-center justify-between gap-4">
          <span className="text-xs font-mono truncate text-[#B8F36B]">{createdUrl}</span>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(createdUrl)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs border border-[#303730] bg-[#191D19]"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Copy</span>
          </button>
        </div>
      )}

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold">Active &amp; Revoked Links</h2>
        {shareLinks.length === 0 ? (
          <p className="text-xs text-[#92998F]">No share links created yet.</p>
        ) : (
          <div className="space-y-2">
            {shareLinks.map((link) => (
              <div
                key={link.id}
                className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between text-xs"
              >
                <div>
                  <p className="font-mono">Transfer {link.transferId.slice(0, 8)}</p>
                  <p className="text-[11px] text-[#92998F] mt-0.5">
                    Downloads: {link.downloadCount}
                    {link.maxDownloads ? ` / ${link.maxDownloads}` : ""} · Expires{" "}
                    {new Date(link.expiresAt).toLocaleString()}
                  </p>
                </div>
                {link.revokedAt ? (
                  <span className="text-[11px] font-mono text-[#FF7474]">REVOKED</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRevoke(link.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#303730] text-[#FF7474] hover:bg-[#191D19]"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Revoke</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
