// Scannable passes for residents and workers, and the photo the guard
// checks the holder's face against.
import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { call, supabase } from "./supabase";
import { compressImage } from "./lib";
import { Btn, Sheet, useToast } from "./ui";

/** A QR code drawn as crisp squares at any size. */
export function Qr({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 2},${r + 2}h1v1h-1z`;
    return { size: n + 4, path: d };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#0f1a2a" />
    </svg>
  );
}

/** Saves what is drawn in a QR code as a picture, with the name under it. */
async function savePicture(svg: SVGSVGElement, title: string, line: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 800; canvas.height = 980;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 800, 980);
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await img.decode();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 40, 40, 720, 720);
  ctx.fillStyle = "#0f1a2a";
  ctx.textAlign = "center";
  ctx.font = "600 52px system-ui, sans-serif";
  ctx.fillText(title, 400, 850, 740);
  ctx.font = "34px system-ui, sans-serif";
  ctx.fillText(line, 400, 915, 740);
  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = `${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-gate-card.png`;
  a.click();
}

// ---------------------------------------------------------------- photos

export const facePath = (kind: "tenant" | "worker", id: string) => `${kind}/${id}.jpg`;

/** A short-lived link to someone's photo, or null if there is none on file. */
function useFace(path: string, version = 0) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setUrl(undefined);
    supabase.storage.from("faces").createSignedUrl(path, 300).then(({ data }) => { if (live) setUrl(data?.signedUrl ?? null); });
    return () => { live = false; };
  }, [path, version]);
  return url;
}

/** The photo the guard compares with the person in front of them. */
export function Face({ path, name, version }: { path: string; name: string; version?: number }) {
  const url = useFace(path, version);
  if (url === undefined) return <div className="face empty">Loading photo…</div>;
  if (url === null) return <div className="face empty">No photo on file</div>;
  return <img className="face" src={url} alt={`Photo of ${name}`} />;
}

/** The administrator takes or replaces someone's photo. */
export function FaceEditor({ kind, id, name }: { kind: "tenant" | "worker"; id: string; name: string }) {
  const toast = useToast();
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const path = facePath(kind, id);
  async function save(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const { error } = await supabase.storage.from("faces").upload(path, await compressImage(file), { contentType: "image/jpeg", upsert: true });
      if (error) throw new Error("The photo did not save. Try again.");
      setVersion((v) => v + 1);
      toast("Photo saved. The guard sees it when the pass is scanned.");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="face-edit">
      <Face path={path} name={name} version={version} />
      <div className="grow">
        <strong>Photo for the gate</strong>
        <span className="muted">The guard checks this face when the pass is scanned.</span>
        <label className={"btn plain file-btn" + (busy ? " disabled" : "")}>
          <input type="file" accept="image/*" capture="user" disabled={busy} aria-label={`Photo of ${name}`}
            onChange={(e) => { save(e.target.files?.[0]); e.target.value = ""; }} />
          {busy ? "Saving…" : "Take or choose a photo"}
        </label>
        <Btn kind="quiet" onClick={async () => {
          const { error } = await supabase.storage.from("faces").remove([path]);
          if (error) throw new Error("The photo could not be removed.");
          setVersion((v) => v + 1);
        }}>Remove photo</Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the passes

/** A resident's own pass, shown to the guard at the gate. */
export function ResidentPass({ name, unit, onClose }: { name: string; unit?: string; onClose: () => void }) {
  const toast = useToast();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = (renew: boolean) => call<string>("my_pass", { p_renew: renew }).then(setText, (e) => setError((e as Error).message));
  useEffect(() => { load(false); }, []);
  // keep the screen bright and awake while the guard scans
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<typeof lock> } }).wakeLock?.request("screen").then((l) => { lock = l; }, () => {});
    return () => { lock?.release().catch(() => {}); };
  }, []);
  return (
    <Sheet title="My resident pass" onClose={onClose}>
      {error && <p className="error" role="alert">{error}</p>}
      {text ? <Qr text={text} label="Your resident pass" /> : !error && <p className="muted center">Loading…</p>}
      <p className="pass-name"><strong>{name}</strong>{unit && <span>Unit {unit}</span>}</p>
      <p className="muted center">Show this to the guard. It proves you live here, so you do not need a code. Do not send it to anyone.</p>
      <Btn kind="quiet" onClick={async () => { setText(null); await load(true); toast("New pass made. The old one no longer works."); }}>
        Make a new pass
      </Btn>
    </Sheet>
  );
}

/** A worker's card, which the administrator saves and sends or prints. */
export function WorkerCard({ workerId, name, line }: { workerId: string; name: string; line: string }) {
  const toast = useToast();
  const [text, setText] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  if (!text) {
    return <Btn onClick={async () => setText(await call<string>("admin_worker_pass", { p_worker_id: workerId, p_renew: false }))}>Show gate card</Btn>;
  }
  return (
    <div className="card worker-card" ref={box}>
      <Qr text={text} label={`Gate card for ${name}`} />
      <p className="pass-name"><strong>{name}</strong><span>{line}</span></p>
      <p className="muted center">The guard scans this instead of typing the code. It follows the same working days.</p>
      <Btn kind="primary" onClick={() => savePicture(box.current!.querySelector("svg")!, name, `Jenny's Place · ${line}`)}>Save as a picture</Btn>
      <Btn kind="quiet" onClick={async () => {
        setText(await call<string>("admin_worker_pass", { p_worker_id: workerId, p_renew: true }));
        toast("New card made. The old one no longer works.");
      }}>Make a new card</Btn>
    </div>
  );
}
