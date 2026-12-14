// End-to-end security checks against a local Supabase stack.
//   npx supabase start && npx supabase db reset && node tests/security.test.mjs
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const URL = process.env.SB_URL ?? "http://127.0.0.1:54321";
const ANON = process.env.SB_ANON;
const DB = process.env.SB_DB ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const DOMAIN = "jennysplace.app";
if (!ANON) throw new Error("Set SB_ANON to the local anon key");

const client = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
const sql = (q) => execFileSync("psql", [DB, "-At", "-c", q], { encoding: "utf8" }).trim();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.log("FAIL  " + name + "\n      " + e.message); process.exitCode = 1; }
}
const denied = (r, what) => assert.ok(r.error || (Array.isArray(r.data) && r.data.length === 0) || r.data === null,
  what + " should be denied, got " + JSON.stringify(r.data));

async function signIn(username, password) {
  const c = client();
  const { error } = await c.auth.signInWithPassword({ email: `${username}@${DOMAIN}`, password });
  if (error) throw new Error(`sign in ${username}: ${error.message}`);
  return c;
}
async function firstLogin(username, temp) {
  const c = await signIn(username, temp);
  const fresh = "Fresh-" + username + "-9182";
  const { error } = await c.auth.updateUser({ password: fresh });
  if (error) throw new Error(error.message);
  return c;
}
const fn = async (c, name, body) => {
  const { data, error } = await c.functions.invoke(name, { body });
  if (error) { const ctx = await error.context?.json?.().catch(() => null); return { error: ctx?.error ?? error.message }; }
  return { data };
};

execFileSync("psql", [DB, "-q", "-v", "username=admin", "-v", "password=Temp-Admin-1234", "-f", "supabase/bootstrap_admin.sql"]);

console.log("\nOutsiders");
await check("public sign-up is blocked", async () => {
  const { data, error } = await client().auth.signUp({ email: "intruder@example.org", password: "Whatever-12345" });
  assert.ok(error, "sign-up went through: " + JSON.stringify(data.user?.id));
});
await check("anonymous cannot read any table", async () => {
  for (const t of ["units", "profiles", "visits", "passes", "visit_identity", "audit_log", "vehicles"])
    denied(await client().from(t).select("*"), t);
});
await check("anonymous cannot call gate functions", async () => {
  denied(await client().rpc("guard_lookup_code", { p_code: "123456" }), "lookup");
  denied(await client().rpc("guard_exit_with_code", { p_code: "123456" }), "exit");
  denied(await client().from("workers").select("*"), "workers");
  denied(await client().rpc("guard_expected"), "expected");
});
await check("account functions reject anonymous callers", async () => {
  const r = await fn(client(), "admin-users", { action: "create", username: "evil", full_name: "E", role: "admin" });
  assert.ok(r.error);
});

console.log("\nTemporary password lock");
let admin = await signIn("admin", "Temp-Admin-1234");
await check("admin with temporary password sees nothing but own profile", async () => {
  const { data } = await admin.from("profiles").select("username");
  assert.deepEqual(data.map((p) => p.username), ["admin"]);
  denied(await admin.from("audit_log").select("*"), "audit");
  denied(await admin.rpc("admin_create_units", { p_from: 1, p_to: 3 }), "units");
  assert.ok((await fn(admin, "admin-users", { action: "create", username: "x12", full_name: "X", role: "guard" })).error);
});
await admin.auth.updateUser({ password: "Fresh-admin-9182" });
await check("after changing the password the admin is unlocked", async () => {
  const { data, error } = await admin.rpc("admin_create_units", { p_from: 1, p_to: 12 });
  assert.equal(error, null); assert.equal(data, 12);
});

const { data: units } = await admin.from("units").select("id,label");
const unit = (l) => units.find((u) => u.label === l).id;

console.log("\nAccounts");
const made = {};
await check("admin creates guard and tenants with temporary passwords", async () => {
  for (const [username, role, u] of [["guard1", "guard", null], ["unit1", "tenant", "1"], ["unit2", "tenant", "2"]]) {
    const r = await fn(admin, "admin-users", { action: "create", username, full_name: "Test " + username, phone: "0820000000", role, unit_id: u && unit(u) });
    assert.ok(r.data?.temp_password, r.error);
    made[username] = r.data;
  }
});
await check("duplicate username is refused", async () => {
  assert.ok((await fn(admin, "admin-users", { action: "create", username: "guard1", full_name: "Dup", role: "guard" })).error);
});
await check("tenant without a unit is refused", async () => {
  assert.ok((await fn(admin, "admin-users", { action: "create", username: "nounit", full_name: "N", role: "tenant" })).error);
});
const guard = await firstLogin("guard1", made.guard1.temp_password);
const t1 = await firstLogin("unit1", made.unit1.temp_password);
const t2 = await firstLogin("unit2", made.unit2.temp_password);
await check("guard and tenant cannot manage accounts", async () => {
  for (const c of [guard, t1])
    assert.ok((await fn(c, "admin-users", { action: "create", username: "sneaky", full_name: "S", role: "admin" })).error);
  assert.ok((await fn(t1, "admin-users", { action: "reset_password", user_id: made.guard1.user_id })).error);
});
await check("nobody can edit their own role or unit directly", async () => {
  const r = await t1.from("profiles").update({ role: "admin" }).eq("id", made.unit1.user_id).select();
  denied(r, "role change");
  assert.equal(sql(`select role from profiles where username='unit1'`), "tenant");
});

const newPass = (c, over = {}) => c.rpc("create_pass", {
  p_category: "visitor", p_service: null, p_visitor_name: "X", p_visitor_phone: null, p_vehicle_plate: null,
  p_valid_from: null, p_valid_until: null, ...over,
});
const car = { on_foot: false, plate: "ca 123-456", vehicle_desc: "White VOLKSWAGEN POLO", disc_scanned: true,
  id_number: "9001015009087", licence_number: "L123", scanned_name: "T MOKOENA", licence_scanned: true };
const foot = { on_foot: true };
const admit = (c, code, capture) => c.rpc("guard_admit_with_code", { p_code: code, p_capture: capture });

console.log("\nTenant codes");
let pass1, passWalk, passDelivery;
await check("tenant creates codes for a car visitor, a walking visitor and a delivery", async () => {
  const a = await newPass(t1, { p_visitor_name: "Thabo Mokoena", p_visitor_phone: "0831112222", p_vehicle_plate: "ca 123-456" });
  assert.equal(a.error, null); assert.match(a.data.code, /^\d{6}$/); assert.equal(a.data.vehicle_plate, "CA123456");
  pass1 = a.data;
  const w = await newPass(t1, { p_category: "walking", p_visitor_name: "Gogo Dlamini", p_vehicle_plate: "IGNORED1" });
  assert.equal(w.error, null); assert.equal(w.data.vehicle_plate, null); passWalk = w.data;
  const d = await newPass(t1, { p_category: "delivery", p_service: "Uber Eats", p_visitor_name: "" });
  assert.equal(d.error, null); assert.equal(d.data.visitor_name, "Uber Eats driver"); passDelivery = d.data;
  assert.equal(new Set([pass1.code, passWalk.code, passDelivery.code]).size, 3);
});
await check("unknown category and delivery without a service are refused", async () => {
  assert.ok((await newPass(t1, { p_category: "vip" })).error);
  assert.ok((await newPass(t1, { p_category: "delivery" })).error);
});
await check("other tenant cannot see or cancel that code", async () => {
  denied(await t2.from("passes").select("*"), "passes");
  assert.ok((await t2.rpc("cancel_pass", { p_id: pass1.id })).error);
});
await check("guard cannot list codes; guard and admin cannot create them", async () => {
  denied(await guard.from("passes").select("*"), "passes");
  assert.ok((await newPass(guard)).error);
  assert.ok((await newPass(admin)).error);
});
await check("past dates and long windows are refused", async () => {
  assert.ok((await newPass(t1, { p_valid_from: "2020-01-01", p_valid_until: "2020-01-01" })).error);
  const d = new Date(Date.now() + 86400000).toISOString().slice(0, 10), far = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  assert.ok((await newPass(t1, { p_valid_from: d, p_valid_until: far })).error);
});
await check("tenant cannot write to passes or visits directly", async () => {
  assert.ok((await t1.from("passes").insert({ unit_id: unit("1"), visitor_name: "X", code: "111111", valid_from: "2030-01-01", valid_until: "2030-01-01" })).error);
  assert.ok((await t1.from("visits").insert({ unit_id: unit("1"), visitor_name: "X", status: "on_site" })).error);
  denied(await t1.from("passes").update({ status: "active" }).eq("id", pass1.id).select(), "update");
});

console.log("\nGate: scans and codes");
await check("tenant cannot use gate functions", async () => {
  assert.ok((await t1.rpc("guard_lookup_code", { p_code: pass1.code })).error);
  assert.ok((await admit(t1, pass1.code, car)).error);
  assert.ok((await t1.rpc("guard_exit_with_code", { p_code: pass1.code })).error);
  assert.ok((await t1.rpc("guard_request_entry", { p_unit_id: unit("1"), p_visitor_name: "X", p_purpose: null, p_capture: foot })).error);
  assert.ok((await t1.rpc("guard_expected")).error);
});
await check("guard looks up a valid code", async () => {
  const { data } = await guard.rpc("guard_lookup_code", { p_code: pass1.code });
  assert.equal(data.ok, true); assert.equal(data.direction, "in"); assert.equal(data.unit_label, "1");
  assert.equal(data.name, "Thabo Mokoena"); assert.ok(!("created_by" in data));
});
await check("expected list shows who is coming without the codes", async () => {
  const { data } = await guard.rpc("guard_expected");
  assert.equal(data.length, 3); assert.ok(data.every((r) => !("code" in r)));
});
await check("a vehicle is not let in without the licence disc and the driver's licence", async () => {
  assert.match((await admit(guard, pass1.code, {})).error.message, /licence disc/);
  assert.match((await admit(guard, pass1.code, { plate: "CA123456" })).error.message, /driver's licence/);
  assert.equal((await admit(guard, pass1.code, foot)).data.reason, "vehicle_code");
  assert.equal((await admit(guard, passWalk.code, car)).data.reason, "walking_code");
  assert.equal(sql(`select count(*) from visits`), "0");
});
let visit1;
await check("three points: disc, licence and code let the visitor in", async () => {
  const { data, error } = await admit(guard, pass1.code, car);
  assert.equal(error, null); assert.equal(data.ok, true); visit1 = data.visit_id;
  assert.equal(sql(`select vehicle_plate||'/'||disc_scanned||'/'||licence_scanned||'/'||category from visits where id='${visit1}'`), "CA123456/true/true/visitor");
});
await check("the code cannot let a second person in", async () => {
  assert.equal((await admit(guard, pass1.code, car)).data.reason, "already_inside");
});
await check("ID number is hidden from guard and tenant; admin view is audited", async () => {
  for (const c of [guard, t1]) {
    denied(await c.from("visit_identity").select("*"), "identity table");
    assert.ok((await c.rpc("admin_get_identity", { p_visit_id: visit1 })).error);
  }
  const { data } = await admin.rpc("admin_get_identity", { p_visit_id: visit1 });
  assert.equal(data.id_number, "9001015009087"); assert.equal(data.scanned_name, "T MOKOENA");
  const { data: log } = await admin.from("audit_log").select("action").eq("action", "identity.viewed");
  assert.equal(log.length, 1);
});
await check("tenant sees own unit's visit, other tenant does not", async () => {
  const mine = await t1.from("visits").select("id,status"); assert.equal(mine.data.length, 1); assert.equal(mine.data[0].status, "on_site");
  denied(await t2.from("visits").select("*"), "visits");
});
await check("photos: guard uploads but cannot read; tenant cannot upload; admin reads", async () => {
  const bytes = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
  const path = `${visit1}/licence.jpg`;
  assert.equal((await guard.storage.from("visit-photos").upload(path, bytes)).error, null);
  assert.ok((await t1.storage.from("visit-photos").upload(`${visit1}/x.jpg`, bytes)).error);
  assert.ok((await guard.storage.from("visit-photos").download(path)).error);
  assert.ok((await guard.storage.from("visit-photos").createSignedUrl(path, 60)).error);
  assert.equal((await guard.rpc("attach_photos", { p_visit_id: visit1, p_licence_path: path, p_visitor_path: null })).error, null);
  assert.ok((await guard.rpc("attach_photos", { p_visit_id: visit1, p_licence_path: "other/licence.jpg", p_visitor_path: null })).error);
  assert.ok((await guard.rpc("attach_photos", { p_visit_id: visit1, p_licence_path: null, p_visitor_path: null, p_disc_path: "other/disc.jpg" })).error);
  assert.equal((await guard.rpc("attach_photos", { p_visit_id: visit1, p_licence_path: null, p_visitor_path: `${visit1}/car.jpg`, p_disc_path: `${visit1}/disc.jpg` })).error, null);
  assert.equal(sql(`select disc_photo_path || ' ' || visitor_photo_path from visit_identity where visit_id='${visit1}'`), `${visit1}/disc.jpg ${visit1}/car.jpg`);
  assert.equal((await admin.storage.from("visit-photos").createSignedUrl(path, 60)).error, null);
  assert.ok((await guard.storage.from("visit-photos").upload(path, bytes, { upsert: true })).error, "overwrite");
});
await check("the same code signs the visitor out, once", async () => {
  assert.equal((await guard.rpc("guard_lookup_code", { p_code: pass1.code })).data.direction, "out");
  assert.equal((await guard.rpc("guard_exit_with_code", { p_code: passWalk.code })).data.reason, "not_inside");
  const { data } = await guard.rpc("guard_exit_with_code", { p_code: pass1.code });
  assert.equal(data.ok, true); assert.equal(data.name, "Thabo Mokoena");
  assert.equal(sql(`select status from visits where id='${visit1}'`), "exited");
  assert.equal((await guard.rpc("guard_exit_with_code", { p_code: pass1.code })).data.reason, "not_found"); // wrong code no. 1
  assert.equal((await admit(guard, pass1.code, car)).data.reason, "not_found"); // wrong code no. 2
});
await check("nobody leaves without a code: the guard cannot sign out on a reason, the resident issues a new code", async () => {
  const { data } = await admit(guard, passWalk.code, foot);
  assert.equal(data.ok, true);
  assert.equal(sql(`select on_foot||'/'||coalesce(vehicle_plate,'-') from visits where id='${data.visit_id}'`), "true/-");
  assert.ok((await guard.rpc("guard_exit", { p_visit_id: data.visit_id, p_note: "Phone was flat" })).error, "guard");
  assert.ok((await t1.rpc("guard_exit", { p_visit_id: data.visit_id, p_note: "let me out" })).error, "tenant");
  assert.equal(sql(`select status from visits where id='${data.visit_id}'`), "on_site");
  // only the unit that was visited, or the admin, can make the new code
  assert.ok((await guard.rpc("issue_exit_code", { p_visit_id: data.visit_id })).error, "guard issue");
  assert.ok((await t2.rpc("issue_exit_code", { p_visit_id: data.visit_id })).error, "other unit");
  denied(await guard.from("exit_codes").select("*"), "exit_codes guard");
  denied(await t1.from("exit_codes").select("*"), "exit_codes tenant");
  const first = (await t1.rpc("issue_exit_code", { p_visit_id: data.visit_id })).data.code;
  const second = (await t1.rpc("issue_exit_code", { p_visit_id: data.visit_id })).data.code;
  assert.match(second, /^\d{6}$/); assert.notEqual(first, second);
  assert.equal(sql(`select count(*) from exit_codes where code='${first}'`), "0"); // replaced
  // a replacement code never lets anyone in
  assert.equal((await admit(guard, second, foot)).data.reason, "already_inside");
  const out = await guard.rpc("guard_exit_with_code", { p_code: second });
  assert.equal(out.data.ok, true);
  assert.equal(sql(`select status from visits where id='${data.visit_id}'`), "exited");
  assert.ok((await t1.rpc("issue_exit_code", { p_visit_id: data.visit_id })).error, "already left");
});
await check("the administrator can still sign someone out without a code, with a reason", async () => {
  const again = await newPass(t1, { p_visitor_name: "Lost Phone", p_category: "walking" });
  const { data } = await admit(guard, again.data.code, foot);
  assert.ok((await admin.rpc("guard_exit", { p_visit_id: data.visit_id, p_note: " " })).error);
  assert.equal((await admin.rpc("guard_exit", { p_visit_id: data.visit_id, p_note: "Resident unreachable" })).error, null);
  assert.equal(sql(`select exit_note from visits where id='${data.visit_id}'`), "Resident unreachable");
});

console.log("\nCalls from the gate and notifications");
await check("only the gate starts a call; only the visited unit can answer it or use the keypad", async () => {
  const asked = await guard.rpc("guard_request_entry", { p_unit_id: unit("1"), p_visitor_name: "Plumber Pete", p_purpose: "Geyser", p_capture: foot });
  assert.equal(asked.error, null);
  assert.ok((await t1.rpc("guard_start_call", { p_visit_id: asked.data })).error, "tenant starting a call");
  const started = await guard.rpc("guard_start_call", { p_visit_id: asked.data });
  assert.equal(started.error, null);
  assert.equal((await t2.from("gate_calls").select("*")).data.length, 0, "other unit sees the call");
  assert.equal((await t1.from("gate_calls").select("*").eq("id", started.data)).data[0].status, "ringing");
  assert.ok((await t2.rpc("tenant_answer_call", { p_call_id: started.data })).error, "other unit answering");
  assert.ok((await t2.rpc("tenant_call_key", { p_call_id: started.data, p_key: "9" })).error, "other unit keypad");
  assert.ok((await guard.rpc("tenant_call_key", { p_call_id: started.data, p_key: "9" })).error, "guard pressing 9");
  assert.equal((await t1.rpc("tenant_answer_call", { p_call_id: started.data })).error, null);
  assert.equal((await t1.rpc("tenant_call_key", { p_call_id: started.data, p_key: "5" })).data, "ignored");
  assert.equal(sql(`select status from visits where id='${asked.data}'`), "pending");
  assert.equal((await t1.rpc("tenant_call_key", { p_call_id: started.data, p_key: "0" })).data, "refused");
  assert.equal(sql(`select status||'/'||approval from visits where id='${asked.data}'`), "denied/tenant_app");
  assert.equal(sql(`select status from gate_calls where id='${started.data}'`), "refused");
  assert.ok((await t1.rpc("tenant_call_key", { p_call_id: started.data, p_key: "9" })).error, "second answer");
  assert.ok((await guard.rpc("guard_start_call", { p_visit_id: asked.data })).error, "calling about a settled visit");
});
await check("notification subscriptions are private and only the gate can send one", async () => {
  const sub = { p_endpoint: "https://push.example.test/abc", p_p256dh: "BKey", p_auth: "secret" };
  assert.equal((await t1.rpc("save_push_subscription", sub)).error, null);
  denied(await t1.from("push_subscriptions").select("*"), "own subscriptions");
  denied(await guard.from("push_subscriptions").select("*"), "guard reading subscriptions");
  assert.ok((await client().rpc("save_push_subscription", sub)).error, "signed out");
  assert.ok((await t1.rpc("save_push_subscription", { ...sub, p_endpoint: "http://insecure.test/x" })).error, "insecure endpoint");
  assert.ok((await t1.functions.invoke("notify", { body: { visit_id: visit1 } })).error, "tenant sending a notification");
  assert.ok((await client().functions.invoke("notify", { body: { visit_id: visit1 } })).error, "outsider sending a notification");
  assert.equal((await guard.functions.invoke("notify", { body: { visit_id: visit1 } })).data.sent, 0); // not waiting
  assert.equal((await guard.functions.invoke("notify", { body: { visit_id: visit1, kind: "call" } })).data.reason, "no call", "ringing without a call");
  assert.ok((await t1.functions.invoke("notify", { body: { visit_id: visit1, kind: "call" } })).error, "tenant ringing a unit");
  const key = await t1.functions.invoke("notify", { body: { kind: "key" } });
  assert.match(key.data.key, /^B[\w-]{86}$/, "public key for a signed-in resident");
  assert.equal((await t2.functions.invoke("notify", { body: { kind: "key" } })).data.key, key.data.key, "one key for everyone");
  assert.ok((await client().functions.invoke("notify", { body: { kind: "key" } })).error, "outsider asking for the key");
  for (const c of [t1, guard, admin]) denied(await c.from("push_keys").select("*"), "reading the signing key");
  assert.equal((await t2.rpc("remove_push_subscription", { p_endpoint: sub.p_endpoint })).error, null);
  assert.equal(sql(`select count(*) from push_subscriptions`), "1"); // someone else cannot remove it
  assert.equal((await t1.rpc("remove_push_subscription", { p_endpoint: sub.p_endpoint })).error, null);
  assert.equal(sql(`select count(*) from push_subscriptions`), "0");
});

console.log("\nResident passes, worker cards and photos");
await check("a pass proves a resident; only the gate can scan; a renewed pass kills the old one", async () => {
  assert.ok((await guard.rpc("my_pass")).error, "guard asking for a resident pass");
  const pass = (await t1.rpc("my_pass")).data;
  assert.match(pass, /^JPR\.[0-9a-f]{64}$/);
  assert.equal((await t1.rpc("my_pass")).data, pass, "the pass stays the same");
  assert.ok((await t2.rpc("guard_scan_pass", { p_text: pass })).error, "tenant scanning a pass");
  const seen = (await guard.rpc("guard_scan_pass", { p_text: pass })).data;
  assert.equal(seen.ok, true);
  assert.equal(seen.kind, "resident");
  assert.equal(seen.unit_label, "1");
  assert.equal((await admin.rpc("guard_scan_pass", { p_text: "JPR." + "0".repeat(64) })).data.reason, "not_found");
  const fresh = (await t1.rpc("my_pass", { p_renew: true })).data;
  assert.notEqual(fresh, pass);
  assert.equal((await admin.rpc("guard_scan_pass", { p_text: pass })).data.ok, false, "old pass after renewing");
  assert.equal((await guard.rpc("guard_scan_pass", { p_text: fresh })).data.ok, true);
  for (const c of [t1, guard, admin]) denied(await c.from("resident_passes").select("*"), "reading pass secrets");
});
await check("photos: the admin saves them, the gate can look, residents cannot", async () => {
  const jpg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
  const path = "tenant/" + sql(`select id from profiles where role='tenant' limit 1`) + ".jpg";
  assert.ok((await t1.storage.from("faces").upload(path, jpg, { contentType: "image/jpeg" })).error, "tenant uploading a face");
  assert.ok((await guard.storage.from("faces").upload(path, jpg, { contentType: "image/jpeg" })).error, "guard uploading a face");
  assert.equal((await admin.storage.from("faces").upload(path, jpg, { contentType: "image/jpeg", upsert: true })).error, null);
  assert.equal((await admin.storage.from("faces").upload(path, jpg, { contentType: "image/jpeg", upsert: true })).error, null, "replacing");
  assert.ok((await guard.storage.from("faces").createSignedUrl(path, 60)).data?.signedUrl, "guard viewing");
  assert.ok((await t1.storage.from("faces").createSignedUrl(path, 60)).error, "tenant viewing");
  assert.ok((await client().storage.from("faces").createSignedUrl(path, 60)).error, "outsider viewing");
  assert.equal((await admin.storage.from("faces").remove([path])).error, null);
});

console.log("\nContact numbers");
await check("residents see guard and listed numbers; only the admin changes the list", async () => {
  const add = { p_kind: "maintenance", p_name: "Thabo (plumber)", p_phone: "082 555 0101", p_note: "Weekdays" };
  assert.ok((await t1.rpc("admin_add_contact", add)).error, "tenant adding a contact");
  assert.ok((await guard.rpc("admin_add_contact", add)).error, "guard adding a contact");
  assert.ok((await admin.rpc("admin_add_contact", { ...add, p_phone: "call me" })).error, "not a number");
  const made = await admin.rpc("admin_add_contact", add);
  assert.equal(made.error, null);
  const seen = (await t1.rpc("complex_contacts")).data;
  assert.ok(seen.some((c) => c.name === "Thabo (plumber)" && c.phone === "0825550101" && c.kind === "maintenance"), "listed contact");
  assert.equal(seen.filter((c) => !c.listed).length, Number(sql(`select count(*) from profiles where role='guard' and active and coalesce(phone,'')<>''`)), "guards with a number");
  assert.ok(!seen.some((c) => !c.listed && c.kind !== "security"), "only guards come from accounts");
  denied(await t1.from("contacts").select("*"), "reading the table directly");
  assert.ok((await client().rpc("complex_contacts")).error || (await client().rpc("complex_contacts")).data.length === 0, "signed out");
  assert.ok((await t1.rpc("admin_remove_contact", { p_id: made.data })).error, "tenant removing a contact");
  assert.equal((await admin.rpc("admin_remove_contact", { p_id: made.data })).error, null);
  assert.ok(!(await t1.rpc("complex_contacts")).data.some((c) => c.listed));
});

console.log("\nBookings, SOS and messages");
const dow = new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Johannesburg" })).getDay() || 7;
const exitCode = (c, code, visit) => c.rpc("guard_exit_with_code", visit ? { p_code: code, p_visit_id: visit } : { p_code: code });
const isoDay = (n) => new Date(Date.now() + n * 86400000 + 2 * 3600000).toISOString().slice(0, 10);
let group;
await check("group booking: size limits, and no group deliveries", async () => {
  assert.ok((await newPass(t2, { p_booking: "group", p_visitor_name: "Braai", p_max_people: 1 })).error);
  assert.ok((await newPass(t2, { p_booking: "group", p_visitor_name: "Braai", p_max_people: 51 })).error);
  assert.ok((await newPass(t2, { p_booking: "group", p_category: "delivery", p_service: "Uber", p_max_people: 3 })).error);
  assert.ok((await newPass(t2, { p_booking: "weekly" })).error);
  const g = await newPass(t2, { p_booking: "group", p_visitor_name: "Braai", p_max_people: 3 });
  assert.equal(g.error, null); assert.equal(g.data.max_people, 3); group = g.data;
});
await check("one group code lets in the booked number of guests, each with their own scans", async () => {
  const a = await admit(guard, group.code, { ...car, plate: "AAA111GP" });
  const b = await admit(guard, group.code, { ...car, plate: "BBB222GP" });
  assert.equal(a.data.ok, true); assert.equal(b.data.ok, true);
  assert.match((await admit(guard, group.code, {})).error.message, /licence disc/);
  const out = await exitCode(guard, group.code);
  assert.equal(out.data.reason, "choose"); assert.equal(out.data.inside.length, 2);
  assert.equal((await exitCode(guard, group.code, visit1)).data.reason, "not_inside");
  assert.equal((await exitCode(guard, group.code, a.data.visit_id)).data.ok, true);
  const c = await admit(guard, group.code, { ...car, plate: "CCC333GP" });
  assert.equal(c.data.ok, true);
  assert.equal(sql(`select status||'/'||uses from passes where id='${group.id}'`), "used/3");
  assert.equal((await admit(guard, group.code, { ...car, plate: "DDD444GP" })).data.ok, false);
  assert.equal((await exitCode(guard, group.code, b.data.visit_id)).data.ok, true);
  assert.equal((await exitCode(guard, group.code)).data.ok, true);
  assert.equal(sql(`select count(*) from visits where pass_id='${group.id}' and status='exited'`), "3");
});
await check("regular booking: set days, up to a year, in and out again and again", async () => {
  assert.ok((await newPass(t2, { p_booking: "regular", p_category: "walking", p_visitor_name: "Tutor" })).error);
  assert.ok((await newPass(t2, { p_booking: "regular", p_category: "walking", p_visitor_name: "Tutor", p_days: [dow], p_valid_until: isoDay(400) })).error);
  const r = await newPass(t2, { p_booking: "regular", p_category: "walking", p_visitor_name: "Tutor", p_days: [dow], p_valid_until: isoDay(200) });
  assert.equal(r.error, null);
  for (let i = 0; i < 2; i++) {
    assert.equal((await admit(guard, r.data.code, foot)).data.ok, true);
    assert.equal((await admit(guard, r.data.code, foot)).data.reason, "already_inside");
    assert.equal((await exitCode(guard, r.data.code)).data.ok, true);
  }
  assert.equal(sql(`select status from passes where id='${r.data.id}'`), "active");
  const off = await newPass(t2, { p_booking: "regular", p_category: "walking", p_visitor_name: "Coach", p_days: [(dow % 7) + 1], p_valid_until: isoDay(30) });
  assert.equal((await guard.rpc("guard_lookup_code", { p_code: off.data.code })).data.reason, "not_today");
  assert.ok(!(await guard.rpc("guard_expected")).data.some((e) => e.visitor_name === "Coach"));
});
await check("resident SOS reaches the gate and the administrator, nobody else", async () => {
  const { data: id, error } = await t2.rpc("tenant_sos", { p_note: "Someone in the garden" });
  assert.equal(error, null);
  assert.ok((await guard.rpc("tenant_sos", { p_note: null })).error);
  const g = await guard.from("incidents").select("*").eq("id", id);
  assert.equal(g.data.length, 1); assert.equal(g.data[0].kind, "sos"); assert.ok(g.data[0].unit_id);
  assert.equal((await t2.from("incidents").select("id").eq("id", id)).data.length, 1);
  denied(await t1.from("incidents").select("*"), "another unit's SOS");
  assert.ok((await t1.rpc("ack_incident", { p_id: id })).error);
  assert.equal((await guard.rpc("ack_incident", { p_id: id })).error, null);
  assert.equal((await t2.from("incidents").select("ack_at").eq("id", id)).data[0].ack_at !== null, true);
  await t2.rpc("tenant_sos", { p_note: null }); await t2.rpc("tenant_sos", { p_note: null });
  assert.match((await t2.rpc("tenant_sos", { p_note: null })).error.message, /already been sent/);
});
await check("messages: the administrator posts, everyone signed in reads, nobody else writes", async () => {
  assert.ok((await t1.rpc("admin_post_notice", { p_title: "Hi", p_body: "x" })).error);
  assert.ok((await guard.rpc("admin_post_notice", { p_title: "Hi", p_body: "x" })).error);
  assert.ok((await admin.rpc("admin_post_notice", { p_title: " ", p_body: "x" })).error);
  const { data: id, error } = await admin.rpc("admin_post_notice", { p_title: "Water off Tuesday", p_body: "From 9 to 12." });
  assert.equal(error, null);
  assert.equal((await t1.from("notices").select("title")).data[0].title, "Water off Tuesday");
  assert.equal((await guard.from("notices").select("title")).data.length, 1);
  denied(await client().from("notices").select("*"), "notices for outsiders");
  assert.ok((await t1.from("notices").insert({ title: "a", body: "b" })).error);
  assert.ok((await t1.rpc("admin_delete_notice", { p_id: id })).error);
  assert.equal((await t1.from("notices").select("id")).data.length, 1);
  assert.equal((await admin.rpc("admin_delete_notice", { p_id: id })).error, null);
  assert.equal((await t1.from("notices").select("id")).data.length, 0);
});

await check("banned list: admin only; a banned plate or ID is stopped at every way in", async () => {
  assert.ok((await guard.rpc("admin_ban", { p_name: "X", p_plate: "ZZZ999GP", p_id_number: null, p_reason: "theft" })).error);
  assert.ok((await t1.rpc("admin_ban", { p_name: "X", p_plate: "ZZZ999GP", p_id_number: null, p_reason: "theft" })).error);
  assert.ok((await admin.rpc("admin_ban", { p_name: "X", p_plate: null, p_id_number: " ", p_reason: "theft" })).error);
  const a = await admin.rpc("admin_ban", { p_name: "Silver Corolla", p_plate: "zzz 999 gp", p_id_number: null, p_reason: "Break-in at unit 3" });
  const b = await admin.rpc("admin_ban", { p_name: "J Doe", p_plate: null, p_id_number: "7505055009081", p_reason: "Threatened a resident" });
  assert.equal(a.error, null); assert.equal(b.error, null);
  denied(await guard.from("banned").select("*"), "banned list for the guard");
  denied(await t1.from("banned").select("*"), "banned list for a tenant");
  assert.ok((await t1.rpc("guard_check_banned", { p_capture: car })).error);
  assert.equal((await guard.rpc("guard_check_banned", { p_capture: car })).data.banned, false);
  const hit = await guard.rpc("guard_check_banned", { p_capture: { plate: "ZZZ-999 GP" } });
  assert.equal(hit.data.banned, true); assert.equal(hit.data.reason, "Break-in at unit 3");
  const p = (await newPass(t2, { p_visitor_name: "Friend" })).data;
  assert.match((await admit(guard, p.code, { ...car, plate: "ZZZ999GP" })).error.message, /BANNED/);
  assert.match((await admit(guard, p.code, { ...car, id_number: "7505055009081" })).error.message, /BANNED/);
  assert.match((await guard.rpc("guard_request_entry", { p_unit_id: unit("2"), p_visitor_name: "J Doe", p_purpose: "Visit",
    p_capture: { ...car, licence_number: "7505055009081", id_number: "" } })).error.message, /BANNED/);
  assert.equal(sql(`select status from passes where id='${p.id}'`), "active");
  assert.equal((await admin.rpc("admin_unban", { p_id: a.data })).error, null);
  assert.equal((await guard.rpc("guard_check_banned", { p_capture: { plate: "ZZZ999GP" } })).data.banned, false);
  assert.ok(Number(sql(`select count(*) from audit_log where action='banned.stopped'`)) >= 1);
});

console.log("\nWorkers");
const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Johannesburg" })).getDay() || 7;
const otherDay = (today % 7) + 1;
const worker = (over) => ({ p_id: null, p_kind: "domestic", p_full_name: "Nomsa Zulu", p_phone: "0711112222", p_id_number: "8001010000000",
  p_company: null, p_unit_id: unit("1"), p_days: [today], p_active: true, ...over });
let domestic, gardener;
await check("only the administrator registers workers and sees their codes", async () => {
  for (const c of [guard, t1]) {
    assert.ok((await c.rpc("admin_save_worker", worker())).error);
    denied(await c.from("workers").select("*"), "workers");
  }
  assert.ok((await admin.rpc("admin_save_worker", worker({ p_unit_id: null }))).error, "domestic without a unit");
  assert.ok((await admin.rpc("admin_save_worker", worker({ p_days: [] }))).error, "no days");
  const d = await admin.rpc("admin_save_worker", worker());
  assert.equal(d.error, null); assert.match(d.data.code, /^\d{6}$/); domestic = d.data;
  const g = await admin.rpc("admin_save_worker", worker({ p_kind: "garden", p_full_name: "Green Team", p_company: "Lawn Co", p_unit_id: null, p_days: [otherDay] }));
  assert.equal(g.error, null); gardener = g.data;
  assert.equal((await admin.from("workers").select("id")).data.length, 2);
});
await check("tenant sees their domestic worker but never the code or ID number", async () => {
  const mine = await t1.rpc("my_unit_workers");
  assert.equal(mine.data.length, 1); assert.equal(mine.data[0].full_name, "Nomsa Zulu");
  assert.ok(!("code" in mine.data[0]) && !("id_number" in mine.data[0]));
  assert.equal((await t2.rpc("my_unit_workers")).data.length, 0);
});
await check("worker code works on a working day, in and out, again and again", async () => {
  for (let round = 0; round < 2; round++) {
    const inn = await admit(guard, domestic.code, foot);
    assert.equal(inn.data.ok, true, JSON.stringify(inn.data));
    assert.equal((await admit(guard, domestic.code, foot)).data.reason, "already_inside");
    assert.equal((await guard.rpc("guard_exit_with_code", { p_code: domestic.code })).data.ok, true);
  }
  assert.equal(sql(`select count(*) from visits where worker_id='${domestic.id}' and category='domestic' and status='exited'`), "2");
  const seen = await t1.from("visits").select("id").eq("worker_id", domestic.id); assert.equal(seen.data.length, 2);
});
await check("worker code is refused on a day off and when deactivated", async () => {
  assert.equal((await admit(guard, gardener.code, foot)).data.reason, "not_today");
  assert.equal((await admin.rpc("admin_save_worker", worker({ p_id: domestic.id, p_active: false }))).error, null);
  assert.equal((await admit(guard, domestic.code, foot)).data.reason, "worker_inactive");
  assert.equal((await admin.rpc("admin_save_worker", worker({ p_id: domestic.id }))).error, null);
});
await check("a new worker code replaces the old one; guard cannot issue or delete", async () => {
  assert.ok((await guard.rpc("admin_new_worker_code", { p_id: domestic.id })).error);
  assert.ok((await guard.rpc("admin_delete_worker", { p_id: domestic.id })).error);
  const { data: fresh } = await admin.rpc("admin_new_worker_code", { p_id: domestic.id });
  assert.notEqual(fresh, domestic.code);
  assert.equal((await admit(guard, domestic.code, foot)).data.reason, "not_found"); // wrong code no. 3
  assert.equal((await guard.rpc("guard_lookup_code", { p_code: fresh })).data.name, "Nomsa Zulu");
});
await check("eight wrong codes lock code entry", async () => {
  // three wrong codes were counted above
  for (let i = 0; i < 5; i++) {
    const { data } = await guard.rpc("guard_lookup_code", { p_code: "00000" + i });
    assert.equal(data.reason, "not_found");
  }
  assert.equal((await guard.rpc("guard_lookup_code", { p_code: passDelivery.code })).data.reason, "locked");
  assert.equal((await guard.rpc("guard_exit_with_code", { p_code: "000009" })).data.reason, "locked");
  sql(`delete from code_attempts`);
});

console.log("\nGate: visitors without a code");
let visit2, visit3;
await check("guard logs a visitor without a code; it waits for the tenant", async () => {
  assert.ok((await guard.rpc("guard_request_entry", { p_unit_id: unit("2"), p_visitor_name: "Courier Guy", p_purpose: "Delivery", p_capture: {} })).error, "vehicle without scans");
  const r = await guard.rpc("guard_request_entry", { p_unit_id: unit("2"), p_visitor_name: "Courier Guy", p_purpose: "Delivery",
    p_capture: { plate: "ND 55 GP", id_number: "8505055009081", phone: "0845556666", disc_scanned: true } });
  assert.equal(r.error, null); visit2 = r.data;
  assert.ok((await guard.rpc("guard_admit", { p_visit_id: visit2 })).error, "admitted without approval");
});
await check("only the tenant of that unit can answer", async () => {
  assert.ok((await t1.rpc("tenant_decide", { p_visit_id: visit2, p_approve: true })).error);
  assert.ok((await guard.rpc("tenant_decide", { p_visit_id: visit2, p_approve: true })).error);
  assert.equal((await t2.rpc("tenant_decide", { p_visit_id: visit2, p_approve: true })).error, null);
  assert.ok((await t2.rpc("tenant_decide", { p_visit_id: visit2, p_approve: false })).error, "answered twice");
});
await check("guard lets the approved visitor in", async () => {
  assert.equal((await guard.rpc("guard_admit", { p_visit_id: visit2 })).error, null);
  assert.equal(sql(`select status||'/'||approval from visits where id='${visit2}'`), "on_site/tenant_app");
});
await check("phone approval needs a note and is recorded as such", async () => {
  visit3 = (await guard.rpc("guard_request_entry", { p_unit_id: unit("1"), p_visitor_name: "Plumber", p_purpose: "Repairs", p_capture: foot })).data;
  assert.ok((await guard.rpc("gate_decide", { p_visit_id: visit3, p_approve: true, p_note: " " })).error);
  assert.ok((await t2.rpc("gate_decide", { p_visit_id: visit3, p_approve: true, p_note: "me" })).error);
  assert.equal((await guard.rpc("gate_decide", { p_visit_id: visit3, p_approve: false, p_note: "Spoke to Test unit1, not expecting anyone" })).error, null);
  assert.equal(sql(`select status||'/'||approval from visits where id='${visit3}'`), "denied/phone");
  assert.ok((await guard.rpc("guard_admit", { p_visit_id: visit3 })).error, "admitted a denied visitor");
});

console.log("\nVehicles, incidents, audit");
await check("tenant manages only own unit's vehicles; guard can look up plates", async () => {
  assert.equal((await t1.from("vehicles").insert({ unit_id: unit("1"), plate: "cy 99 zz gp" })).error, null);
  assert.ok((await t1.from("vehicles").insert({ unit_id: unit("2"), plate: "HACK1" })).error);
  const { data } = await guard.from("vehicles").select("plate"); assert.deepEqual(data.map((v) => v.plate), ["CY99ZZGP"]);
  denied(await t2.from("vehicles").select("*"), "other unit's vehicles");
  assert.ok((await guard.from("vehicles").insert({ unit_id: unit("1"), plate: "GUARD1" })).error);
});
await check("guard raises a panic alert; tenant cannot; admin acknowledges", async () => {
  const { data: id, error } = await guard.rpc("raise_incident", { p_kind: "panic", p_note: null });
  assert.equal(error, null);
  assert.ok((await t1.rpc("raise_incident", { p_kind: "panic", p_note: null })).error);
  denied(await t1.from("incidents").select("*"), "incidents");
  assert.ok((await guard.rpc("ack_incident", { p_id: id })).error);
  assert.equal((await admin.rpc("ack_incident", { p_id: id })).error, null);
});
await check("guard sees tenants' contact details but not admins; tenants see only themselves", async () => {
  const g = await guard.from("profiles").select("username,role");
  assert.ok(g.data.every((p) => p.role === "tenant" || p.username === "guard1"));
  const t = await t1.from("profiles").select("username"); assert.deepEqual(t.data.map((p) => p.username), ["unit1"]);
});
await check("audit log: admin only, and nobody can alter it", async () => {
  denied(await guard.from("audit_log").select("*"), "audit");
  denied(await t1.from("audit_log").select("*"), "audit");
  const { data } = await admin.from("audit_log").select("id,action"); assert.ok(data.length > 15);
  assert.ok((await admin.from("audit_log").delete().eq("id", data[0].id)).error);
  assert.throws(() => sql(`delete from audit_log where id=${data[0].id}`), /cannot be changed/);
  assert.throws(() => sql(`update audit_log set action='x' where id=${data[0].id}`), /cannot be changed/);
});
await check("units and settings: admin only", async () => {
  assert.ok((await guard.from("units").insert({ label: "999" })).error);
  denied(await t1.from("units").update({ label: "X" }).eq("id", unit("1")).select(), "unit rename");
  denied(await guard.from("settings").select("*"), "settings");
  const t = await t1.from("units").select("label"); assert.deepEqual(t.data.map((u) => u.label), ["1"]);
});

await check("a worker card stands in for the code; only the admin makes one", async () => {
  const wid = sql(`select id from workers limit 1`);
  assert.ok((await t1.rpc("admin_worker_pass", { p_worker_id: wid })).error, "tenant making a card");
  assert.ok((await guard.rpc("admin_worker_pass", { p_worker_id: wid })).error, "guard making a card");
  const card = (await admin.rpc("admin_worker_pass", { p_worker_id: wid })).data;
  assert.match(card, /^JPW\.[0-9a-f]{64}$/);
  const seen = (await guard.rpc("guard_scan_pass", { p_text: card })).data;
  assert.equal(seen.kind, "worker");
  assert.equal(seen.code, sql(`select code from workers where id='${wid}'`));
  const renewed = (await admin.rpc("admin_worker_pass", { p_worker_id: wid, p_renew: true })).data;
  assert.equal((await admin.rpc("guard_scan_pass", { p_text: card })).data.ok, false, "old card after renewing");
  assert.equal((await guard.rpc("guard_scan_pass", { p_text: renewed })).data.ok, true);
});

console.log("\nDeactivation and purge");
await check("deactivated guard loses access immediately and cannot sign in again", async () => {
  assert.equal((await fn(admin, "admin-users", { action: "set_active", user_id: made.guard1.user_id, active: false })).error, undefined);
  denied(await guard.from("visits").select("*"), "visits after deactivation");
  assert.ok((await guard.rpc("guard_expected")).error);
  const c = client();
  assert.ok((await c.auth.signInWithPassword({ email: `guard1@${DOMAIN}`, password: "Fresh-guard1-9182" })).error);
});
await check("password reset forces a new password again", async () => {
  const r = await fn(admin, "admin-users", { action: "reset_password", user_id: made.unit1.user_id });
  assert.ok(r.data.temp_password);
  denied(await t1.from("visits").select("*"), "visits with old session");
  const c = await signIn("unit1", r.data.temp_password);
  denied(await c.from("visits").select("*"), "visits before password change");
  assert.ok((await client().auth.signInWithPassword({ email: `unit1@${DOMAIN}`, password: "Fresh-unit1-9182" })).error, "old password still works");
});
await check("admin cannot deactivate or delete themselves", async () => {
  const me = sql(`select id from profiles where username='admin'`);
  assert.ok((await fn(admin, "admin-users", { action: "set_active", user_id: me, active: false })).error);
  assert.ok((await fn(admin, "admin-users", { action: "delete", user_id: me })).error);
});
await check("purge removes old ID data and photos, keeps the visit log; tenants cannot run it", async () => {
  assert.ok((await fn(t2, "purge", {})).error);
  assert.ok((await t2.rpc("run_purge")).error);
  assert.ok((await admin.rpc("run_purge")).error, "run_purge is service-only");
  sql(`update visit_identity set created_at = now() - interval '40 days' where visit_id='${visit1}'`);
  const r = await fn(admin, "purge", {});
  assert.equal(r.data.identities, 1); assert.equal(r.data.photos, 3);
  assert.equal(sql(`select count(*) from visit_identity where visit_id='${visit1}'`), "0");
  assert.equal(sql(`select count(*) from visits where id='${visit1}'`), "1");
  assert.ok((await admin.storage.from("visit-photos").download(`${visit1}/licence.jpg`)).error, "photo still stored");
});

console.log("\nForgotten administrator password");
const recover = (username, code, password) => client().rpc("recover_account", { p_username: username, p_code: code, p_password: password });
let codes;
await check("only an administrator can make recovery codes, and nobody can read them", async () => {
  for (const c of [client(), t2]) {
    assert.ok((await c.rpc("new_recovery_codes")).error);
    assert.ok((await c.rpc("my_recovery_codes")).error);
    denied(await c.from("recovery_codes").select("*"), "codes");
    denied(await c.from("recovery_attempts").select("*"), "attempts");
  }
  denied(await admin.from("recovery_codes").select("*"), "codes as admin");
  codes = (await admin.rpc("new_recovery_codes")).data;
  assert.equal(codes.length, 8);
  assert.equal((await admin.rpc("my_recovery_codes")).data.left, 8);
  assert.equal(sql(`select count(*) from recovery_codes where code_hash like '%${codes[0].replace("-", "")}%'`), "0", "code stored in the clear");
});
await check("a wrong code, a weak password or someone else's username does not recover the account", async () => {
  assert.equal((await recover("admin", "aaaaa-22222", "Brand-new-pass-77")).data.reason, "wrong");
  assert.equal((await recover("admin", codes[0], "short1")).data.reason, "weak");
  assert.equal((await recover("admin", codes[0], "admin-is-my-name-77")).data.reason, "weak");
  assert.equal((await recover("unit2", codes[0], "Brand-new-pass-77")).data.reason, "wrong");
  assert.equal((await recover("nobody-here", codes[0], "Brand-new-pass-77")).data.reason, "wrong");
  assert.equal((await admin.rpc("my_recovery_codes")).data.left, 8);
});
await check("a recovery code sets a new password once, and signs out the old sessions", async () => {
  const before = sql(`select encrypted_password from auth.users where email='admin@${DOMAIN}'`);
  const r = await recover(" Admin ", codes[0].toUpperCase().replace("-", " "), "Brand-new-pass-77");
  assert.equal(r.data.ok, true); assert.equal(r.data.left, 7);
  assert.notEqual(sql(`select encrypted_password from auth.users where email='admin@${DOMAIN}'`), before);
  assert.ok((await fn(admin, "admin-users", { action: "create", username: "late1", full_name: "L", role: "guard" })).error, "old session still works");
  assert.equal((await recover("admin", codes[0], "Another-pass-8899")).data.reason, "wrong");
  const again = await signIn("admin", "Brand-new-pass-77");
  assert.equal((await again.rpc("my_recovery_codes")).data.left, 7);
  assert.equal(sql(`select count(*) from audit_log where action='recovery.used'`), "1");
});
await check("five wrong recovery tries lock the username for an hour, even with a real code", async () => {
  sql(`delete from recovery_attempts`);
  for (let i = 0; i < 5; i++) assert.equal((await recover("admin", "zzzzz-9999" + i, "Brand-new-pass-77")).data.reason, "wrong");
  assert.equal((await recover("admin", codes[1], "Locked-out-pass-55")).data.reason, "locked");
  assert.ok((await client().auth.signInWithPassword({ email: `admin@${DOMAIN}`, password: "Locked-out-pass-55" })).error);
});

console.log(`\n${passed} checks passed${process.exitCode ? ", some FAILED" : ""}`);
