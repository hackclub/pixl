"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { loadOrderDetail } from "./actions";

// Selecting an order loads only that order's detail pane (loadOrderDetail)
// and swaps it in place, so the queue is never re-listed on a click. The URL
// still gets ?order=<id> (native pushState, which Next syncs into
// useSearchParams), so links, reloads and the back button keep working.
//
// Which pane to show: the server-rendered one whenever the URL's order is the
// one the server rendered (this also covers a mutation's revalidation, which
// re-renders the server pane fresh), else the one fetched for the URL's order.

interface Loaded {
  id: number;
  pane: ReactNode;
}

interface NavState {
  pendingId: number | null;
  activeId: number | null;
  loaded: Loaded | null;
  urlOrderId: number | null;
  serverSelectedId: number | null;
  select: (id: number, href: string) => void;
}

const OrderNavContext = createContext<NavState>({
  pendingId: null,
  activeId: null,
  loaded: null,
  urlOrderId: null,
  serverSelectedId: null,
  select: () => {},
});

function parseId(v: string | null): number | null {
  const n = Number(v);
  return v && Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function OrderNavProvider({
  children,
  className,
  explicit,
  serverSelectedId,
}: {
  children: ReactNode;
  className: string;
  explicit: boolean;
  serverSelectedId: number | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlOrderId = parseId(searchParams.get("order"));
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const latest = useRef(0);

  const load = (id: number, href: string | null) => {
    const ticket = ++latest.current;
    setPendingId(id);
    if (href) window.history.pushState(null, "", href);
    loadOrderDetail({ orderId: id })
      .then((res) => {
        if (ticket !== latest.current) return;
        if (!res) throw new Error("Order not found");
        setLoaded({ id: res.id, pane: res.pane });
        setPendingId(null);
      })
      .catch(() => {
        if (ticket !== latest.current) return;
        // Fall back to a full navigation, which shows the page's own error UI.
        setPendingId(null);
        router.refresh();
      });
  };

  const select = (id: number, href: string) => {
    if (id === pendingId) return;
    if (id === (urlOrderId ?? serverSelectedId) && pendingId === null) return;
    load(id, href);
  };

  // Back/forward (or any other URL change) to an order neither the server
  // nor the last fetch rendered: load it in place. Also covers a first load
  // whose ?order= is filtered out of the list (the server then renders the
  // first row instead), so the pane matches the URL and the highlight.
  useEffect(() => {
    if (urlOrderId === null || urlOrderId === serverSelectedId) {
      latest.current++;
      setPendingId(null);
      return;
    }
    if (urlOrderId === loaded?.id || urlOrderId === pendingId) return;
    load(urlOrderId, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlOrderId, serverSelectedId]);

  const activeId = pendingId ?? urlOrderId ?? serverSelectedId;

  return (
    <OrderNavContext.Provider value={{ pendingId, activeId, loaded, urlOrderId, serverSelectedId, select }}>
      <div
        className={className}
        data-explicit={explicit || urlOrderId !== null || pendingId !== null ? "true" : undefined}
        data-pending={pendingId !== null ? "true" : undefined}
      >
        {children}
      </div>
    </OrderNavContext.Provider>
  );
}

export function OrderRowLink({
  id,
  href,
  selected,
  children,
}: {
  id: number;
  href: string;
  selected: boolean;
  children: ReactNode;
}) {
  const { pendingId, activeId, select } = useContext(OrderNavContext);
  const shownSelected = activeId !== null ? activeId === id : selected;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // Let the browser handle new-tab / new-window clicks.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    select(id, href);
  };
  return (
    <Link
      href={href}
      scroll={false}
      prefetch={false}
      onClick={onClick}
      role="listitem"
      aria-current={shownSelected ? "true" : undefined}
      aria-busy={pendingId === id ? "true" : undefined}
      className="fw-request-row"
      data-selected={shownSelected ? "true" : undefined}
      data-pending={pendingId === id ? "true" : undefined}
    >
      {children}
    </Link>
  );
}

// The detail pane: a skeleton while an order loads, then the order fades in.
// `flash` (a server error message) only belongs to the server-rendered pane.
export function OrderPane({ children, flash }: { children: ReactNode; flash?: ReactNode }) {
  const { pendingId, loaded, urlOrderId, serverSelectedId } = useContext(OrderNavContext);
  const loading = pendingId !== null;
  const useFetched = loaded !== null && urlOrderId !== null && loaded.id === urlOrderId && urlOrderId !== serverSelectedId;
  return (
    <section className="fw-pane" aria-label="Selected request" aria-busy={loading ? "true" : undefined}>
      {loading ? (
        <OrderPaneSkeleton />
      ) : useFetched ? (
        <div className="fw-pane-body" key={`fetched-${loaded.id}`}>{loaded.pane}</div>
      ) : (
        <div className="fw-pane-body" key={`server-${serverSelectedId ?? "none"}`}>
          {flash}
          {children}
        </div>
      )}
    </section>
  );
}

function OrderPaneSkeleton() {
  return (
    <div className="fw-detail fw-skeleton" role="status" aria-label="Loading request">
      <div className="fw-skeleton-head">
        <span className="fw-skeleton-block" style={{ width: 72, height: 72 }} />
        <span className="fw-skeleton-lines">
          <span className="fw-skeleton-bar" style={{ width: "70%", height: 20 }} />
          <span className="fw-skeleton-bar" style={{ width: "45%" }} />
          <span className="fw-skeleton-bar" style={{ width: "30%" }} />
        </span>
      </div>
      <div className="fw-skeleton-steps">
        {[0, 1, 2].map((i) => (
          <span key={i} className="fw-skeleton-bar" style={{ height: 34 }} />
        ))}
      </div>
      {[92, 80, 86, 60].map((w, i) => (
        <span key={i} className="fw-skeleton-bar" style={{ width: `${w}%` }} />
      ))}
      <span className="fw-skeleton-block" style={{ width: "100%", height: 96 }} />
    </div>
  );
}
