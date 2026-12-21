"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useState, useTransition, type MouseEvent, type ReactNode } from "react";

// Selecting an order is a full server navigation (?order=<id>), which can take
// a moment. This layer makes the click feel instant: the clicked row is
// highlighted straight away and the detail pane shows a skeleton until the
// new order arrives, instead of the old selection sitting there unchanged.

interface NavState {
  pendingId: number | null;
  select: (id: number, href: string) => void;
}

const OrderNavContext = createContext<NavState>({ pendingId: null, select: () => {} });

export function OrderNavProvider({ children, className, explicit }: { children: ReactNode; className: string; explicit: boolean }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [target, setTarget] = useState<number | null>(null);
  const pendingId = isPending ? target : null;

  const select = (id: number, href: string) => {
    setTarget(id);
    startTransition(() => router.push(href, { scroll: false }));
  };

  return (
    <OrderNavContext.Provider value={{ pendingId, select }}>
      <div
        className={className}
        data-explicit={explicit || pendingId !== null ? "true" : undefined}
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
  const { pendingId, select } = useContext(OrderNavContext);
  const shownSelected = pendingId !== null ? pendingId === id : selected;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // Let the browser handle new-tab / new-window clicks.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (selected && pendingId === null) return;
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

// The detail pane: dims and shows a skeleton while another order loads, and
// fades the new order in once it arrives.
export function OrderPane({ children }: { children: ReactNode }) {
  const { pendingId } = useContext(OrderNavContext);
  const loading = pendingId !== null;
  return (
    <section className="fw-pane" aria-label="Selected request" aria-busy={loading ? "true" : undefined}>
      {loading ? <OrderPaneSkeleton /> : <div className="fw-pane-body">{children}</div>}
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
