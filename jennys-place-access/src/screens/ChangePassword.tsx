import { useState, type FormEvent } from "react";
import { supabase, type Profile } from "../supabase";

export function passwordProblem(pw: string, username: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters.";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return "Use both letters and numbers.";
  if (pw.toLowerCase().includes(username.toLowerCase())) return "Do not use your username in the password.";
  return null;
}

export function PasswordForm({ username, onDone, submitLabel }: { username: string; onDone: () => void; submitLabel: string }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = passwordProblem(pw, username) ?? (pw !== again ? "The two passwords do not match." : null);
    if (problem) return setError(problem);
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) {
      return setError(/different|same/i.test(error.message) ? "Choose a password you have not used here before." : error.message);
    }
    setPw(""); setAgain(""); setError(null);
    onDone();
  }

  return (
    <form onSubmit={submit} className="stack">
      <label className="field">
        <span className="field-label">New password <em>at least 10 characters, letters and numbers</em></span>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required />
      </label>
      <label className="field">
        <span className="field-label">New password again</span>
        <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary big" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
    </form>
  );
}

export default function ChangePassword({ profile, onDone, onSignOut }: { profile: Profile; onDone: () => void; onSignOut: () => void }) {
  return (
    <div className="login">
      <div className="login-band">
        <img src="/logo.svg" alt="" width="84" height="84" />
        <h1>Jenny's Place</h1>
        <p>Access Control</p>
      </div>
      <div className="login-card">
        <h2>Choose your own password</h2>
        <p className="muted">
          Welcome, {profile.full_name}. The password you were given is temporary. Choose a new one that only you know before you continue.
        </p>
        <PasswordForm username={profile.username} onDone={onDone} submitLabel="Save and continue" />
        <button className="btn quiet" onClick={onSignOut}>Sign out</button>
      </div>
    </div>
  );
}
