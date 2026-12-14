import { useEffect, useMemo, useState } from "react";
import { ContactAdmin } from "../Contacts";
import { RecoveryCard, useRecoveryStatus } from "../Recovery";
import { FaceEditor, WorkerCard as GateCard } from "../Pass";
import { call, friendly, invoke, supabase, type Incident, type Notice, type Profile, type Role, type Unit, type Visit, type Worker, type WorkerKind } from "../supabase";
import { byLabel, downloadCsv, fmtDateTime, fmtTime, minutesAgo, saDate, useLive } from "../lib";
import { APPROVAL_LABEL, Btn, CATEGORY_LABEL, DAY_NAMES, Empty, Field, Sheet, Shell, STATUS_LABEL, StatusPill, useToast } from "../ui";
import { Account, ExitCode } from "./Tenant";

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
  const urgent = openAlerts.find((i) => i.kind !== "incident");

  return (
    <Shell
      title="Jenny's Place" who={`Administrator · ${profile.full_name}`} onSignOut={onSignOut} tab={tab} onTab={setTab}
      tabs={[
        { id: "overview", label: "Overview", icon: "home" },
        { id: "visitors", label: "Visitors", icon: "visitors" },
        { id: "people", label: "People", icon: "people" },
        { id: "alerts", label: "Alerts", icon: "alerts", badge: openAlerts.length, alert: true },
        { id: "workers", label: "Workers", icon: "workers", hint: "Domestic, garden and maintenance staff and their codes" },
        { id: "messages", label: "Messages", icon: "messages", hint: "Post a notice to all residents and the gate" },
        { id: "contacts", label: "Contact numbers", icon: "people", hint: "Guard and maintenance numbers residents can phone" },
        { id: "banned", label: "Banned list", icon: "sos", hint: "Vehicles and people the gate must refuse" },
        { id: "units", label: "Units", icon: "units", hint: "The units in the complex" },
        { id: "audit", label: "Audit log", icon: "audit", hint: "Everything that was done, and by whom" },
        { id: "settings", label: "Settings", icon: "settings", hint: "Complex details, record keeping and your account" },
      ]}
    >
      {!data ? <Empty>Loading…</Empty> : (
        <>
          {urgent && tab !== "alerts" && (
            <button className="panic-banner" onClick={() => setTab("alerts")}>
              {urgent.kind === "sos" ? `SOS from unit ${maps.unit(urgent.unit_id)}` : "Panic alert from the gate"}, {minutesAgo(urgent.created_at)}. Tap to view.
            </button>
          )}
          {tab === "overview" && <Overview data={data} maps={maps} />}
          {tab === "visitors" && <Visitors data={data} maps={maps} />}
          {tab === "people" && <People data={data} me={profile} maps={maps} refresh={refresh} />}
          {tab === "workers" && <Workers units={data.units} maps={maps} />}
          {tab === "messages" && <NoticeBoard />}
          {tab === "banned" && <BannedList />}
          {tab === "contacts" && <ContactAdmin />}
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
  const recovery = useRecoveryStatus().status;
  return (
    <>
      {recovery?.left === 0 && (
        <section className="card warn">
          <h2>Protect this account</h2>
          <p>You have no recovery codes. If you forget your password you will be locked out. Make them under <strong>More</strong>, then <strong>Settings</strong>.</p>
        </section>
      )}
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
              {[fmtDateTime(v.entry_at ?? v.created_at), v.exit_at && `out ${fmtTime(v.exit_at)}`, CATEGORY_LABEL[v.category ?? ""], v.vehicle_plate, v.purpose].filter(Boolean).join(" · ")}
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
      ["Unit", "Name", "Type", "Service", "Phone", "Vehicle", "Vehicle description", "Disc", "Driver's licence", "Purpose", "Status", "Approved by", "Arrived", "Entered", "Left", "Exit note", "Guard"],
      ...shown.map((v) => [
        maps.unit(v.unit_id), v.visitor_name, CATEGORY_LABEL[v.category ?? ""] ?? "", v.service, v.visitor_phone,
        v.on_foot ? "On foot" : v.vehicle_plate, v.vehicle_desc, scanWord(v, "disc"), scanWord(v, "licence"), v.purpose, STATUS_LABEL[v.status],
        v.approval ? APPROVAL_LABEL[v.approval] : "", fmtDateTime(v.created_at), fmtDateTime(v.entry_at), fmtDateTime(v.exit_at), v.exit_note, maps.person(v.guard_id),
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

/** Whether the disc or licence was read by the scanner or typed by the guard. */
function scanWord(v: Visit, what: "disc" | "licence"): string {
  if (v.on_foot && what === "disc") return "";
  if (!v.entry_at && v.status !== "pending" && v.status !== "approved" && v.status !== "denied") return "";
  if (what === "disc") return v.disc_scanned ? "Scanned" : "Typed in";
  return v.licence_scanned ? "Scanned" : v.on_foot ? "" : "Typed in";
}

type Identity = { scanned_name: string | null; id_number: string | null; licence_number: string | null; licence_photo_path: string | null; visitor_photo_path: string | null; disc_photo_path: string | null };

function VisitDetail({ visit: v, maps, onClose }: { visit: Visit; maps: Maps; onClose: () => void }) {
  const [identity, setIdentity] = useState<Identity | null | "none">(null);
  const [photos, setPhotos] = useState<{ label: string; url: string }[]>([]);
  const [exitCode, setExitCode] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  async function reveal() {
    const found = await call<Identity | null>("admin_get_identity", { p_visit_id: v.id });
    if (!found) return setIdentity("none");
    setIdentity(found);
    const wanted = [["Licence disc", found.disc_photo_path], ["Licence card", found.licence_photo_path], ["Front of the car", found.visitor_photo_path]] as const;
    const urls: { label: string; url: string }[] = [];
    for (const [label, path] of wanted) {
      if (!path) continue;
      const { data } = await supabase.storage.from("visit-photos").createSignedUrl(path, 300);
      if (data) urls.push({ label, url: data.signedUrl });
    }
    setPhotos(urls);
  }

  const facts: [string, string | null][] = [
    ["Unit", maps.unit(v.unit_id)], ["Type", [CATEGORY_LABEL[v.category ?? ""], v.service].filter(Boolean).join(" · ") || null],
    ["Phone", v.visitor_phone],
    ["Vehicle", v.on_foot ? "On foot" : [v.vehicle_plate, v.vehicle_desc].filter(Boolean).join(" · ") || null],
    ["Licence disc", scanWord(v, "disc") || null], ["Driver's licence", scanWord(v, "licence") || null], ["Purpose", v.purpose],
    ["Arrived at gate", fmtDateTime(v.created_at)],
    ["Decision", v.approval ? `${v.status === "denied" ? "Refused" : "Approved"} by ${APPROVAL_LABEL[v.approval]}${v.approval !== "code" ? ` (${maps.person(v.decided_by)})` : ""}` : null],
    ["Note", v.decision_note], ["Entered", fmtDateTime(v.entry_at)], ["Left", fmtDateTime(v.exit_at)],
    ["Left without code", v.exit_note], ["Guard", v.guard_id && maps.person(v.guard_id)],
  ];
  return (
    <Sheet title={v.visitor_name} onClose={onClose}>
      <StatusPill status={v.status} />
      <dl className="facts">
        {facts.filter(([, val]) => val).map(([k, val]) => (<div key={k}><dt>{k}</dt><dd>{val}</dd></div>))}
      </dl>
      {v.status === "on_site" && (note === null ? (
        <div className="btn-row two">
          <Btn onClick={() => setExitCode(true)}>New exit code</Btn>
          <Btn kind="quiet" onClick={() => setNote("")}>Sign out without a code</Btn>
        </div>
      ) : (
        <>
          <Field label="Why is there no code?" hint="this is recorded">
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. resident cannot be reached" />
          </Field>
          {error && <p className="error" role="alert">{error}</p>}
          <Btn kind="primary" onClick={async () => {
            try {
              await call("guard_exit", { p_visit_id: v.id, p_note: note });
              toast(`${v.visitor_name} signed out.`);
              onClose();
            } catch (e) { setError(friendly(e instanceof Error ? e.message : String(e))); }
          }}>Sign out</Btn>
        </>
      ))}
      {exitCode && <ExitCode visit={v} onClose={() => setExitCode(false)} />}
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
            <div><dt>Name on licence</dt><dd>{identity.scanned_name ?? "Not recorded"}</dd></div>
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
  const toast = useToast();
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
          <p className="muted">This password is shown once and works once: they must choose their own password the first time they sign in. Send the invitation to the person directly, never to a group chat.</p>
          <Btn kind="primary" big onClick={async () => {
            const text = inviteText(issued.username, issued.password);
            if (navigator.share) { try { await navigator.share({ text }); } catch { /* closed the share sheet */ } }
            else { await navigator.clipboard.writeText(text); toast("Invitation copied. Paste it to the person."); }
          }}>Send invitation</Btn>
          <a className="btn plain big" target="_blank" rel="noreferrer"
            href={`https://wa.me/?text=${encodeURIComponent(inviteText(issued.username, issued.password))}`}>Send on WhatsApp</a>
          <Btn kind="quiet" onClick={() => setIssued(null)}>Done</Btn>
        </Sheet>
      )}
    </>
  );
}

/** The welcome message a new resident or guard receives, with everything needed to get started. */
function inviteText(username: string, password: string): string {
  return [
    "Welcome to Jenny's Place Access Control.",
    "",
    `1. Open ${window.location.origin} on your phone.`,
    `2. Sign in with username ${username} and one-time password ${password}`,
    "3. Choose your own password when asked.",
    "4. Add the app to your home screen: on iPhone tap Share, then Add to Home Screen; on Android tap the menu, then Install app.",
    "",
    "Residents create access codes for visitors in the app. The gate asks every visitor for their code on the way in and again on the way out.",
  ].join("\n");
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
      {person.role === "tenant" && <><hr /><FaceEditor kind="tenant" id={person.id} name={person.full_name} /></>}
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
      {incidents.length === 0 ? <Empty>No alerts.</Empty> : (
        <ul className="list">
          {incidents.map((i) => (
            <li key={i.id} className={"card visit " + (i.ack_at ? "" : i.kind === "incident" ? "pending" : "denied")}>
              <div className="row">
                <div className="grow">
                  <strong>{i.kind === "panic" ? "Panic alert from the gate" : i.kind === "sos" ? `SOS from unit ${maps.unit(i.unit_id)}` : "Incident report"}</strong>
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

// ---------------------------------------------------------------- workers

const WORKER_KINDS: { id: WorkerKind; label: string; plural: string }[] = [
  { id: "domestic", label: "Domestic worker", plural: "Domestic workers" },
  { id: "garden", label: "Garden service", plural: "Garden service" },
  { id: "maintenance", label: "Maintenance", plural: "Maintenance team" },
];
const dayList = (days: number[]) => (days.length === 7 ? "Every day" : days.map((d) => DAY_NAMES[d - 1]).join(", "));

function Workers({ units, maps }: { units: Unit[]; maps: Maps }) {
  const toast = useToast();
  const [rows, setRows] = useState<Worker[] | null>(null);
  const [editing, setEditing] = useState<Worker | "new" | null>(null);
  const [showing, setShowing] = useState<Worker | null>(null);
  const load = async () => {
    const { data, error } = await supabase.from("workers").select("*").order("full_name");
    if (error) return toast(friendly(error.message), "error");
    setRows(data as Worker[]);
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  return (
    <>
      <Btn kind="primary" big className="wide" onClick={() => setEditing("new")}>Register a worker</Btn>
      <p className="muted">Each worker gets their own code. It only works on their working days, and is used to come in and to leave.</p>
      {rows === null ? <Empty>Loading…</Empty> : WORKER_KINDS.map((k) => {
        const list = rows.filter((w) => w.kind === k.id);
        return (
          <section key={k.id}>
            <h2>{k.plural} <span className="muted">{list.length}</span></h2>
            {list.length === 0 ? <Empty>None registered.</Empty> : (
              <ul className="list">
                {list.map((w) => (
                  <li key={w.id} className="row tap" onClick={() => setShowing(w)}>
                    <div className="unit-tag">{w.unit_id ? maps.unit(w.unit_id) : "Site"}</div>
                    <div className="grow">
                      <strong>{w.full_name}</strong>
                      <span className="muted">{[w.company, dayList(w.days)].filter(Boolean).join(" · ")}</span>
                    </div>
                    {!w.active && <span className="pill cancelled">Deactivated</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {editing && (
        <WorkerForm worker={editing === "new" ? null : editing} units={units} onClose={() => setEditing(null)}
          onSaved={(w) => { setEditing(null); setShowing(w); load(); }} />
      )}
      {showing && (
        <WorkerCard worker={showing} unit={showing.unit_id ? maps.unit(showing.unit_id) : null} onClose={() => setShowing(null)}
          onEdit={() => { setEditing(showing); setShowing(null); }}
          onChanged={(w) => { setShowing(w); load(); }} />
      )}
    </>
  );
}

function WorkerForm({ worker, units, onClose, onSaved }: {
  worker: Worker | null; units: Unit[]; onClose: () => void; onSaved: (w: Worker) => void;
}) {
  const [kind, setKind] = useState<WorkerKind>(worker?.kind ?? "domestic");
  const [name, setName] = useState(worker?.full_name ?? "");
  const [phone, setPhone] = useState(worker?.phone ?? "");
  const [idNumber, setIdNumber] = useState(worker?.id_number ?? "");
  const [company, setCompany] = useState(worker?.company ?? "");
  const [unitId, setUnitId] = useState(worker?.unit_id ?? "");
  const [days, setDays] = useState<number[]>(worker?.days ?? []);
  const [active, setActive] = useState(worker?.active ?? true);
  const toggle = (d: number) => setDays((old) => (old.includes(d) ? old.filter((x) => x !== d) : [...old, d].sort()));
  async function save() {
    if (!name.trim()) throw new Error("Enter the worker's name.");
    if (!days.length) throw new Error("Choose at least one working day.");
    if (kind === "domestic" && !unitId) throw new Error("Choose the unit the domestic worker works for.");
    onSaved(await call<Worker>("admin_save_worker", {
      p_id: worker?.id ?? null, p_kind: kind, p_full_name: name, p_phone: phone, p_id_number: idNumber,
      p_company: company, p_unit_id: unitId || null, p_days: days, p_active: active,
    }));
  }
  return (
    <Sheet title={worker ? `Edit ${worker.full_name}` : "Register a worker"} onClose={onClose}>
      <div className="chips" role="group" aria-label="Type of worker">
        {WORKER_KINDS.map((k) => (
          <button type="button" key={k.id} className={"chip" + (kind === k.id ? " on" : "")} onClick={() => setKind(k.id)}>{k.label}</button>
        ))}
      </div>
      <Field label="Full name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" /></Field>
      <Field label={kind === "domestic" ? "Works for unit" : "Unit"} hint={kind === "domestic" ? undefined : "leave empty for the whole complex"}>
        <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          <option value="">{kind === "domestic" ? "Choose unit…" : "Whole complex"}</option>
          {units.map((u) => <option key={u.id} value={u.id}>Unit {u.label}</option>)}
        </select>
      </Field>
      {kind !== "domestic" && (
        <Field label="Company" hint="optional"><input value={company} onChange={(e) => setCompany(e.target.value)} maxLength={80} /></Field>
      )}
      <Field label="Cellphone" hint="optional"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} /></Field>
      <Field label="ID or passport number" hint="optional, only administrators can see it">
        <input value={idNumber} onChange={(e) => setIdNumber(e.target.value)} maxLength={20} autoComplete="off" />
      </Field>
      <div>
        <span className="field-label">Working days</span>
        <div className="chips" role="group" aria-label="Working days">
          {DAY_NAMES.map((d, i) => (
            <button type="button" key={d} className={"chip" + (days.includes(i + 1) ? " on" : "")} aria-pressed={days.includes(i + 1)} onClick={() => toggle(i + 1)}>{d}</button>
          ))}
        </div>
      </div>
      {worker && (
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Code is active</label>
      )}
      <Btn kind="primary" big onClick={save}>{worker ? "Save changes" : "Register and create code"}</Btn>
    </Sheet>
  );
}

function WorkerCard({ worker: w, unit, onClose, onEdit, onChanged }: {
  worker: Worker; unit: string | null; onClose: () => void; onEdit: () => void; onChanged: (w: Worker) => void;
}) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const message = `Hi ${w.full_name}, your gate code for Jenny's Place is ${w.code}. It works on ${dayList(w.days)}. Give it to the guard when you arrive and again when you leave. Do not share it.`;
  return (
    <Sheet title={w.full_name} onClose={onClose}>
      <div className="code-show" aria-label={`Code ${w.code.split("").join(" ")}`}>{w.code}</div>
      <p className="muted center">
        {[WORKER_KINDS.find((k) => k.id === w.kind)!.label, unit ? `unit ${unit}` : "whole complex", dayList(w.days)].join(" · ")}
        {!w.active && " · deactivated"}
      </p>
      <Btn kind="primary" big onClick={async () => {
        if (navigator.share) { try { await navigator.share({ text: message }); } catch { /* closed */ } }
        else { await navigator.clipboard.writeText(message); toast("Message copied. Paste it to the worker."); }
      }}>Send code to worker</Btn>
      <GateCard workerId={w.id} name={w.full_name} line={WORKER_KINDS.find((k) => k.id === w.kind)!.label} />
      <FaceEditor kind="worker" id={w.id} name={w.full_name} />
      <Btn onClick={onEdit}>Edit details or days</Btn>
      <Btn onClick={async () => {
        const code = await call<string>("admin_new_worker_code", { p_id: w.id });
        toast("New code issued. The old code no longer works.");
        onChanged({ ...w, code });
      }}>Issue a new code</Btn>
      {confirm ? (
        <Btn kind="stop" onClick={async () => { await call("admin_delete_worker", { p_id: w.id }); toast(`${w.full_name} removed.`); onClose(); onChanged(w); }}>
          Yes, remove {w.full_name}
        </Btn>
      ) : <Btn kind="quiet" onClick={() => setConfirm(true)}>Remove this worker</Btn>}
    </Sheet>
  );
}

// ---------------------------------------------------------------- audit

type AuditRow = { id: number; at: string; actor: string | null; actor_role: Role | null; action: string; entity: string | null; details: Record<string, unknown> };
const ACTION_LABEL: Record<string, string> = {
  "pass.created": "Created an access code", "pass.cancelled": "Cancelled an access code", "pass.lookup_failed": "Entered a wrong code",
  "pass.lookup_locked": "Code entry locked after wrong codes", "visit.admitted_with_code": "Let someone in with a code",
  "visit.requested": "Logged a visitor without a code", "visit.approved": "Approved a visitor", "visit.denied": "Refused a visitor",
  "visit.entered": "Let an approved visitor in", "visit.exited": "Signed someone out", "visit.exit_code_issued": "Gave a visitor a new exit code", "visit.cancelled": "Cancelled a gate request",
  "pass.resident_scanned": "Scanned a resident's pass", "pass.resident_refused": "Refused a deactivated resident's pass",
  "pass.resident_renewed": "Made a new resident pass", "pass.worker_renewed": "Made a new worker card",
  "contact.added": "Added a contact number", "contact.removed": "Removed a contact number",
  "banned.added": "Added to the banned list", "banned.removed": "Removed from the banned list",
  "banned.stopped": "Banned vehicle or person stopped at the gate",
  "incident.sos": "Sent an SOS", "notice.posted": "Posted a message", "notice.deleted": "Deleted a message",
  "incident.panic": "Sent a panic alert", "incident.incident": "Reported an incident", "incident.acknowledged": "Marked an alert as seen",
  "identity.viewed": "Opened a visitor's ID details", "recovery.codes_made": "Made new recovery codes", "recovery.used": "Chose a new password with a recovery code",
  "recovery.failed": "Wrong recovery code tried", "user.created": "Created an account", "user.password_reset": "Reset a password",
  "user.activated": "Reactivated an account", "user.deactivated": "Deactivated an account", "user.updated": "Edited an account",
  "user.deleted": "Deleted an account", "password.changed": "Changed own password", "units.insert": "Added a unit",
  "units.update": "Changed a unit", "units.delete": "Deleted a unit", "settings.update": "Changed a setting",
  "worker.created": "Registered a worker", "worker.updated": "Edited a worker", "worker.deleted": "Removed a worker",
  "worker.code_changed": "Issued a new worker code", "worker.wrong_day": "Worker code tried on a day off",
  "vehicles.insert": "Added a vehicle", "vehicles.delete": "Removed a vehicle", "purge.run": "Old records purged",
};

// ---------------------------------------------------------------- messages

function NoticeBoard() {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const { data, refresh } = useLive<Notice[]>(async () => {
    const { data, error } = await supabase.from("notices").select("*").order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return data as Notice[];
  }, ["notices"]);
  return (
    <>
      <section className="card">
        <h2>New message</h2>
        <p className="muted">Every resident sees it under Messages, and the guard sees it at the gate.</p>
        <Field label="Heading"><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="e.g. Water off on Tuesday" /></Field>
        <Field label="Message"><textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1500} /></Field>
        <Btn kind="primary" onClick={async () => {
          await call("admin_post_notice", { p_title: title, p_body: body });
          setTitle(""); setBody("");
          toast("Message posted.");
          refresh();
        }}>Post message</Btn>
      </section>
      <section>
        <h2>Posted</h2>
        {!data || data.length === 0 ? <Empty>Nothing posted yet.</Empty> : (
          <ul className="list">
            {data.map((n) => (
              <li key={n.id} className="card message">
                <strong>{n.title}</strong>
                <p>{n.body}</p>
                <div className="row">
                  <span className="muted small grow">{fmtDateTime(n.created_at)}</span>
                  <Btn kind="quiet" onClick={async () => { await call("admin_delete_notice", { p_id: n.id }); toast("Message deleted."); refresh(); }}>Delete</Btn>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- banned list

type Banned = { id: string; name: string; plate: string | null; id_number: string | null; reason: string; created_at: string };

function BannedList() {
  const toast = useToast();
  const [name, setName] = useState("");
  const [plate, setPlate] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [reason, setReason] = useState("");
  const { data, refresh } = useLive<Banned[]>(async () => {
    const { data, error } = await supabase.from("banned").select("*").order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data as Banned[];
  }, []);
  return (
    <>
      <section className="card">
        <h2>Ban a vehicle or person</h2>
        <p className="muted">The guard is warned the moment a matching licence disc or driver's licence is scanned, and the app refuses to let them in.</p>
        <Field label="Name or description"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Silver Corolla, or J Doe" /></Field>
        <Field label="Number plate" hint="plate, ID number, or both">
          <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} maxLength={14} className="plate" autoCapitalize="characters" />
        </Field>
        <Field label="ID or driver's licence number"><input value={idNumber} onChange={(e) => setIdNumber(e.target.value)} maxLength={20} autoComplete="off" /></Field>
        <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
        <Btn kind="stop" onClick={async () => {
          await call("admin_ban", { p_name: name, p_plate: plate, p_id_number: idNumber, p_reason: reason });
          setName(""); setPlate(""); setIdNumber(""); setReason("");
          toast("Added to the banned list.");
          refresh();
        }}>Add to banned list</Btn>
      </section>
      <section>
        <h2>Banned <span className="count">{data?.length ?? 0}</span></h2>
        {!data || data.length === 0 ? <Empty>Nobody is banned.</Empty> : (
          <ul className="list">
            {data.map((b) => (
              <li key={b.id} className="card row">
                <div className="grow">
                  <strong>{b.name}</strong>
                  <span className="muted">{[b.plate, b.id_number && `ID ${b.id_number}`, b.reason, fmtDateTime(b.created_at)].filter(Boolean).join(" · ")}</span>
                </div>
                <Btn kind="quiet" onClick={async () => { await call("admin_unban", { p_id: b.id }); toast("Removed from the banned list."); refresh(); }}>Remove</Btn>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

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
      <RecoveryCard />
      <Account profile={profile} reload={reload} />
    </>
  );
}
