import { useEffect, useRef, useState } from "react";
import { loadReader, parseDisc, parseLicence, type Barcode, type Disc, type Licence } from "./scan";

type Props =
  | { kind: "disc"; onResult: (d: Disc) => void }
  | { kind: "licence"; onResult: (l: Licence) => void };

const AIM = {
  disc: "Hold the phone over the barcode on the licence disc in the windscreen.",
  licence: "Hold the phone over the barcode on the back of the driver's licence card.",
};
const WRONG = {
  disc: "That barcode is not a vehicle licence disc.",
  licence: "That barcode is not a South African driver's licence.",
};

/** Live camera view that reads a licence disc or a driver's licence barcode. */
export default function Scanner(props: Props) {
  const { kind } = props;
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"starting" | "scanning" | "no-camera">("starting");
  const [hint, setHint] = useState<string | null>(null);
  const onResult = useRef(props.onResult);
  onResult.current = props.onResult;

  function accept(codes: Barcode[]): boolean {
    for (const code of codes) {
      const parsed = kind === "disc" ? parseDisc(code.text) : parseLicence(code.bytes);
      if (parsed) {
        navigator.vibrate?.(120);
        (onResult.current as (r: Disc | Licence) => void)(parsed);
        return true;
      }
    }
    if (codes.length) setHint(WRONG[kind]);
    return false;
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
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          }),
        ]);
        stream = media;
        if (stopped || !video.current) return media.getTracks().forEach((t) => t.stop());
        video.current.srcObject = media;
        await video.current.play();
        setState("scanning");
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const tick = async () => {
          if (stopped) return;
          const v = video.current;
          if (v && v.videoWidth) {
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            ctx.drawImage(v, 0, 0);
            try {
              if (accept(await read(ctx.getImageData(0, 0, canvas.width, canvas.height)))) return;
            } catch { /* unreadable frame, try the next one */ }
          }
          timer = window.setTimeout(tick, 200);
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

  async function fromPhoto(file: File | undefined) {
    if (!file) return;
    setHint("Reading the photo…");
    try {
      const read = await loadReader();
      if (!accept(await read(file))) setHint((h) => (h === "Reading the photo…" ? "No barcode found in that photo. Get closer and keep it sharp." : h));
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
      <label className="btn plain file-btn">
        <input type="file" accept="image/*" capture="environment" aria-label={`Photo of the ${kind === "disc" ? "licence disc" : "driver's licence"} barcode`}
          onChange={(e) => { fromPhoto(e.target.files?.[0]); e.target.value = ""; }} />
        Use a photo instead
      </label>
    </div>
  );
}
