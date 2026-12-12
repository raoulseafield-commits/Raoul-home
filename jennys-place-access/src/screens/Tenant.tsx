import { useEffect, useRef, useState } from "react";
import { call, friendly, supabase, type Incident, type Notice, type Pass, type Profile, type Unit, type Vehicle, type Visit } from "../supabase";
import { fmtDate, fmtDateTime, fmtTime, minutesAgo, saDate, useLive } from "../lib";
import { APPROVAL_LABEL, Avatar, BOOKING_LABEL, Btn, CATEGORY_LABEL, DAY_NAMES, Empty, Field, Sheet, Shell, StatusPill, useToast } from "../ui";
import { PasswordForm } from "./ChangePassword";
import { IncomingCall, type GateCall } from "../GateCall";
import { enablePush, pushEnabled, pushProblem } from "../push";
import { chime, unlockSound } from "../ring";
import { ContactList } from "../Contacts";
import { ResidentPass } from "../Pass";

type UnitWorker = { id: string; full_name: string; days: number[]; active: boolean };
type TenantData = { unit: Unit | null; visits: Visit[]; passes: Pass[]; vehicles: Vehicle[]; workers: UnitWorker[]; notices: Notice[]; sos: Incident[]; calls: GateCall[] };

export default function Tenant({ profile, onSignOut, reload }: { profile: Profile; onSignOut: () => void; reload: () => void }) {
  const [tab, setTab] = useState(() => (new URLSearchParams(location.search).get("tab") === "home" ? "home" : "codes"));
  const { data, refresh } = useLive<TenantData>(async () => {
    const [unit, visits, passes, vehicles, workers, notices, sos, calls] = await Promise.all([
      supabase.from("units").select("*").maybeSingle(),
      supabase.from("visits").select("*").order("created_at", { ascending: false }).limit(200),
      supabase.from("passes").select("*").order("created_at", { ascending: false }).limit(100),
      supabase.from("vehicles").select("*").order("plate"),
      supabase.rpc("my_unit_workers"),
      supabase.from("notices").select("*").order("created_at", { ascending: false }).limit(50),
      supabase.from("incidents").select("*").eq("kind", "sos").order("created_at", { ascending: false }).limit(5),
      supabase.from("gate_calls").select("*").in("status", ["ringing", "answered"]).order("created_at", { ascending: false }).limit(5),
    ]);
    const failed = [unit, visits, passes, vehicles, workers, notices, sos, calls].find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);
    return { unit: unit.data as Unit | null, visits: visits.data as Visit[], passes: passes.data as Pass[], vehicles: vehicles.data as Vehicle[], workers: workers.data as UnitWorker[], notices: notices.data as Notice[], sos: sos.data as Incident[], calls: calls.data as GateCall[] };
  }, ["visits", "passes", "notices", "incidents", "gate_calls"]);

  const pending = (data?.visits ?? []).filter((v) => v.status === "pending");
  const today = saDate();
  const openPasses = (data?.passes ?? []).filter((p) => p.status === "active" && p.valid_until >= today);

  // messages count as read once the Messages tab has been opened
  const [readAt, setReadAt] = useState(() => localStorage.getItem("jp-messages-read") ?? "");
  const unread = (data?.notices ?? []).filter((n) => n.created_at > readAt).length;
  const newest = data?.notices[0]?.created_at;
  useEffect(() => {
    if (tab !== "messages" || !newest || newest <= readAt) return;
    const timer = setTimeout(() => { localStorage.setItem("jp-messages-read", newest); setReadAt(newest); }, 2500);
    return () => clearTimeout(timer);
  }, [tab, newest, readAt]);

  // a call from the gate: still ringing (and recent), or one this person answered
  const [dismissed, setDismissed] = useState<string[]>([]);
  const gateCall = (data?.calls ?? []).find((c) => !dismissed.includes(c.id) && (
    c.status === "ringing" ? Date.now() - new Date(c.created_at).getTime() < 60000 : c.answered_by === profile.id));

  // a tapped notification brings the Gate screen forward
  useEffect(() => {
    const onMessage = (e: MessageEvent) => { if (e.data?.go === "home") setTab("home"); };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, []);

  useEffect(unlockSound, []);

  // chime and buzz when someone new arrives at the gate
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data) return;
    if (known.current && pending.some((v) => !known.current!.has(v.id))) { chime(); navigator.vibrate?.([500, 200, 500, 200, 500]); }
    known.current = new Set(pending.map((v) => v.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <Shell
      title="Jenny's Place" who={`${profile.full_name} · Unit ${data?.unit?.label ?? ""}`} onSignOut={onSignOut}
      tab={tab} onTab={setTab}
      tabs={[
        { id: "codes", label: "Access Codes", icon: "codes", badge: openPasses.length },
        { id: "home", label: "Gate", icon: "gate", badge: pending.length, alert: true },
        { id: "sos", label: "SOS", icon: "sos" },
        { id: "messages", label: "Messages", icon: "messages", badge: unread, alert: true },
        { id: "contacts", label: "Contacts", icon: "people", hint: "Phone the guards or maintenance" },
        { id: "history", label: "Visitor history", icon: "history", hint: "Who came to your unit, and when" },
        { id: "account", label: "Settings", icon: "account", hint: "Your details, vehicles and password" },
      ]}
    >
      {!data ? <Empty>Loading…</Empty> : (
        <>
          {tab !== "account" && <PushCard />}
          {tab === "home" && <Home pending={pending} visits={data.visits} refresh={refresh} goCodes={() => setTab("codes")} />}
          {tab === "codes" && <Codes passes={data.passes} open={openPasses} workers={data.workers} refresh={refresh} me={profile.full_name} unit={data.unit?.label} />}
          {tab === "sos" && <Sos sent={data.sos} refresh={refresh} />}
          {tab === "messages" && <Messages notices={data.notices} readAt={readAt} />}
          {tab === "contacts" && <ContactList />}
          {tab === "history" && <History visits={data.visits} />}
          {tab === "account" && <Account profile={profile} unit={data.unit?.label} vehicles={data.vehicles} refresh={refresh} reload={reload} />}
        </>
      )}
      {gateCall && (
        <IncomingCall gateCall={gateCall} me={profile.id} visit={data?.visits.find((v) => v.id === gateCall.visit_id)}
          onDone={() => { setDismissed((d) => [...d, gateCall.id]); setTab("home"); refresh(); }} />
      )}
    </Shell>
  );
}

function Home({ pending, visits, refresh, goCodes }: { pending: Visit[]; visits: Visit[]; refresh: () => void; goCodes: () => void }) {
  const toast = useToast();
  const onSite = visits.filter((v) => v.status === "on_site");
  const [leaving, setLeaving] = useState<Visit | null>(null);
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
          <p className="muted">When a visitor arrives without a code, the request appears here and the guard can call you in the app.</p>
        </section>
      )}
      <Btn kind="primary" big className="wide" onClick={goCodes}>Create an access code</Btn>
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
                <Btn kind="quiet" onClick={() => setLeaving(v)}>New exit code</Btn>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">Visitors need their code to leave. If one has lost it, give them a new exit code here.</p>
      </section>
      {leaving && <ExitCode visit={leaving} onClose={() => setLeaving(null)} />}
    </>
  );
}

/** Asks once for notifications, so the gate can reach the resident when the app is closed. */
/** Says plainly when this phone will not be told about the gate, and how to fix it. */
export function PushCard({ always }: { always?: boolean }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => { pushEnabled().then(setOn, () => setOn(false)); }, []);
  if (on === null || (on && !always)) return null;
  if (on) return <section className="card"><h2>Notifications are on</h2><p className="muted">This phone is told when a visitor is at the gate or the guard calls.</p></section>;
  const problem = pushProblem();
  const how = {
    "home-screen": "On an iPhone: tap Share, then Add to Home Screen, and open Jenny's Place from the new icon. Then turn notifications on here.",
    unsupported: "This phone or browser cannot show notifications. Open the app in Chrome (Android) or add it to the Home Screen (iPhone), or keep it open when you expect someone.",
    blocked: "Notifications are blocked for this app. Allow them in the phone's settings for this site, then come back and turn them on.",
  };
  return (
    <section className="card push-off" role="region" aria-label="Notifications are off">
      <h2>Notifications are off on this phone</h2>
      <p>You will not be told when a visitor is at the gate or the guard calls unless this app is open.</p>
      {problem && <p className="muted">{how[problem]}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!problem && (
        <Btn kind="primary" big onClick={async () => {
          setError(null);
          try { await enablePush(); setOn(true); toast("Notifications are on."); }
          catch (e) { setError(e instanceof Error ? e.message : String(e)); }
        }}>Turn on notifications</Btn>
      )}
    </section>
  );
}

/** A replacement code for a visitor who is inside and has lost theirs. */
export function ExitCode({ visit, onClose }: { visit: Visit; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function issue() {
    setError(null);
    try {
      setCode((await call<{ code: string }>("issue_exit_code", { p_visit_id: visit.id })).code);
    } catch (e) {
      setError(friendly(e instanceof Error ? e.message : String(e)));
    }
  }
  const text = code && `Jenny's Place: your code to leave is ${code}. Give it to the guard at the gate.`;
  return (
    <Sheet title={`Exit code for ${visit.visitor_name}`} onClose={onClose}>
      {code ? (
        <>
          <div className="code-show" aria-label={`Exit code ${code.split("").join(" ")}`}>{code}</div>
          <p className="muted center">Give this to {visit.visitor_name}. The guard signs them out with it. It only works for this visit.</p>
          <a className="btn primary big" href={`https://wa.me/?text=${encodeURIComponent(text!)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a>
        </>
      ) : (
        <>
          <p className="muted">{visit.visitor_name} cannot leave without a code. Make a new one only if they have lost the code they came in with.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <Btn kind="primary" big onClick={issue}>Make a new exit code</Btn>
        </>
      )}
    </Sheet>
  );
}

function Codes({ passes, open, workers, refresh, me, unit }: { passes: Pass[]; open: Pass[]; workers: UnitWorker[]; refresh: () => void; me: string; unit?: string }) {
  const [creating, setCreating] = useState(false);
  const [myPass, setMyPass] = useState(false);
  const [show, setShow] = useState<Pass | null>(null);
  const past = passes.filter((p) => !open.includes(p)).slice(0, 30);
  return (
    <>
      <Btn kind="primary" big className="wide" onClick={() => setCreating(true)}>New access code</Btn>
      <Btn big className="wide" onClick={() => setMyPass(true)}>Show my resident pass</Btn>
      {myPass && <ResidentPass name={me} unit={unit} onClose={() => setMyPass(false)} />}
      <section>
        <h2>Active codes</h2>
        {open.length === 0 ? <Empty>No open codes. Create one and send it to your visitor.</Empty> : (
          <ul className="list">
            {open.map((p) => (
              <li key={p.id} className="card pass">
                <div className="grow">
                  <strong>{p.visitor_name}</strong>
                  <span className="muted">{passWhen(p)}{p.vehicle_plate ? ` · ${p.vehicle_plate}` : ""}</span>
                </div>
                <button className="code-chip" onClick={() => setShow(p)} aria-label={`Show code for ${p.visitor_name}`}>{p.code}</button>
                <div className="tags">
                  <span className="tag">{BOOKING_LABEL[p.booking]}</span>
                  <span className="tag plain">{CATEGORY_LABEL[p.category]}{p.service ? ` · ${p.service}` : ""}</span>
                  {p.booking === "group" && <span className="tag plain">{p.uses} of {p.max_people} arrived</span>}
                </div>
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
      {workers.length > 0 && (
        <section>
          <h2>Domestic workers for your unit</h2>
          <p className="muted">Registered by the administrator, who gives each worker their own code for their working days.</p>
          <ul className="list">
            {workers.map((w) => (
              <li key={w.id} className="row">
                <div className="grow"><strong>{w.full_name}</strong><span className="muted">{w.days.map((d) => DAY_NAMES[d - 1]).join(", ")}</span></div>
                {!w.active && <span className="pill cancelled">Deactivated</span>}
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

const SERVICES = ["Uber", "Bolt", "Uber Eats", "Mr D", "Checkers Sixty60", "Takealot", "Courier", "Other delivery"];
const KINDS: { id: Pass["category"]; label: string; hint: string }[] = [
  { id: "visitor", label: "By car", hint: "The guard scans the licence disc and driver's licence, then asks for this code." },
  { id: "walking", label: "On foot", hint: "For someone arriving on foot. It cannot be used for a vehicle." },
  { id: "delivery", label: "Delivery or lift", hint: "Uber, food and parcel deliveries. Give the code to the driver in the app's delivery note or chat." },
];
const BOOKINGS: { id: Pass["booking"]; label: string; hint: string }[] = [
  { id: "once", label: "Once-off", hint: "One visitor, one visit. Works today or on a date you choose." },
  { id: "group", label: "Group", hint: "One code for all the guests at a party or meeting. Each guest is still scanned at the gate." },
  { id: "regular", label: "Regular", hint: "A standing code for someone who comes on set days, such as a tutor or family member." },
];

function passWhen(p: Pass): string {
  if (p.booking === "regular") return `${(p.days ?? []).map((d) => DAY_NAMES[d - 1]).join(", ")} until ${fmtDate(p.valid_until)}`;
  return p.valid_from === p.valid_until ? fmtDate(p.valid_from) : `${fmtDate(p.valid_from)} to ${fmtDate(p.valid_until)}`;
}

function NewCode({ onClose, onDone }: { onClose: () => void; onDone: (p: Pass) => void }) {
  const [booking, setBooking] = useState<Pass["booking"]>("once");
  const [category, setCategory] = useState<Pass["category"]>("visitor");
  const [service, setService] = useState(SERVICES[0]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [plate, setPlate] = useState("");
  const [from, setFrom] = useState(saDate());
  const [days, setDays] = useState(1);
  const [people, setPeople] = useState(5);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [months, setMonths] = useState(3);
  const delivery = category === "delivery";
  const kinds = booking === "once" ? KINDS : KINDS.filter((k) => k.id !== "delivery");
  function pickBooking(b: Pass["booking"]) {
    setBooking(b);
    if (b !== "once" && category === "delivery") setCategory("visitor");
  }
  async function create() {
    if (!delivery && !name.trim()) throw new Error(booking === "group" ? "Give the group a name, such as Birthday lunch." : "Enter the visitor's name.");
    if (booking === "regular" && weekdays.length === 0) throw new Error("Choose the days this visitor comes.");
    const until = new Date(from + "T12:00:00Z");
    if (booking === "regular") until.setUTCDate(until.getUTCDate() + months * 30);
    else until.setUTCDate(until.getUTCDate() + days - 1);
    onDone(await call<Pass>("create_pass", {
      p_category: category, p_service: delivery ? service : null,
      p_visitor_name: name, p_visitor_phone: booking === "group" ? "" : phone, p_vehicle_plate: plate,
      p_valid_from: from, p_valid_until: until.toISOString().slice(0, 10),
      p_booking: booking, p_max_people: booking === "group" ? people : 1, p_days: booking === "regular" ? weekdays : null,
    }));
  }
  return (
    <Sheet title="New access code" onClose={onClose}>
      <div className="chips" role="group" aria-label="Type of booking">
        {BOOKINGS.map((b) => (
          <button type="button" key={b.id} className={"chip" + (booking === b.id ? " on" : "")} aria-pressed={booking === b.id} onClick={() => pickBooking(b.id)}>{b.label}</button>
        ))}
      </div>
      <p className="muted small">{BOOKINGS.find((b) => b.id === booking)!.hint}</p>
      <div className="chips" role="group" aria-label="How they arrive">
        {kinds.map((k) => (
          <button type="button" key={k.id} className={"chip" + (category === k.id ? " on" : "")} aria-pressed={category === k.id} onClick={() => setCategory(k.id)}>{k.label}</button>
        ))}
      </div>
      <p className="muted small">{KINDS.find((k) => k.id === category)!.hint}</p>
      {delivery && (
        <Field label="Service">
          <select value={service} onChange={(e) => setService(e.target.value)}>
            {SERVICES.map((sv) => <option key={sv}>{sv}</option>)}
          </select>
        </Field>
      )}
      <Field label={delivery ? "Driver's name" : booking === "group" ? "Name of the group or event" : "Visitor's name"} hint={delivery ? "optional" : undefined}>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off"
          placeholder={booking === "group" ? "e.g. Birthday lunch" : undefined} />
      </Field>
      {booking === "group" && (
        <Field label="Number of guests" hint="2 to 50">
          <input type="number" inputMode="numeric" min={2} max={50} value={people} onChange={(e) => setPeople(Number(e.target.value))} />
        </Field>
      )}
      {booking === "regular" && (
        <div className="field">
          <span className="field-label">Comes on</span>
          <div className="days" role="group" aria-label="Days of the week">
            {DAY_NAMES.map((d, i) => {
              const on = weekdays.includes(i + 1);
              return (
                <button type="button" key={d} className={"chip" + (on ? " on" : "")} aria-pressed={on}
                  onClick={() => setWeekdays(on ? weekdays.filter((x) => x !== i + 1) : [...weekdays, i + 1])}>{d}</button>
              );
            })}
          </div>
        </div>
      )}
      <Field label={booking === "regular" ? "Starting on" : "Arriving on"}>
        <input type="date" value={from} min={saDate()} max={saDate(60)} onChange={(e) => setFrom(e.target.value)} />
      </Field>
      {booking === "regular" ? (
        <Field label="Code works for">
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value={1}>1 month</option>
            <option value={3}>3 months</option>
            <option value={6}>6 months</option>
            <option value={12}>12 months</option>
          </select>
        </Field>
      ) : !delivery && (
        <Field label="Code works for">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={1}>That day only</option>
            {[2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </Field>
      )}
      {!delivery && booking !== "group" && (
        <Field label="Visitor's cellphone" hint="optional">
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
        </Field>
      )}
      {category === "visitor" && booking !== "group" && (
        <Field label="Vehicle registration" hint="optional">
          <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} maxLength={14} className="plate" autoCapitalize="characters" />
        </Field>
      )}
      <p className="muted small">
        {booking === "once" ? "One code, used twice: once to come in and once to leave."
          : booking === "group" ? "Every guest gives the same code coming in and again when leaving."
          : "The same code works each visit, in and out, only on the days you chose."}
      </p>
      <Btn kind="primary" big onClick={create}>Create code</Btn>
    </Sheet>
  );
}

function ShowCode({ pass, onClose, onCancelled }: { pass: Pass; onClose: () => void; onCancelled: () => void }) {
  const toast = useToast();
  const when = pass.booking === "regular" ? `on ${(pass.days ?? []).map((d) => DAY_NAMES[d - 1]).join(", ")} until ${fmtDate(pass.valid_until)}`
    : pass.valid_from === pass.valid_until ? `on ${fmtDate(pass.valid_from)}` : `from ${fmtDate(pass.valid_from)} to ${fmtDate(pass.valid_until)}`;
  const bring = pass.category === "walking" ? "" : " The guard will scan your vehicle's licence disc and your driver's licence.";
  const hello = pass.booking === "group" ? `Hi, the gate code for ${pass.visitor_name} at Jenny's Place is` : `Hi ${pass.visitor_name}, your gate code for Jenny's Place is`;
  const message = `${hello} ${pass.code}, valid ${when}. Give it to the guard when you arrive and again when you leave.${bring}`;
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
      <p className="muted center">
        {BOOKING_LABEL[pass.booking]} · {CATEGORY_LABEL[pass.category]}{pass.service ? ` · ${pass.service}` : ""}
        {pass.booking === "group" ? ` · ${pass.max_people} guests` : ""} · in and out, {when}.
      </p>
      <Btn kind="primary" big onClick={share}>{pass.booking === "group" ? "Send to guests" : "Send to visitor"}</Btn>
      <a className="btn plain big" target="_blank" rel="noreferrer"
        href={`https://wa.me/${waNumber(pass.visitor_phone)}?text=${encodeURIComponent(message)}`}>Send on WhatsApp</a>
      <Btn kind="quiet" onClick={async () => { await call("cancel_pass", { p_id: pass.id }); toast("Code cancelled."); onCancelled(); }}>
        Cancel this code
      </Btn>
    </Sheet>
  );
}

// ---------------------------------------------------------------- SOS

function Sos({ sent, refresh }: { sent: Incident[]; refresh: () => void }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState("");
  const last = sent[0];
  const recent = last && Date.now() - new Date(last.created_at).getTime() < 30 * 60000 ? last : null;
  return (
    <>
      {recent && (
        <section className={"card visit " + (recent.ack_at ? "approved" : "pending")} aria-live="polite">
          <strong>{recent.ack_at ? "Security has seen your SOS and is responding." : "SOS sent. Waiting for security to answer."}</strong>
          <span className="muted">Sent {minutesAgo(recent.created_at)}{recent.ack_at ? ` · answered ${minutesAgo(recent.ack_at)}` : ""}</span>
        </section>
      )}
      <div className="sos-wrap">
        <button className="sos-button" onClick={() => setConfirm(true)} aria-label="Send an SOS to security">SOS</button>
        <p className="muted">Alerts the guard at the gate and the administrator at once, with your name, unit and phone number.</p>
        <p className="small muted">For a life-threatening emergency also phone 10111 (police) or 10177 (ambulance).</p>
      </div>
      {confirm && (
        <Sheet title="Send SOS to security?" onClose={() => setConfirm(false)}>
          <Field label="What is wrong?" hint="optional">
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Someone is trying to open my door" />
          </Field>
          <Btn kind="stop" big onClick={async () => {
            await call("tenant_sos", { p_note: note });
            setConfirm(false); setNote("");
            toast("SOS sent to security.");
            refresh();
          }}>Send SOS now</Btn>
          <Btn kind="quiet" onClick={() => setConfirm(false)}>Cancel</Btn>
        </Sheet>
      )}
    </>
  );
}

// ---------------------------------------------------------------- messages

export function Messages({ notices, readAt }: { notices: Notice[]; readAt?: string }) {
  if (notices.length === 0) return <Empty>No messages from the administrator yet.</Empty>;
  return (
    <ul className="list">
      {notices.map((n) => (
        <li key={n.id} className={"card message" + (readAt !== undefined && n.created_at > readAt ? " unread" : "")}>
          <strong>{n.title}</strong>
          <p>{n.body}</p>
          <span className="muted small">{fmtDateTime(n.created_at)}</span>
        </li>
      ))}
    </ul>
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
                  {v.category && CATEGORY_LABEL[v.category] ? ` · ${CATEGORY_LABEL[v.category]}` : ""}
                  {v.approval && v.approval !== "code" ? ` · ${APPROVAL_LABEL[v.approval]}` : ""}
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

export function Account({ profile, unit, vehicles, refresh, reload }: {
  profile: Profile; unit?: string; vehicles?: Vehicle[]; refresh?: () => void; reload: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(profile.full_name);
  const [phone, setPhone] = useState(profile.phone ?? "");
  const [plate, setPlate] = useState("");
  const [desc, setDesc] = useState("");
  return (
    <>
      <section className="card profile-band">
        <Avatar name={profile.full_name} />
        <div className="grow">
          <strong>{profile.full_name}</strong>
          <span className="muted">{[unit && `Unit ${unit}`, profile.phone, profile.username].filter(Boolean).join(" · ")}</span>
        </div>
      </section>
      {vehicles && <PushCard always />}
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
