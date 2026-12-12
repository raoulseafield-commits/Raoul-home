// Offered once after signing in: put the app on the phone's home screen.
// Android can do it from a button. An iPhone only allows it from the Share
// menu, so there the steps are shown instead.
import { useEffect, useState } from "react";
import { Btn, Sheet, useToast } from "./ui";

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

export function InstallOffer() {
  const toast = useToast();
  const [, redraw] = useState(0);
  const [closed, setClosed] = useState(() => localStorage.getItem(SEEN) === "1");
  useEffect(() => {
    const tell = () => redraw((n) => n + 1);
    waiting.add(tell);
    return () => { waiting.delete(tell); };
  }, []);

  if (closed || installed()) return null;
  const iphone = isIphone();
  if (!iphone && !offer) return null; // this browser cannot install it, or already has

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
