// The sound of the gate ringing. Phones only allow sound after the person
// has touched the page, so the first touch anywhere unlocks it.
let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  ctx ??= new Ctor();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

export function unlockSound() {
  const wake = () => { audio(); };
  window.addEventListener("pointerdown", wake, { passive: true });
  window.addEventListener("keydown", wake);
  return () => { window.removeEventListener("pointerdown", wake); window.removeEventListener("keydown", wake); };
}

function tone(c: AudioContext, at: number, seconds: number, a: number, b: number) {
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(0.5, at + 0.02);
  gain.gain.setValueAtTime(0.5, at + seconds - 0.03);
  gain.gain.linearRampToValueAtTime(0, at + seconds);
  gain.connect(c.destination);
  for (const f of [a, b]) {
    const o = c.createOscillator();
    o.frequency.value = f;
    o.connect(gain);
    o.start(at);
    o.stop(at + seconds);
  }
}

/** One short chime: a visitor is waiting. */
export function chime() {
  const c = audio();
  if (!c) return;
  tone(c, c.currentTime, 0.18, 880, 1320);
  tone(c, c.currentTime + 0.24, 0.3, 660, 990);
}

/** Rings like a phone until the returned function is called. */
export function ring(): () => void {
  const burst = () => {
    const c = audio();
    if (c) { tone(c, c.currentTime, 0.4, 400, 450); tone(c, c.currentTime + 0.6, 0.4, 400, 450); }
    navigator.vibrate?.([400, 200, 400]);
  };
  burst();
  const timer = setInterval(burst, 3000);
  return () => { clearInterval(timer); navigator.vibrate?.(0); };
}
