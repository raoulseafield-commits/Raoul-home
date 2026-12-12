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

// ---- icons -----------------------------------------------------------------------
const ICONS: Record<string, string> = {
  codes: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  gate: "M4 21V8l8-5 8 5v13M9 21v-7h6v7M2 21h20",
  sos: "M12 3 2 20h20L12 3zM12 10v5M12 17.5v.5",
  messages: "M3 6h18v12H3zM3 7l9 6 9-6",
  more: "M4 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0M11 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0M18 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0",
  history: "M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7M3 4v4h4",
  account: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  home: "M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6",
  visitors: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20a7 7 0 0 1 14 0M17 4.5a3.5 3.5 0 0 1 0 6.5M18 14a7 7 0 0 1 4 6",
  workers: "M14.5 6.5a4 4 0 0 0-5.3 5.3L3 18l3 3 6.2-6.2a4 4 0 0 0 5.3-5.3L15 12l-3-3 2.5-2.5z",
  units: "M4 21V4h10v17M14 9h6v12M8 8h2M8 12h2M8 16h2M17 13h.01M17 17h.01M2 21h20",
  alerts: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 21h4",
  audit: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7",
  settings: "M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4M16 4v4M8 10v4M14 16v4",
  onsite: "M3 13l2-6h14l2 6v5h-3v-2H6v2H3v-5zM7 13h.01M17 13h.01",
  expected: "M4 5h16v16H4zM4 10h16M8 3v4M16 3v4",
  chevron: "M9 6l6 6-6 6",
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z",
};
export function Icon({ name, size = 24 }: { name: string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] ?? ICONS.more} />
    </svg>
  );
}

// ---- app frame: header band, content, bottom tab bar ------------------------------
export type Tab = { id: string; label: string; icon: string; badge?: number; alert?: boolean; hint?: string };

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Avatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  return <span className="avatar" aria-hidden="true">{initials || "?"}</span>;
}

export function Shell({
  title, who, onSignOut, tabs, tab, onTab, right, banner, children,
}: {
  title: string; who: string; onSignOut: () => void; tabs: Tab[]; tab: string;
  onTab: (id: string) => void; right?: ReactNode; banner?: ReactNode; children: ReactNode;
}) {
  // At most five places in the bar; the rest sit behind "More".
  const [menu, setMenu] = useState(false);
  const bar = tabs.length > 5 ? tabs.slice(0, 4) : tabs;
  const rest = tabs.length > 5 ? tabs.slice(4) : [];
  const inRest = rest.some((t) => t.id === tab);
  const restBadge = rest.reduce((n, t) => n + (t.badge ?? 0), 0);
  const current = tabs.find((t) => t.id === tab);
  const go = (id: string) => { setMenu(false); onTab(id); window.scrollTo(0, 0); };
  return (
    <div className="shell">
      <header className="topbar">
        <img src="/logo.svg" alt="" width="44" height="44" className="topbar-logo" />
        <div className="topbar-title">
          <strong>{title}</strong>
          <span className="who">{who}</span>
        </div>
        <div className="topbar-actions">
          {right}
          <button className="signout" onClick={onSignOut}>Sign Out</button>
        </div>
      </header>
      {banner}
      <main>
        {menu ? (
          <section>
            <h1 className="page-title">More</h1>
            <ul className="menu">
              {rest.map((t) => (
                <li key={t.id}>
                  <button onClick={() => go(t.id)}>
                    <span className="menu-icon"><Icon name={t.icon} size={22} /></span>
                    <span className="grow"><strong>{t.label}</strong>{t.hint && <span className="muted">{t.hint}</span>}</span>
                    {!!t.badge && <span className={"badge" + (t.alert ? " alert" : "")}>{t.badge}</span>}
                    <Icon name="chevron" size={20} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <>
            {inRest && (
              <button className="back" onClick={() => setMenu(true)}>
                <span className="flip"><Icon name="chevron" size={18} /></span> More
              </button>
            )}
            {current && <h1 className="page-title">{current.label}</h1>}
            {children}
          </>
        )}
      </main>
      <nav className="tabbar" aria-label="Sections">
        {bar.map((t) => {
          const on = !menu && tab === t.id;
          return (
            <button key={t.id} className={on ? "on" : ""} aria-current={on ? "page" : undefined} onClick={() => go(t.id)}>
              <span className="tab-icon">
                <Icon name={t.icon} />
                {!!t.badge && <span className={"badge" + (t.alert ? " alert" : "")}>{t.badge}</span>}
              </span>
              <span className="tab-label">{t.label}</span>
            </button>
          );
        })}
        {rest.length > 0 && (
          <button className={menu || inRest ? "on" : ""} aria-current={menu || inRest ? "page" : undefined}
            onClick={() => { setMenu(true); window.scrollTo(0, 0); }}>
            <span className="tab-icon">
              <Icon name="more" />
              {restBadge > 0 && <span className={"badge" + (rest.some((t) => t.alert && t.badge) ? " alert" : "")}>{restBadge}</span>}
            </span>
            <span className="tab-label">More</span>
          </button>
        )}
      </nav>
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
export const BOOKING_LABEL: Record<string, string> = { once: "Once-off", group: "Group", regular: "Regular", worker: "Worker" };
