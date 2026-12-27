"use client";

// The small boxes above the project list: pending collaboration invites and
// the join-with-a-code box.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, field, Notice, panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { useAction } from "@/components/use-action";
import { acceptInvite, declineInvite, redeemJoinCode } from "../collab-actions";
import { projectError } from "../errors";
import { hint, inviteBox, inviteBoxSub, inviteBoxTitle, sectionH } from "./styles";

export interface PendingInvite {
  id: string | number;
  invitedBy: string;
  projectName: string;
}

export function PendingInvites({ invites }: { invites: PendingInvite[] }) {
  const router = useRouter();
  const accept = useAction(acceptInvite);
  const decline = useAction(declineInvite);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  if (!invites.length) return null;
  const busy = accept.pending || decline.pending;
  return (
    <div className="mb-4">
      <h2 className={cn(sectionH, "mt-0")}>COLLABORATION INVITES</h2>
      {msg ? <Notice tone={msg.bad ? "bad" : "good"} className="mb-2">{msg.text}</Notice> : null}
      {invites.map((inv) => (
        <div key={inv.id} className={cn(panel, "mb-2 flex flex-wrap items-center gap-3 p-3")}>
          <span>
            {inv.invitedBy} invited you to collaborate on <b>{inv.projectName}</b>
          </span>
          <span className="ml-auto flex gap-2">
            <Button
              disabled={busy}
              onClick={async () => {
                const r = await accept.run({ collabId: String(inv.id) });
                setMsg(r.ok ? { text: "Joined the project!" } : { text: projectError(r.error), bad: true });
                if (r.ok) router.refresh();
              }}
            >
              ACCEPT
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                const r = await decline.run({ collabId: String(inv.id) });
                setMsg(r.ok ? { text: "Invite declined." } : { text: projectError(r.error), bad: true });
                if (r.ok) router.refresh();
              }}
            >
              DECLINE
            </Button>
          </span>
        </div>
      ))}
    </div>
  );
}

export function JoinCodeBox() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const { run, pending } = useAction(redeemJoinCode);
  async function join() {
    const c = code.trim();
    if (!c) return;
    const r = await run({ code: c });
    if (r.ok) {
      setCode("");
      setMsg({ text: `Joined "${r.data.projectName}"!` });
      router.refresh();
    } else setMsg({ text: r.error === "invalid_input" ? "That code didn't work." : projectError(r.error), bad: true });
  }
  return (
    <div className={inviteBox}>
      <div>
        <span className={inviteBoxTitle}>GOT AN INVITE CODE?</span>
        <span className={inviteBoxSub}>Join a friend&apos;s project as a collaborator.</span>
        {msg ? <span role={msg.bad ? "alert" : "status"} className={hint(msg.bad ? "bad" : "ok")}>{msg.text}</span> : null}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <input
          className={cn(field, "max-w-[200px]")}
          aria-label="Invite code"
          autoCapitalize="characters"
          placeholder="E.G. BLUE-FOX"
          autoComplete="off"
          value={code}
          maxLength={64}
          onChange={(e) => setCode(e.target.value)}
        />
        <Button type="submit" disabled={pending || !code.trim()}>
          {pending ? "JOINING..." : "JOIN"}
        </Button>
      </form>
    </div>
  );
}
