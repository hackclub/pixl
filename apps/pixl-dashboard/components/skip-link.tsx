// First focusable thing on the pages with a sidebar, so keyboard users don't
// tab through the whole nav on every page. Invisible until focused.
import { cn } from "@/lib/cn";
import { buttonVariants } from "@/components/ui/primitives";

export const MAIN_ID = "main";

export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className={cn(buttonVariants({ variant: "dark" }), "fixed top-[8px] left-[8px] z-[120] not-focus:sr-only")}
    >
      SKIP TO CONTENT
    </a>
  );
}
