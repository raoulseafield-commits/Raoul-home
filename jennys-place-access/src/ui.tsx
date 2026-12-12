import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

// ---- toast -----------------------------------------------------------------
type Toast = { id: number; text: string; kind: "ok" | "error" };
const ToastContext = createContext<(text: string, kind?: Toast["kind"]) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast["kind"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={"toast " + t.kind}>{t.text}</div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ---- button that runs an async action ---------------------------------------
type BtnProps = {
  children: ReactNode;
  onClick?: () => void | Promise<void>;
  kind?: "primary" | "go" | "stop" | "plain" | "quiet";
  big?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
};
export function Btn({ children, onClick, kind = "plain", big, disabled, type = "button", className = "" }: BtnProps) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return (
    <button
      type={type}
      className={`btn ${kind} ${big ? "big" : ""} ${className}`}
      disabled={disabled || busy}
      onClick={
        onClick &&
        (async () => {
          setBusy(true);
          try {
            await onClick();
          } catch (e) {
            toast((e as Error).message, "error");
          } finally {
            if (alive.current) setBusy(false);
          }
        })
      }
    >
      {busy ? "Working…" : children}
    </button>
  );
}

// ---- form field ---------------------------------------------------------------
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}{hint && <em> {hint}</em>}</span>
      {children}
    </label>
  );
}

// ---- bottom sheet / dialog -------------------------------------------------------
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="btn quiet" onClick={onClose} aria-label="Close">Close</button>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

// ---- tabs ------------------------------------------------------------------------
export type Tab = { id: string; label: string; badge?: number; alert?: boolean };
export function Tabs({ tabs, current, onChange }: { tabs: Tab[]; current: string; onChange: (id: string) => void }) {
  return (
    <nav className="tabs" aria-label="Sections">
      {tabs.map((t) => (
        <button key={t.id} className={current === t.id ? "on" : ""} aria-current={current === t.id} onClick={() => onChange(t.id)}>
          {t.label}
          {!!t.badge && <span className={"badge" + (t.alert ? " alert" : "")}>{t.badge}</span>}
        </button>
      ))}
    </nav>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Shell({
  title, who, onSignOut, tabs, tab, onTab, right, children,
}: {
  title: string; who: string; onSignOut: () => void; tabs: Tab[]; tab: string;
  onTab: (id: string) => void; right?: ReactNode; children: ReactNode;
}) {
  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <strong>{title}</strong>
          <span className="who">{who}</span>
        </div>
        <div className="topbar-actions">
          {right}
          <button className="btn quiet" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <Tabs tabs={tabs} current={tab} onChange={onTab} />
      <main>{children}</main>
    </div>
  );
}

export const STATUS_LABEL: Record<string, string> = {
  pending: "Waiting for answer", approved: "Approved", denied: "Denied",
  on_site: "On site", exited: "Left", cancelled: "Cancelled",
};
export function StatusPill({ status }: { status: string }) {
  return <span className={"pill " + status}>{STATUS_LABEL[status] ?? status}</span>;
}
export const APPROVAL_LABEL: Record<string, string> = {
  code: "visitor code", tenant_app: "tenant in app", phone: "tenant by phone", admin: "administrator",
};
export const CATEGORY_LABEL: Record<string, string> = {
  visitor: "Visitor by car", walking: "Walking visitor", delivery: "Delivery", domestic: "Domestic worker",
  garden: "Garden service", maintenance: "Maintenance", no_code: "No code",
};
/** Monday first, matching the day numbers 1 to 7 stored for workers. */
export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
