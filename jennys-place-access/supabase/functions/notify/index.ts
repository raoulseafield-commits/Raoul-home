// Sends a push notification to the residents of a unit when the gate logs a
// visitor without a code, or calls them. Only the gate (guard or admin) may
// ask for one, and only about a visitor who is really waiting.
import { cors, json, service } from "../_shared/auth.ts";
import { b64url, send, type Vapid } from "../_shared/webpush.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "https://jennys-place-access.vercel.app";

/** The signing key pair, made on first use and kept in a table only the server can read. */
async function vapid(): Promise<Vapid | null> {
  const read = async () => (await service("GET", "/rest/v1/push_keys?id=eq.1&select=public_key,private_jwk")).data?.[0];
  let row = await read();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    // If two requests race, the first one stored wins and both read it back.
    await service("POST", "/rest/v1/push_keys", { id: 1, public_key: b64url(raw), private_jwk: jwk }, "resolution=ignore-duplicates");
    row = await read();
  }
  return row ? { publicKey: row.public_key, privateJwk: row.private_jwk, subject: SUBJECT } : null;
}

async function profileOf(req: Request): Promise<{ id: string; role: string } | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const who = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } });
  if (!who.ok) return null;
  const user = await who.json();
  if (!user?.id) return null;
  const { data } = await service("GET", `/rest/v1/profiles?id=eq.${user.id}&select=role,active,must_change_password`);
  const p = data?.[0];
  return p && p.active && !p.must_change_password ? { id: user.id, role: p.role } : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const me = await profileOf(req);
  if (!me) return json({ error: "Sign in first." }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }

  // A phone asks for the public key before it turns notifications on.
  if (body.kind === "key") {
    const keys = await vapid();
    return keys ? json({ key: keys.publicKey }) : json({ error: "Notifications are not available right now." }, 503);
  }
  if (!["guard", "admin"].includes(me.role)) return json({ error: "Only the gate can send notifications." }, 403);
  const visitId = typeof body.visit_id === "string" ? body.visit_id : "";
  const isCall = body.kind === "call";
  if (!UUID.test(visitId)) return json({ error: "Unknown visitor." }, 400);

  const visit = (await service("GET", `/rest/v1/visits?id=eq.${visitId}&select=unit_id,visitor_name,purpose,status,created_at`)).data?.[0];
  if (!visit) return json({ sent: 0, reason: "not waiting" });

  // A call rings for as long as it is unanswered: the gate asks again every few
  // seconds, and once more when it is over so the ringing stops on every phone.
  let payload: Record<string, unknown>;
  let ttl = 120;
  if (isCall) {
    const last = (await service("GET", `/rest/v1/gate_calls?visit_id=eq.${visitId}&select=status,created_at&order=created_at.desc&limit=1`)).data?.[0];
    if (!last || Date.now() - new Date(last.created_at).getTime() > 5 * 60000) return json({ sent: 0, reason: "no call" });
    if (last.status === "ringing") {
      payload = { kind: "call", title: "The gate is calling", body: `${visit.visitor_name} is at the gate. Tap to answer.` };
      ttl = 15; // a ring that arrives late is worse than none
    } else {
      const missed = last.status === "missed";
      payload = { kind: "call-over", title: missed ? "Missed call from the gate" : "The gate call has ended",
        body: missed ? `${visit.visitor_name} is at the gate. Open the app to let them in or refuse.` : `About ${visit.visitor_name}.` };
    }
  } else {
    if (visit.status !== "pending") return json({ sent: 0, reason: "not waiting" });
    payload = { kind: "visitor", title: "Visitor at the gate", body: `${visit.visitor_name}${visit.purpose ? ` (${visit.purpose})` : ""} is waiting. Open the app to let them in or refuse.`, tag: "visit-" + visitId };
  }

  const keys = await vapid();
  if (!keys) return json({ sent: 0, reason: "not configured" });

  const tenants = (await service("GET", `/rest/v1/profiles?unit_id=eq.${visit.unit_id}&role=eq.tenant&active=eq.true&select=id`)).data ?? [];
  if (tenants.length === 0) return json({ sent: 0, reason: "no residents" });
  const ids = tenants.map((t: { id: string }) => t.id).join(",");
  const subs = (await service("GET", `/rest/v1/push_subscriptions?user_id=in.(${ids})&select=id,endpoint,p256dh,auth`)).data ?? [];

  let sent = 0;
  await Promise.all(subs.map(async (s: { id: string; endpoint: string; p256dh: string; auth: string }) => {
    try {
      const status = await send(s, payload, keys, ttl);
      if (status >= 200 && status < 300) sent++;
      else if (status === 404 || status === 410) await service("DELETE", `/rest/v1/push_subscriptions?id=eq.${s.id}`);
    } catch { /* one unreachable phone must not stop the others */ }
  }));
  return json({ sent, devices: subs.length });
});
