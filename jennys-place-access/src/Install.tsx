// Offered once after signing in: put the app on the phone's home screen.
// Android can do it from a button. An iPhone only allows it from the Share
// menu, so there the steps are shown instead.
import { useEffect, useState, type ReactNode } from "react";
import { Btn, Sheet, useToast } from "./ui";
import { enablePush, pushEnabled, pushProblem } from "./push";
import type { Profile } from "./supabase";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

const SEEN = "jp-install-offered";
let offer: InstallEvent | null = null;
const waiting = new Set<() => void>();

// The browser announces that it can install the app, often before anyone has signed in.
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  offer = e as InstallEvent;
  waiting.forEach((tell) => tell());
});
window.addEventListener("appinstalled", () => {
  offer = null;
  localStorage.setItem(SEEN, "1");
  waiting.forEach((tell) => tell());
});

const installed = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
const isIphone = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const inSafari = () => !/crios|fxios|edgios/i.test(navigator.userAgent);

/** Once after signing in: first the install offer, then the permissions the app needs. */
export function Setup({ role }: { role: Profile["role"] }) {
  return <InstallOffer after={role === "admin" ? null : <PermissionsOffer role={role} />} />;
}

function InstallOffer({ after }: { after: ReactNode }) {
  const toast = useToast();
  const [, redraw] = useState(0);
  const [closed, setClosed] = useState(() => localStorage.getItem(SEEN) === "1");
  useEffect(() => {
    const tell = () => redraw((n) => n + 1);
    waiting.add(tell);
    return () => { waiting.delete(tell); };
  }, []);

  const iphone = isIphone();
  // nothing to install: already installed, already offered, or this browser cannot
  if (closed || installed() || (!iphone && !offer)) return <>{after}</>;

  const done = () => { localStorage.setItem(SEEN, "1"); setClosed(true); };
  async function install() {
    const ask = offer;
    if (!ask) return;
    await ask.prompt();
    const { outcome } = await ask.userChoice;
    offer = null;
    if (outcome === "accepted") { toast("Installed. Open Jenny's Place from your home screen."); done(); }
  }
  return (
    <Sheet title="Install the app" onClose={done}>
      <p>Put Jenny's Place on this phone's home screen so it opens like any other app and can alert you when someone is at the gate.</p>
      {iphone ? (
        <>
          <ol className="steps">
            {!inSafari() && <li>Open this page in <b>Safari</b> first.</li>}
            <li>Tap the <b>Share</b> button at the bottom of the screen.</li>
            <li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Open <b>Jenny's Place</b> from the new icon and sign in.</li>
          </ol>
          <Btn kind="primary" big onClick={done}>Got it</Btn>
        </>
      ) : (
        <>
          <Btn kind="primary" big onClick={install}>Install app</Btn>
          <Btn kind="quiet" onClick={done}>Not now</Btn>
        </>
      )}
    </Sheet>
  );
}

const ASKED = "jp-permissions-offered";
type Step = "todo" | "ok" | string; // a string is the reason it failed

async function micState(): Promise<"granted" | "denied" | "prompt"> {
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state;
  } catch {
    return "prompt"; // this phone will not say, so ask
  }
}

/** Asks for notifications (residents) and the microphone (gate calls) in one go. */
function PermissionsOffer({ role }: { role: Profile["role"] }) {
  const [alerts, setAlerts] = useState<Step | null>(null); // null: not needed here
  const [mic, setMic] = useState<Step | null>(null);
  const [show, setShow] = useState(false);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    if (localStorage.getItem(ASKED) === "1") return;
    let alive = true;
    (async () => {
      // an iPhone can only be asked from the installed app; wait until then
      if (pushProblem() === "home-screen") return;
      const needAlerts = role === "tenant" && pushProblem() === null && !(await pushEnabled().catch(() => false));
      const needMic = !!navigator.mediaDevices?.getUserMedia && (await micState()) === "prompt";
      if (!alive || (!needAlerts && !needMic)) return;
      setAlerts(needAlerts ? "todo" : null);
      setMic(needMic ? "todo" : null);
      setShow(true);
    })();
    return () => { alive = false; };
  }, [role]);

  if (!show) return null;
  const done = () => { localStorage.setItem(ASKED, "1"); setShow(false); };
  async function allow() {
    if (alerts && alerts !== "ok") {
      try { await enablePush(); setAlerts("ok"); }
      catch (e) { setAlerts(e instanceof Error ? e.message : String(e)); }
    }
    if (mic && mic !== "ok") {
      try {
        (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
        setMic("ok");
      } catch {
        setMic("The microphone is blocked. Allow it for this app in the phone's settings.");
      }
    }
    setAsked(true);
  }
  const line = (label: string, why: string, step: Step | null) => step && (
    <li className={step === "ok" ? "ok" : ""}>
      <b>{label}{step === "ok" ? ": allowed" : ""}</b>
      <span className="muted">{why}</span>
      {step !== "ok" && step !== "todo" && <span className="error" role="alert">{step}</span>}
    </li>
  );
  const allOk = [alerts, mic].every((s) => s === null || s === "ok");
  return (
    <Sheet title="Allow alerts and calls" onClose={done}>
      <p>{role === "tenant" ? "So the gate can reach you on this phone, the app needs:" : "So you can call residents from the gate, the app needs:"}</p>
      <ul className="asks">
        {line("Notifications", "Tells you when a visitor is at the gate or the guard calls, even with the app closed.", alerts)}
        {line("Microphone", role === "tenant" ? "Lets you talk to the guard when you answer a call." : "Lets the resident hear you on a call.", mic)}
      </ul>
      {allOk ? <Btn kind="primary" big onClick={done}>Done</Btn> : (
        <>
          <Btn kind="primary" big onClick={allow}>{asked ? "Try again" : "Allow"}</Btn>
          <Btn kind="quiet" onClick={done}>Not now</Btn>
        </>
      )}
      {!allOk && !asked && <p className="muted center">Your phone will ask you to confirm each one. Choose Allow.</p>}
    </Sheet>
  );
}
