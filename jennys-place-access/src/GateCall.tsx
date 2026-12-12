// A call from the gate to the residents of a unit, inside the app. The
// resident hears the guard and taps Grant access or Deny.
import { useEffect, useRef, useState } from "react";
import { call, invoke, supabase, type Visit } from "./supabase";
import { Btn, Sheet, useToast } from "./ui";
import { ring } from "./ring";

export type GateCall = {
  id: string; visit_id: string; unit_id: string; guard_id: string;
  status: "ringing" | "answered" | "granted" | "refused" | "missed" | "ended";
  answered_by: string | null; created_at: string;
};

type Signal =
  | { t: "ready" }
  | { t: "offer" | "answer"; sdp: RTCSessionDescriptionInit }
  | { t: "ice"; c: RTCIceCandidateInit };

/**
 * Voice between the gate and the resident for one call. The resident says
 * "ready" until the gate makes an offer; they then swap connection details
 * over a live channel named after the call.
 */
export function useVoice(callId: string | null, side: "gate" | "resident") {
  const [state, setState] = useState<"off" | "connecting" | "connected" | "failed">("off");
  const [micOk, setMicOk] = useState(true);
  const [muted, setMuted] = useState(false);
  const media = useRef<MediaStream | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!callId || typeof RTCPeerConnection === "undefined") return;
    let closed = false;
    let pc: RTCPeerConnection | null = null;
    let timer = 0;
    let begun = false;
    const waiting: RTCIceCandidateInit[] = [];
    setState("connecting");
    const channel = supabase.channel("gate-call-" + callId, { config: { broadcast: { self: false } } });
    const say = (payload: Signal) => { channel.send({ type: "broadcast", event: "signal", payload }); };
    const mic: Promise<MediaStream | null> =
      navigator.mediaDevices?.getUserMedia({ audio: true }).catch(() => null) ?? Promise.resolve(null);

    async function connection(): Promise<RTCPeerConnection | null> {
      const stream = await mic;
      if (closed) return null;
      media.current = stream;
      setMicOk(!!stream);
      pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      if (stream) stream.getTracks().forEach((t) => pc!.addTrack(t, stream));
      else pc.addTransceiver("audio", { direction: "recvonly" }); // can still listen
      pc.onicecandidate = (e) => { if (e.candidate) say({ t: "ice", c: e.candidate.toJSON() }); };
      pc.ontrack = (e) => {
        if (!audio.current) return;
        audio.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        audio.current.play().catch(() => {});
      };
      pc.onconnectionstatechange = () => {
        if (pc?.connectionState === "connected") setState("connected");
        if (pc?.connectionState === "failed") setState("failed");
      };
      return pc;
    }
    const flush = async () => { while (waiting.length && pc) await pc.addIceCandidate(waiting.shift()!).catch(() => {}); };

    channel.on("broadcast", { event: "signal" }, async ({ payload }: { payload: Signal }) => {
      try {
        if (payload.t === "ready" && side === "gate" && !begun) {
          begun = true;
          const p = await connection();
          if (!p) return;
          const offer = await p.createOffer();
          await p.setLocalDescription(offer);
          say({ t: "offer", sdp: offer });
        } else if (payload.t === "offer" && side === "resident" && !begun) {
          begun = true;
          clearInterval(timer);
          const p = await connection();
          if (!p) return;
          await p.setRemoteDescription(payload.sdp);
          await flush();
          const answer = await p.createAnswer();
          await p.setLocalDescription(answer);
          say({ t: "answer", sdp: answer });
        } else if (payload.t === "answer" && side === "gate" && pc && !pc.currentRemoteDescription) {
          await pc.setRemoteDescription(payload.sdp);
          await flush();
        } else if (payload.t === "ice") {
          if (pc?.remoteDescription) await pc.addIceCandidate(payload.c).catch(() => {});
          else waiting.push(payload.c);
        }
      } catch {
        setState("failed");
      }
    });
    channel.subscribe((status) => {
      if (status !== "SUBSCRIBED" || side !== "resident") return;
      say({ t: "ready" });
      timer = window.setInterval(() => { if (!begun) say({ t: "ready" }); }, 1200);
    });

    return () => {
      closed = true;
      clearInterval(timer);
      pc?.close();
      mic.then((s) => s?.getTracks().forEach((t) => t.stop()));
      media.current = null;
      supabase.removeChannel(channel);
      setState("off");
    };
  }, [callId, side]);

  const toggleMute = () => {
    const next = !muted;
    media.current?.getAudioTracks().forEach((t) => { t.enabled = !next; });
    setMuted(next);
  };
  // eslint-disable-next-line jsx-a11y/media-has-caption
  const speaker = <audio ref={audio} autoPlay playsInline />;
  return { state, micOk, muted, toggleMute, speaker };
}

const VOICE_TEXT = {
  off: "", connecting: "Connecting the sound…", connected: "You can talk now.",
  failed: "The sound could not connect on this network. The resident can still grant or deny access, or phone instead.",
};

/** Follows one call as it changes. */
function useCall(id: string | null): GateCall | null {
  const [row, setRow] = useState<GateCall | null>(null);
  useEffect(() => {
    if (!id) return setRow(null);
    let gone = false;
    const load = async () => {
      const { data } = await supabase.from("gate_calls").select("*").eq("id", id).maybeSingle();
      if (!gone && data) setRow(data as GateCall);
    };
    load();
    const channel = supabase.channel("call-row-" + id)
      .on("postgres_changes", { event: "*", schema: "public", table: "gate_calls", filter: `id=eq.${id}` }, load)
      .subscribe();
    const timer = setInterval(load, 4000);
    return () => { gone = true; clearInterval(timer); supabase.removeChannel(channel); };
  }, [id]);
  return row;
}

/** Guard: call the residents of the unit about a waiting visitor. */
export function CallFromGate({ visit, unit, canCall }: { visit: Visit; unit: string; canCall: boolean }) {
  const [id, setId] = useState<string | null>(null);
  const row = useCall(id);
  const [reach, setReach] = useState<number | null>(null);
  const status = row?.status ?? "ringing";
  const live = !!id && (status === "ringing" || status === "answered");
  const voice = useVoice(id && status === "answered" ? id : null, "gate");

  // nobody picked up
  useEffect(() => {
    if (!id || status !== "ringing") return;
    const timer = setTimeout(() => { call("end_gate_call", { p_call_id: id }).catch(() => {}); }, 45000);
    return () => clearTimeout(timer);
  }, [id, status]);

  // keep the residents' phones ringing until someone answers, then tell them it is over
  const rang = useRef(false);
  useEffect(() => {
    if (!id) { rang.current = false; return; }
    const tell = () => invoke("notify", { visit_id: visit.id, kind: "call" }).catch(() => {});
    if (status !== "ringing") {
      if (rang.current) { rang.current = false; tell(); }
      return;
    }
    rang.current = true;
    const timer = setInterval(tell, 4000);
    return () => clearInterval(timer);
  }, [id, status, visit.id]);

  async function start() {
    const callId = await call<string>("guard_start_call", { p_visit_id: visit.id });
    setId(callId);
    setReach(null);
    invoke<{ devices?: number }>("notify", { visit_id: visit.id, kind: "call" })
      .then((r) => setReach(r.devices ?? 0), () => {});
  }
  async function close() {
    if (id && live) {
      await call("end_gate_call", { p_call_id: id }).catch(() => {});
      if (rang.current) invoke("notify", { visit_id: visit.id, kind: "call" }).catch(() => {}); // stop the ringing
    }
    setId(null);
  }
  const text: Record<GateCall["status"], string> = {
    ringing: `Ringing the residents of unit ${unit}…`,
    answered: "The resident answered.",
    granted: "The resident granted access: let the visitor in.",
    refused: "The resident denied access: entry refused.",
    missed: "No answer. Try again, or phone the resident.",
    ended: "The call ended without an answer about the visitor.",
  };
  return (
    <>
      {canCall && <Btn kind="primary" onClick={start}>Call in the app</Btn>}
      {id && (
        <Sheet title={`Calling unit ${unit}`} onClose={close}>
          <div className={"call-state " + status} role="status">
            <span className="call-dot" aria-hidden="true" />
            <strong>{text[status]}</strong>
          </div>
          <p className="muted">About {visit.visitor_name}. The resident taps Grant access or Deny.</p>
          {status === "ringing" && reach === 0 && (
            <p className="warn" role="alert">No phone in this unit has notifications turned on, so this only rings if a resident has the app open. Phone them if there is no answer.</p>
          )}
          {status === "answered" && (
            <>
              <p className="muted">{voice.micOk ? VOICE_TEXT[voice.state] : "The microphone is blocked, so the resident cannot hear you. They can still grant or deny access."}</p>
              {voice.micOk && <Btn onClick={voice.toggleMute}>{voice.muted ? "Unmute" : "Mute"}</Btn>}
            </>
          )}
          {voice.speaker}
          <Btn kind={live ? "stop" : "plain"} big onClick={close}>{live ? "Hang up" : "Close"}</Btn>
        </Sheet>
      )}
    </>
  );
}


/** Resident: the gate is calling. Shown over everything else. */
export function IncomingCall({ gateCall, visit, me, onDone }: {
  gateCall: GateCall; visit: Visit | undefined; me: string; onDone: () => void;
}) {
  const toast = useToast();
  const mine = gateCall.status === "answered" && gateCall.answered_by === me;
  const voice = useVoice(mine ? gateCall.id : null, "resident");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // ring until answered
  useEffect(() => {
    if (gateCall.status !== "ringing") return;
    return ring();
  }, [gateCall.status]);

  async function decide(grant: boolean) {
    const key = grant ? "9" : "0"; // the same answers a phone keypad gives
    setBusy(true);
    try {
      const result = await call<string>("tenant_call_key", { p_call_id: gateCall.id, p_key: key });
      toast(result === "granted" ? "The gate has been told to let them in." : "The gate has been told to refuse entry.");
      onDone();
    } catch (e) {
      setHint((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const name = visit?.visitor_name ?? "A visitor";
  const detail = [visit?.purpose, visit?.vehicle_plate && `Vehicle ${visit.vehicle_plate}`].filter(Boolean).join(" · ");
  return (
    <div className="incoming" role="dialog" aria-modal="true" aria-label="The gate is calling">
      <p className="incoming-label">{mine ? "On a call with the gate" : "The gate is calling"}</p>
      <h2>{name}</h2>
      <p className="incoming-detail">{detail || "is at the gate without a code"}</p>
      {mine
        ? <p className="incoming-voice">{voice.micOk ? VOICE_TEXT[voice.state] : "Your microphone is blocked. You can hear the guard and still answer below."}</p>
        : <Btn kind="primary" big onClick={() => call("tenant_answer_call", { p_call_id: gateCall.id })}>Answer and talk to the guard</Btn>}
      <div className="incoming-decide">
        <button type="button" className="grant" disabled={busy} onClick={() => decide(true)}>Grant access</button>
        <button type="button" className="deny" disabled={busy} onClick={() => decide(false)}>Deny</button>
      </div>
      {hint && <p className="incoming-hint" role="alert">{hint}</p>}
      <div className="incoming-foot">
        {mine && voice.micOk && <button type="button" className="incoming-quiet" onClick={voice.toggleMute}>{voice.muted ? "Unmute" : "Mute"}</button>}
        <button type="button" className="incoming-quiet" onClick={async () => {
          if (mine) await call("end_gate_call", { p_call_id: gateCall.id }).catch(() => {});
          onDone();
        }}>{mine ? "Hang up" : "Not now"}</button>
      </div>
      {voice.speaker}
    </div>
  );
}
