// Numbers residents can phone: the guards and the contacts the administrator lists.
import { useState } from "react";
import { call, supabase } from "./supabase";
import { useLive } from "./lib";
import { Btn, Empty, Field, useToast } from "./ui";

type Contact = { id: string; kind: string; name: string; phone: string; note: string | null; listed: boolean };

const KINDS = [
  { id: "security", label: "Security" },
  { id: "maintenance", label: "Maintenance" },
  { id: "management", label: "Management" },
  { id: "emergency", label: "Emergency" },
  { id: "other", label: "Other" },
];

function useContacts() {
  return useLive<Contact[]>(async () => {
    const { data, error } = await supabase.rpc("complex_contacts");
    if (error) throw new Error(error.message);
    return data as Contact[];
  }, []);
}

const dial = (phone: string) => "tel:" + phone.replace(/[^0-9+]/g, "");

/** What a resident sees: every number, grouped, one tap to phone. */
export function ContactList() {
  const { data } = useContacts();
  if (!data) return <Empty>Loading…</Empty>;
  if (data.length === 0) return <Empty>No numbers have been listed yet. Ask the administrator to add them.</Empty>;
  return (
    <>
      {KINDS.filter((k) => data.some((c) => c.kind === k.id)).map((k) => (
        <section key={k.id}>
          <h2>{k.label}</h2>
          <ul className="list">
            {data.filter((c) => c.kind === k.id).map((c) => (
              <li key={c.id} className="card row">
                <div className="grow">
                  <strong>{c.name}</strong>
                  <span className="muted">{[c.note, c.phone].filter(Boolean).join(" · ")}</span>
                </div>
                <a className="btn primary" href={dial(c.phone)} aria-label={`Phone ${c.name}`}>Phone</a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** The administrator's side: add and remove the listed numbers. */
export function ContactAdmin() {
  const toast = useToast();
  const { data, refresh } = useContacts();
  const [kind, setKind] = useState("maintenance");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  return (
    <>
      <section className="card">
        <h2>Add a contact number</h2>
        <p className="muted">Residents see these under Contacts and can phone with one tap. Guards with a phone number on their account are listed automatically.</p>
        <Field label="For">
          <div className="chips">
            {KINDS.map((k) => (
              <button type="button" key={k.id} className={"chip" + (kind === k.id ? " on" : "")} aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>{k.label}</button>
            ))}
          </div>
        </Field>
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Thabo (plumber), or Control room" /></Field>
        <Field label="Phone number"><input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" maxLength={20} autoComplete="off" /></Field>
        <Field label="Note" hint="optional"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="e.g. Weekdays 8:00 to 17:00" /></Field>
        <Btn kind="primary" onClick={async () => {
          await call("admin_add_contact", { p_kind: kind, p_name: name, p_phone: phone, p_note: note });
          setName(""); setPhone(""); setNote("");
          toast("Contact added.");
          refresh();
        }}>Add contact</Btn>
      </section>
      <section>
        <h2>What residents see <span className="count">{data?.length ?? 0}</span></h2>
        {!data || data.length === 0 ? <Empty>No numbers yet.</Empty> : (
          <ul className="list">
            {data.map((c) => (
              <li key={c.id} className="card row">
                <div className="grow">
                  <strong>{c.name}</strong>
                  <span className="muted">{[KINDS.find((k) => k.id === c.kind)?.label, c.note, c.phone].filter(Boolean).join(" · ")}</span>
                </div>
                {c.listed
                  ? <Btn kind="quiet" onClick={async () => { await call("admin_remove_contact", { p_id: c.id }); toast("Contact removed."); refresh(); }}>Remove</Btn>
                  : <span className="muted">From People</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
