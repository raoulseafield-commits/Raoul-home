import { createClient } from "@supabase/supabase-js";

export const LOGIN_DOMAIN = "jennysplace.app";

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL as string,
  import.meta.env.VITE_SUPABASE_ANON_KEY as string,
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } },
);

export type Role = "admin" | "guard" | "tenant";
export type Profile = {
  id: string; username: string; full_name: string; phone: string | null; role: Role;
  unit_id: string | null; active: boolean; must_change_password: boolean; created_at: string;
};
export type Unit = { id: string; label: string; notes: string | null; active: boolean };
export type VisitStatus = "pending" | "approved" | "denied" | "on_site" | "exited" | "cancelled";
export type Visit = {
  id: string; unit_id: string | null; pass_id: string | null; worker_id: string | null;
  category: string | null; service: string | null; on_foot: boolean; vehicle_desc: string | null;
  disc_scanned: boolean; licence_scanned: boolean; exit_note: string | null;
  visitor_name: string; visitor_phone: string | null;
  vehicle_plate: string | null; purpose: string | null; status: VisitStatus;
  approval: "code" | "tenant_app" | "phone" | "admin" | null; decided_by: string | null;
  decided_at: string | null; decision_note: string | null; guard_id: string | null;
  entry_at: string | null; exit_at: string | null; created_at: string;
};
export type Pass = {
  id: string; unit_id: string; visitor_name: string; visitor_phone: string | null; vehicle_plate: string | null;
  category: "visitor" | "walking" | "delivery"; service: string | null;
  code: string; valid_from: string; valid_until: string; status: "active" | "used" | "cancelled";
  used_at: string | null; created_at: string;
  booking: "once" | "group" | "regular"; max_people: number; uses: number; days: number[] | null;
};
export type Notice = { id: string; title: string; body: string; created_at: string };
export type WorkerKind = "domestic" | "garden" | "maintenance";
export type Worker = {
  id: string; kind: WorkerKind; full_name: string; phone: string | null; id_number: string | null;
  company: string | null; unit_id: string | null; days: number[]; code: string; active: boolean;
};
export type Vehicle = { id: string; unit_id: string; plate: string; description: string | null };
export type Incident = {
  id: string; kind: "panic" | "incident" | "sos"; note: string | null; created_by: string | null; unit_id: string | null;
  created_at: string; ack_at: string | null;
};

/** Runs a database function and throws a readable error if it is refused. */
export async function call<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(friendly(error.message));
  return data as T;
}

/** Calls a server function (account management, purge). */
export async function invoke<T = any>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    const detail = await (error as any).context?.json?.().catch(() => null);
    throw new Error(detail?.error ?? "Could not reach the server. Check the connection and try again.");
  }
  return data as T;
}

export function friendly(message: string): string {
  if (/permission denied|row-level security|not allowed/i.test(message)) return "You are not allowed to do that.";
  if (/failed to fetch|network/i.test(message)) return "No connection. Check the signal and try again.";
  if (/duplicate key|already exists/i.test(message)) return "That already exists.";
  if (/violates foreign key/i.test(message)) return "This is still in use, so it cannot be removed.";
  return message;
}
