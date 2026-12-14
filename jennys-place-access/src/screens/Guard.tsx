import { useEffect, useMemo, useRef, useState } from "react";
import { call, invoke, supabase, type Incident, type Notice, type Profile, type Unit, type Vehicle, type Visit } from "../supabase";
import { byLabel, fmtDate, fmtTime, minutesAgo, uploadVisitPhotos, useLive } from "../lib";
import { APPROVAL_LABEL, BOOKING_LABEL, Btn, CATEGORY_LABEL, DAY_NAMES, Empty, Field, Sheet, Shell, StatusPill, useToast } from "../ui";
import { Messages } from "./Tenant";
import Scanner from "../Scanner";
import { Face } from "../Pass";
import { CallFromGate } from "../GateCall";

type CodeInfo = {
  ok: boolean; reason?: string; direction?: "in" | "out"; kind?: "pass" | "worker"; category?: string;
  service?: string | null; unit_label?: string | null; name?: string; visitor_phone?: string | null;
  vehicle_plate?: string | null; tenant_name?: string | null; days?: number[];
  booking?: string; max_people?: number; uses?: number;
  inside?: { visit_id: string; name: string; vehicle_plate: string | null; on_foot: boolean; entry_at: string }[];
};
type Capture = {
  onFoot: boolean; plate: string; vehicleDesc: string; discScanned: boolean; discExpiry: string | null;
  idNumber: string; licenceNumber: string; scannedName: string; licenceScanned: boolean;
  phone: string; discPhoto: File | null; licencePhoto: File | null; carPhoto: File | null;
};
const emptyCapture = (onFoot: boolean): Capture => ({
  onFoot, plate: "", vehicleDesc: "", discScanned: false, discExpiry: null, idNumber: "", licenceNumber: "",
  scannedName: "", licenceScanned: false, phone: "", discPhoto: null, licencePhoto: null, carPhoto: null,
});
const photosOf = (c: Capture) => ({ disc: c.discPhoto, licence: c.licencePhoto, car: c.carPhoto });
const captureArgs = (c: Capture) => ({
  on_foot: c.onFoot, plate: c.plate, vehicle_desc: c.vehicleDesc, disc_scanned: c.discScanned,
  id_number: c.idNumber, licence_number: c.licenceNumber, scanned_name: c.scannedName,
  licence_scanned: c.licenceScanned, phone: c.phone,
});
const PURPOSES = ["Visit", "Delivery", "Contractor", "Other"];

function codeError(res: CodeInfo): string {
  switch (res.reason) {
    case "not_found": return "No such code. Check the number with the visitor.";
    case "not_yet_valid": return "This code is not valid yet.";
    case "expired": return "This code has expired.";
    case "locked": return "Too many wrong codes. Code entry is locked for 10 minutes. Phone the tenant instead.";
    case "worker_inactive": return `${res.name ?? "This worker"} has been deactivated by the administrator. Do not let them in.`;
    case "not_today": return `${res.name ?? "This worker"} is not booked for today. Their days are ${(res.days ?? []).map((d) => DAY_NAMES[d - 1]).join(", ")}.`;
    case "already_inside": return `${res.name ?? "This person"} is already signed in. Use Leaving to sign them out.`;
    case "not_inside": return `${res.name ?? "This person"} is not signed in, so cannot be signed out.`;
    case "walking_code": return "This is a walking code. It cannot be used for a vehicle.";
    case "vehicle_code": return "This code is for a visitor in a vehicle. Scan the licence disc and driver's licence.";
    default: return "That code cannot be used.";
  }
}

type GateData = {
  units: Unit[]; visits: Visit[]; tenants: Pick<Profile, "full_name" | "phone" | "unit_id">[];
  expected: { category: string; service: string | null; unit_label: string | null; visitor_name: string; vehicle_plate: string | null; valid_until: string | null; booking: string; people_left: number }[];
  vehicles: Vehicle[]; sos: Incident[]; notices: Notice[];
};

export default function Guard({ profile, onSignOut }: { profile: Profile; onSignOut: () => void }) {
  const [tab, setTab] = useState("gate");
  const { data, refresh } = useLive<GateData>(async () => {
    const [units, visits, tenants, expected, vehicles, sos, notices] = await Promise.all([
      supabase.from("units").select("*").eq("active", true),
      supabase.from("visits").select("*").order("created_at", { ascending: false }).limit(300),
      supabase.from("profiles").select("full_name,phone,unit_id").eq("role", "tenant"),
      supabase.rpc("guard_expected"),
      supabase.from("vehicles").select("*"),
      supabase.from("incidents").select("*").eq("kind", "sos").is("ack_at", null).order("created_at"),
      supabase.from("notices").select("*").order("created_at", { ascending: false }).limit(20),
    ]);
    const failed = [units, visits, tenants, expected, vehicles, sos, notices].find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);
    return {
      units: (units.data as Unit[]).sort(byLabel), visits: visits.data as Visit[],
      tenants: tenants.data as GateData["tenants"], expected: expected.data as GateData["expected"],
      vehicles: vehicles.data as Vehicle[], sos: sos.data as Incident[], notices: notices.data as Notice[],
    };
  }, ["visits", "passes", "incidents", "notices"]);

  const unitLabel = useMemo(() => {
    const map = new Map((data?.units ?? []).map((u) => [u.id, u.label]));
    return (id: string | null) => (id ? map.get(id) ?? "?" : "Site");
  }, [data?.units]);

  const visits = data?.visits ?? [];
  const waiting = visits.filter((v) => v.status === "pending" || v.status === "approved");
  const justDenied = visits.filter(
    (v) => v.status === "denied" && v.decided_at && Date.now() - new Date(v.decided_at).getTime() < 15 * 60000,
  );
  const onSite = visits.filter((v) => v.status === "on_site");

  // buzz the guard's phone when a tenant answers
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    for (const v of visits) {
      const before = seen.current.get(v.id);
      if (before === "pending" && (v.status === "approved" || v.status === "denied")) navigator.vibrate?.([200, 100, 200]);
      seen.current.set(v.id, v.status);
    }
  }, [visits]);

  // a resident's SOS buzzes hard until it is answered
  const sosCount = data?.sos.length ?? 0;
  useEffect(() => {
    if (sosCount > 0) navigator.vibrate?.([500, 200, 500, 200, 500]);
  }, [sosCount]);

  return (
    <Shell
      title="Jenny's Place" who={`Gate · ${profile.full_name}`} onSignOut={onSignOut} tab={tab} onTab={setTab}
      right={<PanicButton />}
      banner={(data?.sos ?? []).map((i) => {
        const who = data!.tenants.filter((t) => t.unit_id === i.unit_id);
        return (
          <div key={i.id} className="sos-banner" role="alert">
            <strong>SOS from unit {unitLabel(i.unit_id)}</strong>
            <span>{[who.map((t) => t.full_name).join(", "), minutesAgo(i.created_at), i.note].filter(Boolean).join(" · ")}</span>
            <div className="btn-row">
              {who.filter((t) => t.phone).slice(0, 1).map((t) => <a key={t.phone} className="btn plain" href={`tel:${t.phone}`}>Phone {t.phone}</a>)}
              <Btn kind="quiet" onClick={async () => { await call("ack_incident", { p_id: i.id }); refresh(); }}>I am responding</Btn>
            </div>
          </div>
        );
      })}
      tabs={[
        { id: "gate", label: "Gate", icon: "gate", badge: waiting.length, alert: waiting.some((v) => v.status === "approved") },
        { id: "onsite", label: "On site", icon: "onsite", badge: onSite.length },
        { id: "expected", label: "Expected", icon: "expected", badge: data?.expected.length },
        { id: "more", label: "More", icon: "more" },
      ]}
    >
      {!data ? <Empty>Loading…</Empty> : (
        <>
          {tab === "gate" && (
            <GateTab data={data} waiting={waiting} justDenied={justDenied} unitLabel={unitLabel} refresh={refresh} />
          )}
          {tab === "onsite" && <OnSiteTab visits={onSite} unitLabel={unitLabel} />}
          {tab === "expected" && (
            <section>
              <p className="muted">People with a code for today. Still ask for the code at the gate.</p>
              {data.expected.length === 0 ? <Empty>Nobody is expected right now.</Empty> : (
                <ul className="list">
                  {data.expected.map((e, i) => (
                    <li key={i} className="row">
                      <div className="unit-tag">{e.unit_label ?? "Site"}</div>
                      <div className="grow">
                        <strong>{e.visitor_name}</strong>
                        <span className="muted">
                          {[CATEGORY_LABEL[e.category] ?? e.category, e.booking === "group" ? `Group, ${e.people_left} still to come` : e.booking === "regular" ? BOOKING_LABEL.regular : null,
                            e.service, e.vehicle_plate, e.valid_until && e.booking !== "regular" && `until ${fmtDate(e.valid_until)}`].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {tab === "more" && <MoreTab data={data} visits={visits} unitLabel={unitLabel} />}
        </>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------- gate tab

function GateTab({ data, waiting, justDenied, unitLabel, refresh }: {
  data: GateData; waiting: Visit[]; justDenied: Visit[]; unitLabel: (id: string | null) => string; refresh: () => void;
}) {
  const toast = useToast();
  const [sheet, setSheet] = useState<null | "vehicle" | "foot" | "leave" | "pass">(null);
  const [preset, setPreset] = useState("");
  const done = (message: string) => { setSheet(null); toast(message); refresh(); };

  return (
    <>
      <section className="gate-actions">
        <Btn kind="primary" big onClick={() => setSheet("vehicle")}>Vehicle arriving</Btn>
        <Btn kind="primary" big onClick={() => setSheet("foot")}>Arriving on foot</Btn>
        <Btn big onClick={() => setSheet("leave")} className="span2">Leaving: sign out with code</Btn>
        <Btn big onClick={() => setSheet("pass")} className="span2">Scan a resident pass or worker card</Btn>
      </section>

      <section>
        <h2>At the gate</h2>
        {waiting.length + justDenied.length === 0 && <Empty>No visitors waiting.</Empty>}
        <ul className="list">
          {[...waiting, ...justDenied].map((v) => (
            <WaitingCard key={v.id} visit={v} unit={unitLabel(v.unit_id)} refresh={refresh}
              tenants={data.tenants.filter((t) => t.unit_id === v.unit_id)} />
          ))}
        </ul>
      </section>

      {(sheet === "vehicle" || sheet === "foot") && (
        <Arrive onFoot={sheet === "foot"} units={data.units} presetCode={preset} onClose={() => { setSheet(null); setPreset(""); }}
          onDone={(m) => { setPreset(""); done(m); }} />
      )}
      {sheet === "pass" && (
        <ScanPass onClose={() => setSheet(null)} onDone={done} onVehicle={(code) => { setPreset(code); setSheet("vehicle"); }} />
      )}
      {sheet === "leave" && <Leave onClose={() => setSheet(null)} onDone={done} />}
    </>
  );
}

function CodeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <input
      className="code-input" inputMode="numeric" pattern="[0-9]*" maxLength={6} placeholder="000000"
      aria-label={label} autoComplete="off" value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
    />
  );
}

/** Arrival: licence disc, driver's licence, then the code. On foot it is the code only. */
function Arrive({ onFoot, units, presetCode = "", onClose, onDone }: {
  onFoot: boolean; units: Unit[]; presetCode?: string; onClose: () => void; onDone: (message: string) => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState<"disc" | "licence" | "photos" | "code" | "nocode">(onFoot ? "code" : "disc");
  const [c, setC] = useState<Capture>(emptyCapture(onFoot));
  const [typing, setTyping] = useState(false);
  const [code, setCode] = useState(presetCode); // filled in when a worker's card was scanned
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<CodeInfo | null>(null);
  const set = (patch: Partial<Capture>) => setC((old) => ({ ...old, ...patch }));
  const go = (next: typeof step) => { setTyping(false); setError(null); setStep(next); };

  // after each scan, ask whether this vehicle or driver is on the banned list
  const [banned, setBanned] = useState<{ name: string; reason: string } | null>(null);
  useEffect(() => {
    if (onFoot || step === "disc") return;
    let live = true;
    call<{ banned: boolean; name: string; reason: string }>("guard_check_banned", { p_capture: captureArgs(c) })
      .then((r) => { if (live) { setBanned(r.banned ? r : null); if (r.banned) navigator.vibrate?.([400, 150, 400, 150, 400]); } })
      .catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  async function check() {
    setError(null);
    const res = await call<CodeInfo>("guard_lookup_code", { p_code: code });
    if (!res.ok) return setError(codeError(res));
    if (res.direction === "out") return setError(codeError({ ...res, ok: false, reason: "already_inside" }));
    if (res.category === "walking" && !onFoot) return setError(codeError({ ok: false, reason: "walking_code" }));
    if ((res.category === "visitor" || res.category === "delivery") && onFoot) return setError(codeError({ ok: false, reason: "vehicle_code" }));
    setFound(res);
  }
  async function admit() {
    const res = await call<CodeInfo & { visit_id?: string }>("guard_admit_with_code", { p_code: code, p_capture: captureArgs(c) });
    if (!res.ok) throw new Error(codeError(res));
    try { await uploadVisitPhotos(res.visit_id!, photosOf(c)); } catch (e) { toast((e as Error).message, "error"); }
    onDone(`${res.name} let in${res.unit_label ? ` to unit ${res.unit_label}` : ""}.`);
  }

  const steps = onFoot ? ["Code"] : ["Licence disc", "Driver's licence", "Photos", "Code"];
  const at = onFoot ? 0 : step === "disc" ? 0 : step === "licence" ? 1 : step === "photos" ? 2 : 3;

  return (
    <Sheet title={onFoot ? "Arriving on foot" : "Vehicle arriving"} onClose={onClose}>
      {banned && (
        <div className="sos-banner banned" role="alert">
          <strong>Banned: do not let in</strong>
          <span>{banned.name} · {banned.reason}</span>
          <span className="small">The administrator has barred this vehicle or person. Refuse entry and report it.</span>
        </div>
      )}
      {!onFoot && (
        <ol className="wizard-steps" aria-label="Steps">
          {steps.map((s, i) => <li key={s} className={i < at ? "done" : i === at ? "now" : ""}>{s}</li>)}
        </ol>
      )}
      {!onFoot && step !== "disc" && (
        <dl className="captured">
          <div><dt>Vehicle</dt><dd><span className="plate-text">{c.plate}</span> {c.vehicleDesc} <em>{c.discScanned ? "scanned" : "typed in"}</em></dd></div>
          {step !== "licence" && (
            <div><dt>Driver</dt><dd>{c.scannedName || "Name not read"} <em>{c.licenceScanned ? "scanned" : "typed in"}</em></dd></div>
          )}
        </dl>
      )}

      {step === "disc" && (typing ? (
        <>
          <Field label="Number plate">
            <input value={c.plate} onChange={(e) => set({ plate: e.target.value.toUpperCase(), discScanned: false })}
              autoCapitalize="characters" autoCorrect="off" maxLength={14} className="plate" />
          </Field>
          <Field label="Vehicle" hint="colour and make">
            <input value={c.vehicleDesc} onChange={(e) => set({ vehicleDesc: e.target.value })} maxLength={80} />
          </Field>
          <p className="muted small">Typing is recorded as "not scanned". Only use it when the disc cannot be read.</p>
          <Btn kind="primary" big disabled={c.plate.replace(/[^A-Z0-9]/g, "").length < 2} onClick={() => go("licence")}>Next: driver's licence</Btn>
          <Btn kind="quiet" onClick={() => setTyping(false)}>Back to scanning</Btn>
        </>
      ) : (
        <>
          <Scanner kind="disc" onResult={(d, photo) => {
            set({ plate: d.plate, vehicleDesc: d.description, discScanned: true, discExpiry: d.expiry, discPhoto: photo });
            go("licence");
          }} />
          <Btn kind="quiet" onClick={() => setTyping(true)}>Disc cannot be scanned: type it in</Btn>
        </>
      ))}

      {step === "licence" && (typing ? (
        <>
          <Field label="Driver's name">
            <input value={c.scannedName} onChange={(e) => set({ scannedName: e.target.value })} maxLength={80} autoComplete="off" />
          </Field>
          <Field label="ID or passport number">
            <input value={c.idNumber} onChange={(e) => set({ idNumber: e.target.value, licenceScanned: false })} maxLength={20} autoComplete="off" />
          </Field>
          <Field label="Driver's licence number" hint="optional">
            <input value={c.licenceNumber} onChange={(e) => set({ licenceNumber: e.target.value })} maxLength={20} autoComplete="off" />
          </Field>
          <p className="muted small">Typing is recorded as "not scanned". Only use it when the card cannot be read.</p>
          <Btn kind="primary" big disabled={!c.idNumber.trim() && !c.licenceNumber.trim()} onClick={() => go("photos")}>Next: photos</Btn>
          <Btn kind="quiet" onClick={() => setTyping(false)}>Back to scanning</Btn>
        </>
      ) : (
        <>
          <Scanner kind="licence" onResult={(l, photo) => {
            set({ scannedName: l.name, idNumber: l.idNumber, licenceNumber: l.licenceNumber, licenceScanned: true, licencePhoto: photo });
            go("photos");
          }} />
          <Btn kind="quiet" onClick={() => setTyping(true)}>Card cannot be scanned: type it in</Btn>
        </>
      ))}

      {step === "photos" && (
        <>
          <p className="muted">Three photos go with every vehicle. The scans are already kept; take the front of the car so the number plate shows.</p>
          <div className="photo-row three">
            <PhotoInput label="Licence disc" file={c.discPhoto} onChange={(f) => set({ discPhoto: f })} />
            <PhotoInput label="Licence card" file={c.licencePhoto} onChange={(f) => set({ licencePhoto: f })} />
            <PhotoInput label="Front of the car" file={c.carPhoto} onChange={(f) => set({ carPhoto: f })} />
          </div>
          <Btn kind="primary" big disabled={!c.discPhoto || !c.licencePhoto || !c.carPhoto} onClick={() => go("code")}>Next: code</Btn>
          {(!c.discPhoto || !c.licencePhoto || !c.carPhoto) && <p className="muted small center">All three photos are needed before the code.</p>}
        </>
      )}

      {step === "code" && !found && (
        <form className="code-card" onSubmit={(e) => e.preventDefault()}>
          <p className="muted center">Ask for the access code.</p>
          <CodeInput value={code} onChange={(v) => { setCode(v); setError(null); }} label="6-digit access code" />
          {error && <p className="error" role="alert">{error}</p>}
          <Btn kind="primary" big type="submit" disabled={code.length !== 6} onClick={check}>Check code</Btn>
          <Btn kind="quiet" onClick={() => go("nocode")}>No code: ask the tenant</Btn>
        </form>
      )}
      {step === "code" && found && (
        <>
          <div className="verdict go">
            <div className="unit-tag big">{found.unit_label ?? "Site"}</div>
            <div>
              <strong>{found.name}</strong>
              <span>
                {[CATEGORY_LABEL[found.category ?? ""], found.service,
                  found.booking === "group" ? `Group code, guest ${(found.uses ?? 0) + 1} of ${found.max_people}` : found.booking === "regular" ? "Regular visitor" : null,
                  found.kind === "pass" ? `invited by ${found.tenant_name ?? "the tenant"}` : "registered by the administrator"].filter(Boolean).join(" · ")}
              </span>
            </div>
          </div>
          {found.vehicle_plate && !onFoot && found.vehicle_plate !== c.plate.replace(/[^A-Z0-9]/g, "") && (
            <p className="notice">The tenant expected vehicle {found.vehicle_plate}. This one is {c.plate}.</p>
          )}
          <Btn kind="go" big onClick={admit}>Let in</Btn>
          <Btn kind="quiet" onClick={() => { setFound(null); setCode(""); }}>Wrong person: try another code</Btn>
        </>
      )}

      {step === "nocode" && (
        <NoCode units={units} capture={c} onBack={() => go("code")}
          onDone={(name) => onDone(`Request sent for ${name}.`)} />
      )}
    </Sheet>
  );
}

function NoCode({ units, capture, onBack, onDone }: {
  units: Unit[]; capture: Capture; onBack: () => void; onDone: (name: string) => void;
}) {
  const toast = useToast();
  const [unitId, setUnitId] = useState("");
  const [name, setName] = useState(capture.scannedName);
  const [phone, setPhone] = useState("");
  const [purpose, setPurpose] = useState("Visit");
  async function send() {
    if (!unitId) throw new Error("Choose the unit being visited.");
    if (!name.trim()) throw new Error("Enter the visitor's name.");
    const visitId = await call<string>("guard_request_entry", {
      p_unit_id: unitId, p_visitor_name: name, p_purpose: purpose, p_capture: captureArgs({ ...capture, phone }),
    });
    // alert the residents' phones, and say so if none of them can be reached
    invoke<{ devices?: number }>("notify", { visit_id: visitId })
      .then((r) => { if (!r.devices) toast("No phone in this unit has notifications on. Call or phone the resident.", "error"); }, () => {});
    try { await uploadVisitPhotos(visitId, photosOf(capture)); } catch (e) { toast((e as Error).message, "error"); }
    onDone(name.trim());
  }
  return (
    <>
      <Field label="Unit being visited">
        <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          <option value="">Choose unit…</option>
          {units.map((u) => <option key={u.id} value={u.id}>Unit {u.label}</option>)}
        </select>
      </Field>
      <Field label="Visitor's name">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
      </Field>
      <Field label="Cellphone number" hint="optional">
        <input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
      </Field>
      <div className="chips" role="group" aria-label="Reason for visit">
        {PURPOSES.map((p) => (
          <button type="button" key={p} className={"chip" + (purpose === p ? " on" : "")} onClick={() => setPurpose(p)}>{p}</button>
        ))}
      </div>
      <Btn kind="primary" big onClick={send}>Ask the tenant</Btn>
      <Btn kind="quiet" onClick={onBack}>Back to code</Btn>
    </>
  );
}

type Scanned = {
  ok: boolean; reason?: string; kind?: "resident" | "worker"; id?: string; name?: string;
  unit_label?: string | null; worker_kind?: string; code?: string; photo?: string;
};
const WORKER_LABEL: Record<string, string> = { domestic: "Domestic worker", garden: "Garden service", maintenance: "Maintenance" };

/** The guard scans a resident's pass or a worker's card and checks the face. */
function ScanPass({ onClose, onDone, onVehicle }: {
  onClose: () => void; onDone: (message: string) => void; onVehicle: (code: string) => void;
}) {
  const [who, setWho] = useState<Scanned | null>(null);
  const [state, setState] = useState<CodeInfo | null>(null); // a worker's code, checked like a typed one
  const [error, setError] = useState<string | null>(null);

  async function scanned(text: string) {
    setError(null);
    const res = await call<Scanned>("guard_scan_pass", { p_text: text });
    if (!res.ok) {
      return setError(res.reason === "locked" ? codeError({ ok: false, reason: "locked" })
        : res.reason === "inactive" ? `${res.name ?? "This person"} no longer has access. Do not let them in on this pass.`
        : "This pass is not valid. It may have been replaced by a new one.");
    }
    setWho(res);
    if (res.kind === "worker") setState(await call<CodeInfo>("guard_lookup_code", { p_code: res.code }));
  }
  const again = () => { setWho(null); setState(null); setError(null); };

  return (
    <Sheet title="Scan a pass" onClose={onClose}>
      {!who ? (
        <>
          {error && <p className="error" role="alert">{error}</p>}
          <Scanner kind="pass" onResult={(t) => { scanned(t).catch((e) => setError((e as Error).message)); }} />
        </>
      ) : (
        <>
          <div className="pass-check">
            <Face path={who.photo!} name={who.name!} />
            <div className="grow">
              <strong>{who.name}</strong>
              <span className="muted">
                {who.kind === "resident" ? `Resident${who.unit_label ? ` · Unit ${who.unit_label}` : ""}`
                  : `${WORKER_LABEL[who.worker_kind ?? ""] ?? "Worker"}${who.unit_label ? ` · Unit ${who.unit_label}` : ""}`}
              </span>
            </div>
          </div>
          <p className="muted">Check that the person in front of you matches the photo.</p>
          {who.kind === "resident" && (
            <>
              <div className="call-state granted" role="status"><span className="call-dot" aria-hidden="true" /><strong>Lives here. Let them in.</strong></div>
              <Btn kind="primary" big onClick={() => onDone(`${who.name} is a resident${who.unit_label ? ` of unit ${who.unit_label}` : ""}.`)}>Done</Btn>
            </>
          )}
          {who.kind === "worker" && !state && <p className="muted">Checking…</p>}
          {who.kind === "worker" && state && !state.ok && <p className="error" role="alert">{codeError(state)}</p>}
          {who.kind === "worker" && state?.ok && state.direction === "out" && (
            <Btn kind="primary" big onClick={async () => {
              const res = await call<CodeInfo>("guard_exit_with_code", { p_code: who.code });
              if (!res.ok) throw new Error(codeError(res));
              onDone(`${res.name} signed out.`);
            }}>Sign {who.name} out</Btn>
          )}
          {who.kind === "worker" && state?.ok && state.direction !== "out" && (
            <>
              <Btn kind="go" big onClick={async () => {
                const res = await call<CodeInfo>("guard_admit_with_code", { p_code: who.code, p_capture: captureArgs(emptyCapture(true)) });
                if (!res.ok) throw new Error(codeError(res));
                onDone(`${res.name} let in${res.unit_label ? ` to unit ${res.unit_label}` : ""}.`);
              }}>Let in on foot</Btn>
              <Btn onClick={() => onVehicle(who.code!)}>Arriving in a vehicle</Btn>
            </>
          )}
          <Btn kind="quiet" onClick={again}>Scan another</Btn>
        </>
      )}
    </Sheet>
  );
}

function Leave({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [inside, setInside] = useState<NonNullable<CodeInfo["inside"]> | null>(null);
  async function signOut(visitId?: string) {
    setError(null);
    const res = await call<CodeInfo>("guard_exit_with_code", visitId ? { p_code: code, p_visit_id: visitId } : { p_code: code });
    if (res.reason === "choose") return setInside(res.inside ?? []);
    if (!res.ok) return setError(codeError(res));
    onDone(`${res.name} signed out.`);
  }
  return (
    <Sheet title="Leaving" onClose={onClose}>
      {inside ? (
        <>
          <p className="muted">Several guests came in on this group code. Who is leaving now?</p>
          <ul className="list">
            {inside.map((v) => (
              <li key={v.visit_id} className="card row">
                <div className="grow">
                  <strong className="plate-text">{v.on_foot ? "On foot" : v.vehicle_plate ?? "Vehicle"}</strong>
                  <span className="muted">{v.name} · in at {fmtTime(v.entry_at)}</span>
                </div>
                <Btn kind="primary" onClick={() => signOut(v.visit_id)}>Sign out</Btn>
              </li>
            ))}
          </ul>
          {error && <p className="error" role="alert">{error}</p>}
        </>
      ) : (
        <form className="code-card" onSubmit={(e) => e.preventDefault()}>
          <p className="muted center">Ask for the code they came in with, or the new one the resident gave them.</p>
          <CodeInput value={code} onChange={(v) => { setCode(v); setError(null); }} label="6-digit exit code" />
          {error && <p className="error" role="alert">{error}</p>}
          <Btn kind="primary" big type="submit" disabled={code.length !== 6} onClick={() => signOut()}>Sign out</Btn>
        </form>
      )}
      <p className="muted small center">Lost the code? They must ask the resident they visited for a new code. Nobody leaves without one.</p>
    </Sheet>
  );
}

function PhotoInput({ label, file, onChange }: { label: string; file: File | null; onChange: (f: File | null) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <label className={"photo" + (file ? " has" : "")}>
      <input type="file" accept="image/*" capture="environment" aria-label={`Photo: ${label}`}
        onChange={(e) => { if (e.target.files?.[0]) onChange(e.target.files[0]); e.target.value = ""; }} />
      {preview ? <img src={preview} alt="" /> : <span className="photo-plus" aria-hidden="true">+</span>}
      <span>{label}{file ? " · retake" : ""}</span>
    </label>
  );
}

function WaitingCard({ visit, unit, tenants, refresh }: {
  visit: Visit; unit: string; tenants: GateData["tenants"]; refresh: () => void;
}) {
  const [phoneAnswer, setPhoneAnswer] = useState<null | boolean>(null);
  const [note, setNote] = useState("");
  const act = (fn: string, args: Record<string, unknown> = {}) => async () => {
    await call(fn, { p_visit_id: visit.id, ...args });
    refresh();
  };
  return (
    <li className={"card visit " + visit.status}>
      <div className="row">
        <div className="unit-tag">{unit}</div>
        <div className="grow">
          <strong>{visit.visitor_name}</strong>
          <span className="muted">
            {[visit.purpose, visit.vehicle_plate, minutesAgo(visit.created_at)].filter(Boolean).join(" · ")}
          </span>
        </div>
        <StatusPill status={visit.status} />
      </div>

      {/* stays mounted so the guard still sees how the call ended once the visit is answered */}
      <CallFromGate visit={visit} unit={unit} canCall={visit.status === "pending" && tenants.length > 0} />
      {visit.status === "pending" && (
        <>
          <p className="muted">
            {tenants.length === 0 ? "No tenant is registered on the app for this unit. Phone or walk to the unit."
              : "The residents have been notified. Call them in the app, or phone if there is no answer:"}
          </p>
          <div className="call-row">
            {tenants.filter((t) => t.phone).map((t) => (
              <a key={t.full_name + t.phone} className="btn plain" href={`tel:${t.phone}`}>Call {t.full_name}</a>
            ))}
          </div>
          <div className="btn-row">
            <Btn kind="go" onClick={() => setPhoneAnswer(true)}>Tenant said yes</Btn>
            <Btn kind="stop" onClick={() => setPhoneAnswer(false)}>Tenant said no</Btn>
            <Btn kind="quiet" onClick={act("guard_cancel")}>Visitor left</Btn>
          </div>
        </>
      )}
      {visit.status === "approved" && (
        <>
          <p className="approved-by">Approved by {APPROVAL_LABEL[visit.approval ?? ""] ?? "tenant"}</p>
          <div className="btn-row">
            <Btn kind="go" big onClick={act("guard_admit")}>Let in</Btn>
            <Btn kind="quiet" onClick={act("guard_cancel")}>Visitor left</Btn>
          </div>
        </>
      )}
      {visit.status === "denied" && <p className="denied-by">Entry refused. Do not open the gate.</p>}

      {phoneAnswer !== null && (
        <Sheet title={phoneAnswer ? "Tenant said yes" : "Tenant said no"} onClose={() => setPhoneAnswer(null)}>
          <Field label="Who did you speak to?" hint="this is recorded">
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Name of the person in the unit" />
          </Field>
          <Btn kind={phoneAnswer ? "go" : "stop"} big onClick={async () => {
            await call("gate_decide", { p_visit_id: visit.id, p_approve: phoneAnswer, p_note: note });
            setPhoneAnswer(null);
            refresh();
          }}>
            {phoneAnswer ? "Record approval" : "Record refusal"}
          </Btn>
        </Sheet>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- on site

function OnSiteTab({ visits, unitLabel }: { visits: Visit[]; unitLabel: (id: string | null) => string }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toUpperCase();
  const shown = visits.filter(
    (v) => !needle || v.visitor_name.toUpperCase().includes(needle) || (v.vehicle_plate ?? "").includes(needle.replace(/\s/g, "")) || unitLabel(v.unit_id).toUpperCase() === needle,
  );
  return (
    <section>
      <h2>On site now</h2>
      <input type="search" placeholder="Search name, plate or unit" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people on site" />
      {shown.length === 0 ? <Empty>{visits.length ? "No match." : "Nobody is signed in."}</Empty> : (
        <ul className="list">
          {shown.map((v) => (
            <li key={v.id} className="card row">
              <div className="unit-tag">{unitLabel(v.unit_id)}</div>
              <div className="grow">
                <strong>{v.visitor_name}</strong>
                <span className="muted">
                  {[CATEGORY_LABEL[v.category ?? ""], v.vehicle_plate ?? (v.on_foot ? "on foot" : null), `in ${fmtTime(v.entry_at)}`, minutesAgo(v.entry_at!)].filter(Boolean).join(" · ")}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">Nobody leaves without a code. People leaving give their code under Gate, Leaving. If the code is lost, the resident they visited gives them a new one from the app.</p>
    </section>
  );
}

// ---------------------------------------------------------------- more

function MoreTab({ data, visits, unitLabel }: { data: GateData; visits: Visit[]; unitLabel: (id: string | null) => string }) {
  const toast = useToast();
  const [plate, setPlate] = useState("");
  const [note, setNote] = useState("");
  const needle = plate.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const matches = needle.length >= 2 ? data.vehicles.filter((v) => v.plate.includes(needle)) : [];
  const recent = visits.filter((v) => ["exited", "denied", "cancelled"].includes(v.status)).slice(0, 40);
  return (
    <>
      <section className="card">
        <h2>Resident vehicle check</h2>
        <input value={plate} onChange={(e) => setPlate(e.target.value)} placeholder="Type a number plate" className="plate"
          autoCapitalize="characters" autoCorrect="off" aria-label="Number plate" />
        {needle.length >= 2 && (matches.length === 0
          ? <p className="denied-by">Not a registered resident vehicle.</p>
          : <ul className="list">{matches.map((v) => (
              <li key={v.id} className="row"><div className="unit-tag">{unitLabel(v.unit_id)}</div>
                <div className="grow"><strong className="plate-text">{v.plate}</strong><span className="muted">{v.description ?? "Resident vehicle"}</span></div></li>
            ))}</ul>)}
      </section>

      <section className="card">
        <h2>Report an incident</h2>
        <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
          placeholder="What happened? The administrator will see this." aria-label="Incident description" />
        <Btn kind="primary" onClick={async () => {
          await call("raise_incident", { p_kind: "incident", p_note: note });
          setNote("");
          toast("Incident reported to the administrator.");
        }}>Send report</Btn>
      </section>

      <section>
        <h2>Messages from the administrator</h2>
        <Messages notices={data.notices.slice(0, 5)} />
      </section>

      <section>
        <h2>Last 24 hours</h2>
        {recent.length === 0 ? <Empty>Nothing yet.</Empty> : (
          <ul className="list">
            {recent.map((v) => (
              <li key={v.id} className="row">
                <div className="unit-tag">{unitLabel(v.unit_id)}</div>
                <div className="grow">
                  <strong>{v.visitor_name}</strong>
                  <span className="muted">
                    {v.status === "exited" ? `${fmtTime(v.entry_at)} to ${fmtTime(v.exit_at)}` : fmtTime(v.created_at)}
                    {v.vehicle_plate ? ` · ${v.vehicle_plate}` : ""}
                  </span>
                </div>
                <StatusPill status={v.status} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function PanicButton() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn stop panic" onClick={() => setOpen(true)}>Panic</button>
      {open && (
        <Sheet title="Send panic alert?" onClose={() => setOpen(false)}>
          <p>This alerts the administrator immediately and is recorded. For a life-threatening emergency also phone 10111 or your armed response.</p>
          <Btn kind="stop" big onClick={async () => {
            await call("raise_incident", { p_kind: "panic", p_note: null });
            setOpen(false);
            toast("Panic alert sent.");
          }}>Send panic alert</Btn>
          <Btn kind="quiet" onClick={() => setOpen(false)}>Cancel</Btn>
        </Sheet>
      )}
    </>
  );
}
