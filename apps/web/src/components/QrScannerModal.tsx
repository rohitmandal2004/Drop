import { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { Camera, RefreshCw, X } from "lucide-react";

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (value: string) => void;
}

export function QrScannerModal({ open, onClose, onDetected }: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleClose]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;

    const start = async () => {
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Camera access is not supported in this browser context. Use HTTPS or localhost.");
        return;
      }
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false,
          });
        } catch {
          // Fallback for Windows/macOS laptops or devices without rear camera metadata
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.setAttribute("playsinline", "true");
        video.srcObject = stream;
        await video.play();

        const tick = () => {
          if (cancelled) return;
          const canvas = canvasRef.current;
          if (video.readyState === video.HAVE_ENOUGH_DATA && canvas) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height);
              if (code?.data) {
                onDetected(code.data);
                return;
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Unable to access camera for QR scan. Check camera permissions."
        );
      }
    };

    void start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open, onDetected, attempt]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-scanner-title"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-md bg-[#191D19] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold min-w-0">
            <Camera className="w-4 h-4 text-[#B8F36B] shrink-0" />
            <h2 id="qr-scanner-title" className="truncate">
              Scan DropLink QR Code
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close QR scanner"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#424B42] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error ? (
          <div className="p-5 rounded-lg bg-[#FF7474]/10 border border-[#FF7474]/40 space-y-3 text-center">
            <p className="text-xs text-[#FF7474] leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={() => setAttempt((a) => a + 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Camera</span>
            </button>
          </div>
        ) : (
          <div className="relative overflow-hidden rounded-lg bg-[#101210] border border-[#303730] aspect-square max-h-[55dvh] mx-auto w-full">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />
            <canvas ref={canvasRef} className="hidden" />
            {/* Scanning frame reticle */}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <svg
                viewBox="0 0 200 200"
                className="w-44 h-44 sm:w-52 sm:h-52 text-[#B8F36B]"
                fill="none"
                aria-hidden="true"
              >
                <path d="M8 36V16a8 8 0 0 1 8-8h20" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                <path d="M164 8h20a8 8 0 0 1 8 8v20" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                <path d="M192 164v20a8 8 0 0 1-8 8h-20" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                <path d="M36 192H16a8 8 0 0 1-8-8v-20" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
              </svg>
            </div>
          </div>
        )}

        <p className="text-xs text-[#9AA297] text-center">
          Point your camera at the QR code shown on the other device.
        </p>
      </div>
    </div>
  );
}
