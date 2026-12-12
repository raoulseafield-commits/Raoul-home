// Deletes ID numbers, licence numbers and photos older than the retention
// period, and visit rows older than the log retention period.
// Called by the admin from the app, or nightly by the database scheduler
// with the x-cron-secret header.
import { cors, json, requireAdmin, service } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const cronSecret = Deno.env.get("CRON_SECRET");
  const fromCron = !!cronSecret && req.headers.get("x-cron-secret") === cronSecret;
  if (!fromCron && !(await requireAdmin(req))) return json({ error: "Not allowed." }, 403);

  const { data, error } = await service("POST", "/rest/v1/rpc/run_purge", {});
  if (error) return json({ error }, 500);

  const paths: string[] = data.paths ?? [];
  for (let i = 0; i < paths.length; i += 100) {
    await service("DELETE", "/storage/v1/object/visit-photos", { prefixes: paths.slice(i, i + 100) });
  }
  return json({ identities: data.identities, visits: data.visits, passes: data.passes, photos: paths.length });
});
