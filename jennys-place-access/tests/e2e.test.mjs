// Clicks through the real app as admin, guard and tenant against a local stack.
//   npx supabase db reset && npm run dev &  then  node tests/e2e.test.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { pdf417Png, SAMPLE_DISC } from "./barcode.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const APP = process.env.APP_URL ?? "http://127.0.0.1:5173";
const DB = process.env.SB_DB ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SHOTS = process.env.SHOTS ?? "test-results";
mkdirSync(SHOTS, { recursive: true });
execFileSync("psql", [DB, "-q", "-v", "username=admin", "-v", "password=Temp-Admin-1234", "-f", "supabase/bootstrap_admin.sql"]);

const DISC = `${SHOTS}/sample-disc.png`;
writeFileSync(DISC, await pdf417Png(SAMPLE_DISC));

// a stand-in camera, so the scanner view opens the way it does on a phone
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const errors = [];
async function open(opts) {
  const ctx = await browser.newContext(opts);
  // these phones have already answered the one-time request for notifications and the microphone
  await ctx.addInitScript(() => localStorage.setItem("jp-permissions-offered", "1"));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(APP);
  return page;
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
// Opens a section from the bottom bar, or from the More list when it is not in the bar.
async function nav(page, label) {
  const inBar = page.locator("nav.tabbar button", { hasText: label });
  if (await inBar.count()) return inBar.first().click();
  await page.locator("nav.tabbar button", { hasText: "More" }).click();
  await page.locator(".menu button", { hasText: label }).click();
}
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

await nav(admin, "Units");
await admin.getByLabel("To").fill("12");
await admin.getByRole("button", { name: "Add range" }).click();
await admin.getByText("12 units added.").waitFor();
step("admin adds units 1 to 12");

async function addPerson(role, name, username, unit) {
  await nav(admin, "People");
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

// ---- admin registers a domestic worker
await nav(admin, "Workers");
await admin.getByRole("button", { name: "Register a worker" }).click();
const wsheet = admin.getByRole("dialog");
await wsheet.getByLabel("Full name").fill("Nomsa Zulu");
await wsheet.getByLabel("Works for unit").selectOption({ label: "Unit 4" });
for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) await wsheet.getByRole("button", { name: d, exact: true }).click();
await wsheet.getByRole("button", { name: "Register and create code" }).click();
const workerCode = (await admin.locator(".code-show").innerText()).trim();
assert.match(workerCode, /^\d{6}$/);
await shot(admin, "03b-admin-worker-code");
await admin.getByRole("button", { name: "Close" }).click();
await admin.locator("main").getByText("Nomsa Zulu", { exact: true }).waitFor();
step("admin registers a domestic worker for unit 4 and gets her standing code");

// ---- tenant creates codes
const tenant = await open(phone);
await signIn(tenant, "unit4", tenantPw, "Naledi-home-2026");
await tenant.getByText("Nomsa Zulu").waitFor();
await shot(tenant, "04-tenant-home");
await tenant.getByRole("button", { name: "New access code" }).click();
await tenant.getByLabel("Visitor's name").fill("Thabo Mokoena");
await tenant.getByLabel(/^Vehicle registration/).fill("CA 123-456");
await shot(tenant, "04a-tenant-new-code");
await tenant.getByRole("button", { name: "Create code" }).click();
const code = (await tenant.locator(".code-show").innerText()).trim();
assert.match(code, /^\d{6}$/);
await shot(tenant, "04c-tenant-code");
await tenant.getByRole("button", { name: "Close" }).click();
await tenant.getByRole("button", { name: "New access code" }).click();
await tenant.getByRole("button", { name: "Delivery or lift" }).click();
await tenant.getByLabel("Service").selectOption("Uber Eats");
await tenant.getByRole("button", { name: "Create code" }).click();
await tenant.getByRole("dialog").getByText("Delivery · Uber Eats").waitFor();
await tenant.getByRole("button", { name: "Close" }).click();
await tenant.getByRole("button", { name: "New access code" }).click();
await tenant.getByRole("button", { name: "On foot" }).click();
await tenant.getByLabel("Visitor's name").fill("Gogo Dlamini");
await tenant.getByRole("button", { name: "Create code" }).click();
const walkCode = (await tenant.locator(".code-show").innerText()).trim();
await tenant.getByRole("button", { name: "Close" }).click();
await shot(tenant, "04b-tenant-codes");
step("tenant sees the unit's domestic worker and creates car, delivery and walking codes");

await tenant.getByRole("button", { name: "New access code" }).click();
await tenant.getByRole("button", { name: "Group", exact: true }).click();
await tenant.getByLabel("Name of the group or event").fill("Birthday lunch");
await tenant.getByLabel(/^Number of guests/).fill("8");
await shot(tenant, "04d-tenant-group");
await tenant.getByRole("button", { name: "Create code" }).click();
await tenant.getByRole("dialog").getByText("8 guests").waitFor();
await tenant.getByRole("button", { name: "Close" }).click();
await tenant.getByRole("button", { name: "New access code" }).click();
await tenant.getByRole("button", { name: "Regular", exact: true }).click();
await tenant.getByLabel("Visitor's name").fill("Lerato the tutor");
for (const d of ["Mon", "Wed"]) await tenant.getByRole("button", { name: d, exact: true }).click();
await shot(tenant, "04e-tenant-regular");
await tenant.getByRole("button", { name: "Create code" }).click();
await tenant.getByRole("dialog").getByText("Mon, Wed until").waitFor();
await tenant.getByRole("button", { name: "Close" }).click();
await tenant.getByText("0 of 8 arrived").waitFor();
await shot(tenant, "04f-tenant-all-codes");
step("tenant books a group of 8 on one code and a regular visitor for Mondays and Wednesdays");

// ---- guard at the gate: disc, licence, code
const guard = await open({ ...phone, permissions: ["camera"] });
await signIn(guard, "sipho", guardPw, "Gate-duty-2026x");
await guard.getByRole("button", { name: "Vehicle arriving" }).waitFor();
await nav(guard, "Expected");
await guard.getByText("Thabo Mokoena").waitFor();
await guard.getByText("Nomsa Zulu").waitFor();
const expected = await guard.locator("main").innerText();
assert.ok(!expected.includes(code) && !expected.includes(workerCode), "the guard's expected list must not show codes");
await nav(guard, "Gate");
await shot(guard, "05-guard-gate");
await guard.getByRole("button", { name: "Vehicle arriving" }).click();
const arrive = guard.getByRole("dialog");
await arrive.locator(".scanner-view.scanning").waitFor({ timeout: 15000 });
await shot(guard, "05a-guard-scan-disc");
await arrive.getByLabel("Photo of the licence disc barcode").setInputFiles("public/icon-512.png");
await arrive.getByText("No barcode found in that photo").waitFor();
await arrive.getByLabel("Photo of the licence disc barcode").setInputFiles(DISC);
await arrive.getByText("CA123456").waitFor();
await arrive.getByText("White VOLKSWAGEN POLO").waitFor();
await arrive.getByLabel("Photo of the driver's licence barcode").setInputFiles(DISC);
await arrive.getByText("That barcode is not a South African driver's licence").waitFor();
await arrive.getByRole("button", { name: "Card cannot be scanned: type it in" }).click();
await arrive.getByLabel("Driver's name").fill("T Mokoena");
await arrive.getByLabel("ID or passport number").fill("9001015009087");
await arrive.getByRole("button", { name: "Next: photos" }).click();
// the disc photo was kept from the scan; the card and the car still have to be taken
await arrive.getByText("All three photos are needed before the code.").waitFor();
assert.ok(await arrive.getByRole("button", { name: "Next: code" }).isDisabled());
await arrive.getByLabel("Photo: Licence card").setInputFiles("public/icon-512.png");
await arrive.getByLabel("Photo: Front of the car").setInputFiles("public/icon-512.png");
await shot(guard, "05b-guard-three-photos");
await arrive.getByRole("button", { name: "Next: code" }).click();
await arrive.getByLabel("6-digit access code").fill(code === "111111" ? "222222" : "111111");
await arrive.getByRole("button", { name: "Check code" }).click();
await arrive.getByText("No such code").waitFor();
await arrive.getByLabel("6-digit access code").fill(walkCode);
await arrive.getByRole("button", { name: "Check code" }).click();
await arrive.getByText("This is a walking code").waitFor();
await arrive.getByLabel("6-digit access code").fill(code);
await arrive.getByRole("button", { name: "Check code" }).click();
await arrive.getByText("invited by Naledi Khumalo").waitFor();
await shot(guard, "06-guard-code-valid");
await arrive.getByRole("button", { name: "Let in" }).click();
await guard.getByText("Thabo Mokoena let in to unit 4.").waitFor();
step("guard scans the licence disc, records the driver's licence, rejects wrong codes, lets the visitor in");

await guard.getByRole("button", { name: "Arriving on foot" }).click();
await arrive.getByLabel("6-digit access code").fill(code);
await arrive.getByRole("button", { name: "Check code" }).click();
await arrive.getByText("Thabo Mokoena is already signed in").waitFor();
await arrive.getByLabel("6-digit access code").fill(workerCode);
await arrive.getByRole("button", { name: "Check code" }).click();
await arrive.getByText("Domestic worker · registered by the administrator").waitFor();
await shot(guard, "06b-guard-worker");
await arrive.getByRole("button", { name: "Let in" }).click();
await guard.getByText("Nomsa Zulu let in to unit 4.").waitFor();
await nav(guard, "On site");
await guard.locator("main").getByText("Thabo Mokoena", { exact: true }).waitFor();
await guard.locator("main").getByText("Nomsa Zulu", { exact: true }).waitFor();
step("domestic worker comes in on foot with her standing code");

await nav(guard, "Gate");
await guard.getByRole("button", { name: "Leaving: sign out with code" }).click();
await arrive.getByLabel("6-digit exit code").fill(walkCode);
await arrive.getByRole("button", { name: "Sign out" }).click();
await arrive.getByText("Gogo Dlamini is not signed in").waitFor();
await arrive.getByLabel("6-digit exit code").fill(code);
await shot(guard, "06c-guard-leaving");
await arrive.getByRole("button", { name: "Sign out" }).click();
await guard.getByText("Thabo Mokoena signed out.").waitFor();
step("the same code signs the visitor out; a code that never came in is refused");

// ---- resident pass and worker card: the guard scans a QR code and checks the photo
await nav(tenant, "Access Codes");
await tenant.getByRole("button", { name: "Show my resident pass" }).click();
const passQr = `${SHOTS}/06d-resident-pass-qr.png`;
await tenant.getByRole("img", { name: "Your resident pass" }).screenshot({ path: passQr });
await shot(tenant, "06d-tenant-resident-pass");
await tenant.getByRole("dialog").getByRole("button", { name: "Close" }).click();

await nav(admin, "People");
await admin.locator("main").getByText("Naledi Khumalo", { exact: true }).click();
await admin.getByLabel("Photo of Naledi Khumalo").setInputFiles(passQr); // any picture will do for the test
await admin.getByText("Photo saved.").waitFor();
await admin.getByRole("img", { name: "Photo of Naledi Khumalo" }).waitFor();
await admin.getByRole("dialog").getByRole("button", { name: "Close" }).click();

await guard.getByRole("button", { name: "Scan a resident pass or worker card" }).click();
await arrive.getByLabel("Photo of the pass").setInputFiles(passQr);
await arrive.getByText("Lives here. Let them in.").waitFor();
await arrive.getByText("Resident · Unit 4").waitFor();
await arrive.getByRole("img", { name: "Photo of Naledi Khumalo" }).waitFor();
await shot(guard, "06e-guard-resident-pass");
await arrive.getByRole("button", { name: "Done" }).click();

await nav(admin, "Workers");
await admin.locator("main").getByText("Nomsa Zulu", { exact: true }).click();
await admin.getByRole("button", { name: "Show gate card" }).click();
const cardQr = `${SHOTS}/06f-worker-card-qr.png`;
await admin.getByRole("img", { name: "Gate card for Nomsa Zulu" }).screenshot({ path: cardQr });
await shot(admin, "06f-admin-worker-card");
await admin.getByRole("dialog").getByRole("button", { name: "Close" }).click();

await guard.getByRole("button", { name: "Scan a resident pass or worker card" }).click();
await arrive.getByLabel("Photo of the pass").setInputFiles(cardQr);
await arrive.getByText("Domestic worker · Unit 4").waitFor();
await arrive.getByRole("button", { name: "Sign Nomsa Zulu out" }).click();
await guard.getByText("Nomsa Zulu signed out.").waitFor();
await guard.getByRole("button", { name: "Scan a resident pass or worker card" }).click();
await arrive.getByLabel("Photo of the pass").setInputFiles(cardQr);
await arrive.getByRole("button", { name: "Let in on foot" }).click();
await guard.getByText("Nomsa Zulu let in to unit 4.").waitFor();
step("guard scans a resident's pass and sees their photo; a worker's card signs her out and back in without a code");

// ---- visitor without a code, approved live by the tenant
await guard.getByRole("button", { name: "Arriving on foot" }).click();
await arrive.getByRole("button", { name: "No code: ask the tenant" }).click();
await arrive.getByLabel("Unit being visited").selectOption({ label: "Unit 4" });
await arrive.getByLabel("Visitor's name").fill("Courier Guy");
await arrive.getByRole("button", { name: "Delivery" }).click();
await arrive.getByRole("button", { name: "Ask the tenant" }).click();
await guard.getByText("Waiting for answer").waitFor();
await guard.getByRole("link", { name: "Call Naledi Khumalo" }).waitFor();
await shot(guard, "07-guard-waiting");

await nav(tenant, "Gate");
await tenant.getByRole("heading", { name: "Courier Guy" }).waitFor({ timeout: 10000 });
await shot(tenant, "08-tenant-request");
await tenant.getByRole("button", { name: "Let them in" }).click();
await tenant.getByText("Nobody is waiting at the gate").waitFor();

await guard.getByText("Approved by tenant in app").waitFor({ timeout: 10000 });
await shot(guard, "09-guard-approved");
await guard.getByRole("button", { name: "Let in" }).click();
await guard.getByText("No visitors waiting.").waitFor();
step("visitor without a code: request reaches the tenant live, approval reaches the guard live");

// ---- the guard calls the unit in the app; the resident answers and grants access
await guard.getByRole("button", { name: "Arriving on foot" }).click();
await arrive.getByRole("button", { name: "No code: ask the tenant" }).click();
await arrive.getByLabel("Unit being visited").selectOption({ label: "Unit 4" });
await arrive.getByLabel("Visitor's name").fill("Plumber Pete");
await arrive.getByRole("button", { name: "Ask the tenant" }).click();
await guard.getByRole("button", { name: "Call in the app" }).click();
await arrive.getByText("Ringing the residents of unit 4").waitFor();
const ringing = tenant.getByRole("dialog", { name: "The gate is calling" });
await ringing.getByRole("heading", { name: "Plumber Pete" }).waitFor({ timeout: 10000 });
await shot(tenant, "09d-tenant-incoming-call");
await ringing.getByRole("button", { name: "Answer and talk to the guard" }).click();
await ringing.getByText("You can talk now.").waitFor({ timeout: 20000 });
await arrive.getByText("You can talk now.").waitFor({ timeout: 20000 });
await shot(guard, "09e-guard-on-call");
await ringing.getByRole("button", { name: "Grant access" }).click();
await tenant.getByText("The gate has been told to let them in.").waitFor();
await arrive.getByText("The resident granted access: let the visitor in.").waitFor({ timeout: 10000 });
await arrive.getByRole("button", { name: "Close", exact: true }).last().click();
await guard.getByRole("button", { name: "Let in" }).click();
await guard.getByText("No visitors waiting.").waitFor();
step("guard calls the unit in the app: the resident answers, they can talk, and Grant access lets the visitor in");

// ---- refusal by phone, sign-out without a code, panic
await guard.getByRole("button", { name: "Arriving on foot" }).click();
await arrive.getByRole("button", { name: "No code: ask the tenant" }).click();
await arrive.getByLabel("Unit being visited").selectOption({ label: "Unit 7" });
await arrive.getByLabel("Visitor's name").fill("Unknown Salesman");
await arrive.getByRole("button", { name: "Ask the tenant" }).click();
await guard.getByText("No tenant is registered on the app for this unit").waitFor();
await guard.getByRole("button", { name: "Tenant said no" }).click();
await guard.getByLabel(/^Who did you speak to/).fill("Mrs Peters, unit 7");
await guard.getByRole("button", { name: "Record refusal" }).click();
await guard.getByText("Entry refused. Do not open the gate.").waitFor();

await nav(guard, "On site");
await shot(guard, "10-guard-on-site");
assert.equal(await guard.getByRole("button", { name: "No code" }).count(), 0, "the guard cannot sign anyone out without a code");
// the resident gives the visitor a new code to leave with
await nav(tenant, "Gate");
await tenant.locator("li", { hasText: "Courier Guy" }).getByRole("button", { name: "New exit code" }).click();
await tenant.getByRole("button", { name: "Make a new exit code" }).click();
const exitCode = (await tenant.getByRole("dialog").locator(".code-show").innerText()).replace(/\D/g, "");
await shot(tenant, "10b-tenant-exit-code");
await tenant.getByRole("dialog").getByRole("button", { name: /close/i }).click().catch(() => tenant.keyboard.press("Escape"));
await nav(guard, "Gate");
await guard.getByRole("button", { name: "Leaving: sign out with code" }).click();
await arrive.getByLabel("6-digit exit code").fill(exitCode);
await arrive.getByRole("button", { name: "Sign out" }).click();
await guard.getByText("Courier Guy signed out.").waitFor();
// ---- banned list: the gate is warned at the scan
await nav(admin, "Banned list");
await admin.getByLabel("Name or description").fill("White Polo");
await admin.getByLabel(/^Number plate/).fill("CA 123-456");
await admin.getByLabel("Reason").fill("Break-in at unit 3");
await admin.getByRole("button", { name: "Add to banned list" }).click();
await admin.getByText("Added to the banned list.").waitFor();
await shot(admin, "09b-admin-banned");
await nav(guard, "Gate");
await guard.getByRole("button", { name: "Vehicle arriving" }).click();
await arrive.getByLabel("Photo of the licence disc barcode").setInputFiles(DISC);
await arrive.getByText("Banned: do not let in").waitFor();
await arrive.getByText("White Polo · Break-in at unit 3").waitFor();
await shot(guard, "09c-guard-banned");
await guard.getByRole("button", { name: "Close" }).click();
step("a banned number plate raises a warning at the gate as soon as the disc is scanned");

// ---- resident SOS reaches the gate; admin message reaches the resident
await nav(tenant, "SOS");
await shot(tenant, "10a-tenant-sos");
await tenant.getByRole("button", { name: "Send an SOS to security" }).click();
await tenant.getByLabel(/^What is wrong/).fill("Someone is at my back door");
await tenant.getByRole("button", { name: "Send SOS now" }).click();
await tenant.getByText("SOS sent. Waiting for security to answer.").waitFor();
await guard.getByText("SOS from unit 4").waitFor({ timeout: 25000 });
await guard.getByRole("link", { name: /^Phone 082/ }).waitFor();
await shot(guard, "10b-guard-sos");
await guard.getByRole("button", { name: "I am responding" }).click();
await tenant.getByText("Security has seen your SOS and is responding.").waitFor({ timeout: 25000 });
await shot(tenant, "10c-tenant-sos-answered");
await nav(admin, "Messages");
await admin.getByLabel("Heading").fill("Water off on Tuesday");
await admin.getByLabel("Message", { exact: true }).fill("The water will be off from 9:00 to 12:00 for repairs.");
await admin.getByRole("button", { name: "Post message" }).click();
await admin.getByText("Message posted.").waitFor();
await tenant.locator("nav.tabbar button", { hasText: "Messages" }).locator(".badge").waitFor({ timeout: 25000 });
await nav(tenant, "Messages");
await tenant.getByText("Water off on Tuesday").waitFor();
await shot(tenant, "10d-tenant-messages");
step("resident SOS alerts the guard, who answers it; an admin message reaches the resident");

await guard.getByRole("button", { name: "Panic" }).click();
await guard.getByRole("button", { name: "Send panic alert" }).click();
await guard.getByText("Panic alert sent.").waitFor();
step("guard records a phone refusal, signs a visitor out on a new exit code from the resident, sends a panic alert");

// ---- admin sees everything
await admin.getByRole("button", { name: /Panic alert from the gate/ }).waitFor({ timeout: 25000 });
await nav(admin, "Overview");
await shot(admin, "11-admin-overview");
await admin.getByRole("button", { name: /Panic alert from the gate/ }).click();
await admin.getByRole("button", { name: "Mark as seen" }).click();
await admin.getByRole("button", { name: "Mark as seen" }).waitFor({ state: "detached" });
await admin.getByText("SOS from unit 4").waitFor();
await nav(admin, "Visitors");
await admin.getByText("6 visits").waitFor();
await admin.locator("main").getByText("Thabo Mokoena", { exact: true }).click();
await admin.getByText("CA123456 · White VOLKSWAGEN POLO").waitFor();
assert.equal(await admin.locator("dl.facts div", { hasText: "Licence disc" }).locator("dd").innerText(), "Scanned");
assert.equal(await admin.locator("dl.facts div", { hasText: "Driver's licence" }).locator("dd").innerText(), "Typed in");
await admin.getByRole("button", { name: "Show ID details and photos" }).click();
await admin.getByText("9001015009087").waitFor();
await admin.getByRole("img", { name: "Licence card" }).waitFor();
await shot(admin, "12-admin-visit-detail");
await admin.getByRole("button", { name: "Close" }).click();
await nav(admin, "Audit log");
await admin.getByText("Opened a visitor's ID details").waitFor();
await admin.getByText("Sent a panic alert").waitFor();
await admin.getByText("Sent an SOS").waitFor();
await shot(admin, "13-admin-audit");
step("admin gets the panic alert live, opens ID details and photo, and the audit log shows it all");

// ---- deactivation locks the guard out
await nav(admin, "People");
await admin.locator("main").getByText("Sipho Dlamini", { exact: true }).click();
await admin.getByRole("button", { name: "Deactivate account" }).click();
await admin.getByText("Deactivated", { exact: true }).waitFor();
await guard.reload();
await guard.getByText("This account is not active").waitFor();
step("deactivating the guard signs him out and blocks sign-in");

// ---- tenant history + account
await nav(tenant, "Visitor history");
await tenant.locator("main").getByText("Courier Guy", { exact: true }).waitFor();
await tenant.locator("main").getByText("Nomsa Zulu", { exact: true }).first().waitFor();
assert.ok(!(await tenant.locator("main").innerText()).includes("Unknown Salesman"), "tenant must not see other units' visitors");
await nav(tenant, "Settings");
await tenant.getByLabel("Number plate").fill("cy 99 zz gp");
await tenant.getByRole("button", { name: "Add", exact: true }).click();
await tenant.getByText("CY99ZZGP").waitFor();
await shot(tenant, "14-tenant-account");
step("tenant sees only their own unit's history and can register a vehicle");

// ---- the administrator forgets the password and gets back in with a recovery code
await nav(admin, "Overview");
await admin.getByText("You have no recovery codes.").waitFor();
await nav(admin, "Settings");
await admin.getByRole("button", { name: "Make recovery codes" }).click();
await admin.getByRole("list", { name: "Your new recovery codes" }).getByRole("listitem").nth(7).waitFor();
const codes = await admin.getByRole("list", { name: "Your new recovery codes" }).getByRole("listitem").allInnerTexts();
assert.equal(codes.length, 8);
await admin.getByRole("list", { name: "Your new recovery codes" }).scrollIntoViewIfNeeded();
await shot(admin, "15-admin-recovery-codes");
await admin.getByRole("button", { name: "I have saved them" }).click();
await admin.getByText("8 unused codes left.").waitFor();
await admin.getByRole("button", { name: "Sign out" }).click();
await admin.getByRole("button", { name: "Forgot your password?" }).click();
await admin.getByLabel("Administrator username").fill("admin");
await admin.getByLabel(/^Recovery code/).fill("aaaaa-22222");
await admin.getByLabel(/^New password at least/).fill("Forgot-it-2026-again");
await admin.getByLabel("New password again").fill("Forgot-it-2026-again");
await admin.getByRole("button", { name: "Change password" }).click();
await admin.getByText("do not match. Each code works once.").waitFor();
await admin.getByLabel(/^Recovery code/).fill(codes[2]);
await shot(admin, "16-forgot-password");
await admin.getByRole("button", { name: "Change password" }).click();
await admin.getByText("You have 7 recovery codes left.").waitFor();
await signIn(admin, "admin", "Gatehouse-2026-keys");
await admin.getByText("Wrong username or password").waitFor();
await signIn(admin, "admin", "Forgot-it-2026-again");
await admin.getByRole("heading", { name: "Overview" }).waitFor();
step("admin saves recovery codes, forgets the password, and gets back in with one code");

await browser.close();
assert.deepEqual(errors, [], "browser errors");
console.log("\nEnd-to-end run passed. Screenshots in " + SHOTS);
