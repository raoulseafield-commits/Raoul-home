import { useEffect, useRef, useState } from "react";
import { loadReader, parseDisc, parseLicence, parsePass, type Barcode, type Disc, type Licence } from "./scan";

type Props =
  | { kind: "disc"; onResult: (d: Disc, photo: File | null) => void }
  | { kind: "licence"; onResult: (l: Licence, photo: File | null) => void }
  | { kind: "pass"; onResult: (text: string) => void };

const AIM = {
  disc: "Hold the phone over the barcode on the licence disc in the windscreen.",
  licence: "Hold the barcode on the back of the card inside the frame, about a hand's width away. Keep it flat and out of glare.",
  pass: "Hold the phone over the square code on the resident's phone or the worker's card.",
};
const SLOW = {
  disc: "Still looking. Move closer and hold steady.",
  licence: "Still looking. Fill the frame with the barcode, tilt the card to lose the glare, or use a photo instead.",
  pass: "Still looking. Move closer, and ask them to turn the screen brightness up.",
};
const WRONG = {
  disc: "That barcode is not a vehicle licence disc.",
  licence: "That barcode is not a South African driver's licence.",
  pass: "That is not a Jenny's Place pass.",
};

/** Live camera view that reads a licence disc or a driver's licence barcode. */
export default function Scanner(props: Props) {
  const { kind } = props;
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"starting" | "scanning" | "no-camera">("starting");
  const [hint, setHint] = useState<string | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null); // null: this phone has no torch control
  const track = useRef<MediaStreamTrack | null>(null);
  const onResult = useRef(props.onResult);
  onResult.current = props.onResult;

  /** The first barcode of the right kind, or null (with a hint about what was seen instead). */
  function match(codes: Barcode[]): Disc | Licence | string | null {
    for (const code of codes) {
      const parsed = kind === "disc" ? parseDisc(code.text) : kind === "pass" ? parsePass(code.text) : parseLicence(code.bytes);
      if (parsed) return parsed;
    }
    // The size helps tell a different barcode from a card the reader could not unwrap.
    if (codes.length) setHint(kind === "licence" ? `${WRONG.licence} (Read ${codes[0].bytes.length} characters.)` : WRONG[kind]);
    return null;
  }
  /** Hands back what was read, with the picture it was read from. */
  function deliver(parsed: Disc | Licence | string, photo: File | null) {
    navigator.vibrate?.(120);
    (onResult.current as (r: Disc | Licence | string, photo: File | null) => void)(parsed, photo);
  }

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer = 0;
    (async () => {
      try {
        const [read, media] = await Promise.all([
          loadReader(),
          navigator.mediaDevices.getUserMedia({
            audio: false,
            // The card's barcode is very fine, so ask for the sharpest picture the phone offers.
            video: kind === "licence"
              ? { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } }
              : { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          }),
        ]);
        stream = media;
        const cam = media.getVideoTracks()[0];
        track.current = cam;
        try {
          // Not every phone offers these; each is tried on its own and skipped if refused.
          const caps = (cam.getCapabilities?.() ?? {}) as { focusMode?: string[]; zoom?: { min: number; max: number }; torch?: boolean };
          if (caps.focusMode?.includes("continuous")) await cam.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
          // A little zoom lets the guard hold the card far enough away for the lens to focus.
          if (kind === "licence" && caps.zoom && caps.zoom.max >= 2) await cam.applyConstraints({ advanced: [{ zoom: Math.max(caps.zoom.min, 2) } as MediaTrackConstraintSet] }).catch(() => {});
          if (caps.torch) setTorch(false);
        } catch { /* plain camera */ }
        if (stopped || !video.current) return media.getTracks().forEach((t) => t.stop());
        video.current.srcObject = media;
        await video.current.play();
        setState("scanning");
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        let attempt = 0;
        const started = Date.now();
        const tick = async () => {
          if (stopped) return;
          const v = video.current;
          if (v && v.videoWidth) {
            // Read only the part of the picture that is on screen, at full sharpness.
            const shown = v.clientWidth && v.clientHeight ? v.clientWidth / v.clientHeight : 4 / 3;
            let w = v.videoWidth, h = v.videoHeight;
            if (w / h > shown) w = Math.round(h * shown); else h = Math.round(w / shown);
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) / 2, w, h, 0, 0, w, h);
            try {
              const got = match(await read(ctx.getImageData(0, 0, w, h), attempt++));
              if (got) {
                const blob = kind === "pass" ? null : await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
                return deliver(got, blob && new File([blob], `${kind}.jpg`, { type: "image/jpeg" }));
              }
            } catch { /* unreadable frame, try the next one */ }
            if (Date.now() - started > 12000) setHint((now) => now ?? SLOW[kind]);
          }
          timer = window.setTimeout(tick, 120);
        };
        tick();
      } catch {
        if (!stopped) setState("no-camera");
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  async function flipTorch() {
    const on = !torch;
    try {
      await track.current?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      setTorch(on);
    } catch { setTorch(null); }
  }

  async function fromPhoto(picked: File | undefined) {
    if (!picked) return;
    setHint("Reading the photo…");
    try {
      // keep our own copy: the picker is cleared straight after, and the photo is saved with the visit later
      const file = new File([await picked.arrayBuffer()], picked.name, { type: picked.type || "image/jpeg" });
      const read = await loadReader();
      const got = match(await read(file)) ?? match(await read(file, 1));
      if (got) deliver(got, file);
      else setHint((h) => (h === "Reading the photo…" ? "No barcode found in that photo. Get closer and keep it sharp." : h));
    } catch {
      setHint("The photo could not be read.");
    }
  }

  return (
    <div className="scanner">
      <div className={"scanner-view " + state}>
        <video ref={video} playsInline muted />
        {state === "scanning" && <div className="scanner-frame" aria-hidden="true" />}
        {state === "starting" && <p>Starting the camera…</p>}
        {state === "no-camera" && <p>The camera is not available. Allow camera access for this app, or use a photo.</p>}
      </div>
      <p className="muted small">{AIM[kind]}</p>
      {hint && <p className="error" role="alert">{hint}</p>}
      {torch !== null && state === "scanning" && (
        <button type="button" className="btn plain" aria-pressed={torch} onClick={flipTorch}>{torch ? "Turn the light off" : "Turn the light on"}</button>
      )}
      <label className="btn plain file-btn">
        <input type="file" accept="image/*" capture="environment" aria-label={`Photo of the ${kind === "disc" ? "licence disc barcode" : kind === "pass" ? "pass" : "driver's licence barcode"}`}
          onChange={(e) => { fromPhoto(e.target.files?.[0]); e.target.value = ""; }} />
        Use a photo instead
      </label>
    </div>
  );
}
