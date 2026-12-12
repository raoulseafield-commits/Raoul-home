import { useEffect, useMemo, useRef, useState } from "react";
import { call, supabase, type Profile, type Unit, type Vehicle, type Visit } from "../supabase";
import { byLabel, fmtDate, fmtTime, minutesAgo, uploadVisitPhotos, useLive } from "../lib";
import { APPROVAL_LABEL, Btn, Empty, Field, Sheet, Shell, StatusPill, useToast } from "../ui";

type PassInfo = {
  id: string; unit_label: string; visitor_name: string; visitor_phone: string | null;
  vehicle_plate: string | null; valid_until: string; tenant_name: string | null;
};
type Capture = {
  phone: string; plate: string; idNumber: string; licenceNumber: string; purpose: string;
  licencePhoto: File | null; visitorPhoto: File | null;
};
const emptyCapture = (): Capture => ({
  phone: "", plate: "", idNumber: "", licenceNumber: "", purpose: "Visit", licencePhoto: null, visitorPhoto: null,
});
const PURPOSES = ["Visit", "Delivery", "Contractor", "Other"];
const LOOKUP_ERRORS: Record<string, string> = {
  not_found: "No such code. Check the number with the visitor.",
  not_yet_valid: "This code is not valid yet.",
  expired: "This code has expired.",
  locked: "Too many wrong codes. Code entry is locked for 10 minutes. Phone the tenant instead.",
};

type GateData = {
  units: Unit[]; visits: Visit[]; tenants: Pick<Profile, "full_name" | "phone" | "unit_id">[];
  expected: { unit_label: string; visitor_name: string; vehicle_plate: string | null; valid_until: string }[];
  vehicles: Vehicle[];
};

export default function Guard({ profile, onSignOut }: { profile: Profile; onSignOut: () => void }) {
  const [tab, setTab] = useState("gate");
  const { data, refresh } = useLive<GateData>(async () => {
    const [units, visits, tenants, expected, vehicles] = await Promise.all([
      supabase.from("units").select("*").eq("active", true),
      supabase.from("visits").select("*").order("created_at", { ascending: false }).limit(300),
      supabase.from("profiles").select("full_name,phone,unit_id").eq("role", "tenant"),
      supabase.rpc("guard_expected"),
      supabase.from("vehicles").select("*"),
    ]);
    const failed = [units, visits, tenants, expected, vehicles].find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);
    return {
      units: (units.data as Unit[]).sort(byLabel), visits: visits.data as Visit[],
      tenants: tenants.data as GateData["tenants"], expected: expected.data as GateData["expected"],
      vehicles: vehicles.data as Vehicle[],
    };
  }, ["visits", "passes"]);

  const unitLabel = useMemo(() => {
    const map = new Map((data?.units ?? []).map((u) => [u.id, u.label]));
    return (id: string) => map.get(id) ?? "?";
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

  return (
    <Shell
      title="Jenny's Place · Gate" who={profile.full_name} onSignOut={onSignOut} tab={tab} onTab={setTab}
      right={<PanicButton />}
      tabs={[
        { id: "gate", label: "Gate", badge: waiting.length, alert: waiting.some((v) => v.status === "approved") },
        { id: "onsite", label: "On site", badge: onSite.length },
        { id: "expected", label: "Expected", badge: data?.expected.length },
        { id: "more", label: "More" },
      ]}
    >
      {!data ? <Empty>Loading…</Empty> : (
        <>
          {tab === "gate" && (
            <GateTab data={data} waiting={waiting} justDenied={justDenied} unitLabel={unitLabel} refresh={refresh} />
          )}
          {tab === "onsite" && <OnSiteTab visits={onSite} unitLabel={unitLabel} refresh={refresh} />}
          {tab === "expected" && (
            <section>
              <h2>Expected today</h2>
              <p className="muted">Visitors with a code for today. Still ask for the code at the gate.</p>
              {data.expected.length === 0 ? <Empty>Nobody is expected right now.</Empty> : (
                <ul className="list">
                  {data.expected.map((e, i) => (
                    <li key={i} className="row">
                      <div className="unit-tag">{e.unit_label}</div>
                      <div className="grow">
                        <strong>{e.visitor_name}</strong>
                        <span className="muted">{e.vehicle_plate ?? "No vehicle given"} · until {fmtDate(e.valid_until)}</span>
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
  data: GateData; waiting: Visit[]; justDenied: Visit[]; unitLabel: (id: string) => string; refresh: () => void;
}) {
  const toast = useToast();
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [pass, setPass] = useState<PassInfo | null>(null);
  const [walkUp, setWalkUp] = useState(false);

  async function checkCode() {
    setCodeError(null);
    const res = await call<{ ok: boolean; reason?: string; pass?: PassInfo }>("guard_lookup_pass", { p_code: code });
    if (!res.ok) return setCodeError(LOOKUP_ERRORS[res.reason ?? ""] ?? "That code cannot be used.");
    setPass(res.pass!);
  }

  return (
    <>
      <section className="card code-card">
        <h2>Visitor has a code</h2>
        <form onSubmit={(e) => e.preventDefault()}>
          <input
            className="code-input" inputMode="numeric" pattern="[0-9]*" maxLength={6} placeholder="000000"
            aria-label="6-digit visitor code" autoComplete="off" value={code}
            onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setCodeError(null); }}
          />
          {codeError && <p className="error" role="alert">{codeError}</p>}
          <Btn kind="primary" big type="submit" disabled={code.length !== 6} onClick={checkCode}>Check code</Btn>
        </form>
      </section>

      <Btn big onClick={() => setWalkUp(true)} className="wide">Visitor without a code</Btn>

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

      {pass && (
        <AdmitWithCode pass={pass} code={code} onClose={() => setPass(null)}
          onDone={() => { setPass(null); setCode(""); toast(`${pass.visitor_name} let in to unit ${pass.unit_label}.`); refresh(); }} />
      )}
      {walkUp && (
        <WalkUp units={data.units} onClose={() => setWalkUp(false)}
          onDone={(name) => { setWalkUp(false); toast(`Request sent for ${name}.`); refresh(); }} />
      )}
    </>
  );
}

function CaptureFields({ value, onChange, needPhone }: { value: Capture; onChange: (c: Capture) => void; needPhone?: boolean }) {
  const set = (patch: Partial<Capture>) => onChange({ ...value, ...patch });
  return (
    <>
      <Field label="Cellphone number" hint={needPhone ? undefined : "optional"}>
        <input type="tel" inputMode="tel" value={value.phone} onChange={(e) => set({ phone: e.target.value })} maxLength={20} />
      </Field>
      <Field label="Vehicle registration" hint="leave empty if on foot">
        <input value={value.plate} onChange={(e) => set({ plate: e.target.value.toUpperCase() })}
          autoCapitalize="characters" autoCorrect="off" maxLength={14} className="plate" />
      </Field>
      <div className="chips" role="group" aria-label="Reason for visit">
        {PURPOSES.map((p) => (
          <button type="button" key={p} className={"chip" + (value.purpose === p ? " on" : "")} onClick={() => set({ purpose: p })}>{p}</button>
        ))}
      </div>
      <Field label="ID or passport number">
        <input value={value.idNumber} onChange={(e) => set({ idNumber: e.target.value })} maxLength={20} autoComplete="off" />
      </Field>
      <Field label="Driver's licence number" hint="optional">
        <input value={value.licenceNumber} onChange={(e) => set({ licenceNumber: e.target.value })} maxLength={20} autoComplete="off" />
      </Field>
      <div className="photo-row">
        <PhotoInput label="Photo of licence card" file={value.licencePhoto} onChange={(f) => set({ licencePhoto: f })} />
        <PhotoInput label="Photo of visitor or vehicle" file={value.visitorPhoto} onChange={(f) => set({ visitorPhoto: f })} />
      </div>
      <p className="muted small">ID details and photos are stored securely. Only the administrator can see them.</p>
    </>
  );
}

function PhotoInput({ label, file, onChange }: { label: string; file: File | null; onChange: (f: File | null) => void }) {
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  return (
    <label className={"photo" + (file ? " has" : "")}>
      <input type="file" accept="image/*" capture="environment" onChange={(e) => onChange(e.target.files?.[0] ?? null)} />
      {preview ? <img src={preview} alt="" /> : <span className="photo-plus" aria-hidden="true">+</span>}
      <span>{file ? "Retake" : label}</span>
    </label>
  );
}

function AdmitWithCode({ pass, code, onClose, onDone }: { pass: PassInfo; code: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [c, setC] = useState<Capture>({ ...emptyCapture(), phone: pass.visitor_phone ?? "", plate: pass.vehicle_plate ?? "" });
  async function admit() {
    const res = await call<{ ok: boolean; reason?: string; visit_id?: string }>("guard_admit_with_pass", {
      p_code: code, p_visitor_phone: c.phone, p_vehicle_plate: c.plate, p_id_number: c.idNumber,
      p_licence_number: c.licenceNumber, p_purpose: c.purpose,
    });
    if (!res.ok) throw new Error(LOOKUP_ERRORS[res.reason ?? ""] ?? "That code cannot be used.");
    try { await uploadVisitPhotos(res.visit_id!, c.licencePhoto, c.visitorPhoto); } catch (e) { toast((e as Error).message, "error"); }
    onDone();
  }
  return (
    <Sheet title="Code is valid" onClose={onClose}>
      <div className="verdict go">
        <div className="unit-tag big">{pass.unit_label}</div>
        <div>
          <strong>{pass.visitor_name}</strong>
          <span>Invited by {pass.tenant_name ?? "the tenant"} · unit {pass.unit_label}</span>
        </div>
      </div>
      <CaptureFields value={c} onChange={setC} />
      <Btn kind="go" big onClick={admit}>Let in</Btn>
    </Sheet>
  );
}

function WalkUp({ units, onClose, onDone }: { units: Unit[]; onClose: () => void; onDone: (name: string) => void }) {
  const toast = useToast();
  const [unitId, setUnitId] = useState("");
  const [name, setName] = useState("");
  const [c, setC] = useState<Capture>(emptyCapture());
  async function send() {
    if (!unitId) throw new Error("Choose the unit being visited.");
    if (!name.trim()) throw new Error("Enter the visitor's name.");
    const visitId = await call<string>("guard_request_entry", {
      p_unit_id: unitId, p_visitor_name: name, p_visitor_phone: c.phone, p_vehicle_plate: c.plate,
      p_purpose: c.purpose, p_id_number: c.idNumber, p_licence_number: c.licenceNumber,
    });
    try { await uploadVisitPhotos(visitId, c.licencePhoto, c.visitorPhoto); } catch (e) { toast((e as Error).message, "error"); }
    onDone(name.trim());
  }
  return (
    <Sheet title="Visitor without a code" onClose={onClose}>
      <Field label="Unit being visited">
        <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          <option value="">Choose unit…</option>
          {units.map((u) => <option key={u.id} value={u.id}>Unit {u.label}</option>)}
        </select>
      </Field>
      <Field label="Visitor's name">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
      </Field>
      <CaptureFields value={c} onChange={setC} />
      <Btn kind="primary" big onClick={send}>Ask the tenant</Btn>
    </Sheet>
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

      {visit.status === "pending" && (
        <>
          <p className="muted">
            {tenants.length === 0 ? "No tenant is registered on the app for this unit. Phone or walk to the unit."
              : "The tenant has been asked in the app. If there is no answer, phone:"}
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

function OnSiteTab({ visits, unitLabel, refresh }: { visits: Visit[]; unitLabel: (id: string) => string; refresh: () => void }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toUpperCase();
  const shown = visits.filter(
    (v) => !needle || v.visitor_name.toUpperCase().includes(needle) || (v.vehicle_plate ?? "").includes(needle.replace(/\s/g, "")) || unitLabel(v.unit_id).toUpperCase() === needle,
  );
  return (
    <section>
      <h2>On site now</h2>
      <input type="search" placeholder="Search name, plate or unit" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search visitors on site" />
      {shown.length === 0 ? <Empty>{visits.length ? "No match." : "No visitors on site."}</Empty> : (
        <ul className="list">
          {shown.map((v) => (
            <li key={v.id} className="card row">
              <div className="unit-tag">{unitLabel(v.unit_id)}</div>
              <div className="grow">
                <strong>{v.visitor_name}</strong>
                <span className="muted">{[v.vehicle_plate, `in ${fmtTime(v.entry_at)}`, minutesAgo(v.entry_at!)].filter(Boolean).join(" · ")}</span>
              </div>
              <Btn kind="primary" onClick={async () => { await call("guard_exit", { p_visit_id: v.id }); refresh(); }}>Sign out</Btn>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- more

function MoreTab({ data, visits, unitLabel }: { data: GateData; visits: Visit[]; unitLabel: (id: string) => string }) {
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
