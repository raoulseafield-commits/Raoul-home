import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";

const TZ = "Africa/Johannesburg";
export const fmtTime = (ts: string | null) =>
  ts ? new Date(ts).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ }) : "";
export const fmtDay = (ts: string | null) =>
  ts ? new Date(ts).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: TZ }) : "";
export const fmtDateTime = (ts: string | null) => (ts ? `${fmtDay(ts)}, ${fmtTime(ts)}` : "");
export const fmtDate = (d: string) => fmtDay(d + "T12:00:00+02:00");
/** Today's date in South Africa as YYYY-MM-DD, plus an optional day offset. */
export function saDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
}
export function minutesAgo(ts: string): string {
  const m = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} d ago`;
}
export const byLabel = <T extends { label: string }>(a: T, b: T) =>
  a.label.localeCompare(b.label, undefined, { numeric: true });

/**
 * Loads data and keeps it fresh: reloads when one of the tables changes
 * (live), every 20 seconds as a safety net, and when the app comes back to
 * the foreground.
 */
export function useLive<T>(load: () => Promise<T>, tables: string[], deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const refresh = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  const key = tables.join(",");
  useEffect(() => {
    refresh();
    const channel = supabase.channel("live-" + key + "-" + Math.random().toString(36).slice(2));
    for (const table of tables) {
      channel.on("postgres_changes", { event: "*", schema: "public", table }, () => refresh());
    }
    channel.subscribe();
    const timer = setInterval(refresh, 20000);
    const onShow = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      supabase.removeChannel(channel);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refresh, ...deps]);
  return { data, error, refresh };
}

/** Shrinks a camera photo to at most 1280px JPEG so uploads work on a weak signal. */
export async function compressImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read the photo."))), "image/jpeg", 0.72),
  );
}

export type VisitPhotos = { disc: File | null; licence: File | null; car: File | null };

/** Saves the gate's photos of an arrival: licence disc, licence card and the front of the car. */
export async function uploadVisitPhotos(visitId: string, photos: VisitPhotos) {
  const put = async (kind: string, file: File | null) => {
    if (!file) return null;
    const path = `${visitId}/${kind}-${Date.now()}.jpg`;
    const { error } = await supabase.storage
      .from("visit-photos")
      .upload(path, await compressImage(file), { contentType: "image/jpeg" });
    if (error) throw new Error("A photo did not upload. The visitor is logged without it.");
    return path;
  };
  const [disc, licence, car] = [await put("disc", photos.disc), await put("licence", photos.licence), await put("car", photos.car)];
  if (disc || licence || car) {
    const { error } = await supabase.rpc("attach_photos", {
      p_visit_id: visitId, p_licence_path: licence, p_visitor_path: car, p_disc_path: disc,
    });
    if (error) throw new Error("The photos did not save. The visitor is logged without them.");
  }
}

export function downloadCsv(filename: string, rows: (string | number | null)[][]) {
  // prefix formula characters so a spreadsheet never runs visitor-typed text
  const cell = (v: string | number | null) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const blob = new Blob(["﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Signs the user out after a period with no taps or key presses. */
export function useIdleSignOut(minutes: number, onIdle: () => void) {
  useEffect(() => {
    if (!minutes) return;
    let timer = window.setTimeout(onIdle, minutes * 60000);
    const reset = () => {
      clearTimeout(timer);
      timer = window.setTimeout(onIdle, minutes * 60000);
    };
    const events = ["pointerdown", "keydown", "touchstart"];
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minutes]);
}
