let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === "suspended") {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function playToneSequence(notes: Array<{ freq: number; delaySec: number; durationSec: number }>): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.delaySec);

      gain.gain.setValueAtTime(0.0001, now + note.delaySec);
      gain.gain.exponentialRampToValueAtTime(0.06, now + note.delaySec + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.delaySec + note.durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.delaySec);
      osc.stop(now + note.delaySec + note.durationSec + 0.02);
    }
  } catch {
    // Ignore autoplay or AudioContext restrictions
  }
}

export function playConnectedChime(): void {
  playToneSequence([
    { freq: 523.25, delaySec: 0, durationSec: 0.12 },
    { freq: 659.25, delaySec: 0.08, durationSec: 0.16 },
  ]);
}

export function playReceiveChime(): void {
  playToneSequence([
    { freq: 587.33, delaySec: 0, durationSec: 0.11 },
    { freq: 880.0, delaySec: 0.07, durationSec: 0.18 },
  ]);
}

export function playBeamChime(): void {
  playToneSequence([{ freq: 740.0, delaySec: 0, durationSec: 0.12 }]);
}
