// Shimmer placeholders shaped like the real fulfillment UI, so loading reads
// as "this is coming" instead of a blank or a spinner. Plain components (no
// hooks) so both the route's loading.tsx and the client pane can use them.

export function Bar({ w = "100%", h = 12, className = "" }: { w?: number | string; h?: number; className?: string }) {
  return <span className={`fw-skeleton-bar ${className}`} style={{ width: w, height: h }} />;
}

export function Block({ w, h }: { w: number | string; h: number }) {
  return <span className="fw-skeleton-block" style={{ width: w, height: h }} />;
}

export function OrderRowSkeleton({ i = 0 }: { i?: number }) {
  // Vary widths a little so the list doesn't look stamped out.
  const name = [72, 58, 80, 64, 50, 76][i % 6];
  const by = [40, 32, 46, 36][i % 4];
  return (
    <div className="fw-skeleton-row" style={{ ["--i" as string]: i }}>
      <Block w={48} h={48} />
      <span className="fw-skeleton-lines">
        <Bar w={`${name}%`} h={13} />
        <Bar w={`${by}%`} h={10} />
        <span className="fw-skeleton-chips">
          <Bar w={64} h={10} />
          <Bar w={96} h={10} />
        </span>
      </span>
      <span className="fw-skeleton-amount">
        <Bar w={52} h={14} />
        <Bar w={40} h={10} />
      </span>
    </div>
  );
}

export function OrderPaneSkeleton() {
  return (
    <div className="fw-detail fw-skeleton" role="status" aria-label="Loading request">
      <div className="fw-skeleton-head">
        <Block w={72} h={72} />
        <span className="fw-skeleton-lines">
          <Bar w="70%" h={20} />
          <Bar w="45%" />
          <Bar w="30%" />
        </span>
      </div>
      <div className="fw-skeleton-steps">
        {[0, 1, 2].map((i) => (
          <span key={i} className="fw-skeleton-step">
            <Block w={30} h={30} />
            <Bar w="60%" h={10} />
          </span>
        ))}
      </div>
      <div className="fw-skeleton-tiles">
        {[0, 1, 2, 3].map((i) => (
          <Block key={i} w="100%" h={56} />
        ))}
      </div>
      {[92, 80, 86, 60].map((w, i) => (
        <Bar key={i} w={`${w}%`} />
      ))}
      <Block w="100%" h={96} />
    </div>
  );
}
