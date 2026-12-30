import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Download, Lock } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { decryptChunkAesGcm, importE2eeKey } from "@droplink/transfer-protocol";
import { API_BASE_URL } from "../lib/droplinkRuntime";

interface ResolvedShare {
  transfer_id: string;
  download_url: string;
  file_name: string;
  size_bytes: number;
  is_e2ee: boolean;
  remaining_downloads: number | null;
  expires_at: string;
}

export function PublicSharePage() {
  const { token } = useParams();
  const [data, setData] = useState<ResolvedShare | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`${API_BASE_URL}/api/v1/shares/${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { detail?: string };
          throw new Error(body.detail ?? `Link unavailable (${res.status})`);
        }
        return (await res.json()) as ResolvedShare;
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Share link error"));
  }, [token]);

  const handleDownload = async () => {
    if (!data) return;
    setDownloading(true);
    try {
      const hash = window.location.hash;
      const keyMatch = hash.match(/k=([^&]+)/);
      if (data.is_e2ee && keyMatch?.[1]) {
        const res = await fetch(data.download_url);
        const cipher = new Uint8Array(await res.arrayBuffer());
        const key = await importE2eeKey(keyMatch[1]);
        const plain = await decryptChunkAesGcm(key, cipher);
        const blob = new Blob([
          plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength) as ArrayBuffer,
        ]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = data.file_name;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        window.location.assign(data.download_url);
      }
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#101210] text-[#F4F6F0] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-4">
        <h1 className="text-base font-semibold">DropLink Temporary Share</h1>
        {error ? (
          <p className="text-xs text-[#FF7474]">{error}</p>
        ) : !data ? (
          <p className="text-xs text-[#92998F]">Resolving share link...</p>
        ) : (
          <div className="space-y-4">
            <div className="p-4 rounded-lg bg-[#202520] border border-[#303730] space-y-1">
              <p className="text-sm font-medium">{data.file_name}</p>
              <p className="text-xs font-mono text-[#92998F]">
                {formatBytes(data.size_bytes)} · Expires {new Date(data.expires_at).toLocaleString()}
              </p>
              {data.is_e2ee && (
                <p className="text-[11px] text-[#75D69A] inline-flex items-center gap-1 pt-1">
                  <Lock className="w-3 h-3" /> Client-side AES-256-GCM encrypted
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownload()}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210]"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloading ? "Decrypting..." : "Download File"}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
