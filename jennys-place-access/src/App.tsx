import { useCallback, useEffect, useState } from "react";
import { disablePush } from "./push";
import type { Session } from "@supabase/supabase-js";
import { supabase, type Profile } from "./supabase";
import { useIdleSignOut } from "./lib";
import { Setup } from "./Install";
import Login from "./screens/Login";
import ChangePassword from "./screens/ChangePassword";
import Guard from "./screens/Guard";
import Tenant from "./screens/Tenant";
import Admin from "./screens/Admin";

// Minutes without a tap before the app signs out by itself. Tenants stay
// signed in on their own phone so gate requests can reach them (0 = never).
const IDLE_MINUTES = { admin: 15, guard: 12 * 60, tenant: 0 };

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  const loadProfile = useCallback(async () => {
    if (!userId) return setProfile(undefined);
    const { data } = await supabase.from("profiles").select("*").eq("id", userId).maybeSingle();
    if (!data || !data.active) {
      setNotice("This account is not active. Speak to the complex administrator.");
      await supabase.auth.signOut();
      return;
    }
    setProfile(data as Profile);
  }, [userId]);
  useEffect(() => {
    setProfile(undefined);
    loadProfile();
  }, [loadProfile]);

  const signOut = useCallback(async (why?: string) => {
    if (why) setNotice(why);
    await disablePush().catch(() => {}); // no gate alerts on a phone nobody is signed in on
    await supabase.auth.signOut();
  }, []);

  if (session === undefined) return <div className="splash" role="status"><span className="spinner" aria-hidden="true" /><span className="sr-only">Loading</span></div>;
  if (!session) return <Login notice={notice} clearNotice={() => setNotice(null)} />;
  if (!profile) return <div className="splash" role="status"><span className="spinner" aria-hidden="true" /><span className="sr-only">Loading</span></div>;
  if (profile.must_change_password) return <ChangePassword profile={profile} onDone={loadProfile} onSignOut={() => signOut()} />;
  return <SignedIn profile={profile} signOut={signOut} reload={loadProfile} />;
}

function SignedIn({ profile, signOut, reload }: { profile: Profile; signOut: (why?: string) => void; reload: () => void }) {
  useIdleSignOut(IDLE_MINUTES[profile.role], () => signOut("You were signed out because the app was not used for a while."));
  const out = () => signOut();
  const screen = profile.role === "guard" ? <Guard profile={profile} onSignOut={out} />
    : profile.role === "tenant" ? <Tenant profile={profile} onSignOut={out} reload={reload} />
    : <Admin profile={profile} onSignOut={out} reload={reload} />;
  return <>{screen}<Setup role={profile.role} /></>;
}
