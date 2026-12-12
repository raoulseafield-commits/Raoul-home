// Clicks through the real app as admin, guard and tenant against a local stack.
//   npx supabase db reset && npm run dev &  then  node tests/e2e.test.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

const { chromium } = createRequire(import.meta.url)("playwright");
const APP = process.env.APP_URL ?? "http://127.0.0.1:5173";
const DB = process.env.SB_DB ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = process.env.SHOTS ?? "test-results";
mkdirSync(SHOTS, { recursive: true });
execFileSync("psql", [DB, "-q", "-v", "username=admin", "-v", "password=Temp-Admin-1234", "-f", "supabase/bootstrap_admin.sql"]);

const browser = await chromium.launch();
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const errors = [];
async function open(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(APP);
  return page;
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
async function signIn(page, username, password, fresh) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (fresh) {
    await page.getByRole("heading", { name: "Choose your own password" }).waitFor();
    await page.getByLabel(/^New password at least/).fill(fresh);
    await page.getByLabel("New password again").fill(fresh);
    await page.getByRole("button", { name: "Save and continue" }).click();
  }
}
const step = (s) => console.log("  ok  " + s);

// ---- admin sets the complex up
const admin = await open({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
await shot(admin, "01-sign-in");
await signIn(admin, "admin", "wrong-password");
await admin.getByText("Wrong username or password").waitFor();
await signIn(admin, "admin", "Temp-Admin-1234", "Gatehouse-2026-keys");
await admin.getByText("Finish setting up").waitFor();
step("admin signs in, is forced to replace the temporary password");

await admin.getByRole("button", { name: "Units" }).click();
await admin.getByLabel("To").fill("12");
await admin.getByRole("button", { name: "Add range" }).click();
await admin.getByText("12 units added.").waitFor();
step("admin adds units 1 to 12");

async function addPerson(role, name, username, unit) {
  await admin.getByRole("button", { name: "People" }).click();
  await admin.getByRole("button", { name: "Add a person" }).click();
  const sheet = admin.getByRole("dialog");
  await sheet.getByRole("button", { name: role, exact: true }).click();
  if (unit) await sheet.getByRole("combobox").selectOption({ label: "Unit " + unit });
  await sheet.getByLabel("Full name").fill(name);
  await sheet.getByLabel(/^Cellphone/).fill("082 555 0101");
  await sheet.getByLabel(/^Username/).fill(username);
  await sheet.getByRole("button", { name: "Create account" }).click();
  await admin.getByText("Give these to the person").waitFor();
  const pw = await admin.locator("dd.mono").nth(1).innerText();
  if (role === "Guard") await shot(admin, "02-admin-temp-password");
  await admin.getByRole("button", { name: "Done" }).click();
  return pw;
}
const guardPw = await addPerson("Guard", "Sipho Dlamini", "sipho", null);
const tenantPw = await addPerson("Tenant", "Naledi Khumalo", "unit4", "4");
assert.match(guardPw, /^\S{12}$/);
await shot(admin, "03-admin-people");
step("admin creates a guard and a tenant, each with a one-time temporary password");

// ---- tenant creates a code
const tenant = await open(phone);
await signIn(tenant, "unit4", tenantPw, "Naledi-home-2026");
await tenant.getByText("Nobody is waiting at the gate").waitFor();
await tenant.getByRole("button", { name: "Invite a visitor" }).click();
await tenant.getByRole("button", { name: "New visitor code" }).click();
await tenant.getByLabel("Visitor's name").fill("Thabo Mokoena");
await tenant.getByLabel(/^Vehicle registration/).fill("CA 123-456");
await tenant.getByRole("button", { name: "Create code" }).click();
const code = (await tenant.locator(".code-show").innerText()).trim();
assert.match(code, /^\d{6}$/);
await shot(tenant, "04-tenant-code");
await tenant.getByRole("button", { name: "Close" }).click();
step("tenant creates a visitor code: " + code.replace(/\d{3}$/, "***"));

// ---- guard at the gate
const guard = await open(phone);
await signIn(guard, "sipho", guardPw, "Gate-duty-2026x");
await guard.getByText("Visitor has a code").waitFor();
await guard.getByRole("button", { name: /^Expected/ }).click();
await guard.getByText("Thabo Mokoena").waitFor();
assert.ok(!(await guard.locator("main").innerText()).includes(code), "the guard's expected list must not show codes");
await guard.getByRole("button", { name: /^Gate/ }).click();
await guard.getByLabel("6-digit visitor code").fill(code === "111111" ? "222222" : "111111");
await guard.getByRole("button", { name: "Check code" }).click();
await guard.getByText("No such code").waitFor();
await guard.getByLabel("6-digit visitor code").fill(code);
await shot(guard, "05-guard-gate");
await guard.getByRole("button", { name: "Check code" }).click();
await guard.getByText("Code is valid").waitFor();
const admitSheet = guard.getByRole("dialog");
assert.equal(await admitSheet.getByLabel(/^Vehicle registration/).inputValue(), "CA123456");
await admitSheet.getByLabel("ID or passport number").fill("9001015009087");
await admitSheet.locator('input[type="file"]').first().setInputFiles("public/icon-512.png");
await shot(guard, "06-guard-code-valid");
await admitSheet.getByRole("button", { name: "Let in" }).click();
await guard.getByText("Thabo Mokoena let in to unit 4.").waitFor();
await guard.getByRole("button", { name: /^On site/ }).click();
await guard.locator("main").getByText("Thabo Mokoena", { exact: true }).waitFor();
step("guard rejects a wrong code, accepts the right one, records ID and photo, lets the visitor in");

// ---- walk-up, approved live by the tenant
await guard.getByRole("button", { name: /^Gate/ }).click();
await guard.getByRole("button", { name: "Visitor without a code" }).click();
const walk = guard.getByRole("dialog");
await walk.getByLabel("Unit being visited").selectOption({ label: "Unit 4" });
await walk.getByLabel("Visitor's name").fill("Courier Guy");
await walk.getByRole("button", { name: "Delivery" }).click();
await walk.getByLabel(/^Vehicle registration/).fill("ND 55 GP");
await walk.getByRole("button", { name: "Ask the tenant" }).click();
await guard.getByText("Waiting for answer").waitFor();
await guard.getByRole("link", { name: "Call Naledi Khumalo" }).waitFor();
await shot(guard, "07-guard-waiting");

await tenant.getByRole("button", { name: /^Gate/ }).click();
await tenant.getByRole("heading", { name: "Courier Guy" }).waitFor({ timeout: 10000 });
await shot(tenant, "08-tenant-request");
await tenant.getByRole("button", { name: "Let them in" }).click();
await tenant.getByText("Nobody is waiting at the gate").waitFor();

await guard.getByText("Approved by tenant in app").waitFor({ timeout: 10000 });
await shot(guard, "09-guard-approved");
await guard.getByRole("button", { name: "Let in" }).click();
await guard.getByText("No visitors waiting.").waitFor();
step("walk-up visitor: request reaches the tenant live, approval reaches the guard live");

// ---- refusal by phone, sign-out, panic
await guard.getByRole("button", { name: "Visitor without a code" }).click();
await walk.getByLabel("Unit being visited").selectOption({ label: "Unit 7" });
await walk.getByLabel("Visitor's name").fill("Unknown Salesman");
await walk.getByRole("button", { name: "Ask the tenant" }).click();
await guard.getByText("No tenant is registered on the app for this unit").waitFor();
await guard.getByRole("button", { name: "Tenant said no" }).click();
await guard.getByLabel(/^Who did you speak to/).fill("Mrs Peters, unit 7");
await guard.getByRole("button", { name: "Record refusal" }).click();
await guard.getByText("Entry refused. Do not open the gate.").waitFor();

await guard.getByRole("button", { name: /^On site/ }).click();
await guard.getByRole("button", { name: "Sign out" }).nth(1).click();
await guard.locator("li.card").nth(1).waitFor({ state: "detached" });
await shot(guard, "10-guard-on-site");
await guard.getByRole("button", { name: "Panic" }).click();
await guard.getByRole("button", { name: "Send panic alert" }).click();
await guard.getByText("Panic alert sent.").waitFor();
step("guard records a phone refusal, signs a visitor out, sends a panic alert");

// ---- admin sees everything
await admin.getByRole("button", { name: /Panic alert from the gate/ }).waitFor({ timeout: 25000 });
await admin.getByRole("button", { name: "Overview" }).click();
await shot(admin, "11-admin-overview");
await admin.getByRole("button", { name: /Panic alert from the gate/ }).click();
await admin.getByRole("button", { name: "Mark as seen" }).click();
await admin.getByText("Seen", { exact: true }).waitFor();
await admin.getByRole("button", { name: "Visitors" }).click();
await admin.getByText("3 visits").waitFor();
await admin.locator("main").getByText("Thabo Mokoena", { exact: true }).click();
await admin.getByRole("button", { name: "Show ID details and photos" }).click();
await admin.getByText("9001015009087").waitFor();
await admin.getByRole("img", { name: "Licence card" }).waitFor();
await shot(admin, "12-admin-visit-detail");
await admin.getByRole("button", { name: "Close" }).click();
await admin.getByRole("button", { name: "Audit log" }).click();
await admin.getByText("Opened a visitor's ID details").waitFor();
await admin.getByText("Sent a panic alert").waitFor();
await shot(admin, "13-admin-audit");
step("admin gets the panic alert live, opens ID details and photo, and the audit log shows it all");

// ---- deactivation locks the guard out
await admin.getByRole("button", { name: "People" }).click();
await admin.locator("main").getByText("Sipho Dlamini", { exact: true }).click();
await admin.getByRole("button", { name: "Deactivate account" }).click();
await admin.getByText("Deactivated", { exact: true }).waitFor();
await guard.reload();
await guard.getByText("This account is not active").waitFor();
step("deactivating the guard signs him out and blocks sign-in");

// ---- tenant history + account
await tenant.getByRole("button", { name: "History" }).click();
await tenant.locator("main").getByText("Courier Guy", { exact: true }).waitFor();
assert.ok(!(await tenant.locator("main").innerText()).includes("Unknown Salesman"), "tenant must not see other units' visitors");
await tenant.getByRole("button", { name: "Account" }).click();
await tenant.getByLabel("Number plate").fill("cy 99 zz gp");
await tenant.getByRole("button", { name: "Add", exact: true }).click();
await tenant.getByText("CY99ZZGP").waitFor();
await shot(tenant, "14-tenant-account");
step("tenant sees only their own unit's history and can register a vehicle");

await browser.close();
assert.deepEqual(errors, [], "browser errors");
console.log("\nEnd-to-end run passed. Screenshots in " + SHOTS);
