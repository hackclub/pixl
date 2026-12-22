"use server";

import { revalidatePath } from "next/cache";
import { guardedAction } from "@/lib/guard";
import { setNpsDismissed } from "@/lib/nps";

export const toggleNpsDismissed = guardedAction("nps.dismiss", "owner", async (access, formData: FormData) => {
  const id = Number(formData.get("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return;
  await setNpsDismissed(id, formData.get("dismiss") === "1", access.session.slackId);
  revalidatePath("/nps");
});
