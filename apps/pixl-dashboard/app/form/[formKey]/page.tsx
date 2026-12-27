import { config } from "@/app/_generated/config";
import { Card, Notice, buttonVariants } from "@/components/ui/primitives";
import { FormClient } from "./FormClient";

export const metadata = { title: "Form" };

// No OAuth identity step - see apps/server/src/routes/forms.ts's header
// comment for why (HCA redirect URI wasn't available to register). The
// submitter just types their own Slack id on the form now.
//
// Title/description/questions/close date all come from apps/server's public
// GET /api/forms/:formKey/config, which the internal dashboard's Forms tab
// edits (apps/dashboard/app/forms/FormEditor.tsx) - nothing here is hardcoded
// anymore so an admin can change the form without a deploy.
interface FormConfig {
  ok: boolean;
  title?: string;
  description?: string;
  questions?: { key: string; label: string }[];
  closed?: boolean;
}

type FormResult = { state: "ok"; cfg: FormConfig } | { state: "missing" } | { state: "unavailable" };

// A form that doesn't exist and a server that didn't answer are different
// problems for the visitor: only one of them is worth retrying.
async function fetchFormConfig(formKey: string): Promise<FormResult> {
  try {
    const res = await fetch(`${config.urls.server}/api/forms/${encodeURIComponent(formKey)}/config`, {
      cache: "no-store",
    });
    if (res.status === 429 || res.status >= 500) return { state: "unavailable" };
    if (!res.ok) return { state: "missing" };
    const cfg = (await res.json()) as FormConfig;
    return cfg.ok ? { state: "ok", cfg } : { state: "missing" };
  } catch {
    return { state: "unavailable" };
  }
}

function Frame({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-[600px] px-[20px] py-[48px]">
      <h1 className="mb-[8px] font-pixel text-[28px] leading-tight font-bold text-ink wrap-anywhere">{title}</h1>
      {children}
    </main>
  );
}

export default async function FormPage({
  params,
}: {
  params: Promise<{ formKey: string }>;
}) {
  const { formKey } = await params;
  const res = await fetchFormConfig(formKey);

  if (res.state === "unavailable") {
    return (
      <Frame title="Can't load this form">
        <p className="mb-4 text-dim">Pixl&apos;s server isn&apos;t answering right now. Try again in a minute.</p>
        <a className={buttonVariants()} href={`/form/${encodeURIComponent(formKey)}`}>
          TRY AGAIN
        </a>
      </Frame>
    );
  }
  if (res.state === "missing") {
    return (
      <Frame title="Form not found">
        <p className="text-dim">This form doesn&apos;t exist or isn&apos;t set up yet.</p>
      </Frame>
    );
  }

  const { cfg } = res;
  return (
    <Frame title={cfg.title}>
      {cfg.description ? <p className="mb-[24px] whitespace-pre-wrap text-dim">{cfg.description}</p> : null}
      {cfg.closed ? (
        <Notice tone="bad">This form is closed and no longer accepting submissions.</Notice>
      ) : (
        <Card className="p-5">
          <FormClient formKey={formKey} questions={cfg.questions ?? []} />
        </Card>
      )}
    </Frame>
  );
}
