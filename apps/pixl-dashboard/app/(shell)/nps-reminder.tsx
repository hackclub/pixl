"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Button, buttonVariants } from "@/components/ui/primitives";
import { GRANT_PITCH, GRANT_RULES } from "./nps/grant";

// Shown until the player answers this month's feedback survey: a strip on every
// signed-in page that cannot be closed, plus a popup once per browser session.
// The layout only renders it while the server says an answer is still missing.
const POPUP_KEY = "pixl_nps_popup_seen_";

export function NpsReminder({ wave }: { wave: string }) {
  const onSurvey = usePathname() === "/nps";
  const [popup, setPopup] = useState(false);

  useEffect(() => {
    if (onSurvey) return;
    try {
      if (window.sessionStorage.getItem(POPUP_KEY + wave) === "1") return;
      window.sessionStorage.setItem(POPUP_KEY + wave, "1");
    } catch {
      // Blocked storage: the strip is enough, don't pop up on every page.
      return;
    }
    setPopup(true);
  }, [onSurvey, wave]);

  if (onSurvey) return null;

  return (
    <>
      <section
        aria-label="Feedback reminder"
        className="mx-auto mt-[14px] flex max-w-[1120px] flex-wrap items-center justify-between gap-x-6 gap-y-3 border-2 border-stroke bg-gold px-[20px] py-[14px] text-[#16161e] shadow-[4px_4px_0_var(--stroke)]"
      >
        <div className="min-w-0 flex-1">
          <p className="text-[18px] font-bold leading-tight text-[#16161e]">Fill out the feedback form, win a $10 food grant!</p>
          <p className="text-[13px] text-[#16161e]">{GRANT_PITCH} {GRANT_RULES}</p>
        </div>
        <Link href="/nps" className={buttonVariants({ variant: "dark" })}>
          FILL IT OUT
        </Link>
      </section>

      <Dialog
        open={popup}
        onOpenChange={setPopup}
        title="HOW DID WE DO?"
        description={`Pixl wants your feedback, it takes about a minute. ${GRANT_PITCH} ${GRANT_RULES}`}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => setPopup(false)}>
            Later
          </Button>
          <Link href="/nps" className={buttonVariants()} onClick={() => setPopup(false)}>
            FILL IT OUT
          </Link>
        </div>
      </Dialog>
    </>
  );
}
