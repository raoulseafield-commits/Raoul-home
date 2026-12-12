import { useEffect, useState, type FormEvent } from "react";
import { call } from "./supabase";
import { passwordProblem } from "./screens/ChangePassword";
import { Btn, useToast } from "./ui";

type Result = { ok: boolean; reason?: "wrong" | "locked" | "weak"; left?: number };

/** Sign-in screen: an administrator chooses a new password with a recovery code. */
export function Recover({ onBack, onDone }: { onBack: () => void; onDone: (message: string) => void }) {
  const [username, setUsername] = useState("");
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const name = username.trim().toLowerCase();
    const problem = passwordProblem(pw, name) ?? (pw !== again ? "The two passwords do not match." : null);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const r = await call<Result>("recover_account", { p_username: name, p_code: code, p_password: pw });
      if (r.ok) {
        return onDone(r.left === 0
          ? "Password changed. That was your last recovery code: sign in and make new ones under Settings."
          : `Password changed. Sign in with your new password. You have ${r.left} recovery code${r.left === 1 ? "" : "s"} left.`);
      }
      setError(r.reason === "locked" ? "Too many wrong tries. Wait an hour and try again."
        : r.reason === "weak" ? "Use at least 10 characters with letters and numbers, without your username."
        : "That username and recovery code do not match. Each code works once.");
    } catch {
      setError("No connection. Check the signal and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="login-card">
      <p className="eyebrow">Access Control</p>
      <h2>Forgot your password</h2>
      <p className="muted">
        <strong>Residents and guards:</strong> ask the complex administrator to reset your password.
        {" "}<strong>Administrators:</strong> use one of the recovery codes you saved.
      </p>
      <label className="field">
        <span className="field-label">Administrator username</span>
        <input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none"
          autoCorrect="off" autoComplete="username" spellCheck={false} required />
      </label>
      <label className="field">
        <span className="field-label">Recovery code <em>looks like abcde-23456</em></span>
        <input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="none" autoCorrect="off"
          autoComplete="off" spellCheck={false} required />
      </label>
      <label className="field">
        <span className="field-label">New password <em>at least 10 characters, letters and numbers</em></span>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required />
      </label>
      <label className="field">
        <span className="field-label">New password again</span>
        <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary big" disabled={busy}>{busy ? "Checking…" : "Change password"}</button>
      <button type="button" className="btn quiet" onClick={onBack}>Back to sign in</button>
    </form>
  );
}

type Status = { left: number; made_at: string | null };

export function useRecoveryStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const load = () => call<Status>("my_recovery_codes").then(setStatus).catch(() => setStatus(null));
  useEffect(() => { load(); }, []);
  return { status, load };
}

/** Admin settings: make and save recovery codes. */
export function RecoveryCard() {
  const toast = useToast();
  const { status, load } = useRecoveryStatus();
  const [codes, setCodes] = useState<string[] | null>(null);

  async function make() {
    if (status && status.left > 0 && !confirm("Make new codes? The codes you saved before will stop working.")) return;
    setCodes(await call<string[]>("new_recovery_codes"));
    load();
  }
  const text = () => `Jenny's Place administrator recovery codes\nEach code works once.\n\n${(codes ?? []).join("\n")}\n`;
  function save() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text()], { type: "text/plain" }));
    a.download = "jennys-place-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className={`card${status && status.left === 0 ? " warn" : ""}`}>
      <h2>If you forget your password</h2>
      <p className="muted">
        Recovery codes let you choose a new password from the sign-in screen. Each code works once. Write them down or
        save them somewhere safe that is not this phone. Anyone who has a code and your username can take over this account.
      </p>
      {codes ? (
        <>
          <ul className="recovery-codes" aria-label="Your new recovery codes">
            {codes.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <p className="notice">These are shown only once. Save them now.</p>
          <div className="btn-row">
            <Btn kind="primary" onClick={save}>Save as a file</Btn>
            <Btn onClick={async () => { await navigator.clipboard.writeText(text()); toast("Codes copied."); }}>Copy</Btn>
            <Btn onClick={async () => setCodes(null)}>I have saved them</Btn>
          </div>
        </>
      ) : (
        <>
          <p><strong>{status ? (status.left === 0 ? "You have no recovery codes." : `${status.left} unused code${status.left === 1 ? "" : "s"} left.`) : "Checking…"}</strong></p>
          <Btn kind="primary" onClick={make}>{status && status.left > 0 ? "Make new recovery codes" : "Make recovery codes"}</Btn>
        </>
      )}
    </section>
  );
}
