import { useState } from "react";
import { CheckCircle2, Download, FolderOpen, ShieldAlert } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { droplinkRuntime } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function ReceivePage() {
  const { receivedFiles, activeSession, wsConnected } = useAppStore();
  const [saveDirName, setSaveDirName] = useState<string | null>(null);

  const pickDirectory = async () => {
    const dir = await droplinkRuntime.setPreferredSaveDirectory();
    if (dir) setSaveDirName(dir);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Receive Files</h1>
          <p className="text-xs text-[#92998F] mt-1">
            Approve incoming peer transfers and verify SHA-256 digests before saving.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void pickDirectory()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs border border-[#303730] bg-[#191D19] hover:bg-[#202520]"
        >
          <FolderOpen className="w-3.5 h-3.5 text-[#B8F36B]" />
          <span>{saveDirName ? `Saving to: ${saveDirName}` : "Choose Save Folder"}</span>
        </button>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 text-xs flex items-center justify-between">
        <span className="text-[#92998F]">
          Listener Status:{" "}
          <strong className={wsConnected ? "text-[#75D69A]" : "text-[#FF7474]"}>
            {wsConnected ? "Ready for incoming invitations" : "Disconnected"}
          </strong>
        </span>
        <span className="font-mono text-[#92998F]">
          Active Session: {activeSession ? activeSession.id.slice(0, 8) : "None"}
        </span>
      </div>

      <div className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold">Received Files</h2>
        {receivedFiles.length === 0 ? (
          <p className="text-xs text-[#92998F] py-6 text-center">
            No files received in this session yet. Pair a device to receive transfers.
          </p>
        ) : (
          <div className="space-y-2">
            {receivedFiles.map((file) => (
              <div
                key={file.fileId}
                className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium truncate">{file.name}</p>
                  <p className="text-[11px] text-[#92998F] font-mono mt-0.5 flex items-center gap-1.5">
                    <span>{formatBytes(file.sizeBytes)}</span>
                    <span>·</span>
                    {file.verified ? (
                      <span className="text-[#75D69A] inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> {file.sha256}
                      </span>
                    ) : (
                      <span className="text-[#FF7474] inline-flex items-center gap-1">
                        <ShieldAlert className="w-3 h-3" /> {file.sha256}
                      </span>
                    )}
                  </p>
                </div>
                {file.downloadUrl && (
                  <a
                    href={file.downloadUrl}
                    download={file.name}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-[#B8F36B] text-[#101210]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Save</span>
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
