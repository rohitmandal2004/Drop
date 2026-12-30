import { useCallback, useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const SHARE_CACHE = "droplink-share-intake-v1";

export interface SharedIntakePayload {
  files: File[];
  text: string | null;
}

export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  const isSecureOrLocal =
    window.location.protocol === "https:" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";
  if (!isSecureOrLocal) return;

  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}

export async function consumeSharedIntake(): Promise<SharedIntakePayload | null> {
  if (typeof window === "undefined" || !("caches" in window)) {
    return null;
  }
  try {
    const cache = await caches.open(SHARE_CACHE);
    const metaRes = await cache.match("/_shared/meta.json");
    if (!metaRes) return null;

    const meta = (await metaRes.json()) as {
      title?: string;
      text?: string;
      url?: string;
      files?: Array<{ key: string; name: string; type: string }>;
    };

    const files: File[] = [];
    for (const f of meta.files ?? []) {
      const fileRes = await cache.match(f.key);
      if (!fileRes) continue;
      const blob = await fileRes.blob();
      files.push(
        new File([blob], f.name || "shared-file", {
          type: f.type || blob.type || "application/octet-stream",
        })
      );
    }

    const parts = [meta.title, meta.text, meta.url]
      .map((s) => (s ?? "").trim())
      .filter(Boolean);
    const uniqueParts = Array.from(new Set(parts));
    const text = uniqueParts.length > 0 ? uniqueParts.join("\n") : null;

    await caches.delete(SHARE_CACHE);
    if (files.length === 0 && !text) return null;
    return { files, text };
  } catch {
    return null;
  }
}

function detectStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const mq = window.matchMedia?.("(display-mode: standalone)").matches ?? false;
  const nav = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return mq || nav;
}

function detectIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(detectStandalone);
  const isIos = detectIos();

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };
    const mq = window.matchMedia?.("(display-mode: standalone)");
    const onDisplayChange = (ev: MediaQueryListEvent) => {
      setIsStandalone(ev.matches);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    mq?.addEventListener?.("change", onDisplayChange);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      mq?.removeEventListener?.("change", onDisplayChange);
    };
  }, []);

  const triggerInstall = useCallback(async (): Promise<
    "accepted" | "dismissed" | "ios-guide" | "manual-guide"
  > => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      return choice.outcome;
    }
    return isIos ? "ios-guide" : "manual-guide";
  }, [deferredPrompt, isIos]);

  return {
    isStandalone,
    isIos,
    hasNativePrompt: Boolean(deferredPrompt),
    triggerInstall,
  };
}
