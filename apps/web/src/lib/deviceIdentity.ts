import type { DevicePlatform } from "@droplink/shared-types";

const FINGERPRINT_KEY = "droplink.device_fingerprint";
const DEVICE_NAME_KEY = "droplink.device_name";

/**
 * Generates an RFC 4122 v4 UUID safely across both HTTPS/localhost and plain HTTP LAN contexts
 * (where `crypto.randomUUID` is unavailable on iOS/macOS Safari and mobile browsers).
 */
export function safeRandomUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports Macintosh in UA with multi-touch support
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android/i.test(navigator.userAgent);
}

export function isMobilePlatform(platform?: string | null): boolean {
  return platform === "android" || platform === "ios";
}

export function supportsFolderPicker(): boolean {
  if (typeof document === "undefined") return false;
  // iOS Safari and most Android browsers do not reliably support `webkitdirectory`
  if (isIosDevice() || isAndroidDevice()) return false;
  const input = document.createElement("input");
  return "webkitdirectory" in input;
}

export function supportsNativeFileShare(): boolean {
  if (typeof navigator === "undefined") return false;
  return typeof navigator.share === "function" && typeof navigator.canShare === "function";
}

export function getOrCreateDeviceFingerprint(): string {
  try {
    const existing =
      localStorage.getItem(FINGERPRINT_KEY) ?? sessionStorage.getItem(FINGERPRINT_KEY);
    if (existing && existing.length >= 16) {
      localStorage.setItem(FINGERPRINT_KEY, existing);
      return existing;
    }
  } catch {
    // Storage may be restricted in private browsing
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const fp = `web-${hex}`;
  try {
    localStorage.setItem(FINGERPRINT_KEY, fp);
  } catch {
    // ignore
  }
  return fp;
}

export function detectDevicePlatform(): DevicePlatform {
  if (typeof navigator === "undefined") return "web";
  const ua = navigator.userAgent;
  if (isIosDevice()) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  return "web";
}

export function getDefaultDeviceName(): string {
  try {
    const saved = localStorage.getItem(DEVICE_NAME_KEY);
    if (saved) return saved;
  } catch {
    // ignore
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  let browser = "Browser";
  if (ua.includes("Edg") || ua.includes("EdgiOS") || ua.includes("EdgA")) browser = "Edge";
  else if (ua.includes("CriOS") || ua.includes("Chrome")) browser = "Chrome";
  else if (ua.includes("FxiOS") || ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Safari")) browser = "Safari";

  const os = isIosDevice()
    ? /iPad/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1)
      ? "iPad"
      : "iPhone"
    : /Android/i.test(ua)
    ? "Android"
    : /Windows/i.test(ua)
    ? "Windows"
    : /Macintosh|Mac OS X/i.test(ua)
    ? "macOS"
    : "Web";

  const name = `${os} ${browser}`;
  try {
    localStorage.setItem(DEVICE_NAME_KEY, name);
  } catch {
    // ignore
  }
  return name;
}

export function setSavedDeviceName(name: string): void {
  try {
    localStorage.setItem(DEVICE_NAME_KEY, name.trim());
  } catch {
    // ignore
  }
}
