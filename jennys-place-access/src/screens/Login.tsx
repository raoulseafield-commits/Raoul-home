import { useState, type FormEvent } from "react";
import { LOGIN_DOMAIN, supabase } from "../supabase";

export default function Login({ notice, clearNotice }: { notice: string | null; clearNotice: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fails, setFails] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    clearNotice();
    if (Date.now() < lockedUntil) {
      return setError(`Too many attempts. Wait ${Math.ceil((lockedUntil - Date.now()) / 1000)} seconds.`);
    }
    setBusy(true);
    setError(null);
    const name = username.trim().toLowerCase();
    const email = name.includes("@") ? name : `${name}@${LOGIN_DOMAIN}`;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (!error) return;
    const n = fails + 1;
    setFails(n);
    if (n >= 5) setLockedUntil(Date.now() + 30000 * (n - 4));
    setError(
      /fetch|network/i.test(error.message)
        ? "No connection. Check the signal and try again."
        : "Wrong username or password. If you forgot your password, ask the administrator to reset it.",
    );
  }

  return (
    <div className="login">
      <div className="login-band">
        <img src="/logo.svg" alt="" width="84" height="84" />
        <h1>Jenny's Place</h1>
        <p>Access Control</p>
      </div>
      <form onSubmit={submit} className="login-card">
        <h2>Sign in</h2>
        {notice && <p className="notice">{notice}</p>}
        <label className="field">
          <span className="field-label">Username</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none"
            autoCorrect="off" autoComplete="username" spellCheck={false} required />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password" required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary big" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="muted small login-foot">
        Your username and one-time password come from the complex administrator. Residents create access codes
        for visitors here; the gate checks every code on the way in and out.
      </p>
    </div>
  );
}
