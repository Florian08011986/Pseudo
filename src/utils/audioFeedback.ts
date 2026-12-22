export type FeedbackToneKind = 'process' | 'save' | 'copy';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playFeedbackTone(kind: FeedbackToneKind, volumePercent: number): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const gainLevel = Math.max(0.01, Math.min(1, volumePercent / 100)) * 0.14;
    const now = ctx.currentTime;

    const notes: Record<FeedbackToneKind, { freq: number; duration: number; delay: number }[]> = {
      process: [{ freq: 587.33, duration: 0.09, delay: 0 }],
      copy: [{ freq: 698.46, duration: 0.08, delay: 0 }],
      save: [
        { freq: 523.25, duration: 0.08, delay: 0 },
        { freq: 783.99, duration: 0.12, delay: 0.08 },
      ],
    };

    for (const note of notes[kind]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.delay);
      gain.gain.setValueAtTime(0.0001, now + note.delay);
      gain.gain.exponentialRampToValueAtTime(gainLevel, now + note.delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.delay + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.delay);
      osc.stop(now + note.delay + note.duration + 0.02);
    }
  } catch {
    // Ignore audio errors on restricted browsers
  }
}

export function speakOutputText(text: string, volumePercent: number): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) {
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'de-DE';
    utterance.volume = Math.max(0.1, Math.min(1, volumePercent / 100));
    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore speech synthesis errors
  }
}

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}
