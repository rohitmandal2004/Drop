import { useEffect, useState } from "react";
import { Check, Copy, Download, Share2, X } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { supportsNativeFileShare } from "../lib/deviceIdentity";
import type { ReceivedFileResult } from "../stores/appStore";

interface FilePreviewModalProps {
  file: ReceivedFileResult | null;
  onClose: () => void;
}

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "json",
  "csv",
  "log",
  "xml",
  "yaml",
  "yml",
  "ts",
  "tsx",
  "js",
  "jsx",
  "py",
  "css",
  "html",
]);

export function isPreviewableFile(file: ReceivedFileResult): boolean {
  if (!file.downloadUrl) return false;
  const mime = file.mimeType ?? "";
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return (
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/pdf" ||
    TEXT_EXTENSIONS.has(ext)
  );
}

export function FilePreviewModal({ file, onClose }: FilePreviewModalProps) {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!file) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [file, onClose]);

  const mime = file?.mimeType ?? "";
  const ext = file?.name.split(".").pop()?.toLowerCase() ?? "";
  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  const isAudio = mime.startsWith("audio/");
  const isPdf = mime === "application/pdf" || ext === "pdf";
  const isText =
    mime.startsWith("text/") || mime === "application/json" || TEXT_EXTENSIONS.has(ext);

  useEffect(() => {
    if (!file || !file.downloadUrl || !isText) {
      setTextContent(null);
      return;
    }
    let cancelled = false;
    void fetch(file.downloadUrl)
      .then((r) => r.text())
      .then((txt) => {
        if (!cancelled) {
          setTextContent(
            txt.length > 200_000 ? `${txt.slice(0, 200_000)}\n\n… (truncated for preview)` : txt
          );
        }
      })
      .catch(() => {
        if (!cancelled) setTextContent("Unable to load text preview.");
      });
    return () => {
      cancelled = true;
    };
  }, [file, isText]);

  if (!file) return null;

  const canShareFile =
    supportsNativeFileShare() &&
    Boolean(file.file) &&
    (() => {
      try {
        return navigator.canShare({ files: [file.file!] });
      } catch {
        return false;
      }
    })();

  const handleNativeShare = async () => {
    if (!file.file) return;
    try {
      await navigator.share({ files: [file.file], title: file.name });
    } catch {
      // User dismissed share sheet
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-preview-title"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-[#191D19] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl overflow-hidden shadow-2xl flex flex-col max-h-[92dvh] sm:max-h-[90dvh] pb-[env(safe-area-inset-bottom)] sm:pb-0">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#303730] flex items-center justify-between gap-2.5 sm:gap-3">
          <div className="min-w-0">
            <h2 id="file-preview-title" className="text-sm font-semibold truncate">
              {file.name}
            </h2>
            <p className="text-[11px] font-mono text-[#9AA297] tabular-nums truncate">
              {formatBytes(file.sizeBytes)} · {file.sha256}
            </p>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isText && textContent !== null && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(textContent);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-md text-xs border border-[#303730] bg-[#202520] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span className="hidden xs:inline sm:inline">{copied ? "Copied" : "Copy"}</span>
              </button>
            )}
            {canShareFile && (
              <button
                type="button"
                onClick={() => void handleNativeShare()}
                className="inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-md text-xs font-medium border border-[#303730] bg-[#202520] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
              >
                <Share2 className="w-3.5 h-3.5 text-[#B8F36B]" />
                <span>Share</span>
              </button>
            )}
            <a
              href={file.downloadUrl}
              download={file.name}
              className="inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 overflow-auto flex-1 bg-[#101210] flex items-center justify-center">
          {isImage && (
            <img
              src={file.downloadUrl}
              alt={file.name}
              className="max-w-full max-h-[68dvh] rounded-lg object-contain"
            />
          )}
          {isVideo && (
            <video
              src={file.downloadUrl}
              controls
              playsInline
              className="max-w-full max-h-[68dvh] rounded-lg"
            />
          )}
          {isAudio && (
            <div className="w-full max-w-md p-5 sm:p-6 rounded-xl bg-[#191D19] border border-[#303730] space-y-3 text-center">
              <p className="text-xs text-[#9AA297] truncate">{file.name}</p>
              <audio src={file.downloadUrl} controls className="w-full" />
            </div>
          )}
          {isPdf && (
            <iframe
              src={file.downloadUrl}
              title={file.name}
              className="w-full h-[68dvh] rounded-lg border border-[#303730] bg-white"
            />
          )}
          {isText && (
            <pre className="w-full h-full max-h-[68dvh] overflow-auto p-3.5 sm:p-4 rounded-lg bg-[#191D19] border border-[#303730] text-xs font-mono text-[#F4F6F0] whitespace-pre-wrap break-words leading-relaxed">
              {textContent ?? "Loading preview..."}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
