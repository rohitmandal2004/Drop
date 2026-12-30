import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  Camera,
  Check,
  CheckCheck,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  FolderOpen,
  FolderUp,
  Globe,
  Laptop,
  Link2,
  Loader2,
  MessageSquare,
  Package,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unplug,
  UploadCloud,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { DropLinkLogo } from "../components/DropLinkLogo";
import { TransferCard } from "../components/TransferCard";
import {
  isMobilePlatform,
  supportsFolderPicker,
  supportsNativeFileShare,
} from "../lib/deviceIdentity";
import { extractFilesFromDataTransfer } from "../lib/droppedFiles";
import { apiClient, droplinkRuntime, PUBLIC_APP_URL } from "../lib/droplinkRuntime";
import { consumeSharedIntake, usePwaInstall } from "../lib/pwa";
import { generatePublicRoomCode } from "../lib/rememberedDevices";
import { createZipBlobFromUrls } from "../lib/zipBuilder";
import { useAppStore, type ReceivedFileResult } from "../stores/appStore";

const QrScannerModal = lazy(() =>
  import("../components/QrScannerModal").then((m) => ({ default: m.QrScannerModal }))
);
const FilePreviewModal = lazy(() =>
  import("../components/FilePreviewModal").then((m) => ({ default: m.FilePreviewModal }))
);

interface SimpleDropPageProps {
  onRetryConnect?: () => Promise<void>;
}

function renderFileTypeIcon(name: string, mimeType?: string) {
  const mime = mimeType ?? "";
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (
    mime.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "gif", "svg", "heic", "heif", "avif"].includes(ext)
  ) {
    return <FileImage className="w-4 h-4 text-[#B8F36B] shrink-0" />;
  }
  if (mime.startsWith("video/") || ["mp4", "m4v", "webm", "mov", "mkv", "avi"].includes(ext)) {
    return <FileVideo className="w-4 h-4 text-[#B8F36B] shrink-0" />;
  }
  if (mime.startsWith("audio/") || ["mp3", "wav", "flac", "ogg", "m4a"].includes(ext)) {
    return <FileAudio className="w-4 h-4 text-[#B8F36B] shrink-0" />;
  }
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) {
    return <FileArchive className="w-4 h-4 text-[#B8F36B] shrink-0" />;
  }
  if (mime.startsWith("text/") || ["pdf", "doc", "docx", "txt", "md", "csv", "json"].includes(ext)) {
    return <FileText className="w-4 h-4 text-[#B8F36B] shrink-0" />;
  }
  return <FileIcon className="w-4 h-4 text-[#B8F36B] shrink-0" />;
}

const PREVIEW_TEXT_EXTS = new Set([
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

function isPreviewableFile(file: ReceivedFileResult): boolean {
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
    PREVIEW_TEXT_EXTS.has(ext)
  );
}

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function SimpleDropPage({ onRetryConnect }: SimpleDropPageProps) {
  const {
    currentDevice,
    nearbyDevices,
    activeSession,
    qrInviteSession,
    pairedPeer,
    connectedPeers,
    selectedPeerSessionId,
    sendToAllPeers,
    publicRoomCode,
    rememberedDevices,
    toasts,
    wsConnected,
    serverWaking,
    connectionError,
    connectionTransport,
    isRelayFallback,
    saveDirectoryName,
    autoAcceptIncoming,
    soundEnabled,
    beamMessages,
    sessionStats,
    activeTransfers,
    receivedFiles,
    pendingPairingPrompt,
    pendingTransferPrompt,
    statusBanner,
    setQrInviteSession,
    selectConnectedPeer,
    setSendToAllPeers,
    pushToast,
    dismissToast,
    setAutoAcceptIncoming,
    setSoundEnabled,
    clearBeamMessages,
    setPendingTransferPrompt,
    setStatusBanner,
    removeTransferSnapshot,
    clearFinishedTransfers,
    clearReceivedFiles,
  } = useAppStore();

  const [codeInput, setCodeInput] = useState("");
  const [beamInput, setBeamInput] = useState("");
  const [beaming, setBeaming] = useState(false);
  const [copiedBeamId, setCopiedBeamId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<ReceivedFileResult | null>(null);
  const [zipping, setZipping] = useState(false);
  const [autoAcceptPromptChoice, setAutoAcceptPromptChoice] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [addDeviceModalOpen, setAddDeviceModalOpen] = useState(false);
  const [publicRoomModalOpen, setPublicRoomModalOpen] = useState(false);
  const [roomCodeDraft, setRoomCodeDraft] = useState("");
  const [copiedRoomLink, setCopiedRoomLink] = useState(false);
  const [dropTargetDeviceId, setDropTargetDeviceId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [windowDragging, setWindowDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invitingDeviceId, setInvitingDeviceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [ttlRemainingSec, setTtlRemainingSec] = useState<number | null>(null);
  const [installGuideMode, setInstallGuideMode] = useState<"ios" | "manual" | null>(null);
  const [sharedQueueFiles, setSharedQueueFiles] = useState<File[]>([]);
  const [sharedQueueText, setSharedQueueText] = useState<string | null>(null);
  const [pairedMobileTab, setPairedMobileTab] = useState<"files" | "messages">("files");
  const [unreadBeamCount, setUnreadBeamCount] = useState(0);
  const [isRefreshingNearby, setIsRefreshingNearby] = useState(false);

  const { isStandalone, hasNativePrompt, triggerInstall } = usePwaInstall();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const beamFeedEndRef = useRef<HTMLDivElement | null>(null);
  const prevBeamCountRef = useRef(0);
  const autoJoinedRef = useRef(false);
  const dragCounterRef = useRef(0);
  const refreshSpinTimerRef = useRef<number | null>(null);

  const handleRefreshNearby = useCallback(() => {
    setIsRefreshingNearby(true);
    droplinkRuntime.refreshNearbyDevices();
    if (refreshSpinTimerRef.current !== null) {
      window.clearTimeout(refreshSpinTimerRef.current);
    }
    refreshSpinTimerRef.current = window.setTimeout(() => {
      setIsRefreshingNearby(false);
      refreshSpinTimerRef.current = null;
    }, 900);
  }, []);

  useEffect(() => {
    return () => {
      if (refreshSpinTimerRef.current !== null) {
        window.clearTimeout(refreshSpinTimerRef.current);
      }
    };
  }, []);

  const isPaired = connectedPeers.length > 0 || activeSession?.status === "paired";
  const isPendingApproval = activeSession?.status === "pending_approval";
  const qrSourceSession =
    qrInviteSession ?? (activeSession?.status === "open" ? activeSession : null);
  const supportsSaveFolder =
    typeof window !== "undefined" &&
    "showDirectoryPicker" in (window as unknown as Record<string, unknown>);
  const canPickFolder = useMemo(() => supportsFolderPicker(), []);
  const canNativeShare = useMemo(() => supportsNativeFileShare(), []);

  // Reset mobile paired workspace tab when disconnecting
  useEffect(() => {
    if (!isPaired) {
      setPairedMobileTab("files");
      setUnreadBeamCount(0);
    }
  }, [isPaired]);

  // Track unread peer messages on mobile and auto-scroll message feed
  useEffect(() => {
    const prev = prevBeamCountRef.current;
    if (beamMessages.length === 0) {
      setUnreadBeamCount(0);
      prevBeamCountRef.current = 0;
      return;
    }
    if (beamMessages.length > prev) {
      const added = beamMessages.slice(0, beamMessages.length - prev);
      const receivedAdded = added.filter((m) => m.direction === "received").length;
      const isDesktopSplit =
        typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches;
      if (receivedAdded > 0 && pairedMobileTab !== "messages" && !isDesktopSplit) {
        setUnreadBeamCount((count) => count + receivedAdded);
      }
      requestAnimationFrame(() => {
        beamFeedEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
    prevBeamCountRef.current = beamMessages.length;
  }, [beamMessages, pairedMobileTab]);

  useEffect(() => {
    if (pairedMobileTab === "messages") {
      setUnreadBeamCount(0);
      requestAnimationFrame(() => {
        beamFeedEndRef.current?.scrollIntoView({ behavior: "auto", block: "nearest" });
      });
    }
  }, [pairedMobileTab]);

  // Always keep a fresh open QR pairing session ready (both unpaired and paired, for cross-network multi-device pairing)
  useEffect(() => {
    if (!currentDevice || !wsConnected || qrSourceSession) return;
    void apiClient
      .createSession({
        deviceId: currentDevice.id,
        pairingMethod: "qr",
      })
      .then(setQrInviteSession)
      .catch(() => {});
  }, [currentDevice, wsConnected, qrSourceSession, setQrInviteSession]);

  // Re-sync nearby Wi-Fi devices whenever the browser tab regains focus or network returns
  useEffect(() => {
    const syncPresence = () => {
      if (document.visibilityState === "visible") {
        droplinkRuntime.refreshNearbyDevices();
      }
    };
    const onOnline = () => droplinkRuntime.refreshNearbyDevices();
    document.addEventListener("visibilitychange", syncPresence);
    window.addEventListener("focus", syncPresence);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", syncPresence);
      window.removeEventListener("focus", syncPresence);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // Live QR countdown & auto-refresh when an open QR session expires
  useEffect(() => {
    if (!qrSourceSession?.expiresAt || qrSourceSession.status !== "open") {
      setTtlRemainingSec(null);
      return;
    }
    const expiresMs = new Date(qrSourceSession.expiresAt).getTime();
    if (!Number.isFinite(expiresMs)) return;

    const update = () => {
      const rem = Math.ceil((expiresMs - Date.now()) / 1000);
      if (rem <= 0) {
        setTtlRemainingSec(0);
        if (currentDevice && wsConnected) {
          void apiClient
            .createSession({ deviceId: currentDevice.id, pairingMethod: "qr" })
            .then(setQrInviteSession)
            .catch(() => {});
        }
      } else {
        setTtlRemainingSec(rem);
      }
    };

    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [
    qrSourceSession?.id,
    qrSourceSession?.expiresAt,
    qrSourceSession?.status,
    currentDevice,
    wsConnected,
    setQrInviteSession,
  ]);

  // Handle Android app shortcuts (`?action=scan`) and OS Share Target intake (`?shared=1`)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("action") === "scan") {
      setScannerOpen(true);
      window.history.replaceState({}, "", window.location.pathname);
    }
    if (params.get("shared") === "1") {
      window.history.replaceState({}, "", window.location.pathname);
      void consumeSharedIntake().then((intake) => {
        if (!intake) return;
        if (intake.files.length > 0) {
          setSharedQueueFiles(intake.files);
        }
        if (intake.text) {
          setSharedQueueText(intake.text);
        }
      });
    }
  }, []);

  // If opened via QR (`?pair=...`) or Public Room invite link (`?room=...`), auto-join
  useEffect(() => {
    if (!currentDevice || !wsConnected || autoJoinedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const room = params.get("room");
    if (room) {
      autoJoinedRef.current = true;
      window.history.replaceState({}, "", window.location.pathname);
      try {
        droplinkRuntime.joinPublicRoom(room);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Invalid room code");
      }
      return;
    }
    const token = params.get("pair") ?? params.get("t");
    if (!token) return;
    autoJoinedRef.current = true;
    window.history.replaceState({}, "", window.location.pathname);
    void droplinkRuntime.joinWithQrOrCode(token).catch((err) => {
      setError(err instanceof Error ? err.message : "Failed to join QR session");
    });
  }, [currentDevice, wsConnected]);

  const handleDropOnDevice = useCallback(
    (deviceId: string, deviceName: string, e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current = 0;
      setWindowDragging(false);
      setDragging(false);
      setDropTargetDeviceId(null);
      setError(null);
      void extractFilesFromDataTransfer(e.dataTransfer).then(async (files) => {
        if (files.length === 0) return;
        pushToast(
          `Sending ${files.length} ${files.length === 1 ? "file" : "files"} to ${deviceName}...`,
          "info"
        );
        try {
          await droplinkRuntime.sendFilesDirectlyToNearbyDevice(deviceId, files);
          pushToast(`Sent to ${deviceName}`, "success");
        } catch (err) {
          setError(err instanceof Error ? err.message : `Failed to send to ${deviceName}`);
        }
      });
    },
    [pushToast]
  );

  const handleCreateInstantRoom = () => {
    setError(null);
    const code = generatePublicRoomCode();
    try {
      const joined = droplinkRuntime.joinPublicRoom(code);
      const url = `${appOrigin}/?room=${encodeURIComponent(joined)}`;
      void navigator.clipboard?.writeText(url);
      setCopiedRoomLink(true);
      setTimeout(() => setCopiedRoomLink(false), 1800);
      pushToast(`Room ${joined} created · invite link copied`, "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create public room");
    }
  };

  const handleJoinRoomSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!roomCodeDraft.trim()) return;
    setError(null);
    try {
      droplinkRuntime.joinPublicRoom(roomCodeDraft);
      setRoomCodeDraft("");
      setPublicRoomModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid room code");
    }
  };

  const handleSendFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setError(null);
      if (!activeSession || activeSession.status !== "paired") {
        setError("Connect to a device first (tap a device on Same Wi-Fi or scan a QR code).");
        return;
      }
      try {
        await droplinkRuntime.sendFilesToSession(files);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Transfer failed");
      }
    },
    [activeSession]
  );

  // Window-wide drag & drop overlay + Ctrl+V paste-to-send
  useEffect(() => {
    const hasFiles = (dt: DataTransfer | null) =>
      Boolean(dt && Array.from(dt.types).includes("Files"));

    const onDragEnter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      dragCounterRef.current += 1;
      setWindowDragging(true);
    };
    const onDragOver = (e: globalThis.DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) {
        setWindowDragging(false);
      }
    };
    const onWindowDrop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      dragCounterRef.current = 0;
      setWindowDragging(false);
      setDragging(false);
      void extractFilesFromDataTransfer(e.dataTransfer).then((files) => handleSendFiles(files));
    };
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length > 0) {
        e.preventDefault();
        void handleSendFiles(files);
      }
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onWindowDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onWindowDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, [handleSendFiles]);

  // Escape key closes active confirmation modals safely
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (publicRoomModalOpen) {
        setPublicRoomModalOpen(false);
      } else if (addDeviceModalOpen) {
        setAddDeviceModalOpen(false);
      } else if (pendingTransferPrompt) {
        pendingTransferPrompt.resolve(false);
        setPendingTransferPrompt(null);
      } else if (pendingPairingPrompt) {
        void droplinkRuntime.approvePairing(
          pendingPairingPrompt.sessionId,
          pendingPairingPrompt.peerDeviceId,
          false
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    publicRoomModalOpen,
    addDeviceModalOpen,
    pendingTransferPrompt,
    pendingPairingPrompt,
    setPendingTransferPrompt,
  ]);

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!codeInput.trim()) return;
    setError(null);
    setBusy(true);
    try {
      await droplinkRuntime.joinWithQrOrCode(codeInput.trim());
      setCodeInput("");
      setAddDeviceModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid or expired code");
    } finally {
      setBusy(false);
    }
  };

  const handleScanDetected = useCallback((value: string) => {
    setScannerOpen(false);
    setAddDeviceModalOpen(false);
    setError(null);
    void droplinkRuntime.joinWithQrOrCode(value).catch((err) => {
      setError(err instanceof Error ? err.message : "QR code invalid or expired");
    });
  }, []);

  const handleInviteDevice = async (deviceId: string) => {
    setError(null);
    setInvitingDeviceId(deviceId);
    try {
      await droplinkRuntime.inviteNearbyDevice(deviceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to invite device");
    } finally {
      setInvitingDeviceId(null);
    }
  };

  const handleSaveRename = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    setRenaming(true);
    setError(null);
    try {
      await droplinkRuntime.renameDevice(trimmed);
      setEditingName(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update device name");
    } finally {
      setRenaming(false);
    }
  };

  const handlePickSaveFolder = async () => {
    try {
      if (saveDirectoryName) {
        droplinkRuntime.clearPreferredSaveDirectory();
        return;
      }
      await droplinkRuntime.setPreferredSaveDirectory();
    } catch (err) {
      if (err instanceof Error && err.name !== "AbortError") {
        setError(err.message);
      }
    }
  };

  const canShareSingleFile = useCallback(
    (file: ReceivedFileResult): boolean => {
      if (!canNativeShare || !file.file) return false;
      try {
        return navigator.canShare({ files: [file.file] });
      } catch {
        return false;
      }
    },
    [canNativeShare]
  );

  const handleShareReceivedFile = async (file: ReceivedFileResult) => {
    if (!file.file) return;
    try {
      await navigator.share({ files: [file.file], title: file.name });
    } catch {
      // User dismissed native share sheet
    }
  };

  const shareableReceivedFiles = useMemo(
    () =>
      receivedFiles
        .map((f) => f.file)
        .filter((f): f is File => Boolean(f)),
    [receivedFiles]
  );

  const canShareAllReceived = useMemo(() => {
    if (!canNativeShare || shareableReceivedFiles.length < 2) return false;
    try {
      return navigator.canShare({ files: shareableReceivedFiles });
    } catch {
      return false;
    }
  }, [canNativeShare, shareableReceivedFiles]);

  const handleShareAllReceived = async () => {
    if (shareableReceivedFiles.length === 0) return;
    try {
      await navigator.share({
        files: shareableReceivedFiles,
        title: `${shareableReceivedFiles.length} DropLink files`,
      });
    } catch {
      // User dismissed native share sheet
    }
  };

  const handleSaveAllReceived = () => {
    const downloadable = receivedFiles.filter((f) => Boolean(f.downloadUrl));
    // Stagger programmatic clicks so Safari (macOS/iOS) and Chrome don't block multi-file downloads
    downloadable.forEach((file, idx) => {
      window.setTimeout(() => {
        const a = document.createElement("a");
        a.href = file.downloadUrl;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, idx * 250);
    });
  };

  const handleDownloadZip = async () => {
    const downloadable = receivedFiles.filter((f) => Boolean(f.downloadUrl));
    if (downloadable.length === 0) return;
    setZipping(true);
    setError(null);
    try {
      const zipBlob = await createZipBlobFromUrls(downloadable);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `droplink-bundle-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to bundle ZIP archive");
    } finally {
      setZipping(false);
    }
  };

  const handleSendBeam = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = beamInput.trim();
    if (!trimmed) return;
    setError(null);
    setBeaming(true);
    try {
      await droplinkRuntime.sendBeamText(trimmed);
      setBeamInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to beam text");
    } finally {
      setBeaming(false);
    }
  };

  const handleInstallClick = async () => {
    const outcome = await triggerInstall();
    if (outcome === "ios-guide") {
      setInstallGuideMode("ios");
    } else if (outcome === "manual-guide") {
      setInstallGuideMode("manual");
    } else if (outcome === "accepted") {
      setStatusBanner({
        kind: "success",
        message: "DropLink is installing to your home screen / apps.",
      });
    }
  };

  const handleSendSharedQueue = async () => {
    if (!isPaired) {
      setError("Tap a device on Same Wi-Fi or scan a QR code first to send your shared items.");
      return;
    }
    const filesToSend = sharedQueueFiles;
    const textToSend = sharedQueueText;
    setSharedQueueFiles([]);
    setSharedQueueText(null);
    try {
      if (filesToSend.length > 0) {
        await droplinkRuntime.sendFilesToSession(filesToSend);
      }
      if (textToSend) {
        await droplinkRuntime.sendBeamText(textToSend);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send shared items");
    }
  };

  const onFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    void handleSendFiles(files);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setDragging(false);
    setWindowDragging(false);
    void extractFilesFromDataTransfer(e.dataTransfer).then((files) => handleSendFiles(files));
  };

  const appOrigin = (PUBLIC_APP_URL || window.location.origin).replace(/\/+$/, "");
  const qrUrl = qrSourceSession?.qrToken
    ? `${appOrigin}/?pair=${encodeURIComponent(qrSourceSession.qrToken)}`
    : "";
  const publicRoomUrl = publicRoomCode
    ? `${appOrigin}/?room=${encodeURIComponent(publicRoomCode)}`
    : "";

  const transferList = useMemo(() => Object.values(activeTransfers), [activeTransfers]);
  const chronologicalBeamMessages = useMemo(
    () => [...beamMessages].reverse(),
    [beamMessages]
  );
  const latestReceivedBeam = useMemo(
    () => beamMessages.find((m) => m.direction === "received") ?? null,
    [beamMessages]
  );
  const visibleNearbyDevices = useMemo(
    () => nearbyDevices.filter((d) => d.deviceId !== currentDevice?.id),
    [nearbyDevices, currentDevice?.id]
  );
  const connectedPeerDeviceIds = useMemo(
    () => new Set(connectedPeers.map((p) => p.peer.deviceId)),
    [connectedPeers]
  );
  const unconnectedNearbyDevices = useMemo(
    () => visibleNearbyDevices.filter((d) => !connectedPeerDeviceIds.has(d.deviceId)),
    [visibleNearbyDevices, connectedPeerDeviceIds]
  );
  const activeTargetLabel =
    sendToAllPeers && connectedPeers.length > 1
      ? `All (${connectedPeers.length}) devices`
      : pairedPeer?.name ?? "Connected Device";
  const hasFinishedTransfers = transferList.some(
    (t) => t.status === "completed" || t.status === "failed" || t.status === "cancelled"
  );
  const downloadableReceivedCount = receivedFiles.filter((f) => Boolean(f.downloadUrl)).length;

  return (
    <div className="min-h-dvh overflow-x-clip bg-[#101210] text-[#F4F6F0] flex flex-col">
      {/* Window-wide drop overlay */}
      {windowDragging && (
        <div className="fixed inset-0 z-40 bg-[#101210]/85 backdrop-blur-xs border-2 border-dashed border-[#B8F36B] m-3 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-2 px-6">
            <UploadCloud className="w-10 h-10 text-[#B8F36B] mx-auto" />
            <p className="text-base font-semibold">
              {isPaired ? "Drop to send immediately" : "Connect to a device first to send"}
            </p>
            <p className="text-xs text-[#9AA297]">
              Direct peer-to-peer transfer with SHA-256 verification
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="border-b border-[#303730] bg-[#191D19]/90 sticky top-0 z-30 backdrop-blur-xs pt-[env(safe-area-inset-top)]">
        <div className="w-full max-w-[1680px] mx-auto px-3 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <DropLinkLogo size={28} connected={isPaired} />
            <span className="hidden lg:inline text-xs text-[#9AA297]">
              · Direct device-to-device sharing
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 text-xs shrink-0">
            <button
              type="button"
              onClick={() => setPublicRoomModalOpen(true)}
              title={
                publicRoomCode
                  ? `Active Public Room ${publicRoomCode} — click to share or leave`
                  : "Join or create a Public Room to share across different networks"
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                publicRoomCode
                  ? "bg-[#B8F36B]/15 border-[#B8F36B]/50 text-[#B8F36B]"
                  : "bg-[#202520] border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B]"
              }`}
            >
              <Globe className="w-3 h-3 shrink-0" />
              {publicRoomCode ? (
                <span className="font-mono">{publicRoomCode}</span>
              ) : (
                <span>
                  <span className="hidden sm:inline">Public </span>Room
                </span>
              )}
            </button>

            {!isStandalone && (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  hasNativePrompt
                    ? "bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684]"
                    : "bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B]"
                }`}
                title="Install DropLink as a standalone app"
              >
                <Download className="w-3 h-3 shrink-0" />
                <span>
                  Install<span className="hidden sm:inline"> App</span>
                </span>
              </button>
            )}

            <span
              className={`inline-flex items-center gap-1.5 font-mono px-2 sm:px-2.5 py-1 rounded-md border text-[11px] ${
                wsConnected
                  ? "border-[#75D69A]/40 text-[#75D69A] bg-[#75D69A]/10"
                  : "border-[#303730] text-[#9AA297] bg-[#202520]"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  wsConnected ? "bg-[#75D69A]" : "bg-[#E8C568] animate-pulse"
                }`}
              />
              <span>{wsConnected ? "ONLINE" : "CONNECTING"}</span>
            </span>

            {isPaired && (
              <span className="hidden sm:inline-flex font-mono px-2.5 py-1 rounded-md bg-[#B8F36B]/15 border border-[#B8F36B]/40 text-[#B8F36B] uppercase text-[11px]">
                {connectedPeers.length > 1
                  ? `${connectedPeers.length} PEERS`
                  : isRelayFallback
                  ? "RELAY"
                  : connectionTransport ?? "PAIRED"}
              </span>
            )}

            <button
              type="button"
              onClick={() => setSoundEnabled(!soundEnabled)}
              aria-label={soundEnabled ? "Mute notification sounds" : "Enable notification sounds"}
              title={soundEnabled ? "Sound on" : "Sound muted"}
              className="min-w-[34px] min-h-[34px] flex items-center justify-center p-1.5 rounded-md border border-[#303730] bg-[#202520] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#424B42] transition-colors"
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5 text-[#B8F36B]" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1680px] mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-5 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-4 sm:space-y-5">
        {/* Shared from Android / OS Share Sheet Intake Tray */}
        {(sharedQueueFiles.length > 0 || sharedQueueText) && (
          <section className="bg-[#191D19] border border-[#B8F36B]/50 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-semibold text-[#B8F36B]">
                Shared into DropLink — Ready to Send
              </p>
              <p className="text-xs text-[#F4F6F0] truncate">
                {sharedQueueFiles.length > 0
                  ? `${sharedQueueFiles.length} ${sharedQueueFiles.length === 1 ? "file" : "files"} (${formatBytes(sharedQueueFiles.reduce((s, f) => s + f.size, 0))})`
                  : sharedQueueText}
              </p>
              {!isPaired && (
                <p className="text-[11px] text-[#9AA297]">
                  Tap a device below to connect, then tap Send Now.
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleSendSharedQueue()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Now</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSharedQueueFiles([]);
                  setSharedQueueText(null);
                }}
                aria-label="Discard shared items"
                className="p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </section>
        )}

        {/* Cold-start / connection recovery banner */}
        {!wsConnected && (serverWaking || connectionError) && (
          <div className="px-4 py-3 rounded-xl border border-[#E8C568]/40 bg-[#E8C568]/10 text-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {!connectionError && (
                <Loader2 className="w-4 h-4 text-[#E8C568] animate-spin shrink-0" />
              )}
              <span className="text-[#F4F6F0]">
                {connectionError
                  ? `Signaling unavailable: ${connectionError}`
                  : "Waking up signaling server (free tier containers can take 30–50s on first open)..."}
              </span>
            </div>
            {onRetryConnect && (
              <button
                type="button"
                onClick={() => void onRetryConnect()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        {/* Status or error banner */}
        {(statusBanner || error) && (
          <div
            role="status"
            className={`px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-4 ${
              error
                ? "bg-[#FF7474]/10 border-[#FF7474]/40 text-[#FF7474]"
                : statusBanner?.kind === "success"
                ? "bg-[#75D69A]/10 border-[#75D69A]/40 text-[#75D69A]"
                : statusBanner?.kind === "error"
                ? "bg-[#FF7474]/10 border-[#FF7474]/40 text-[#FF7474]"
                : "bg-[#191D19] border-[#303730] text-[#F4F6F0]"
            }`}
          >
            <span>{error ?? statusBanner?.message}</span>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStatusBanner(null);
              }}
              className="shrink-0 underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {isPaired ? (
          /* Full-Width 3-Column Paired Workstation on Desktop, Adaptive Split on Tablet/Mobile */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left Rail: Local Device + Connected Peer Controls + Network Radar + Always-Ready QR/Code */}
            <aside className="lg:col-span-3 grid grid-cols-1 md:grid-cols-12 lg:grid-cols-1 gap-3.5 sm:gap-4">
              {currentDevice && (
                <section className="md:col-span-5 lg:col-span-1 bg-[#191D19] border border-[#303730] rounded-xl p-3.5 sm:p-4 space-y-3 flex flex-col justify-center">
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-md bg-[#202520] border border-[#303730] flex items-center justify-center shrink-0">
                        {isMobilePlatform(currentDevice.platform) ? (
                          <Smartphone className="w-4 h-4 text-[#B8F36B]" />
                        ) : (
                          <Laptop className="w-4 h-4 text-[#B8F36B]" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] text-[#9AA297]">Visible to nearby devices as</p>
                        {!editingName && (
                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                            <span
                              data-testid="local-device-name"
                              className="text-xs sm:text-sm font-semibold text-[#F4F6F0] truncate"
                            >
                              {currentDevice.name}
                            </span>
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#202520] border border-[#303730] text-[#9AA297]">
                              {currentDevice.platform}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {!editingName && (
                      <button
                        type="button"
                        onClick={() => {
                          setNameDraft(currentDevice.name);
                          setEditingName(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 sm:px-2.5 sm:py-1.5 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors shrink-0"
                      >
                        <Pencil className="w-3 h-3 text-[#B8F36B]" />
                        <span>Rename</span>
                      </button>
                    )}
                  </div>

                  {editingName && (
                    <form
                      onSubmit={(e) => void handleSaveRename(e)}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                        maxLength={40}
                        autoFocus
                        placeholder="Enter device name"
                        aria-label="Device name"
                        className="flex-1 min-w-0 rounded-md bg-[#101210] border border-[#B8F36B] px-2.5 py-2 sm:py-1.5 text-base sm:text-xs text-[#F4F6F0] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={renaming || !nameDraft.trim()}
                        className="px-3 py-2 sm:px-2.5 sm:py-1.5 rounded-md bg-[#B8F36B] text-[#101210] font-semibold text-xs hover:bg-[#C7F684] disabled:opacity-50 shrink-0"
                      >
                        {renaming ? "Saving..." : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingName(false)}
                        aria-label="Cancel rename"
                        className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0] shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  )}
                </section>
              )}

              {/* Connected Devices Panel (supports 1 or multiple simultaneous peers) */}
              <section className="md:col-span-7 lg:col-span-1 bg-[#191D19] border border-[#B8F36B]/45 rounded-xl p-3.5 sm:p-4 space-y-3.5 lg:space-y-4">
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-[#B8F36B]/15 border border-[#B8F36B]/30 flex items-center justify-center shrink-0">
                      {connectedPeers.length > 1 ? (
                        <Users className="w-4 h-4 text-[#B8F36B]" />
                      ) : pairedPeer?.platform === "android" || pairedPeer?.platform === "ios" ? (
                        <Smartphone className="w-4 h-4 text-[#B8F36B]" />
                      ) : (
                        <Laptop className="w-4 h-4 text-[#B8F36B]" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-sm font-semibold truncate">
                          {connectedPeers.length > 1
                            ? `Connected (${connectedPeers.length})`
                            : pairedPeer?.name ?? "Connected Device"}
                        </h2>
                        {connectedPeers.length <= 1 && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded bg-[#75D69A]/15 text-[#75D69A] border border-[#75D69A]/30">
                            <ShieldCheck className="w-3 h-3" />
                            <span>
                              {isRelayFallback
                                ? "Direct Relay"
                                : connectionTransport === "turn"
                                ? "TURN Relay"
                                : connectionTransport === "p2p"
                                ? "P2P Direct"
                                : "Paired"}
                            </span>
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#9AA297] font-mono tabular-nums mt-0.5 lg:hidden">
                        {sessionStats.filesSent} sent ({formatBytes(sessionStats.bytesSent)}) ·{" "}
                        {sessionStats.filesReceived} recv ({formatBytes(sessionStats.bytesReceived)})
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setAddDeviceModalOpen(true)}
                    title="Connect another device via QR or pairing code"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-semibold bg-[#202520] border border-[#303730] text-[#B8F36B] hover:border-[#B8F36B] transition-colors shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add QR</span>
                  </button>
                </div>

                {/* Multi-peer Switcher & Broadcast Toggle (when 2+ devices are connected) */}
                {connectedPeers.length > 1 && (
                  <div className="space-y-2.5 pt-2.5 border-t border-[#303730]">
                    <div
                      role="group"
                      aria-label="Send target mode"
                      className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#151815] border border-[#303730]"
                    >
                      <button
                        type="button"
                        onClick={() => setSendToAllPeers(false)}
                        className={`py-1.5 px-2 rounded-md text-[11px] font-semibold transition-colors truncate ${
                          !sendToAllPeers
                            ? "bg-[#B8F36B] text-[#101210]"
                            : "text-[#9AA297] hover:text-[#F4F6F0]"
                        }`}
                      >
                        Selected Peer
                      </button>
                      <button
                        type="button"
                        onClick={() => setSendToAllPeers(true)}
                        className={`py-1.5 px-2 rounded-md text-[11px] font-semibold transition-colors truncate ${
                          sendToAllPeers
                            ? "bg-[#B8F36B] text-[#101210]"
                            : "text-[#9AA297] hover:text-[#F4F6F0]"
                        }`}
                      >
                        All ({connectedPeers.length}) Devices
                      </button>
                    </div>

                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {connectedPeers.map((entry) => {
                        const isSelected =
                          !sendToAllPeers && entry.sessionId === selectedPeerSessionId;
                        const isDropTarget = dropTargetDeviceId === entry.peer.deviceId;
                        return (
                          <div
                            key={entry.sessionId}
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setDropTargetDeviceId(entry.peer.deviceId);
                            }}
                            onDragLeave={() => {
                              if (dropTargetDeviceId === entry.peer.deviceId) {
                                setDropTargetDeviceId(null);
                              }
                            }}
                            onDrop={(e) =>
                              handleDropOnDevice(entry.peer.deviceId, entry.peer.name, e)
                            }
                            className={`px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2 transition-colors ${
                              isDropTarget
                                ? "bg-[#B8F36B]/20 border-[#B8F36B] ring-1 ring-[#B8F36B]"
                                : sendToAllPeers || isSelected
                                ? "bg-[#B8F36B]/10 border-[#B8F36B]/45"
                                : "bg-[#202520] border-[#303730] hover:border-[#424B42]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSendToAllPeers(false);
                                selectConnectedPeer(entry.sessionId);
                              }}
                              className="flex items-center gap-2 min-w-0 flex-1 text-left"
                            >
                              {entry.peer.platform === "android" ||
                              entry.peer.platform === "ios" ? (
                                <Smartphone className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                              ) : (
                                <Laptop className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                              )}
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-[#F4F6F0] truncate">
                                  {entry.peer.name}
                                </p>
                                <p className="text-[10px] font-mono text-[#75D69A] uppercase">
                                  {entry.isRelayFallback
                                    ? "Direct Relay"
                                    : entry.transport === "turn"
                                    ? "TURN Relay"
                                    : entry.transport === "p2p"
                                    ? "P2P Direct"
                                    : "Paired"}
                                </p>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => droplinkRuntime.disconnectSession(entry.sessionId)}
                              aria-label={`Disconnect ${entry.peer.name}`}
                              title={`Disconnect ${entry.peer.name}`}
                              className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#FF7474] hover:border-[#FF7474]/60 transition-colors shrink-0"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Live Session Stats (Desktop sidebar tiles) */}
                <div className="hidden lg:grid grid-cols-2 gap-2 pt-3 border-t border-[#303730]">
                  <div className="px-3 py-2 rounded-lg bg-[#151815] border border-[#303730]/80">
                    <p className="text-[11px] text-[#9AA297]">Sent</p>
                    <p className="text-xs font-semibold text-[#F4F6F0] font-mono tabular-nums mt-0.5">
                      {sessionStats.filesSent} · {formatBytes(sessionStats.bytesSent)}
                    </p>
                  </div>
                  <div className="px-3 py-2 rounded-lg bg-[#151815] border border-[#303730]/80">
                    <p className="text-[11px] text-[#9AA297]">Received</p>
                    <p className="text-xs font-semibold text-[#F4F6F0] font-mono tabular-nums mt-0.5">
                      {sessionStats.filesReceived} · {formatBytes(sessionStats.bytesReceived)}
                    </p>
                  </div>
                </div>

                {/* Controls */}
                <div className="grid grid-cols-2 sm:flex sm:flex-wrap lg:flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setAutoAcceptIncoming(!autoAcceptIncoming)}
                    aria-pressed={autoAcceptIncoming}
                    title="Automatically accept incoming files from connected devices without a prompt"
                    className={`inline-flex items-center justify-center lg:justify-between gap-2 px-3 py-2.5 sm:py-2 rounded-md text-xs font-medium border transition-colors ${
                      autoAcceptIncoming
                        ? "bg-[#B8F36B]/15 border-[#B8F36B]/50 text-[#B8F36B]"
                        : "bg-[#202520] border-[#303730] text-[#F4F6F0] hover:border-[#424B42]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <Zap className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {autoAcceptIncoming ? "Auto-accept On" : "Auto-accept"}
                      </span>
                    </span>
                    <span className="hidden lg:inline text-[10px] font-mono uppercase opacity-80">
                      {autoAcceptIncoming ? "ON" : "OFF"}
                    </span>
                  </button>
                  {supportsSaveFolder && (
                    <button
                      type="button"
                      onClick={() => void handlePickSaveFolder()}
                      className={`inline-flex items-center justify-center lg:justify-start gap-1.5 px-3 py-2.5 sm:py-2 rounded-md text-xs font-medium border transition-colors ${
                        saveDirectoryName
                          ? "bg-[#B8F36B]/10 border-[#B8F36B]/40 text-[#B8F36B]"
                          : "bg-[#202520] border-[#303730] text-[#F4F6F0] hover:border-[#424B42]"
                      }`}
                    >
                      <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {saveDirectoryName ? `Saving to: ${saveDirectoryName}` : "Save to Folder"}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      connectedPeers.length > 1
                        ? droplinkRuntime.disconnectAllSessions()
                        : droplinkRuntime.disconnectSession()
                    }
                    className={`${
                      supportsSaveFolder ? "col-span-2 sm:col-span-1" : ""
                    } inline-flex items-center justify-center lg:justify-start gap-1.5 px-3 py-2.5 sm:py-2 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#FF7474]/60 hover:text-[#FF7474] transition-colors`}
                  >
                    <Unplug className="w-3.5 h-3.5 shrink-0" />
                    <span>{connectedPeers.length > 1 ? "Disconnect All" : "Disconnect"}</span>
                  </button>
                </div>
              </section>

              {/* Same-Network Radar: always lets you connect additional nearby devices without disconnecting */}
              <section
                className={`${
                  unconnectedNearbyDevices.length > 0 ? "block" : "hidden md:block"
                } md:col-span-6 lg:col-span-1 bg-[#191D19] border border-[#303730] rounded-xl p-3.5 sm:p-4 space-y-3`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Wifi
                      className={`w-3.5 h-3.5 text-[#B8F36B] shrink-0 ${
                        wsConnected ? "" : "opacity-50"
                      }`}
                    />
                    <h3 className="text-xs font-semibold truncate">
                      {unconnectedNearbyDevices.length > 0
                        ? `Add Nearby Device (${unconnectedNearbyDevices.length})`
                        : "Same Wi-Fi"}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={handleRefreshNearby}
                    aria-label="Refresh nearby devices"
                    title="Refresh nearby devices"
                    className={`p-1 rounded-md border bg-[#202520] transition-colors shrink-0 ${
                      isRefreshingNearby
                        ? "border-[#B8F36B] text-[#B8F36B]"
                        : "border-[#303730] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#B8F36B]"
                    }`}
                  >
                    <RefreshCw
                      className={`w-3 h-3 motion-reduce:animate-none ${
                        isRefreshingNearby
                          ? "animate-spin [animation-duration:0.75s] text-[#B8F36B]"
                          : wsConnected && visibleNearbyDevices.length === 0
                          ? "animate-spin [animation-duration:2.2s] text-[#B8F36B]"
                          : ""
                      }`}
                    />
                  </button>
                </div>

                {visibleNearbyDevices.length === 0 ? (
                  <p className="text-[11px] text-[#9AA297] leading-relaxed">
                    No other devices detected on this network. Use Add QR above to pair across
                    networks.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {visibleNearbyDevices.map((dev) => {
                      const connectedEntry = connectedPeers.find(
                        (p) => p.peer.deviceId === dev.deviceId
                      );
                      const isInviting = invitingDeviceId === dev.deviceId;
                      if (connectedEntry) {
                        return (
                          <button
                            key={dev.deviceId}
                            type="button"
                            onClick={() => {
                              setSendToAllPeers(false);
                              selectConnectedPeer(connectedEntry.sessionId);
                            }}
                            className="w-full px-2.5 py-2 rounded-lg border bg-[#B8F36B]/10 border-[#B8F36B]/35 flex items-center justify-between gap-2 text-left transition-colors"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {isMobilePlatform(dev.platform) ? (
                                <Smartphone className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                              ) : (
                                <Laptop className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                              )}
                              <span className="text-xs font-medium truncate">{dev.name}</span>
                            </div>
                            <span className="text-[10px] font-mono text-[#75D69A] shrink-0">
                              CONNECTED
                            </span>
                          </button>
                        );
                      }
                      const isDropTarget = dropTargetDeviceId === dev.deviceId;
                      return (
                        <button
                          key={dev.deviceId}
                          type="button"
                          disabled={Boolean(invitingDeviceId)}
                          onClick={() => void handleInviteDevice(dev.deviceId)}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDropTargetDeviceId(dev.deviceId);
                          }}
                          onDragLeave={() => {
                            if (dropTargetDeviceId === dev.deviceId) {
                              setDropTargetDeviceId(null);
                            }
                          }}
                          onDrop={(e) => handleDropOnDevice(dev.deviceId, dev.name, e)}
                          className={`w-full px-2.5 py-2 rounded-lg border disabled:opacity-60 flex items-center justify-between gap-2 text-left transition-colors ${
                            isDropTarget
                              ? "bg-[#B8F36B]/20 border-[#B8F36B] ring-1 ring-[#B8F36B]"
                              : "bg-[#202520] border-[#303730] hover:border-[#B8F36B]"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {isMobilePlatform(dev.platform) ? (
                              <Smartphone className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                            ) : (
                              <Laptop className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                            )}
                            <span className="text-xs font-medium truncate">{dev.name}</span>
                            {dev.discoverySource === "room" && (
                              <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-[#B8F36B]/15 text-[#B8F36B] shrink-0">
                                ROOM
                              </span>
                            )}
                            {dev.discoverySource === "paired" && (
                              <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-[#75D69A]/15 text-[#75D69A] shrink-0">
                                SAVED
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-semibold text-[#B8F36B] shrink-0 inline-flex items-center gap-1">
                            {isDropTarget ? (
                              "Drop to send"
                            ) : isInviting ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>Connecting</span>
                              </>
                            ) : (
                              "Connect"
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Always-Ready QR / 8-char Code Card (for adding devices on another network while already paired) */}
              <section className="hidden md:block md:col-span-6 lg:col-span-1 bg-[#191D19] border border-[#303730] rounded-xl p-3.5 sm:p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <QrCode className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                    <h3 className="text-xs font-semibold truncate">Add via QR or Code</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors shrink-0"
                  >
                    <Camera className="w-3 h-3" />
                    <span>Scan QR</span>
                  </button>
                </div>

                {qrSourceSession?.pairingCode ? (
                  <div className="flex items-center gap-3 p-3 rounded-lg bg-[#202520] border border-[#303730]">
                    {qrUrl && (
                      <button
                        type="button"
                        onClick={() => setAddDeviceModalOpen(true)}
                        title="Enlarge QR code"
                        aria-label="Enlarge QR code"
                        className="p-1.5 bg-[#F4F6F0] rounded-md shrink-0 hover:opacity-90 transition-opacity"
                      >
                        <QRCodeSVG value={qrUrl} size={72} />
                      </button>
                    )}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] text-[#9AA297] truncate">
                          Other network code
                        </span>
                        {ttlRemainingSec !== null && (
                          <span className="text-[10px] font-mono text-[#9AA297] tabular-nums shrink-0">
                            {formatCountdown(ttlRemainingSec)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span
                          data-testid="paired-qr-code-value"
                          className="text-sm font-mono font-semibold tracking-wider text-[#B8F36B]"
                        >
                          {qrSourceSession.pairingCode}
                        </span>
                        <button
                          type="button"
                          aria-label="Copy pairing code"
                          title="Copy code"
                          onClick={() => {
                            void navigator.clipboard?.writeText(qrSourceSession.pairingCode ?? "");
                            setCopiedCode(true);
                            setTimeout(() => setCopiedCode(false), 1500);
                          }}
                          className="p-1 rounded border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0]"
                        >
                          {copiedCode ? (
                            <Check className="w-3 h-3 text-[#75D69A]" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                        {qrUrl && (
                          <button
                            type="button"
                            aria-label="Copy invite link"
                            title="Copy invite link"
                            onClick={() => {
                              void navigator.clipboard?.writeText(qrUrl);
                              setCopiedLink(true);
                              setTimeout(() => setCopiedLink(false), 1500);
                            }}
                            className="p-1 rounded border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0]"
                          >
                            {copiedLink ? (
                              <Check className="w-3 h-3 text-[#75D69A]" />
                            ) : (
                              <Link2 className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          currentDevice &&
                          void apiClient
                            .createSession({ deviceId: currentDevice.id, pairingMethod: "qr" })
                            .then(setQrInviteSession)
                        }
                        className="inline-flex items-center gap-1 text-[10px] text-[#9AA297] hover:text-[#F4F6F0] underline"
                      >
                        <RefreshCw className="w-2.5 h-2.5" />
                        <span>New QR</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-lg bg-[#202520] border border-[#303730] text-[11px] text-[#9AA297] flex items-center gap-2">
                    <Loader2 className="w-3 h-3 animate-spin text-[#B8F36B]" />
                    <span>Generating QR invite...</span>
                  </div>
                )}

                <form onSubmit={(e) => void handleJoinSubmit(e)} className="flex gap-1.5">
                  <input
                    type="text"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                    placeholder="Enter 8-char code"
                    aria-label="Join another device by 8-character code"
                    className="flex-1 min-w-0 rounded-md bg-[#101210] border border-[#303730] px-2.5 py-1.5 text-base sm:text-xs font-mono tracking-wider placeholder:tracking-normal placeholder:font-sans placeholder:text-[#9AA297] focus:outline-none focus:border-[#B8F36B] transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={busy || !codeInput.trim()}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold border border-[#303730] bg-[#202520] hover:border-[#B8F36B] disabled:opacity-50 transition-colors shrink-0"
                  >
                    {busy ? "..." : "Join"}
                  </button>
                </form>
              </section>
            </aside>

            {/* Center & Right Paired Workspace */}
            <div className="lg:col-span-9 space-y-4">
              {/* Mobile incoming message preview banner when user is on Files tab */}
              {unreadBeamCount > 0 && pairedMobileTab !== "messages" && latestReceivedBeam && (
                <button
                  type="button"
                  onClick={() => {
                    setPairedMobileTab("messages");
                    setUnreadBeamCount(0);
                  }}
                  className="w-full md:hidden px-3.5 py-2.5 rounded-xl bg-[#191D19] border border-[#B8F36B]/55 flex items-center justify-between gap-3 text-left transition-colors hover:border-[#B8F36B]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-[#B8F36B]/15 flex items-center justify-center shrink-0">
                      <MessageSquare className="w-3.5 h-3.5 text-[#B8F36B]" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-[#B8F36B] truncate">
                        New message from {pairedPeer?.name ?? "Peer"}
                      </p>
                      <p className="text-xs text-[#F4F6F0] truncate">{latestReceivedBeam.text}</p>
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-[#B8F36B] shrink-0">View</span>
                </button>
              )}

              {/* Mobile Workspace Switcher */}
              <div
                role="tablist"
                aria-label="Paired workspace view"
                className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#191D19] border border-[#303730] md:hidden"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairedMobileTab === "files"}
                  onClick={() => setPairedMobileTab("files")}
                  className={`min-h-[42px] inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
                    pairedMobileTab === "files"
                      ? "bg-[#B8F36B] text-[#101210]"
                      : "text-[#9AA297] hover:text-[#F4F6F0]"
                  }`}
                >
                  <UploadCloud className="w-3.5 h-3.5 shrink-0" />
                  <span>Files &amp; Folders</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairedMobileTab === "messages"}
                  onClick={() => {
                    setPairedMobileTab("messages");
                    setUnreadBeamCount(0);
                  }}
                  className={`min-h-[42px] inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
                    pairedMobileTab === "messages"
                      ? "bg-[#B8F36B] text-[#101210]"
                      : "text-[#9AA297] hover:text-[#F4F6F0]"
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                  <span>Messages</span>
                  {unreadBeamCount > 0 ? (
                    <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono font-bold tabular-nums bg-[#B8F36B] text-[#101210]">
                      {unreadBeamCount}
                    </span>
                  ) : beamMessages.length > 0 ? (
                    <span
                      className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono tabular-nums ${
                        pairedMobileTab === "messages"
                          ? "bg-[#101210]/15 text-[#101210]"
                          : "bg-[#202520] text-[#9AA297]"
                      }`}
                    >
                      {beamMessages.length}
                    </span>
                  ) : null}
                </button>
              </div>

              <div className="grid md:grid-cols-12 gap-5 items-start">
                {/* Center Stage: Drop Zone + Live Transfers + Received Files */}
                <div
                  className={`${
                    pairedMobileTab === "files" ? "space-y-5" : "hidden md:block md:space-y-5"
                  } md:col-span-7`}
                >
                  <section
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={onDrop}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    aria-label="Choose or drop files to share"
                    className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 sm:p-8 lg:p-10 min-h-[250px] lg:min-h-[300px] text-center cursor-pointer transition-colors ${
                      dragging
                        ? "border-[#B8F36B] bg-[#B8F36B]/10"
                        : "border-[#B8F36B]/55 bg-[#191D19] hover:border-[#B8F36B] hover:bg-[#191D19]/80"
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      onChange={onFileInput}
                      className="hidden"
                    />
                    <input
                      ref={folderInputRef}
                      type="file"
                      webkitdirectory=""
                      multiple
                      onChange={onFileInput}
                      className="hidden"
                    />
                    <div className="w-12 h-12 rounded-xl bg-[#202520] border border-[#303730] flex items-center justify-center mb-3.5">
                      <UploadCloud className="w-6 h-6 text-[#B8F36B]" />
                    </div>
                    <p className="text-sm sm:text-base font-medium max-w-md">
                      {connectedPeers.length > 1
                        ? `Drop files or folders to send to ${activeTargetLabel}`
                        : "Drop files or folders anywhere, paste an image, or tap to send"}
                    </p>
                    <p className="text-xs text-[#9AA297] mt-1.5 max-w-md">
                      Direct WebRTC DataChannel · DTLS encrypted · SHA-256 verified · Ctrl+V paste
                    </p>
                    <div className="mt-5 flex items-center justify-center gap-2.5 flex-wrap">
                      <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors">
                        <Send className="w-3.5 h-3.5" />
                        <span>Choose Files</span>
                      </span>
                      {canPickFolder && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            folderInputRef.current?.click();
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                        >
                          <FolderUp className="w-3.5 h-3.5 text-[#B8F36B]" />
                          <span>Send Folder</span>
                        </button>
                      )}
                    </div>
                  </section>

                  {/* Live Transfers */}
                  {transferList.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h2 className="text-sm font-semibold">
                          Live Transfers ({transferList.length})
                        </h2>
                        {hasFinishedTransfers && (
                          <button
                            type="button"
                            onClick={() => clearFinishedTransfers()}
                            className="text-xs text-[#9AA297] hover:text-[#F4F6F0] transition-colors"
                          >
                            Clear finished
                          </button>
                        )}
                      </div>
                      <div className="space-y-2.5">
                        {transferList.map((tr) => (
                          <TransferCard
                            key={tr.transferId}
                            transfer={tr}
                            onDismiss={() => removeTransferSnapshot(tr.transferId)}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Received Files Tray */}
                  <section className="bg-[#191D19] border border-[#303730] rounded-xl p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold">
                        Received Files{receivedFiles.length > 0 ? ` (${receivedFiles.length})` : ""}
                      </h2>
                      {receivedFiles.length > 0 && (
                        <div className="flex items-center gap-2 flex-wrap">
                          {downloadableReceivedCount > 1 && (
                            <>
                              {canShareAllReceived && (
                                <button
                                  type="button"
                                  onClick={() => void handleShareAllReceived()}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                                >
                                  <Share2 className="w-3 h-3 text-[#B8F36B]" />
                                  <span>Share All</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={zipping}
                                onClick={() => void handleDownloadZip()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] disabled:opacity-50 transition-colors"
                              >
                                <Package className="w-3 h-3 text-[#B8F36B]" />
                                <span>{zipping ? "Zipping..." : "Download .zip"}</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleSaveAllReceived}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                              >
                                <Download className="w-3 h-3" />
                                <span>Save All</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => clearReceivedFiles()}
                            aria-label="Clear received files"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-[#9AA297] hover:text-[#F4F6F0] border border-[#303730] bg-[#202520] transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Clear</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {receivedFiles.length === 0 ? (
                      <div className="py-6 text-center space-y-1.5">
                        <p className="text-xs font-medium text-[#F4F6F0]">No files received yet</p>
                        <p className="text-[11px] text-[#9AA297] max-w-sm mx-auto leading-relaxed">
                          Files sent from {pairedPeer?.name ?? "your peer"} appear here with instant
                          SHA-256 verification, in-browser preview, and one-click ZIP export.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {receivedFiles.map((file) => {
                          const isImage =
                            Boolean(file.downloadUrl) &&
                            (file.mimeType?.startsWith("image/") ?? false);
                          return (
                            <div
                              key={file.fileId}
                              className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-3"
                            >
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                {isImage ? (
                                  <img
                                    src={file.downloadUrl}
                                    alt={file.name}
                                    className="w-10 h-10 rounded-md object-cover border border-[#303730] shrink-0 bg-[#101210]"
                                  />
                                ) : (
                                  <div className="w-10 h-10 rounded-md bg-[#191D19] border border-[#303730] flex items-center justify-center shrink-0">
                                    {renderFileTypeIcon(file.name, file.mimeType)}
                                  </div>
                                )}
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-medium truncate">
                                    {file.relativePath && file.relativePath !== file.name
                                      ? file.relativePath
                                      : file.name}
                                  </p>
                                  <p
                                    className={`text-[11px] font-mono flex items-center gap-1 mt-0.5 tabular-nums ${
                                      file.verified ? "text-[#75D69A]" : "text-[#FF7474]"
                                    }`}
                                  >
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                    <span className="truncate">
                                      {formatBytes(file.sizeBytes)} · {file.sha256}
                                    </span>
                                  </p>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                                {isPreviewableFile(file) && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewFile(file)}
                                    aria-label={`Preview ${file.name}`}
                                    title="Preview"
                                    className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {canShareSingleFile(file) && (
                                  <button
                                    type="button"
                                    onClick={() => void handleShareReceivedFile(file)}
                                    aria-label={`Share ${file.name}`}
                                    title="Share / Save to Photos or Files"
                                    className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#B8F36B] hover:border-[#B8F36B] transition-colors"
                                  >
                                    <Share2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {file.downloadUrl && (
                                  <a
                                    href={file.downloadUrl}
                                    download={file.name}
                                    className="inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                    <span>Save</span>
                                  </a>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </div>

                {/* Right Rail: Tall, Sticky Instant Messages Panel */}
                <section
                  aria-label="Instant Messages"
                  className={`${
                    pairedMobileTab === "messages" ? "flex" : "hidden md:flex"
                  } md:col-span-5 flex-col bg-[#191D19] border border-[#303730] rounded-xl overflow-hidden h-[min(64dvh,520px)] min-h-[300px] md:h-[calc(100dvh-10rem)] md:min-h-[340px] lg:h-[calc(100dvh-8.5rem)] lg:min-h-[480px] md:max-h-[760px] lg:sticky lg:top-[4.75rem]`}
                >
                  <div className="px-4 py-3 border-b border-[#303730] flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <MessageSquare className="w-4 h-4 text-[#B8F36B] shrink-0" />
                      <h2 className="text-sm font-semibold truncate">Instant Messages</h2>
                      {connectedPeers.length > 1 && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#202520] border border-[#303730] text-[#B8F36B] truncate">
                          {activeTargetLabel}
                        </span>
                      )}
                    </div>
                    {beamMessages.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => clearBeamMessages()}
                        className="text-xs text-[#9AA297] hover:text-[#F4F6F0] transition-colors shrink-0"
                      >
                        Clear ({beamMessages.length})
                      </button>
                    ) : (
                      <span className="text-[11px] font-mono text-[#9AA297] shrink-0">
                        Direct · E2E
                      </span>
                    )}
                  </div>

                  {/* Chronological Message Feed */}
                  <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3">
                    {chronologicalBeamMessages.length === 0 ? (
                      <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-center px-3 space-y-2">
                        <div className="w-10 h-10 rounded-full bg-[#202520] border border-[#303730] flex items-center justify-center">
                          <MessageSquare className="w-4 h-4 text-[#B8F36B]" />
                        </div>
                        <p className="text-xs font-medium text-[#F4F6F0]">No messages yet</p>
                        <p className="text-[11px] text-[#9AA297] leading-relaxed max-w-[240px]">
                          Send links, Wi-Fi passwords, or quick notes straight to{" "}
                          {activeTargetLabel}.
                        </p>
                      </div>
                    ) : (
                      chronologicalBeamMessages.map((msg) => {
                        const isReceived = msg.direction === "received";
                        return (
                          <div
                            key={msg.id}
                            className={`w-fit max-w-[88%] min-w-[140px] rounded-xl px-3.5 py-2.5 border ${
                              isReceived
                                ? "mr-auto rounded-tl-xs bg-[#202520] border-[#303730]"
                                : "ml-auto rounded-tr-xs bg-[#B8F36B]/10 border-[#B8F36B]/30"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 text-[10px] mb-1">
                              <span
                                className={`font-medium truncate ${
                                  isReceived ? "text-[#B8F36B]" : "text-[#F4F6F0]"
                                }`}
                              >
                                {isReceived
                                  ? msg.peerName ?? pairedPeer?.name ?? "Peer"
                                  : connectedPeers.length > 1 && msg.peerName
                                  ? `You · ${msg.peerName}`
                                  : "You"}
                              </span>
                              <span className="font-mono text-[#9AA297] tabular-nums shrink-0 inline-flex items-center gap-1">
                                <span>
                                  {new Date(msg.sentAt).toLocaleTimeString([], {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                                {!isReceived &&
                                  (msg.delivered ? (
                                    <CheckCheck
                                      aria-label="Delivered"
                                      className="w-3 h-3 text-[#75D69A]"
                                    />
                                  ) : (
                                    <Check
                                      aria-label="Sent"
                                      className="w-3 h-3 text-[#9AA297]"
                                    />
                                  ))}
                              </span>
                            </div>
                            <p
                              className={`text-xs text-[#F4F6F0] whitespace-pre-wrap leading-relaxed ${
                                msg.isUrl ? "font-mono text-[11px] break-all" : "break-words"
                              }`}
                            >
                              {msg.text}
                            </p>
                            <div
                              className={`mt-2 flex items-center gap-1.5 flex-wrap ${
                                isReceived ? "justify-start" : "justify-end"
                              }`}
                            >
                              {msg.isUrl && (
                                <a
                                  href={msg.text.trim()}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>Open</span>
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(msg.text);
                                  setCopiedBeamId(msg.id);
                                  setTimeout(() => setCopiedBeamId(null), 1500);
                                }}
                                aria-label="Copy beamed text"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border border-[#303730] bg-[#191D19] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                              >
                                {copiedBeamId === msg.id ? (
                                  <Check className="w-3 h-3 text-[#75D69A]" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{copiedBeamId === msg.id ? "Copied" : "Copy"}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                    <div ref={beamFeedEndRef} />
                  </div>

                  {/* Docked Composer Bar */}
                  <form
                    onSubmit={(e) => void handleSendBeam(e)}
                    className="p-2.5 sm:p-3 border-t border-[#303730] bg-[#151815] shrink-0"
                  >
                    <div className="flex items-center gap-2 rounded-lg bg-[#101210] border border-[#303730] focus-within:border-[#B8F36B] pl-3 pr-1.5 py-1.5 transition-colors">
                      <input
                        type="text"
                        value={beamInput}
                        onChange={(e) => setBeamInput(e.target.value)}
                        placeholder="Beam a URL, Wi-Fi password..."
                        aria-label="Text or link to beam"
                        className="flex-1 min-w-0 bg-transparent text-base sm:text-xs text-[#F4F6F0] placeholder:text-[#9AA297] focus:outline-none py-1"
                      />
                      <button
                        type="submit"
                        disabled={beaming || !beamInput.trim()}
                        className="min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 px-3.5 sm:px-3 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] disabled:opacity-45 transition-colors shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Beam</span>
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            </div>
          </div>
        ) : (
          /* Adaptive Unpaired Workspace: 1-col Mobile, 2-col Tablet, 3-col Desktop */
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 sm:gap-5 items-start">
              {/* Left Rail: Local Device Identity + Transfer Capabilities */}
              <aside className="md:col-span-12 lg:col-span-3 space-y-4">
                {currentDevice && (
                  <section className="bg-[#191D19] border border-[#303730] rounded-xl p-3.5 sm:p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-md bg-[#202520] border border-[#303730] flex items-center justify-center shrink-0">
                          {isMobilePlatform(currentDevice.platform) ? (
                            <Smartphone className="w-4 h-4 text-[#B8F36B]" />
                          ) : (
                            <Laptop className="w-4 h-4 text-[#B8F36B]" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-[11px] text-[#9AA297]">Visible to nearby devices as</p>
                          {!editingName && (
                            <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                              <span
                                data-testid="local-device-name"
                                className="text-xs sm:text-sm font-semibold text-[#F4F6F0] truncate"
                              >
                                {currentDevice.name}
                              </span>
                              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#202520] border border-[#303730] text-[#9AA297]">
                                {currentDevice.platform}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {!editingName && (
                        <button
                          type="button"
                          onClick={() => {
                            setNameDraft(currentDevice.name);
                            setEditingName(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 sm:px-2.5 sm:py-1.5 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors shrink-0"
                        >
                          <Pencil className="w-3 h-3 text-[#B8F36B]" />
                          <span>Rename</span>
                        </button>
                      )}
                    </div>

                    {editingName && (
                      <form
                        onSubmit={(e) => void handleSaveRename(e)}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          type="text"
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          maxLength={40}
                          autoFocus
                          placeholder="Enter device name"
                          aria-label="Device name"
                          className="flex-1 min-w-0 rounded-md bg-[#101210] border border-[#B8F36B] px-2.5 py-2 sm:py-1.5 text-base sm:text-xs text-[#F4F6F0] focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={renaming || !nameDraft.trim()}
                          className="px-3 py-2 sm:px-2.5 sm:py-1.5 rounded-md bg-[#B8F36B] text-[#101210] font-semibold text-xs hover:bg-[#C7F684] disabled:opacity-50 shrink-0"
                        >
                          {renaming ? "Saving..." : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingName(false)}
                          aria-label="Cancel rename"
                          className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0] shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    )}
                  </section>
                )}

                <section className="hidden lg:block bg-[#191D19] border border-[#303730] rounded-xl p-4 space-y-3">
                  <h2 className="text-xs font-semibold text-[#F4F6F0]">Direct Transfer Channel</h2>
                  <ul className="space-y-2.5 text-xs text-[#9AA297]">
                    <li className="flex items-start gap-2.5">
                      <ShieldCheck className="w-4 h-4 text-[#B8F36B] shrink-0 mt-0.5" />
                      <span>DTLS-encrypted WebRTC P2P with SHA-256 verification per file</span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <Globe className="w-4 h-4 text-[#B8F36B] shrink-0 mt-0.5" />
                      <span>Public Rooms &amp; remembered devices work across different networks</span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <FolderUp className="w-4 h-4 text-[#B8F36B] shrink-0 mt-0.5" />
                      <span>Drop files straight onto any device card to connect &amp; send in 1 step</span>
                    </li>
                  </ul>
                </section>

                {rememberedDevices.length > 0 && (
                  <section className="bg-[#191D19] border border-[#303730] rounded-xl p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold text-[#F4F6F0]">
                        Remembered Devices ({rememberedDevices.length})
                      </h2>
                      <span className="text-[10px] font-mono text-[#75D69A]">AUTO-FIND</span>
                    </div>
                    <p className="text-[11px] text-[#9AA297] leading-relaxed">
                      Previously paired devices automatically find each other even on different
                      networks.
                    </p>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto">
                      {rememberedDevices.map((dev) => (
                        <div
                          key={dev.pairKey}
                          className="px-2.5 py-1.5 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {dev.peerPlatform === "android" || dev.peerPlatform === "ios" ? (
                              <Smartphone className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                            ) : (
                              <Laptop className="w-3.5 h-3.5 text-[#B8F36B] shrink-0" />
                            )}
                            <span className="text-xs font-medium truncate">{dev.peerName}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => droplinkRuntime.forgetRememberedDevice(dev.pairKey)}
                            aria-label={`Forget ${dev.peerName}`}
                            title="Forget remembered device"
                            className="p-1 rounded text-[#9AA297] hover:text-[#FF7474] transition-colors shrink-0"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </aside>

              {/* Center Column: Devices on Same Wi-Fi + Drop Zone */}
              <div className="md:col-span-6 lg:col-span-5 space-y-4 sm:space-y-5">
                <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Wifi className={`w-4 h-4 text-[#B8F36B] ${wsConnected ? "" : "opacity-50"}`} />
                        <h2 className="text-sm font-semibold">Devices on Same Wi-Fi</h2>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono text-[#9AA297] tabular-nums">
                          {visibleNearbyDevices.length} nearby
                        </span>
                        <button
                          type="button"
                          onClick={handleRefreshNearby}
                          aria-label="Refresh nearby devices"
                          title="Refresh nearby devices"
                          className={`p-1 rounded-md border bg-[#202520] transition-colors ${
                            isRefreshingNearby
                              ? "border-[#B8F36B] text-[#B8F36B]"
                              : "border-[#303730] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#B8F36B]"
                          }`}
                        >
                          <RefreshCw
                            className={`w-3 h-3 motion-reduce:animate-none ${
                              isRefreshingNearby
                                ? "animate-spin [animation-duration:0.75s] text-[#B8F36B]"
                                : wsConnected && visibleNearbyDevices.length === 0
                                ? "animate-spin [animation-duration:2.2s] text-[#B8F36B]"
                                : ""
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {visibleNearbyDevices.length === 0 ? (
                      <div className="p-6 rounded-lg bg-[#202520] border border-[#303730] text-center space-y-2.5 overflow-hidden">
                        <div className="relative w-10 h-10 flex items-center justify-center mx-auto my-2">
                          <span
                            aria-hidden="true"
                            className="dl-radar-ring absolute inset-0 rounded-full border border-[#B8F36B]/50"
                          />
                          <span
                            aria-hidden="true"
                            className="dl-radar-ring-delayed absolute inset-0 rounded-full border border-[#B8F36B]/40"
                          />
                          <div className="relative w-9 h-9 rounded-full bg-[#191D19] border border-[#B8F36B]/45 flex items-center justify-center">
                            <Wifi className="w-4 h-4 text-[#B8F36B]" />
                          </div>
                        </div>
                        <p className="text-xs font-medium text-[#F4F6F0]">
                          {publicRoomCode
                            ? `Listening in Public Room ${publicRoomCode}...`
                            : "Looking for nearby devices..."}
                        </p>
                        <p className="text-[11px] text-[#9AA297] leading-relaxed max-w-xs mx-auto">
                          Open DropLink on another phone or computer on the same Wi-Fi, join a
                          Public Room, or pair with the QR code.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                        {visibleNearbyDevices.map((dev) => {
                          const isInviting = invitingDeviceId === dev.deviceId;
                          const isDropTarget = dropTargetDeviceId === dev.deviceId;
                          return (
                            <button
                              key={dev.deviceId}
                              type="button"
                              disabled={Boolean(invitingDeviceId) || isPendingApproval}
                              onClick={() => void handleInviteDevice(dev.deviceId)}
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDropTargetDeviceId(dev.deviceId);
                              }}
                              onDragLeave={() => {
                                if (dropTargetDeviceId === dev.deviceId) {
                                  setDropTargetDeviceId(null);
                                }
                              }}
                              onDrop={(e) => handleDropOnDevice(dev.deviceId, dev.name, e)}
                              className={`w-full p-3 rounded-lg border disabled:opacity-60 flex items-center justify-between text-left transition-colors ${
                                isDropTarget
                                  ? "bg-[#B8F36B]/20 border-[#B8F36B] ring-1 ring-[#B8F36B]"
                                  : "bg-[#202520] border-[#303730] hover:border-[#B8F36B]"
                              }`}
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-8 h-8 rounded-md bg-[#191D19] border border-[#303730] flex items-center justify-center shrink-0">
                                  {isMobilePlatform(dev.platform) ? (
                                    <Smartphone className="w-4 h-4 text-[#B8F36B]" />
                                  ) : (
                                    <Laptop className="w-4 h-4 text-[#B8F36B]" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <p className="text-xs font-medium truncate">{dev.name}</p>
                                    {dev.discoverySource === "room" && (
                                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#B8F36B]/15 text-[#B8F36B] shrink-0">
                                        ROOM
                                      </span>
                                    )}
                                    {dev.discoverySource === "paired" && (
                                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#75D69A]/15 text-[#75D69A] shrink-0">
                                        SAVED
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] font-mono text-[#9AA297] uppercase">
                                    {isDropTarget
                                      ? "Drop files to send directly"
                                      : `${dev.platform} · Tap to pair or drop files`}
                                  </p>
                                </div>
                              </div>
                              <span className="text-xs font-semibold text-[#B8F36B] shrink-0 pl-3 inline-flex items-center gap-1">
                                {isDropTarget ? (
                                  "Drop"
                                ) : isInviting ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>Connecting</span>
                                  </>
                                ) : (
                                  "Connect"
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {isPendingApproval && (
                    <div className="px-3 py-2 rounded-lg bg-[#202520] border border-[#B8F36B]/30 text-xs text-[#9AA297] flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 text-[#B8F36B] animate-spin shrink-0" />
                        <span>Waiting for peer to tap Approve...</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => droplinkRuntime.disconnectSession()}
                        className="text-[#F4F6F0] underline shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </section>

                {/* Unpaired Drop Zone */}
                <section
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label="Choose or drop files to share"
                  className={`rounded-xl border-2 border-dashed p-6 sm:p-8 text-center cursor-pointer transition-colors ${
                    dragging
                      ? "border-[#B8F36B] bg-[#B8F36B]/10"
                      : "border-[#303730] bg-[#191D19] hover:border-[#424B42]"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    onChange={onFileInput}
                    className="hidden"
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    webkitdirectory=""
                    multiple
                    onChange={onFileInput}
                    className="hidden"
                  />
                  <div className="w-11 h-11 rounded-xl bg-[#202520] border border-[#303730] flex items-center justify-center mx-auto mb-3">
                    <UploadCloud className="w-5 h-5 text-[#B8F36B]" />
                  </div>
                  <p className="text-sm sm:text-base font-medium">
                    Connect to a device, then drop files or folders here to share
                  </p>
                  <p className="text-xs text-[#9AA297] mt-1.5">
                    Direct WebRTC DataChannel · DTLS encrypted · SHA-256 verified · Ctrl+V paste
                  </p>
                  <div className="mt-5 flex items-center justify-center gap-2.5 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors">
                      <Send className="w-3.5 h-3.5" />
                      <span>Choose Files</span>
                    </span>
                    {canPickFolder && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          folderInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                      >
                        <FolderUp className="w-3.5 h-3.5 text-[#B8F36B]" />
                        <span>Send Folder</span>
                      </button>
                    )}
                  </div>
                </section>
              </div>

              {/* Right Column: Pair via QR or Code */}
              <section className="md:col-span-6 lg:col-span-4 bg-[#191D19] border border-[#303730] rounded-xl p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-[#B8F36B]" />
                    <h2 className="text-sm font-semibold">Pair via QR or Code</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Scan QR</span>
                  </button>
                </div>

                {qrSourceSession?.pairingCode ? (
                  <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-center gap-4 p-4 rounded-lg bg-[#202520] border border-[#303730]">
                    {qrUrl && (
                      <div className="p-2.5 bg-[#F4F6F0] rounded-lg shrink-0">
                        <QRCodeSVG value={qrUrl} size={116} />
                      </div>
                    )}
                    <div className="space-y-2.5 min-w-0 flex-1 w-full">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] text-[#9AA297]">
                          Scan QR or enter code on other device
                        </p>
                        {ttlRemainingSec !== null && (
                          <span className="text-[11px] font-mono text-[#9AA297] tabular-nums shrink-0">
                            {formatCountdown(ttlRemainingSec)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          data-testid="pairing-code-value"
                          className="text-lg font-mono font-semibold tracking-widest text-[#B8F36B]"
                        >
                          {qrSourceSession.pairingCode}
                        </span>
                        <button
                          type="button"
                          aria-label="Copy pairing code"
                          title="Copy code"
                          onClick={() => {
                            void navigator.clipboard?.writeText(qrSourceSession.pairingCode ?? "");
                            setCopiedCode(true);
                            setTimeout(() => setCopiedCode(false), 1500);
                          }}
                          className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#424B42] transition-colors"
                        >
                          {copiedCode ? (
                            <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        {qrUrl && (
                          <button
                            type="button"
                            aria-label="Copy invite link"
                            title="Copy invite link"
                            onClick={() => {
                              void navigator.clipboard?.writeText(qrUrl);
                              setCopiedLink(true);
                              setTimeout(() => setCopiedLink(false), 1500);
                            }}
                            className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#424B42] transition-colors"
                          >
                            {copiedLink ? (
                              <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                            ) : (
                              <Link2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          currentDevice &&
                          void apiClient
                            .createSession({ deviceId: currentDevice.id, pairingMethod: "qr" })
                            .then(setQrInviteSession)
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-[#9AA297] hover:text-[#F4F6F0] underline"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>New QR code</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-5 rounded-lg bg-[#202520] border border-[#303730] text-xs text-[#9AA297] flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B8F36B]" />
                    <span>Generating QR invite...</span>
                  </div>
                )}

                <form onSubmit={(e) => void handleJoinSubmit(e)} className="flex gap-2">
                  <input
                    type="text"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                    placeholder="Enter 8-char code (e.g. 9X4K2M7P)"
                    aria-label="8-character pairing code"
                    className="flex-1 min-w-0 rounded-md bg-[#101210] border border-[#303730] px-3 py-2.5 sm:py-2 text-base sm:text-xs font-mono tracking-wider placeholder:tracking-normal placeholder:font-sans placeholder:text-[#9AA297] focus:outline-none focus:border-[#B8F36B] transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={busy || !codeInput.trim()}
                    className="px-4 py-2.5 sm:py-2 rounded-md text-xs font-semibold border border-[#303730] bg-[#202520] hover:border-[#B8F36B] disabled:opacity-50 transition-colors shrink-0"
                  >
                    {busy ? "Joining..." : "Join"}
                  </button>
                </form>
              </section>
            </div>

            {/* Keep previously received files accessible even after disconnecting */}
            {(transferList.length > 0 || receivedFiles.length > 0) && (
              <div className="grid md:grid-cols-2 gap-5">
                {transferList.length > 0 && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold">
                        Live Transfers ({transferList.length})
                      </h2>
                      {hasFinishedTransfers && (
                        <button
                          type="button"
                          onClick={() => clearFinishedTransfers()}
                          className="text-xs text-[#9AA297] hover:text-[#F4F6F0] transition-colors"
                        >
                          Clear finished
                        </button>
                      )}
                    </div>
                    <div className="space-y-2.5">
                      {transferList.map((tr) => (
                        <TransferCard
                          key={tr.transferId}
                          transfer={tr}
                          onDismiss={() => removeTransferSnapshot(tr.transferId)}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {receivedFiles.length > 0 && (
                  <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold">
                        Received Files ({receivedFiles.length})
                      </h2>
                      <div className="flex items-center gap-2 flex-wrap">
                        {downloadableReceivedCount > 1 && (
                          <>
                            {canShareAllReceived && (
                              <button
                                type="button"
                                onClick={() => void handleShareAllReceived()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                              >
                                <Share2 className="w-3 h-3 text-[#B8F36B]" />
                                <span>Share All</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={zipping}
                              onClick={() => void handleDownloadZip()}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#202520] border border-[#303730] text-[#F4F6F0] hover:border-[#B8F36B] disabled:opacity-50 transition-colors"
                            >
                              <Package className="w-3 h-3 text-[#B8F36B]" />
                              <span>{zipping ? "Zipping..." : "Download .zip"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleSaveAllReceived}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                            >
                              <Download className="w-3 h-3" />
                              <span>Save All</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => clearReceivedFiles()}
                          aria-label="Clear received files"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-[#9AA297] hover:text-[#F4F6F0] border border-[#303730] bg-[#202520] transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Clear</span>
                        </button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      {receivedFiles.map((file) => {
                        const isImage =
                          Boolean(file.downloadUrl) &&
                          (file.mimeType?.startsWith("image/") ?? false);
                        return (
                          <div
                            key={file.fileId}
                            className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              {isImage ? (
                                <img
                                  src={file.downloadUrl}
                                  alt={file.name}
                                  className="w-10 h-10 rounded-md object-cover border border-[#303730] shrink-0 bg-[#101210]"
                                />
                              ) : (
                                <div className="w-10 h-10 rounded-md bg-[#191D19] border border-[#303730] flex items-center justify-center shrink-0">
                                  {renderFileTypeIcon(file.name, file.mimeType)}
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="text-xs font-medium truncate">
                                  {file.relativePath && file.relativePath !== file.name
                                    ? file.relativePath
                                    : file.name}
                                </p>
                                <p
                                  className={`text-[11px] font-mono flex items-center gap-1 mt-0.5 tabular-nums ${
                                    file.verified ? "text-[#75D69A]" : "text-[#FF7474]"
                                  }`}
                                >
                                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  <span className="truncate">
                                    {formatBytes(file.sizeBytes)} · {file.sha256}
                                  </span>
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {isPreviewableFile(file) && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewFile(file)}
                                  aria-label={`Preview ${file.name}`}
                                  title="Preview"
                                  className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0] hover:border-[#B8F36B] transition-colors"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {canShareSingleFile(file) && (
                                <button
                                  type="button"
                                  onClick={() => void handleShareReceivedFile(file)}
                                  aria-label={`Share ${file.name}`}
                                  title="Share / Save to Photos or Files"
                                  className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#B8F36B] hover:border-[#B8F36B] transition-colors"
                                >
                                  <Share2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {file.downloadUrl && (
                                <a
                                  href={file.downloadUrl}
                                  download={file.name}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>Save</span>
                                </a>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {scannerOpen && (
        <Suspense fallback={null}>
          <QrScannerModal
            open={scannerOpen}
            onClose={() => setScannerOpen(false)}
            onDetected={handleScanDetected}
          />
        </Suspense>
      )}

      {previewFile && (
        <Suspense fallback={null}>
          <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
        </Suspense>
      )}

      {/* Add Another Device Modal (pair 2nd / 3rd+ device via QR or 8-char code while already connected) */}
      {addDeviceModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-device-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAddDeviceModalOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-[#191D19] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pb-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-[#B8F36B]" />
                <h2 id="add-device-title" className="text-sm font-semibold">
                  Connect Another Device
                </h2>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAddDeviceModalOpen(false);
                    setScannerOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Scan QR</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAddDeviceModalOpen(false)}
                  aria-label="Close add device dialog"
                  className="min-w-[34px] min-h-[34px] flex items-center justify-center p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <p className="text-xs text-[#9AA297] leading-relaxed">
              Your current connections stay active. Pair another phone or laptop with this QR code
              or enter its 8-character code below.
            </p>

            {qrSourceSession?.pairingCode ? (
              <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-lg bg-[#202520] border border-[#303730]">
                {qrUrl && (
                  <div className="p-2 bg-[#F4F6F0] rounded-lg shrink-0">
                    <QRCodeSVG value={qrUrl} size={108} />
                  </div>
                )}
                <div className="space-y-2 min-w-0 flex-1 w-full">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] text-[#9AA297]">Scan or enter code</p>
                    {ttlRemainingSec !== null && (
                      <span className="text-[11px] font-mono text-[#9AA297] tabular-nums">
                        {formatCountdown(ttlRemainingSec)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      data-testid="add-device-pairing-code"
                      className="text-lg font-mono font-semibold tracking-widest text-[#B8F36B]"
                    >
                      {qrSourceSession.pairingCode}
                    </span>
                    <button
                      type="button"
                      aria-label="Copy pairing code"
                      onClick={() => {
                        void navigator.clipboard?.writeText(qrSourceSession.pairingCode ?? "");
                        setCopiedCode(true);
                        setTimeout(() => setCopiedCode(false), 1500);
                      }}
                      className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0]"
                    >
                      {copiedCode ? (
                        <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    {qrUrl && (
                      <button
                        type="button"
                        aria-label="Copy invite link"
                        onClick={() => {
                          void navigator.clipboard?.writeText(qrUrl);
                          setCopiedLink(true);
                          setTimeout(() => setCopiedLink(false), 1500);
                        }}
                        className="p-1.5 rounded-md border border-[#303730] bg-[#191D19] text-[#9AA297] hover:text-[#F4F6F0]"
                      >
                        {copiedLink ? (
                          <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      currentDevice &&
                      void apiClient
                        .createSession({ deviceId: currentDevice.id, pairingMethod: "qr" })
                        .then(setQrInviteSession)
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-[#9AA297] hover:text-[#F4F6F0] underline"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>New QR code</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-lg bg-[#202520] border border-[#303730] text-xs text-[#9AA297] flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B8F36B]" />
                <span>Generating QR invite...</span>
              </div>
            )}

            <form onSubmit={(e) => void handleJoinSubmit(e)} className="flex gap-2">
              <input
                type="text"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder="Enter 8-char code (e.g. 9X4K2M7P)"
                aria-label="8-character pairing code"
                className="flex-1 min-w-0 rounded-md bg-[#101210] border border-[#303730] px-3 py-2.5 sm:py-2 text-base sm:text-xs font-mono tracking-wider placeholder:tracking-normal placeholder:font-sans placeholder:text-[#9AA297] focus:outline-none focus:border-[#B8F36B] transition-colors"
              />
              <button
                type="submit"
                disabled={busy || !codeInput.trim()}
                className="px-4 py-2.5 sm:py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] disabled:opacity-50 transition-colors shrink-0"
              >
                {busy ? "Joining..." : "Join"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Receiver Pairing Approval Modal */}
      {pendingPairingPrompt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pairing-prompt-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full max-w-md bg-[#202520] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl p-5 sm:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pb-6 space-y-4 shadow-2xl">
            <h2 id="pairing-prompt-title" className="text-base font-semibold">
              Accept Device Connection?
            </h2>
            <p className="text-xs text-[#9AA297] leading-relaxed">
              <strong className="text-[#F4F6F0]">{pendingPairingPrompt.peerDeviceName}</strong> (
              {pendingPairingPrompt.peerPlatform}) wants to connect and share files with you.
            </p>
            <div className="grid grid-cols-2 sm:flex sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() =>
                  void droplinkRuntime.approvePairing(
                    pendingPairingPrompt.sessionId,
                    pendingPairingPrompt.peerDeviceId,
                    false
                  )
                }
                className="px-4 py-2.5 sm:py-2 rounded-md text-xs border border-[#303730] text-[#FF7474] hover:border-[#FF7474]/60 transition-colors"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={() =>
                  void droplinkRuntime.approvePairing(
                    pendingPairingPrompt.sessionId,
                    pendingPairingPrompt.peerDeviceId,
                    true
                  )
                }
                className="px-4 py-2.5 sm:py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
              >
                Approve
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incoming File Prompt */}
      {pendingTransferPrompt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="transfer-prompt-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full max-w-md bg-[#202520] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl p-5 sm:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pb-6 space-y-4 shadow-2xl">
            <h2 id="transfer-prompt-title" className="text-base font-semibold">
              Incoming File Transfer
            </h2>
            <p className="text-xs text-[#9AA297] leading-relaxed">
              Accept{" "}
              <strong className="text-[#F4F6F0]">
                {pendingTransferPrompt.totalFiles}{" "}
                {pendingTransferPrompt.totalFiles === 1 ? "file" : "files"}
              </strong>{" "}
              ({formatBytes(pendingTransferPrompt.totalBytes)})?
            </p>
            <label className="flex items-center gap-2.5 py-1 text-xs text-[#9AA297] cursor-pointer">
              <input
                type="checkbox"
                checked={autoAcceptPromptChoice}
                onChange={(e) => setAutoAcceptPromptChoice(e.target.checked)}
                className="accent-[#B8F36B] w-4 h-4"
              />
              <span>Auto-accept future files from this device</span>
            </label>
            <div className="grid grid-cols-2 sm:flex sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setAutoAcceptPromptChoice(false);
                  pendingTransferPrompt.resolve(false);
                  setPendingTransferPrompt(null);
                }}
                className="px-4 py-2.5 sm:py-2 rounded-md text-xs border border-[#303730] text-[#FF7474] hover:border-[#FF7474]/60 transition-colors"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={() => {
                  if (autoAcceptPromptChoice) {
                    setAutoAcceptIncoming(true);
                  }
                  setAutoAcceptPromptChoice(false);
                  pendingTransferPrompt.resolve(true);
                  setPendingTransferPrompt(null);
                }}
                className="px-4 py-2.5 sm:py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
              >
                Accept &amp; Receive
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Public Room Modal (PairDrop-style cross-network room discovery) */}
      {publicRoomModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="public-room-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPublicRoomModalOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-[#191D19] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pb-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#B8F36B]" />
                <h2 id="public-room-title" className="text-sm font-semibold">
                  Public Room (Any Network)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPublicRoomModalOpen(false)}
                aria-label="Close public room dialog"
                className="min-w-[34px] min-h-[34px] flex items-center justify-center p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#9AA297] leading-relaxed">
              Share files across different Wi-Fi networks, mobile data, or VPNs. Everyone in the
              same Public Room automatically appears in your nearby list.
            </p>

            {publicRoomCode ? (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-lg bg-[#202520] border border-[#B8F36B]/40">
                  {publicRoomUrl && (
                    <div className="p-2 bg-[#F4F6F0] rounded-lg shrink-0">
                      <QRCodeSVG value={publicRoomUrl} size={104} />
                    </div>
                  )}
                  <div className="space-y-2 min-w-0 flex-1 w-full">
                    <p className="text-[11px] text-[#9AA297]">Active room code</p>
                    <div className="flex items-center gap-2">
                      <span
                        data-testid="active-public-room-code"
                        className="text-xl font-mono font-semibold tracking-widest text-[#B8F36B]"
                      >
                        {publicRoomCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(publicRoomUrl);
                          setCopiedRoomLink(true);
                          setTimeout(() => setCopiedRoomLink(false), 1800);
                          pushToast("Public Room link copied", "success");
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs border border-[#303730] bg-[#191D19] text-[#F4F6F0] hover:border-[#B8F36B]"
                      >
                        {copiedRoomLink ? (
                          <Check className="w-3.5 h-3.5 text-[#75D69A]" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedRoomLink ? "Copied" : "Copy Link"}</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-[#9AA297]">
                      Share this code or scan the QR on any device to meet in this room.
                    </p>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      droplinkRuntime.leavePublicRoom();
                      setPublicRoomModalOpen(false);
                    }}
                    className="px-4 py-2 rounded-md text-xs border border-[#303730] text-[#FF7474] hover:border-[#FF7474]/60 transition-colors"
                  >
                    Leave Room
                  </button>
                  <button
                    type="button"
                    onClick={() => setPublicRoomModalOpen(false)}
                    className="px-4 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <button
                  type="button"
                  onClick={handleCreateInstantRoom}
                  className="w-full py-2.5 px-4 rounded-lg text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors inline-flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create Instant Public Room</span>
                </button>

                <form onSubmit={handleJoinRoomSubmit} className="flex gap-2">
                  <input
                    type="text"
                    value={roomCodeDraft}
                    onChange={(e) => setRoomCodeDraft(e.target.value.toUpperCase())}
                    placeholder="Enter room code (e.g. K7M4P)"
                    aria-label="Public room code"
                    maxLength={16}
                    className="flex-1 min-w-0 rounded-md bg-[#101210] border border-[#303730] px-3 py-2.5 sm:py-2 text-base sm:text-xs font-mono tracking-wider placeholder:tracking-normal placeholder:font-sans placeholder:text-[#9AA297] focus:outline-none focus:border-[#B8F36B] transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={roomCodeDraft.trim().length < 3}
                    className="px-4 py-2.5 sm:py-2 rounded-md text-xs font-semibold border border-[#303730] bg-[#202520] hover:border-[#B8F36B] disabled:opacity-50 transition-colors shrink-0"
                  >
                    Join Room
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating Non-Blocking Toast Notifications */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-4 right-4 left-4 sm:left-auto z-50 flex flex-col items-stretch sm:items-end gap-2 pointer-events-none pb-[env(safe-area-inset-bottom)]"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`dl-toast-enter pointer-events-auto px-3.5 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3 shadow-xl max-w-sm ${
                toast.kind === "success"
                  ? "bg-[#191D19] border-[#75D69A]/50 text-[#75D69A]"
                  : toast.kind === "error"
                  ? "bg-[#191D19] border-[#FF7474]/50 text-[#FF7474]"
                  : "bg-[#191D19] border-[#303730] text-[#F4F6F0]"
              }`}
            >
              <span className="truncate">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="text-[#9AA297] hover:text-[#F4F6F0] shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Install App Instructions Modal (iOS Safari / Browsers without native prompt) */}
      {installGuideMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="install-guide-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInstallGuideMode(null);
          }}
        >
          <div className="w-full max-w-md bg-[#202520] border-t sm:border border-[#303730] rounded-t-2xl sm:rounded-xl p-5 sm:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pb-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <DropLinkLogo size={26} showWordmark={false} />
                <h2 id="install-guide-title" className="text-base font-semibold">
                  Install DropLink App
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setInstallGuideMode(null)}
                aria-label="Close install instructions"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center p-1.5 rounded-md border border-[#303730] text-[#9AA297] hover:text-[#F4F6F0]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {installGuideMode === "ios" ? (
              <ol className="text-xs text-[#9AA297] space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Tap the <strong className="text-[#F4F6F0]">Share</strong> button at the bottom of
                  Safari.
                </li>
                <li>
                  Scroll down and tap{" "}
                  <strong className="text-[#F4F6F0]">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="text-[#F4F6F0]">Add</strong> to launch DropLink as a
                  full-screen app.
                </li>
              </ol>
            ) : (
              <ol className="text-xs text-[#9AA297] space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Open your browser menu (<strong className="text-[#F4F6F0]">⋮</strong> in Chrome or{" "}
                  <strong className="text-[#F4F6F0]">⋯</strong> in Edge).
                </li>
                <li>
                  Select <strong className="text-[#F4F6F0]">Install app</strong> or{" "}
                  <strong className="text-[#F4F6F0]">Add to Home screen</strong>.
                </li>
                <li>
                  Once installed on Android, DropLink also appears in your phone&apos;s{" "}
                  <strong className="text-[#F4F6F0]">Share menu</strong> for 1-tap photo &amp; file
                  transfers.
                </li>
              </ol>
            )}
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setInstallGuideMode(null)}
                className="w-full sm:w-auto px-4 py-2.5 sm:py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] transition-colors"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
