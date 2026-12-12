// Account management for the complex administrator. Runs with the service
// key, so it re-checks on every call that the caller is an active admin.
import { audit, cors, json, requireAdmin, service } from "../_shared/auth.ts";

const LOGIN_DOMAIN = Deno.env.get("LOGIN_DOMAIN") ?? "jennysplace.app";
const ROLES = ["admin", "guard", "tenant"];
const FOREVER = "876000h";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function tempPassword(): string {
  // no look-alike characters: the admin reads this out or writes it down
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

const clean = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) || null : null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const adminId = await requireAdmin(req);
  if (!adminId) return json({ error: "Only the administrator can manage accounts." }, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request" }, 400);
  }

  const targetId = typeof body.user_id === "string" ? body.user_id : "";
  if (body.action !== "create" && !UUID.test(targetId)) return json({ error: "Unknown account." }, 400);
  const profilePath = `/rest/v1/profiles?id=eq.${targetId}`;

  switch (body.action) {
    case "create": {
      const username = String(body.username ?? "").toLowerCase().trim();
      const fullName = clean(body.full_name, 80);
      const role = String(body.role ?? "");
      const unitId = typeof body.unit_id === "string" && UUID.test(body.unit_id) ? body.unit_id : null;
      if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) {
        return json({ error: "Username: 3 to 30 letters, numbers, dots or dashes." }, 400);
      }
      if (!fullName) return json({ error: "Enter the person's name." }, 400);
      if (!ROLES.includes(role)) return json({ error: "Choose a role." }, 400);
      if (role === "tenant" && !unitId) return json({ error: "Choose the tenant's unit." }, 400);

      const password = tempPassword();
      const created = await service("POST", "/auth/v1/admin/users", {
        email: `${username}@${LOGIN_DOMAIN}`,
        password,
        email_confirm: true,
        app_metadata: { jp_managed: true },
      });
      if (created.error || !created.data?.id) {
        const taken = /already|registered|exists/i.test(created.error ?? "");
        return json({ error: taken ? "That username is taken." : created.error ?? "Could not create the account." }, 400);
      }
      const userId = created.data.id as string;
      const profile = await service("POST", "/rest/v1/profiles", {
        id: userId, username, full_name: fullName, phone: clean(body.phone, 20),
        role, unit_id: role === "tenant" ? unitId : null,
      });
      if (profile.error) {
        await service("DELETE", `/auth/v1/admin/users/${userId}`);
        return json({ error: profile.error }, 400);
      }
      await audit(adminId, "user.created", "user", userId, { username, role, unit_id: unitId });
      return json({ user_id: userId, username, temp_password: password });
    }

    case "reset_password": {
      const password = tempPassword();
      const { error } = await service("PUT", `/auth/v1/admin/users/${targetId}`, { password });
      if (error) return json({ error }, 400);
      // the password trigger cleared the flag; set it again so they must choose their own
      await service("PATCH", profilePath, { must_change_password: true });
      await audit(adminId, "user.password_reset", "user", targetId);
      return json({ temp_password: password });
    }

    case "set_active": {
      const active = body.active === true;
      if (targetId === adminId && !active) return json({ error: "You cannot deactivate yourself." }, 400);
      const { error } = await service("PATCH", profilePath, { active });
      if (error) return json({ error }, 400);
      await service("PUT", `/auth/v1/admin/users/${targetId}`, { ban_duration: active ? "none" : FOREVER });
      await audit(adminId, active ? "user.activated" : "user.deactivated", "user", targetId);
      return json({ ok: true });
    }

    case "update": {
      const fullName = clean(body.full_name, 80);
      if (!fullName) return json({ error: "Enter the person's name." }, 400);
      const patch: Record<string, unknown> = { full_name: fullName, phone: clean(body.phone, 20) };
      if (typeof body.unit_id === "string" && UUID.test(body.unit_id)) patch.unit_id = body.unit_id;
      const { error } = await service("PATCH", profilePath, patch);
      if (error) return json({ error }, 400);
      await audit(adminId, "user.updated", "user", targetId, patch);
      return json({ ok: true });
    }

    case "delete": {
      if (targetId === adminId) return json({ error: "You cannot delete yourself." }, 400);
      const { error } = await service("DELETE", `/auth/v1/admin/users/${targetId}`);
      if (error) return json({ error }, 400);
      await audit(adminId, "user.deleted", "user", targetId);
      return json({ ok: true });
    }

    default:
      return json({ error: "Unknown action" }, 400);
  }
});
