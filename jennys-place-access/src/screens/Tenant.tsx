import { useEffect, useRef, useState } from "react";
import { call, friendly, supabase, type Pass, type Profile, type Unit, type Vehicle, type Visit } from "../supabase";
import { fmtDate, fmtDateTime, fmtTime, minutesAgo, saDate, useLive } from "../lib";
import { APPROVAL_LABEL, Btn, Empty, Field, Sheet, Shell, StatusPill, useToast } from "../ui";
import { PasswordForm } from "./ChangePassword";

type TenantData = { unit: Unit | null; visits: Visit[]; passes: Pass[]; vehicles: Vehicle[] };

export default function Tenant({ profile, onSignOut, reload }: { profile: Profile; onSignOut: () => void; reload: () => void }) {
  const [tab, setTab] = useState("home");
  const { data, refresh } = useLive<TenantData>(async () => {
    const [unit, visits, passes, vehicles] = await Promise.all([
      supabase.from("units").select("*").maybeSingle(),
      supabase.from("visits").select("*").order("created_at", { ascending: false }).limit(200),
      supabase.from("passes").select("*").order("created_at", { ascending: false }).limit(100),
      supabase.from("vehicles").select("*").order("plate"),
    ]);
    const failed = [unit, visits, passes, vehicles].find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);
    return { unit: unit.data as Unit | null, visits: visits.data as Visit[], passes: passes.data as Pass[], vehicles: vehicles.data as Vehicle[] };
  }, ["visits", "passes"]);

  const pending = (data?.visits ?? []).filter((v) => v.status === "pending");
  const today = saDate();
  const openPasses = (data?.passes ?? []).filter((p) => p.status === "active" && p.valid_until >= today);

  // buzz when someone new arrives at the gate
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data) return;
    if (known.current && pending.some((v) => !known.current!.has(v.id))) navigator.vibrate?.([300, 150, 300]);
    known.current = new Set(pending.map((v) => v.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <Shell
      title={`Jenny's Place · Unit ${data?.unit?.label ?? ""}`} who={profile.full_name} onSignOut={onSignOut}
      tab={tab} onTab={setTab}
      tabs={[
        { id: "home", label: "Gate", badge: pending.length, alert: true },
        { id: "codes", label: "Visitor codes", badge: openPasses.length },
        { id: "history", label: "History" },
        { id: "account", label: "Account" },
      ]}
    >
      {!data ? <Empty>Loading…</Empty> : (
        <>
          {tab === "home" && <Home pending={pending} visits={data.visits} refresh={refresh} goCodes={() => setTab("codes")} />}
          {tab === "codes" && <Codes passes={data.passes} open={openPasses} refresh={refresh} />}
          {tab === "history" && <History visits={data.visits} />}
          {tab === "account" && <Account profile={profile} vehicles={data.vehicles} refresh={refresh} reload={reload} />}
        </>
      )}
    </Shell>
  );
}

function Home({ pending, visits, refresh, goCodes }: { pending: Visit[]; visits: Visit[]; refresh: () => void; goCodes: () => void }) {
  const toast = useToast();
  const onSite = visits.filter((v) => v.status === "on_site");
  const decide = (v: Visit, approve: boolean) => async () => {
    await call("tenant_decide", { p_visit_id: v.id, p_approve: approve });
    toast(approve ? `${v.visitor_name} may come in.` : `${v.visitor_name} was refused.`);
    refresh();
  };
  return (
    <>
      {pending.map((v) => (
        <section key={v.id} className="card ask" aria-live="assertive">
          <p className="ask-label">At the gate now · {minutesAgo(v.created_at)}</p>
          <h2>{v.visitor_name}</h2>
          <p className="muted">{[v.purpose, v.vehicle_plate && `Vehicle ${v.vehicle_plate}`, v.visitor_phone].filter(Boolean).join(" · ") || "No details given"}</p>
          <div className="btn-row two">
            <Btn kind="go" big onClick={decide(v, true)}>Let them in</Btn>
            <Btn kind="stop" big onClick={decide(v, false)}>Refuse</Btn>
          </div>
        </section>
      ))}
      {pending.length === 0 && (
        <section className="card calm">
          <h2>Nobody is waiting at the gate</h2>
          <p className="muted">When a visitor arrives without a code, the request appears here. Keep the app open if you are expecting someone, or send them a code first.</p>
        </section>
      )}
      <Btn kind="primary" big className="wide" onClick={goCodes}>Invite a visitor</Btn>
      <section>
        <h2>Your visitors on site</h2>
        {onSite.length === 0 ? <Empty>None right now.</Empty> : (
          <ul className="list">
            {onSite.map((v) => (
              <li key={v.id} className="row">
                <div className="grow">
                  <strong>{v.visitor_name}</strong>
                  <span className="muted">{[v.vehicle_plate, `in at ${fmtTime(v.entry_at)}`].filter(Boolean).join(" · ")}</span>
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

function Codes({ passes, open, refresh }: { passes: Pass[]; open: Pass[]; refresh: () => void }) {
  const [creating, setCreating] = useState(false);
  const [show, setShow] = useState<Pass | null>(null);
  const past = passes.filter((p) => !open.includes(p)).slice(0, 30);
  return (
    <>
      <Btn kind="primary" big className="wide" onClick={() => setCreating(true)}>New visitor code</Btn>
      <section>
        <h2>Open codes</h2>
        {open.length === 0 ? <Empty>No open codes. Create one and send it to your visitor.</Empty> : (
          <ul className="list">
            {open.map((p) => (
              <li key={p.id} className="card row">
                <div className="grow">
                  <strong>{p.visitor_name}</strong>
                  <span className="muted">
                    {p.valid_from === p.valid_until ? fmtDate(p.valid_from) : `${fmtDate(p.valid_from)} to ${fmtDate(p.valid_until)}`}
                    {p.vehicle_plate ? ` · ${p.vehicle_plate}` : ""}
                  </span>
                </div>
                <button className="code-chip" onClick={() => setShow(p)} aria-label={`Show code for ${p.visitor_name}`}>{p.code}</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {past.length > 0 && (
        <section>
          <h2>Earlier codes</h2>
          <ul className="list">
            {past.map((p) => (
              <li key={p.id} className="row">
                <div className="grow"><strong>{p.visitor_name}</strong><span className="muted">{fmtDate(p.valid_from)}</span></div>
                <span className={"pill " + (p.status === "used" ? "exited" : "cancelled")}>
                  {p.status === "used" ? "Used" : p.status === "cancelled" ? "Cancelled" : "Expired"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {creating && <NewCode onClose={() => setCreating(false)} onDone={(p) => { setCreating(false); setShow(p); refresh(); }} />}
      {show && <ShowCode pass={show} onClose={() => setShow(null)} onCancelled={() => { setShow(null); refresh(); }} />}
    </>
  );
}

function NewCode({ onClose, onDone }: { onClose: () => void; onDone: (p: Pass) => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [plate, setPlate] = useState("");
  const [from, setFrom] = useState(saDate());
  const [days, setDays] = useState(1);
  async function create() {
    if (!name.trim()) throw new Error("Enter the visitor's name.");
    const until = new Date(from + "T12:00:00Z");
    until.setUTCDate(until.getUTCDate() + days - 1);
    onDone(await call<Pass>("create_pass", {
      p_visitor_name: name, p_visitor_phone: phone, p_vehicle_plate: plate,
      p_valid_from: from, p_valid_until: until.toISOString().slice(0, 10),
    }));
  }
  return (
    <Sheet title="New visitor code" onClose={onClose}>
      <Field label="Visitor's name">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
      </Field>
      <Field label="Arriving on">
        <input type="date" value={from} min={saDate()} max={saDate(60)} onChange={(e) => setFrom(e.target.value)} />
      </Field>
      <Field label="Code works for">
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={1}>That day only</option>
          {[2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      </Field>
      <Field label="Visitor's cellphone" hint="optional">
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
      </Field>
      <Field label="Vehicle registration" hint="optional">
        <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} maxLength={14} className="plate" autoCapitalize="characters" />
      </Field>
      <p className="muted small">The code lets one visitor in once. The guard still records who came in.</p>
      <Btn kind="primary" big onClick={create}>Create code</Btn>
    </Sheet>
  );
}

function ShowCode({ pass, onClose, onCancelled }: { pass: Pass; onClose: () => void; onCancelled: () => void }) {
  const toast = useToast();
  const when = pass.valid_from === pass.valid_until ? `on ${fmtDate(pass.valid_from)}` : `from ${fmtDate(pass.valid_from)} to ${fmtDate(pass.valid_until)}`;
  const message = `Hi ${pass.visitor_name}, your gate code for Jenny's Place is ${pass.code}. It works once, ${when}. Give it to the guard at the gate.`;
  async function share() {
    if (navigator.share) {
      try { await navigator.share({ text: message }); } catch { /* closed the share sheet */ }
    } else {
      await navigator.clipboard.writeText(message);
      toast("Message copied. Paste it to your visitor.");
    }
  }
  return (
    <Sheet title={`Code for ${pass.visitor_name}`} onClose={onClose}>
      <div className="code-show" aria-label={`Code ${pass.code.split("").join(" ")}`}>{pass.code}</div>
      <p className="muted center">Works once, {when}.</p>
      <Btn kind="primary" big onClick={share}>Send to visitor</Btn>
      <a className="btn plain big" target="_blank" rel="noreferrer"
        href={`https://wa.me/${waNumber(pass.visitor_phone)}?text=${encodeURIComponent(message)}`}>Send on WhatsApp</a>
      <Btn kind="quiet" onClick={async () => { await call("cancel_pass", { p_id: pass.id }); toast("Code cancelled."); onCancelled(); }}>
        Cancel this code
      </Btn>
    </Sheet>
  );
}

/** South African cell number to WhatsApp's international format; empty lets the tenant pick a chat. */
function waNumber(phone: string | null): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("0")) return "27" + digits.slice(1);
  return digits.length >= 11 ? digits : "";
}

function History({ visits }: { visits: Visit[] }) {
  const done = visits.filter((v) => v.status !== "pending");
  return (
    <section>
      <h2>Visitor history</h2>
      {done.length === 0 ? <Empty>No visitors yet.</Empty> : (
        <ul className="list">
          {done.map((v) => (
            <li key={v.id} className="row">
              <div className="grow">
                <strong>{v.visitor_name}</strong>
                <span className="muted">
                  {fmtDateTime(v.entry_at ?? v.created_at)}
                  {v.exit_at ? ` to ${fmtTime(v.exit_at)}` : ""}
                  {v.vehicle_plate ? ` · ${v.vehicle_plate}` : ""}
                  {v.approval ? ` · ${APPROVAL_LABEL[v.approval]}` : ""}
                </span>
              </div>
              <StatusPill status={v.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Account({ profile, vehicles, refresh, reload }: {
  profile: Profile; vehicles?: Vehicle[]; refresh?: () => void; reload: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(profile.full_name);
  const [phone, setPhone] = useState(profile.phone ?? "");
  const [plate, setPlate] = useState("");
  const [desc, setDesc] = useState("");
  return (
    <>
      {vehicles && (
        <section className="card">
          <h2>Your vehicles</h2>
          <p className="muted">The guard can check these plates to confirm a car belongs to your unit.</p>
          <ul className="list">
            {vehicles.map((v) => (
              <li key={v.id} className="row">
                <div className="grow"><strong className="plate-text">{v.plate}</strong><span className="muted">{v.description ?? ""}</span></div>
                <Btn kind="quiet" onClick={async () => {
                  const { error } = await supabase.from("vehicles").delete().eq("id", v.id);
                  if (error) throw new Error(friendly(error.message));
                  refresh?.();
                }}>Remove</Btn>
              </li>
            ))}
          </ul>
          <div className="inline-form">
            <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} placeholder="Number plate" className="plate" maxLength={14} aria-label="Number plate" />
            <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. white Polo" maxLength={80} aria-label="Vehicle description" />
            <Btn kind="primary" onClick={async () => {
              if (plate.replace(/[^A-Z0-9]/g, "").length < 2) throw new Error("Enter the number plate.");
              const { error } = await supabase.from("vehicles").insert({ unit_id: profile.unit_id, plate, description: desc });
              if (error) throw new Error(/duplicate/.test(error.message) ? "That vehicle is already listed." : friendly(error.message));
              setPlate(""); setDesc("");
              refresh?.();
            }}>Add</Btn>
          </div>
        </section>
      )}

      <section className="card">
        <h2>Your details</h2>
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <Field label="Cellphone" hint={profile.role === "tenant" ? "the guard phones this number if you do not answer in the app" : undefined}>
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
        </Field>
        <Btn kind="primary" onClick={async () => {
          await call("update_my_profile", { p_full_name: name, p_phone: phone });
          toast("Details saved.");
          reload();
        }}>Save details</Btn>
        <p className="muted small">Signed in as {profile.username}.</p>
      </section>

      <section className="card">
        <h2>Change password</h2>
        <PasswordForm username={profile.username} submitLabel="Change password" onDone={() => toast("Password changed.")} />
      </section>
    </>
  );
}
