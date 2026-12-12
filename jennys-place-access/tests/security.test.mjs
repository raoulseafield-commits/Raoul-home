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
  denied(await client().rpc("guard_lookup_pass", { p_code: "123456" }), "lookup");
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

console.log("\nTenant codes");
let pass1;
await check("tenant creates a 6-digit code", async () => {
  const { data, error } = await t1.rpc("create_pass", { p_visitor_name: "Thabo Mokoena", p_visitor_phone: "0831112222", p_vehicle_plate: "ca 123-456", p_valid_from: null, p_valid_until: null });
  assert.equal(error, null); assert.match(data.code, /^\d{6}$/); assert.equal(data.vehicle_plate, "CA123456");
  pass1 = data;
});
await check("other tenant cannot see or cancel that code", async () => {
  denied(await t2.from("passes").select("*"), "passes");
  assert.ok((await t2.rpc("cancel_pass", { p_id: pass1.id })).error);
});
await check("guard cannot list codes; guard and admin cannot create them", async () => {
  denied(await guard.from("passes").select("*"), "passes");
  assert.ok((await guard.rpc("create_pass", { p_visitor_name: "X", p_visitor_phone: null, p_vehicle_plate: null, p_valid_from: null, p_valid_until: null })).error);
});
await check("past dates and long windows are refused", async () => {
  assert.ok((await t1.rpc("create_pass", { p_visitor_name: "X", p_visitor_phone: null, p_vehicle_plate: null, p_valid_from: "2020-01-01", p_valid_until: "2020-01-01" })).error);
  const d = new Date(Date.now() + 86400000).toISOString().slice(0, 10), far = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  assert.ok((await t1.rpc("create_pass", { p_visitor_name: "X", p_visitor_phone: null, p_vehicle_plate: null, p_valid_from: d, p_valid_until: far })).error);
});
await check("tenant cannot write to passes or visits directly", async () => {
  assert.ok((await t1.from("passes").insert({ unit_id: unit("1"), visitor_name: "X", code: "111111", valid_from: "2030-01-01", valid_until: "2030-01-01" })).error);
  assert.ok((await t1.from("visits").insert({ unit_id: unit("1"), visitor_name: "X", status: "on_site" })).error);
  denied(await t1.from("passes").update({ status: "active" }).eq("id", pass1.id).select(), "update");
});

console.log("\nGate: codes");
await check("tenant cannot use gate functions", async () => {
  assert.ok((await t1.rpc("guard_lookup_pass", { p_code: pass1.code })).error);
  assert.ok((await t1.rpc("guard_request_entry", { p_unit_id: unit("1"), p_visitor_name: "X", p_visitor_phone: null, p_vehicle_plate: null, p_purpose: null, p_id_number: null, p_licence_number: null })).error);
  assert.ok((await t1.rpc("guard_expected")).error);
});
await check("guard looks up a valid code", async () => {
  const { data } = await guard.rpc("guard_lookup_pass", { p_code: pass1.code });
  assert.equal(data.ok, true); assert.equal(data.pass.unit_label, "1"); assert.equal(data.pass.visitor_name, "Thabo Mokoena");
});
await check("expected list shows the visitor without the code", async () => {
  const { data } = await guard.rpc("guard_expected");
  assert.equal(data.length, 1); assert.ok(!("code" in data[0]));
});
let visit1;
await check("guard admits with the code; code is single-use", async () => {
  const { data } = await guard.rpc("guard_admit_with_pass", { p_code: pass1.code, p_visitor_phone: null, p_vehicle_plate: null, p_id_number: "9001015009087", p_licence_number: "L123", p_purpose: "Visit" });
  assert.equal(data.ok, true); visit1 = data.visit_id;
  const again = await guard.rpc("guard_admit_with_pass", { p_code: pass1.code, p_visitor_phone: null, p_vehicle_plate: null, p_id_number: null, p_licence_number: null, p_purpose: null });
  assert.equal(again.data.ok, false);
});
await check("ID number is hidden from guard and tenant; admin view is audited", async () => {
  for (const c of [guard, t1]) {
    denied(await c.from("visit_identity").select("*"), "identity table");
    assert.ok((await c.rpc("admin_get_identity", { p_visit_id: visit1 })).error);
  }
  const { data } = await admin.rpc("admin_get_identity", { p_visit_id: visit1 });
  assert.equal(data.id_number, "9001015009087");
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
  assert.equal((await admin.storage.from("visit-photos").createSignedUrl(path, 60)).error, null);
  assert.ok((await guard.storage.from("visit-photos").upload(path, bytes, { upsert: true })).error, "overwrite");
});
await check("guard signs the visitor out; cannot do it twice", async () => {
  assert.equal((await guard.rpc("guard_exit", { p_visit_id: visit1 })).error, null);
  assert.ok((await guard.rpc("guard_exit", { p_visit_id: visit1 })).error);
});
await check("eight wrong codes lock code entry", async () => {
  // the reused code above already counted as one wrong attempt
  for (let i = 0; i < 7; i++) {
    const { data } = await guard.rpc("guard_lookup_pass", { p_code: "00000" + i });
    assert.equal(data.reason, "not_found");
  }
  const { data } = await guard.rpc("guard_lookup_pass", { p_code: "000009" });
  assert.equal(data.reason, "locked");
});

console.log("\nGate: walk-ups");
let visit2, visit3;
await check("guard logs a walk-up; it waits for the tenant", async () => {
  const r = await guard.rpc("guard_request_entry", { p_unit_id: unit("2"), p_visitor_name: "Courier Guy", p_visitor_phone: "0845556666", p_vehicle_plate: "ND 55 GP", p_purpose: "Delivery", p_id_number: "8505055009081", p_licence_number: null });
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
  visit3 = (await guard.rpc("guard_request_entry", { p_unit_id: unit("1"), p_visitor_name: "Plumber", p_visitor_phone: null, p_vehicle_plate: null, p_purpose: "Repairs", p_id_number: null, p_licence_number: null })).data;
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
  assert.equal(r.data.identities, 1); assert.equal(r.data.photos, 1);
  assert.equal(sql(`select count(*) from visit_identity where visit_id='${visit1}'`), "0");
  assert.equal(sql(`select count(*) from visits where id='${visit1}'`), "1");
  assert.ok((await admin.storage.from("visit-photos").download(`${visit1}/licence.jpg`)).error, "photo still stored");
});

console.log(`\n${passed} checks passed${process.exitCode ? ", some FAILED" : ""}`);
