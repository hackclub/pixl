import { Bar, Block, OrderPaneSkeleton, OrderRowSkeleton } from "./Skeletons";

// Shown instantly while a fulfillment tab, filter, search or page loads: the
// page's own layout in shimmer, instead of the app-wide spinner.
export default function FulfillmentLoading() {
  return (
    <div className="fw-route-skeleton flex flex-col gap-5" role="status" aria-label="Loading fulfillment">
      <div className="flex flex-col gap-2">
        <Bar w={180} h={26} />
        <Bar w="min(520px, 80%)" />
      </div>
      <section className="fw-pipeline">
        <div className="flex flex-col gap-2">
          <Bar w={120} h={10} />
          <Bar w={220} h={18} />
        </div>
        <div className="fw-skeleton-stages">
          {[0, 1, 2, 3].map((i) => (
            <Block key={i} w="100%" h={64} />
          ))}
        </div>
        <Bar w="100%" h={10} />
      </section>
      <div className="fw-grid">
        <section className="fw-list">
          <div className="fw-list-head">
            <Bar w={110} h={18} />
            <Bar w={240} h={34} />
          </div>
          <div className="fw-request-list">
            {Array.from({ length: 8 }, (_, i) => (
              <OrderRowSkeleton key={i} i={i} />
            ))}
          </div>
        </section>
        <section className="fw-pane">
          <OrderPaneSkeleton />
        </section>
      </div>
    </div>
  );
}
