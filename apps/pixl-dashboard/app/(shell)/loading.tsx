import { panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

// Shown the moment a signed-in section starts loading: a title and a card
// grid, which is roughly the shape of most pages here.
export default function Loading() {
  return (
    <div className="mo-skeleton" role="status" aria-label="Loading page">
      <div className="mb-6 flex flex-col gap-[10px]">
        <span className="mo-bone h-[34px] w-[220px]" />
        <span className="mo-bone h-[14px] w-[min(460px,75%)]" />
      </div>
      <div className="mo-stagger grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-[14px]">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className={cn(panel, "flex flex-col gap-[10px] p-[14px]")}>
            <span className="mo-bone h-[96px]" />
            <span className="mo-bone h-[14px] w-[70%]" />
            <span className="mo-bone h-[12px] w-[45%]" />
          </div>
        ))}
      </div>
    </div>
  );
}
