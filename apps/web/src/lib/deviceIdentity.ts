import type { DevicePlatform } from "@droplink/shared-types";

const FINGERPRINT_KEY = "droplink.device_fingerprint";
const DEVICE_NAME_KEY = "droplink.device_name";

export function getOrCreateDeviceFingerprint(): string {
  const existing =
    localStorage.getItem(FINGERPRINT_KEY) ?? sessionStorage.getItem(FINGERPRINT_KEY);
  if (existing && existing.length >= 16) {
    localStorage.setItem(FINGERPRINT_KEY, existing);
    return existing;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const fp = `web-${hex}`;
  localStorage.setItem(FINGERPRINT_KEY, fp);
  return fp;
}

export function detectDevicePlatform(): DevicePlatform {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/Windows/i.test(ua)) return "windows";
  return "web";
}

export function getDefaultDeviceName(): string {
  const saved = localStorage.getItem(DEVICE_NAME_KEY);
  if (saved) return saved;
  const ua = navigator.userAgent;
  let browser = "Browser";
  if (ua.includes("Edg")) browser = "Edge";
  else if (ua.includes("Chrome")) browser = "Chrome";
  else if (ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Safari")) browser = "Safari";

  const os = /Android/i.test(ua)
    ? "Android"
    : /iPhone|iPad/i.test(ua)
    ? "iOS"
    : /Windows/i.test(ua)
    ? "Windows"
    : /Mac/i.test(ua)
    ? "macOS"
    : "Web";

  const name = `${os} ${browser}`;
  localStorage.setItem(DEVICE_NAME_KEY, name);
  return name;
}

export function setSavedDeviceName(name: string): void {
  localStorage.setItem(DEVICE_NAME_KEY, name.trim());
}
