import type { IceServerConfig } from "@droplink/shared-types";

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPublicIpv4(ip: string): boolean {
  const m = IPV4_REGEX.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a >= 224) return false;
  return true;
}

function probeStunIpv4(iceServers: IceServerConfig[], timeoutMs: number): Promise<string | null> {
  if (typeof RTCPeerConnection === "undefined" || iceServers.length === 0) {
    return Promise.resolve(null);
  }

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let pc: RTCPeerConnection | null = null;

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (pc) {
        try {
          pc.close();
        } catch {
          // ignore
        }
        pc = null;
      }
      resolve(value);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);

    try {
      pc = new RTCPeerConnection({ iceServers: iceServers as RTCIceServer[] });
      pc.createDataChannel("hint-probe");
      pc.onicecandidate = (ev) => {
        const cand = ev.candidate?.candidate;
        if (!cand) return;
        const parts = cand.split(" ");
        const ip = parts[4];
        if (ip && isPublicIpv4(ip)) {
          finish(ip);
        }
      };
      void pc
        .createOffer()
        .then((offer) => pc?.setLocalDescription(offer))
        .catch(() => finish(null));
    } catch {
      finish(null);
    }
  });
}

async function fetchPublicIpv4Fallback(timeoutMs: number): Promise<string | null> {
  if (
    typeof window === "undefined" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1"
  ) {
    return null;
  }
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch("https://api4.ipify.org?format=json", {
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { ip?: string };
      return data.ip && isPublicIpv4(data.ip) ? data.ip : null;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Resolves the router's public IPv4 address using STUN + an IPv4-only fallback so
 * dual-stack devices (e.g. Android on IPv6 + Laptop on IPv4) on the same Wi-Fi
 * automatically appear in each other's Same-Wi-Fi dashboard.
 */
export async function discoverPublicIpv4Hint(
  iceServers: IceServerConfig[],
  timeoutMs = 2000
): Promise<string | null> {
  const requireValue = async (p: Promise<string | null>): Promise<string> => {
    const val = await p;
    if (!val) throw new Error("no-ip");
    return val;
  };

  try {
    return await Promise.any([
      requireValue(probeStunIpv4(iceServers, timeoutMs)),
      requireValue(fetchPublicIpv4Fallback(timeoutMs)),
    ]);
  } catch {
    return null;
  }
}
