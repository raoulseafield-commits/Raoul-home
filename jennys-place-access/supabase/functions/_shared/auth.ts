// Dependency-free helpers: plain HTTPS calls to this project's own APIs.
const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

export const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

export type Result<T = any> = { data: T | null; error: string | null };

/** Calls one of the project's APIs with the service key (bypasses row-level security). */
export async function service<T = any>(method: string, path: string, body?: unknown, prefer?: string): Promise<Result<T>> {
  const res = await fetch(url + path, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    return { data: null, error: parsed?.msg ?? parsed?.message ?? parsed?.error_description ?? `Request failed (${res.status})` };
  }
  return { data: parsed, error: null };
}

export const audit = (actor: string | null, action: string, entity: string, entityId: string | null, details: unknown = {}) =>
  service("POST", "/rest/v1/audit_log", {
    actor, actor_role: actor ? "admin" : null, action, entity, entity_id: entityId, details,
  });

/** Returns the caller's id if they are an active admin, otherwise null. */
export async function requireAdmin(req: Request): Promise<string | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const who = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } });
  if (!who.ok) return null;
  const user = await who.json();
  if (!user?.id) return null;
  const { data } = await service("GET", `/rest/v1/profiles?id=eq.${user.id}&select=role,active,must_change_password`);
  const profile = data?.[0];
  if (!profile || profile.role !== "admin" || !profile.active || profile.must_change_password) return null;
  return user.id;
}
