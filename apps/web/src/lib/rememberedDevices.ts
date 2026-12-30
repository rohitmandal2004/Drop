export interface RememberedDevice {
  pairKey: string;
  peerDeviceId: string;
  peerName: string;
  peerPlatform: string;
  pairedAt: string;
}

const STORAGE_KEY = "droplink.remembered_devices.v1";
const MAX_REMEMBERED = 20;

export function loadRememberedDevices(): RememberedDevice[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RememberedDevice =>
          Boolean(
            item &&
              typeof item === "object" &&
              typeof (item as RememberedDevice).pairKey === "string" &&
              typeof (item as RememberedDevice).peerDeviceId === "string" &&
              typeof (item as RememberedDevice).peerName === "string"
          )
      )
      .slice(0, MAX_REMEMBERED);
  } catch {
    return [];
  }
}

export function saveRememberedDevice(entry: RememberedDevice): RememberedDevice[] {
  const existing = loadRememberedDevices();
  const filtered = existing.filter(
    (item) => item.pairKey !== entry.pairKey && item.peerDeviceId !== entry.peerDeviceId
  );
  const next = [entry, ...filtered].slice(0, MAX_REMEMBERED);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function removeRememberedDevice(pairKey: string): RememberedDevice[] {
  const next = loadRememberedDevices().filter((item) => item.pairKey !== pairKey);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function generatePairKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function generatePublicRoomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}
