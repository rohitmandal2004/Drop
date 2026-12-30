import { useState, type ChangeEvent, type DragEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Cloud, FileUp, Send, Trash2 } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { droplinkRuntime } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function SendPage() {
  const navigate = useNavigate();
  const { activeSession, connectionTransport } = useAppStore();
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [forceCloud, setForceCloud] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    setSelectedFiles((prev) => [...prev, ...Array.from(e.target.files!)]);
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setSelectedFiles((prev) => [...prev, ...Array.from(e.dataTransfer.files)]);
  };

  const totalBytes = selectedFiles.reduce((sum, f) => sum + f.size, 0);

  const handleSend = async () => {
    if (selectedFiles.length === 0) return;
    setError(null);
    setSending(true);
    try {
      await droplinkRuntime.sendFilesToSession(selectedFiles, { forceCloud });
      navigate("/transfers");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to initiate transfer");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Send Files</h1>
        <p className="text-xs text-[#92998F] mt-1">
          Files stream in bounded chunks—never loaded entirely into RAM.
        </p>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="text-xs space-y-1">
          <p className="text-[#92998F]">Target Session</p>
          <p className="font-mono text-[#F4F6F0]">
            {activeSession
              ? `${activeSession.id.slice(0, 8)} (${activeSession.status}) · ${
                  connectionTransport ? connectionTransport.toUpperCase() : "Auto P2P/TURN"
                }`
              : "No paired session (Cloud fallback will ask for consent)"}
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={forceCloud}
            onChange={(e) => setForceCloud(e.target.checked)}
            className="accent-[#B8F36B]"
          />
          <Cloud className="w-3.5 h-3.5 text-[#92998F]" />
          <span>Use Cloud Fallback directly</span>
        </label>
      </div>

      <label
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
        className="block rounded-xl border-2 border-dashed border-[#303730] bg-[#191D19] hover:border-[#B8F36B] p-10 text-center cursor-pointer transition-colors"
      >
        <input type="file" multiple onChange={onFileSelect} className="hidden" />
        <FileUp className="w-7 h-7 text-[#B8F36B] mx-auto mb-2" />
        <p className="text-sm font-medium">Select or drop files to transfer</p>
        <p className="text-xs text-[#92998F] mt-1">Supports multi-file queues and large files</p>
      </label>

      {selectedFiles.length > 0 && (
        <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">
              Queue ({selectedFiles.length} files · {formatBytes(totalBytes)})
            </span>
            <button
              type="button"
              onClick={() => setSelectedFiles([])}
              className="text-[#92998F] hover:text-[#FF7474]"
            >
              Clear all
            </button>
          </div>
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {selectedFiles.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="flex items-center justify-between p-2.5 rounded-lg bg-[#202520] border border-[#303730] text-xs"
              >
                <span className="truncate font-medium">{file.name}</span>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="font-mono text-[#92998F] tabular-nums">
                    {formatBytes(file.size)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-[#92998F] hover:text-[#FF7474]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {error && <p className="text-xs text-[#FF7474]">{error}</p>}

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={sending}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sending ? "Sending..." : "Start Transfer"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
