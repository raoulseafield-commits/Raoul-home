import { useEffect, useMemo, useState } from "react";
import { call, friendly, invoke, supabase, type Incident, type Profile, type Role, type Unit, type Visit } from "../supabase";
import { byLabel, downloadCsv, fmtDateTime, fmtTime, minutesAgo, saDate, useLive } from "../lib";
import { APPROVAL_LABEL, Btn, Empty, Field, Sheet, Shell, STATUS_LABEL, StatusPill, useToast } from "../ui";
import { Account } from "./Tenant";

type AdminData = { units: Unit[]; people: Profile[]; visits: Visit[]; incidents: Incident[] };

export default function Admin({ profile, onSignOut, reload }: { profile: Profile; onSignOut: () => void; reload: () => void }) {
  const [tab, setTab] = useState("overview");
  const { data, refresh } = useLive<AdminData>(async () => {
    const [units, people, visits, incidents] = await Promise.all([
      supabase.from("units").select("*"),
      supabase.from("profiles").select("*").order("username"),
      supabase.from("visits").select("*").order("created_at", { ascending: false }).limit(500),
      supabase.from("incidents").select("*").order("created_at", { ascending: false }).limit(100),
    ]);
    const failed = [units, people, visits, incidents].find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);
    return {
      units: (units.data as Unit[]).sort(byLabel), people: people.data as Profile[],
      visits: visits.data as Visit[], incidents: incidents.data as Incident[],
    };
  }, ["visits", "incidents"]);

  const maps = useMemo(() => {
    const unit = new Map((data?.units ?? []).map((u) => [u.id, u.label]));
    const person = new Map((data?.people ?? []).map((p) => [p.id, p.full_name]));
    return {
      unit: (id: string | null) => (id && unit.get(id)) || "?",
      person: (id: string | null) => (id && person.get(id)) || "removed account",
    };
  }, [data]);

  const openAlerts = (data?.incidents ?? []).filter((i) => !i.ack_at);

  return (
    <Shell
      title="Jenny's Place · Admin" who={profile.full_name} onSignOut={onSignOut} tab={tab} onTab={setTab}
      tabs={[
        { id: "overview", label: "Overview" },
        { id: "visitors", label: "Visitors" },
        { id: "people", label: "People" },
        { id: "units", label: "Units" },
        { id: "alerts", label: "Alerts", badge: openAlerts.length, alert: true },
        { id: "audit", label: "Audit log" },
        { id: "settings", label: "Settings" },
      ]}
    >
      {!data ? <Empty>Loading…</Empty> : (
        <>
          {openAlerts.some((i) => i.kind === "panic") && tab !== "alerts" && (
            <button className="panic-banner" onClick={() => setTab("alerts")}>
              Panic alert from the gate, {minutesAgo(openAlerts.find((i) => i.kind === "panic")!.created_at)}. Tap to view.
            </button>
          )}
          {tab === "overview" && <Overview data={data} maps={maps} />}
          {tab === "visitors" && <Visitors data={data} maps={maps} />}
          {tab === "people" && <People data={data} me={profile} maps={maps} refresh={refresh} />}
          {tab === "units" && <Units data={data} refresh={refresh} />}
          {tab === "alerts" && <Alerts incidents={data.incidents} maps={maps} refresh={refresh} />}
          {tab === "audit" && <Audit maps={maps} />}
          {tab === "settings" && <Settings profile={profile} reload={reload} />}
        </>
      )}
    </Shell>
  );
}

type Maps = { unit: (id: string | null) => string; person: (id: string | null) => string };

// ---------------------------------------------------------------- overview

function Overview({ data, maps }: { data: AdminData; maps: Maps }) {
  const today = saDate();
  const isToday = (ts: string | null) => !!ts && new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date(ts)) === today;
  const onSite = data.visits.filter((v) => v.status === "on_site");
  const waiting = data.visits.filter((v) => v.status === "pending" || v.status === "approved");
  const stats = [
    ["On site now", onSite.length],
    ["Entries today", data.visits.filter((v) => isToday(v.entry_at)).length],
    ["Waiting at gate", waiting.length],
    ["Refused today", data.visits.filter((v) => v.status === "denied" && isToday(v.created_at)).length],
  ] as const;
  const setup = data.units.length === 0 || data.people.length <= 1;
  return (
    <>
      {setup && (
        <section className="card calm">
          <h2>Finish setting up</h2>
          <ol className="steps">
            <li className={data.units.length ? "done" : ""}>Add the units in the complex under <strong>Units</strong>.</li>
            <li className={data.people.some((p) => p.role === "guard") ? "done" : ""}>Create the guard's account under <strong>People</strong>.</li>
            <li className={data.people.some((p) => p.role === "tenant") ? "done" : ""}>Create an account for each tenant and give them their temporary password.</li>
          </ol>
        </section>
      )}
      <div className="stats">
        {stats.map(([label, n]) => (
          <div key={label} className="stat"><span>{label}</span><strong>{n}</strong></div>
        ))}
      </div>
      <section>
        <h2>Waiting at the gate</h2>
        {waiting.length === 0 ? <Empty>Nobody is waiting.</Empty> : <VisitList visits={waiting} maps={maps} />}
      </section>
      <section>
        <h2>On site now</h2>
        {onSite.length === 0 ? <Empty>No visitors on site.</Empty> : <VisitList visits={onSite} maps={maps} />}
      </section>
    </>
  );
}

function VisitList({ visits, maps, onPick }: { visits: Visit[]; maps: Maps; onPick?: (v: Visit) => void }) {
  return (
    <ul className="list">
      {visits.map((v) => (
        <li key={v.id} className={"row" + (onPick ? " tap" : "")} onClick={onPick && (() => onPick(v))}>
          <div className="unit-tag">{maps.unit(v.unit_id)}</div>
          <div className="grow">
            <strong>{v.visitor_name}</strong>
            <span className="muted">
              {[fmtDateTime(v.entry_at ?? v.created_at), v.exit_at && `out ${fmtTime(v.exit_at)}`, v.vehicle_plate, v.purpose].filter(Boolean).join(" · ")}
            </span>
          </div>
          <StatusPill status={v.status} />
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- visitors

function Visitors({ data, maps }: { data: AdminData; maps: Maps }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState(saDate(-30));
  const [to, setTo] = useState(saDate());
  const [rows, setRows] = useState<Visit[] | null>(null);
  const [picked, setPicked] = useState<Visit | null>(null);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    (async () => {
      let query = supabase.from("visits").select("*")
        .gte("created_at", from + "T00:00:00+02:00").lte("created_at", to + "T23:59:59+02:00")
        .order("created_at", { ascending: false }).limit(1000);
      if (status) query = query.eq("status", status);
      const { data: found, error } = await query;
      if (!live) return;
      if (error) toast(friendly(error.message), "error");
      setRows((found as Visit[]) ?? []);
    })();
    return () => { live = false; };
    // refetch when the live data changes too
  }, [from, to, status, data.visits, toast]);

  const needle = q.trim().toUpperCase();
  const shown = (rows ?? []).filter((v) =>
    !needle || v.visitor_name.toUpperCase().includes(needle) || (v.vehicle_plate ?? "").includes(needle.replace(/\s/g, ""))
    || (v.visitor_phone ?? "").includes(needle) || maps.unit(v.unit_id).toUpperCase() === needle);

  function exportCsv() {
    downloadCsv(`jennys-place-visitors-${from}-to-${to}.csv`, [
      ["Unit", "Visitor", "Phone", "Vehicle", "Purpose", "Status", "Approved by", "Arrived", "Entered", "Left", "Guard"],
      ...shown.map((v) => [
        maps.unit(v.unit_id), v.visitor_name, v.visitor_phone, v.vehicle_plate, v.purpose, STATUS_LABEL[v.status],
        v.approval ? APPROVAL_LABEL[v.approval] : "", fmtDateTime(v.created_at), fmtDateTime(v.entry_at), fmtDateTime(v.exit_at), maps.person(v.guard_id),
      ]),
    ]);
  }

  return (
    <section>
      <h2>Visitor log</h2>
      <div className="filters">
        <input type="search" placeholder="Search name, plate, phone or unit" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search visitors" />
        <label>From <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To <input type="date" value={to} min={from} max={saDate()} onChange={(e) => setTo(e.target.value)} /></label>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <Btn onClick={exportCsv} disabled={!shown.length}>Download CSV</Btn>
      </div>
      {rows === null ? <Empty>Loading…</Empty> : shown.length === 0 ? <Empty>No visitors match.</Empty> : (
        <>
          <p className="muted small">{shown.length} {shown.length === 1 ? "visit" : "visits"}. Tap one for details.</p>
          <VisitList visits={shown} maps={maps} onPick={setPicked} />
        </>
      )}
      {picked && <VisitDetail visit={picked} maps={maps} onClose={() => setPicked(null)} />}
    </section>
  );
}

type Identity = { id_number: string | null; licence_number: string | null; licence_photo_path: string | null; visitor_photo_path: string | null };

function VisitDetail({ visit: v, maps, onClose }: { visit: Visit; maps: Maps; onClose: () => void }) {
  const [identity, setIdentity] = useState<Identity | null | "none">(null);
  const [photos, setPhotos] = useState<{ label: string; url: string }[]>([]);

  async function reveal() {
    const found = await call<Identity | null>("admin_get_identity", { p_visit_id: v.id });
    if (!found) return setIdentity("none");
    setIdentity(found);
    const wanted = [["Licence card", found.licence_photo_path], ["Visitor or vehicle", found.visitor_photo_path]] as const;
    const urls: { label: string; url: string }[] = [];
    for (const [label, path] of wanted) {
      if (!path) continue;
      const { data } = await supabase.storage.from("visit-photos").createSignedUrl(path, 300);
      if (data) urls.push({ label, url: data.signedUrl });
    }
    setPhotos(urls);
  }

  const facts: [string, string | null][] = [
    ["Unit", maps.unit(v.unit_id)], ["Phone", v.visitor_phone], ["Vehicle", v.vehicle_plate], ["Purpose", v.purpose],
    ["Arrived at gate", fmtDateTime(v.created_at)],
    ["Decision", v.approval ? `${v.status === "denied" ? "Refused" : "Approved"} by ${APPROVAL_LABEL[v.approval]}${v.approval !== "code" ? ` (${maps.person(v.decided_by)})` : ""}` : null],
    ["Note", v.decision_note], ["Entered", fmtDateTime(v.entry_at)], ["Left", fmtDateTime(v.exit_at)], ["Guard", v.guard_id && maps.person(v.guard_id)],
  ];
  return (
    <Sheet title={v.visitor_name} onClose={onClose}>
      <StatusPill status={v.status} />
      <dl className="facts">
        {facts.filter(([, val]) => val).map(([k, val]) => (<div key={k}><dt>{k}</dt><dd>{val}</dd></div>))}
      </dl>
      {identity === null && (
        <>
          <Btn onClick={reveal}>Show ID details and photos</Btn>
          <p className="muted small">Each time ID details are opened it is recorded in the audit log.</p>
        </>
      )}
      {identity === "none" && <p className="muted">No ID details are stored for this visit. They may have passed the retention period.</p>}
      {identity && identity !== "none" && (
        <>
          <dl className="facts">
            <div><dt>ID or passport</dt><dd>{identity.id_number ?? "Not recorded"}</dd></div>
            <div><dt>Licence number</dt><dd>{identity.licence_number ?? "Not recorded"}</dd></div>
          </dl>
          <div className="photo-row">
            {photos.map((p) => (
              <figure key={p.label}><img src={p.url} alt={p.label} /><figcaption>{p.label}</figcaption></figure>
            ))}
          </div>
          {photos.length === 0 && <p className="muted">No photos were taken.</p>}
        </>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- people

const ROLE_LABEL: Record<Role, string> = { admin: "Administrators", guard: "Guards", tenant: "Tenants" };

function People({ data, me, maps, refresh }: { data: AdminData; me: Profile; maps: Maps; refresh: () => void }) {
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Profile | null>(null);
  const [issued, setIssued] = useState<{ username: string; password: string } | null>(null);
  return (
    <>
      <Btn kind="primary" big className="wide" onClick={() => setAdding(true)}>Add a person</Btn>
      {(["guard", "tenant", "admin"] as Role[]).map((role) => {
        const group = data.people.filter((p) => p.role === role)
          .sort((a, b) => maps.unit(a.unit_id).localeCompare(maps.unit(b.unit_id), undefined, { numeric: true }) || a.full_name.localeCompare(b.full_name));
        return (
          <section key={role}>
            <h2>{ROLE_LABEL[role]} <span className="count">{group.length}</span></h2>
            {group.length === 0 ? <Empty>None yet.</Empty> : (
              <ul className="list">
                {group.map((p) => (
                  <li key={p.id} className="row tap" onClick={() => setPicked(p)}>
                    {role === "tenant" && <div className="unit-tag">{maps.unit(p.unit_id)}</div>}
                    <div className="grow">
                      <strong>{p.full_name}{p.id === me.id ? " (you)" : ""}</strong>
                      <span className="muted">{p.username}{p.phone ? ` · ${p.phone}` : ""}</span>
                    </div>
                    {!p.active ? <span className="pill denied">Deactivated</span>
                      : p.must_change_password ? <span className="pill pending">Not signed in yet</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {adding && <AddPerson units={data.units} onClose={() => setAdding(false)}
        onDone={(username, password) => { setAdding(false); setIssued({ username, password }); refresh(); }} />}
      {picked && <EditPerson person={picked} me={me} units={data.units} onClose={() => setPicked(null)}
        onChanged={() => { setPicked(null); refresh(); }}
        onIssued={(password) => { setIssued({ username: picked.username, password }); setPicked(null); refresh(); }} />}
      {issued && (
        <Sheet title="Give these to the person" onClose={() => setIssued(null)}>
          <dl className="facts">
            <div><dt>Username</dt><dd className="mono">{issued.username}</dd></div>
            <div><dt>Temporary password</dt><dd className="mono">{issued.password}</dd></div>
          </dl>
          <p className="muted">This password is shown once. They must choose their own password the first time they sign in. Hand it over in person or by phone, not in a group chat.</p>
          <Btn onClick={async () => { await navigator.clipboard.writeText(`Username: ${issued.username}\nTemporary password: ${issued.password}`); }}>Copy</Btn>
          <Btn kind="primary" onClick={() => setIssued(null)}>Done</Btn>
        </Sheet>
      )}
    </>
  );
}

function AddPerson({ units, onClose, onDone }: { units: Unit[]; onClose: () => void; onDone: (username: string, password: string) => void }) {
  const [role, setRole] = useState<Role>("tenant");
  const [unitId, setUnitId] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [username, setUsername] = useState("");
  async function create() {
    const res = await invoke<{ username: string; temp_password: string }>("admin-users", {
      action: "create", role, unit_id: unitId || null, full_name: name, phone, username,
    });
    onDone(res.username, res.temp_password);
  }
  return (
    <Sheet title="Add a person" onClose={onClose}>
      <div className="chips" role="group" aria-label="Role">
        {(["tenant", "guard", "admin"] as Role[]).map((r) => (
          <button type="button" key={r} className={"chip" + (role === r ? " on" : "")} onClick={() => setRole(r)}>
            {r === "tenant" ? "Tenant" : r === "guard" ? "Guard" : "Administrator"}
          </button>
        ))}
      </div>
      {role === "tenant" && (
        <Field label="Unit">
          <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">Choose unit…</option>
            {units.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>Unit {u.label}</option>)}
          </select>
        </Field>
      )}
      <Field label="Full name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" /></Field>
      <Field label="Cellphone" hint={role === "tenant" ? "the guard phones this number" : "optional"}>
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
      </Field>
      <Field label="Username" hint="what they type to sign in, e.g. unit12 or thabo.m">
        <input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""))}
          maxLength={30} autoCapitalize="none" autoCorrect="off" autoComplete="off" />
      </Field>
      {role === "admin" && <p className="notice">Administrators can see ID details, manage every account and read the audit log.</p>}
      <Btn kind="primary" big onClick={create}>Create account</Btn>
    </Sheet>
  );
}

function EditPerson({ person, me, units, onClose, onChanged, onIssued }: {
  person: Profile; me: Profile; units: Unit[]; onClose: () => void; onChanged: () => void; onIssued: (password: string) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(person.full_name);
  const [phone, setPhone] = useState(person.phone ?? "");
  const [unitId, setUnitId] = useState(person.unit_id ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const self = person.id === me.id;
  const run = (body: Record<string, unknown>) => invoke("admin-users", { user_id: person.id, ...body });
  return (
    <Sheet title={person.full_name} onClose={onClose}>
      <Field label="Full name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
      <Field label="Cellphone"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} /></Field>
      {person.role === "tenant" && (
        <Field label="Unit">
          <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            {units.map((u) => <option key={u.id} value={u.id}>Unit {u.label}</option>)}
          </select>
        </Field>
      )}
      <Btn kind="primary" onClick={async () => {
        await run({ action: "update", full_name: name, phone, unit_id: person.role === "tenant" ? unitId : null });
        toast("Saved."); onChanged();
      }}>Save changes</Btn>
      <hr />
      <Btn onClick={async () => onIssued((await run({ action: "reset_password" })).temp_password)}>Reset password</Btn>
      {!self && (
        <>
          <Btn onClick={async () => {
            await run({ action: "set_active", active: !person.active });
            toast(person.active ? "Account deactivated. They are signed out everywhere." : "Account reactivated.");
            onChanged();
          }}>{person.active ? "Deactivate account" : "Reactivate account"}</Btn>
          {!confirmDelete ? <Btn kind="quiet" onClick={() => setConfirmDelete(true)}>Delete account…</Btn> : (
            <Btn kind="stop" onClick={async () => { await run({ action: "delete" }); toast("Account deleted."); onChanged(); }}>
              Yes, delete {person.username} for good
            </Btn>
          )}
        </>
      )}
      <p className="muted small">Username: {person.username}. Created {fmtDateTime(person.created_at)}.</p>
    </Sheet>
  );
}

// ---------------------------------------------------------------- units

function Units({ data, refresh }: { data: AdminData; refresh: () => void }) {
  const toast = useToast();
  const [from, setFrom] = useState("1");
  const [to, setTo] = useState("");
  const [prefix, setPrefix] = useState("");
  const [single, setSingle] = useState("");
  const tenantsIn = (id: string) => data.people.filter((p) => p.unit_id === id && p.active).length;
  const write = async (q: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await q;
    if (error) throw new Error(friendly(error.message));
    refresh();
  };
  return (
    <>
      <section className="card">
        <h2>Add units</h2>
        <p className="muted">Number a whole range at once, for example 1 to 48. Units that already exist are skipped.</p>
        <div className="inline-form">
          <label>From <input inputMode="numeric" value={from} onChange={(e) => setFrom(e.target.value.replace(/\D/g, ""))} /></label>
          <label>To <input inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value.replace(/\D/g, ""))} /></label>
          <label>Prefix <input value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={8} placeholder="optional, e.g. A" /></label>
          <Btn kind="primary" onClick={async () => {
            if (!from || !to) throw new Error("Enter the first and last unit number.");
            const n = await call<number>("admin_create_units", { p_from: Number(from), p_to: Number(to), p_prefix: prefix });
            toast(`${n} ${n === 1 ? "unit" : "units"} added.`);
            refresh();
          }}>Add range</Btn>
        </div>
        <div className="inline-form">
          <input value={single} onChange={(e) => setSingle(e.target.value)} maxLength={20} placeholder="Or one unit, e.g. 12B" aria-label="Single unit name" />
          <Btn onClick={async () => {
            if (!single.trim()) throw new Error("Enter the unit name.");
            await write(supabase.from("units").insert({ label: single.trim() }));
            setSingle("");
          }}>Add unit</Btn>
        </div>
      </section>
      <section>
        <h2>Units <span className="count">{data.units.length}</span></h2>
        {data.units.length === 0 ? <Empty>No units yet.</Empty> : (
          <ul className="list unit-grid">
            {data.units.map((u) => (
              <li key={u.id} className={"row" + (u.active ? "" : " off")}>
                <div className="unit-tag">{u.label}</div>
                <div className="grow"><span className="muted">{tenantsIn(u.id)} {tenantsIn(u.id) === 1 ? "tenant" : "tenants"}{u.active ? "" : " · closed"}</span></div>
                <Btn kind="quiet" onClick={() => write(supabase.from("units").update({ active: !u.active }).eq("id", u.id))}>{u.active ? "Close" : "Open"}</Btn>
                <Btn kind="quiet" onClick={() => write(supabase.from("units").delete().eq("id", u.id))}>Delete</Btn>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- alerts

function Alerts({ incidents, maps, refresh }: { incidents: Incident[]; maps: Maps; refresh: () => void }) {
  return (
    <section>
      <h2>Alerts and incident reports</h2>
      {incidents.length === 0 ? <Empty>No alerts.</Empty> : (
        <ul className="list">
          {incidents.map((i) => (
            <li key={i.id} className={"card visit " + (i.ack_at ? "" : i.kind === "panic" ? "denied" : "pending")}>
              <div className="row">
                <div className="grow">
                  <strong>{i.kind === "panic" ? "Panic alert" : "Incident report"}</strong>
                  <span className="muted">{fmtDateTime(i.created_at)} · {maps.person(i.created_by)}</span>
                </div>
                {i.ack_at ? <span className="pill exited">Seen</span>
                  : <Btn kind="primary" onClick={async () => { await call("ack_incident", { p_id: i.id }); refresh(); }}>Mark as seen</Btn>}
              </div>
              {i.note && <p>{i.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- audit

type AuditRow = { id: number; at: string; actor: string | null; actor_role: Role | null; action: string; entity: string | null; details: Record<string, unknown> };
const ACTION_LABEL: Record<string, string> = {
  "pass.created": "Created a visitor code", "pass.cancelled": "Cancelled a visitor code", "pass.lookup_failed": "Entered a wrong code",
  "pass.lookup_locked": "Code entry locked after wrong codes", "visit.admitted_with_code": "Let a visitor in with a code",
  "visit.requested": "Logged a visitor without a code", "visit.approved": "Approved a visitor", "visit.denied": "Refused a visitor",
  "visit.entered": "Let an approved visitor in", "visit.exited": "Signed a visitor out", "visit.cancelled": "Cancelled a gate request",
  "incident.panic": "Sent a panic alert", "incident.incident": "Reported an incident", "incident.acknowledged": "Marked an alert as seen",
  "identity.viewed": "Opened a visitor's ID details", "user.created": "Created an account", "user.password_reset": "Reset a password",
  "user.activated": "Reactivated an account", "user.deactivated": "Deactivated an account", "user.updated": "Edited an account",
  "user.deleted": "Deleted an account", "password.changed": "Changed own password", "units.insert": "Added a unit",
  "units.update": "Changed a unit", "units.delete": "Deleted a unit", "settings.update": "Changed a setting",
  "vehicles.insert": "Added a vehicle", "vehicles.delete": "Removed a vehicle", "purge.run": "Old records purged",
};

function Audit({ maps }: { maps: Maps }) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [done, setDone] = useState(false);
  const toast = useToast();
  async function more(reset = false) {
    const before = reset ? null : rows[rows.length - 1]?.id;
    let q = supabase.from("audit_log").select("*").order("id", { ascending: false }).limit(100);
    if (before) q = q.lt("id", before);
    const { data, error } = await q;
    if (error) return toast(friendly(error.message), "error");
    setRows(reset ? (data as AuditRow[]) : [...rows, ...(data as AuditRow[])]);
    setDone(data.length < 100);
  }
  useEffect(() => { more(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const detail = (r: AuditRow) => {
    const d = r.details ?? {};
    return [d.visitor, d.username, d.label && `unit ${d.label}`, d.plate, d.note, d.unit && `unit ${d.unit}`]
      .filter((x) => typeof x === "string" && x).join(" · ");
  };
  return (
    <section>
      <h2>Audit log</h2>
      <p className="muted">Every action at the gate and every account change. This record cannot be edited or deleted.</p>
      <ul className="list audit">
        {rows.map((r) => (
          <li key={r.id} className="row">
            <time>{fmtDateTime(r.at)}</time>
            <div className="grow">
              <strong>{ACTION_LABEL[r.action] ?? r.action}</strong>
              <span className="muted">{[r.actor ? maps.person(r.actor) : "System", detail(r)].filter(Boolean).join(" · ")}</span>
            </div>
          </li>
        ))}
      </ul>
      {!done && <Btn onClick={() => more()}>Show older</Btn>}
    </section>
  );
}

// ---------------------------------------------------------------- settings

function Settings({ profile, reload }: { profile: Profile; reload: () => void }) {
  const toast = useToast();
  const [identityDays, setIdentityDays] = useState("");
  const [logDays, setLogDays] = useState("");
  useEffect(() => {
    supabase.from("settings").select("*").then(({ data }) => {
      for (const s of data ?? []) {
        if (s.key === "identity_retention_days") setIdentityDays(String(s.value));
        if (s.key === "log_retention_days") setLogDays(String(s.value));
      }
    });
  }, []);
  async function save() {
    const a = Number(identityDays), b = Number(logDays);
    if (!(a >= 1 && a <= 365) || !(b >= 30 && b <= 1825)) throw new Error("ID details: 1 to 365 days. Visitor log: 30 to 1825 days.");
    for (const [key, value] of [["identity_retention_days", a], ["log_retention_days", b]] as const) {
      const { error } = await supabase.from("settings").update({ value }).eq("key", key);
      if (error) throw new Error(friendly(error.message));
    }
    toast("Retention saved.");
  }
  return (
    <>
      <section className="card">
        <h2>How long records are kept</h2>
        <p className="muted">POPIA requires that personal information is not kept longer than needed. Older records are deleted for good.</p>
        <Field label="ID numbers, licence numbers and photos" hint="days">
          <input inputMode="numeric" value={identityDays} onChange={(e) => setIdentityDays(e.target.value.replace(/\D/g, ""))} />
        </Field>
        <Field label="Visitor log (names, plates, times)" hint="days">
          <input inputMode="numeric" value={logDays} onChange={(e) => setLogDays(e.target.value.replace(/\D/g, ""))} />
        </Field>
        <div className="btn-row">
          <Btn kind="primary" onClick={save}>Save</Btn>
          <Btn onClick={async () => {
            const r = await invoke<{ identities: number; photos: number; visits: number }>("purge", {});
            toast(`Deleted ${r.identities} ID records, ${r.photos} photos and ${r.visits} old visits.`);
          }}>Delete expired records now</Btn>
        </div>
      </section>
      <Account profile={profile} reload={reload} />
    </>
  );
}
