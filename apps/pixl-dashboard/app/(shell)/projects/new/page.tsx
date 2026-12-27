import Link from "next/link";
import { formatDate, submissionDeadline } from "@/app/_generated/config";
import { Notice, PageHeader, buttonVariants } from "@/components/ui/primitives";
import { creationClosed } from "../countdown";
import { loadStats, loadTrials, loadWalletRe } from "../data";
import { usdPerHourFor } from "../../calc/estimates";
import { NewProject } from "../_components/new-project";

export const metadata = { title: "New project" };

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ trial?: string }> }) {
  if (creationClosed()) {
    return (
      <>
        <PageHeader title="NEW PROJECT" />
        <Notice tone="bad">
          Submissions closed on {formatDate(submissionDeadline)}, so new projects can&apos;t be created anymore.
        </Notice>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link className={buttonVariants()} href="/projects">
            MY PROJECTS
          </Link>
          <Link className={buttonVariants({ variant: "ghost" })} href="/explore">
            EXPLORE PROJECTS
          </Link>
        </div>
      </>
    );
  }
  const { trial: trialParam } = await searchParams;
  const [trials, stats, re] = await Promise.all([loadTrials(), loadStats(), loadWalletRe()]);
  // Only ?trial=<id> from the in-game NPC hand-off picks a Trial; never guess.
  const tid = Number(trialParam);
  const trial = (tid && trials.find((t) => Number(t.id) === tid && t.unlocked && !t.completed)) || null;
  return <NewProject trials={trials} stats={stats} trial={trial} usdPerHour={usdPerHourFor(re ?? 0)} />;
}
