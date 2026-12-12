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

// Phone speakers are weak below about 800 Hz, so the ring sits well above
// that and uses a square wave, which sounds much louder than a pure tone.
function tone(c: AudioContext, at: number, seconds: number, a: number, b: number) {
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(1, at + 0.01);
  gain.gain.setValueAtTime(1, at + seconds - 0.02);
  gain.gain.linearRampToValueAtTime(0, at + seconds);
  const limit = c.createDynamicsCompressor(); // full volume without crackle
  gain.connect(limit).connect(c.destination);
  for (const f of [a, b]) {
    const o = c.createOscillator();
    o.type = "square";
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
  tone(c, c.currentTime, 0.2, 1175, 1760);
  tone(c, c.currentTime + 0.26, 0.2, 1175, 1760);
  tone(c, c.currentTime + 0.52, 0.4, 1568, 2350);
}

/** Rings like a phone until the returned function is called. */
export function ring(): () => void {
  const burst = () => {
    const c = audio();
    if (c) {
      // a fast warble for a second, like a phone ringing
      for (let i = 0; i < 10; i++) tone(c, c.currentTime + i * 0.1, 0.1, i % 2 ? 1400 : 1050, i % 2 ? 2800 : 2100);
    }
    navigator.vibrate?.([1000, 300, 600]);
  };
  burst();
  const timer = setInterval(burst, 2000);
  return () => { clearInterval(timer); navigator.vibrate?.(0); };
}
