"use client";

import { noticeClass } from "@/components/ui/primitives";
import { useNow } from "@/components/use-now";
import { cn } from "@/lib/cn";
import { formatCountdown, timeLeft } from "../countdown";

// Players who are not on Slack never see the announcement, so the deadline
// lives on the page they actually use. `deadline` is an ISO string so it can
// cross the server/client boundary.
// Plain boxes rather than <Notice>: a live region that ticks every second
// would be read out every second.
export function SubmissionCountdown({
  deadline,
  label,
  serverNow,
  className,
}: {
  deadline: string;
  label: string;
  serverNow: string;
  className?: string;
}) {
  const left = timeLeft(new Date(deadline), useNow(serverNow, deadline));
  if (!left) {
    return (
      <div className={cn(noticeClass("bad"), className)}>
        <strong>Submissions closed.</strong> The deadline was {label}. If a reviewer requested changes in the 24 hours
        before the deadline, you can resubmit once, up to 48 hours after the deadline. If they request changes after the
        deadline, you have 24 hours from that request. If it still doesn&apos;t meet the standards after your
        resubmit, it is permanently rejected.
      </div>
    );
  }
  return (
    <div className={cn(noticeClass(), className)}>
      <strong>You can&apos;t submit projects after {label}.</strong>{" "}
      Time left: <span className="tabular-nums">{formatCountdown(left)}</span>.{" "}
      Projects submitted in time are still reviewed. If changes are requested in the 24 hours before the deadline, you
      can resubmit once, up to 48 hours after it. If they are requested after the deadline, you have 24 hours from the
      request. If it still doesn&apos;t meet the standards after your resubmit, it is permanently rejected.
    </div>
  );
}
