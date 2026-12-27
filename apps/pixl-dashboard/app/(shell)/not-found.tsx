import Link from "next/link";
import { buttonVariants, panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";

// notFound() from a signed-in page (a deleted project, a player that isn't
// there). Renders inside the shell's <main>; the full-window 404 scene in
// app/not-found.tsx is for URLs that match no page at all.
export default function ShellNotFound() {
  return (
    <section className={cn(panel, "mx-auto max-w-[560px] px-6 py-10 text-center")}>
      <h1 className="font-pixel text-[26px] leading-tight text-ink">NOTHING HERE</h1>
      <p className="mt-3 text-dim">It may have been deleted, or the link is wrong.</p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Link className={buttonVariants()} href="/dashboard">
          BACK TO OVERVIEW
        </Link>
        <Link className={buttonVariants({ variant: "ghost" })} href="/explore">
          EXPLORE PROJECTS
        </Link>
      </div>
    </section>
  );
}
