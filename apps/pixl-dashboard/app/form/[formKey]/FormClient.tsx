"use client";

import { useState } from "react";
import { Button, Input, Notice, Textarea } from "@/components/ui/primitives";
import { requestFormCode, submitForm, type FormActionResult } from "./actions";
import { CODE_RE, normalizeCode, normalizeSlackId, requestCodeError, SLACK_ID_RE, submitFormError } from "./form-lib";

// Two-step flow: request-code proves the submitter actually controls the
// Slack account they typed (F-12) before /submit is ever called. Answers
// are filled in during "form" and carried through to the final /submit call
// once the code from "code" is entered - only one write of them either way.
type Step = "form" | "code" | "done";

const fieldTitle = "mb-[6px] block text-[14px] font-semibold text-ink";

export function FormClient({
  formKey,
  questions,
}: {
  formKey: string;
  questions: { key: string; label: string }[];
}) {
  const [slackId, setSlackId] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [website, setWebsite] = useState(""); // honeypot - real users never see/fill this
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>("form");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const id = normalizeSlackId(slackId);

  /** Runs one action: busy flag, and a dropped connection reads as an error. */
  async function send(action: () => Promise<FormActionResult>): Promise<FormActionResult> {
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setBusy(false);
    }
  }

  async function requestCode() {
    if (!SLACK_ID_RE.test(id)) {
      setError("That doesn't look like a valid Slack member ID (starts with U or W).");
      return;
    }
    const res = await send(() => requestFormCode({ formKey, slackId: id }));
    if (!res.ok) return setError(requestCodeError(res.error));
    // The response is intentionally the same whether or not that Slack ID
    // is real - it never tells us which happened.
    setNotice(
      step === "code"
        ? "If that's a real Slack member, we just sent them another code."
        : "If that's a real Slack member, we just sent them a 6-digit code. Enter it below.",
    );
    setStep("code");
  }

  async function submit() {
    if (!CODE_RE.test(code)) {
      setError("Enter the 6-digit code we sent you on Slack.");
      return;
    }
    const res = await send(() => submitForm({ formKey, slackId: id, code, answers: values, website }));
    if (!res.ok) return setError(submitFormError(res.error));
    setStep("done");
  }

  function back() {
    setStep("form");
    setCode("");
    setError(null);
    setNotice(null);
  }

  if (step === "done") {
    return (
      <Notice tone="good">
        Thanks - your submission was received. We&apos;ll DM you on Slack once it&apos;s been looked at.
      </Notice>
    );
  }

  if (step === "code") {
    return (
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {notice ? <Notice>{notice}</Notice> : null}
        <label className="block">
          <span className={fieldTitle}>Verification code</span>
          <Input
            required
            autoFocus
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(normalizeCode(e.target.value))}
            placeholder="123456"
            className="tabular-nums tracking-[4px]"
          />
        </label>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? "WORKING..." : "VERIFY & SUBMIT"}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void requestCode()}>
            RESEND CODE
          </Button>
          <Button variant="ghost" disabled={busy} onClick={back}>
            EDIT ANSWERS
          </Button>
        </div>
        <p className="text-[12.5px] text-faint">Sending to {id}. Wrong ID? Edit your answers to change it.</p>
      </form>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void requestCode();
      }}
    >
      <div>
        <label htmlFor="form-slack-id" className={fieldTitle}>
          Your Slack member ID
        </label>
        <p id="form-slack-help" className="mb-[6px] text-[12.5px] text-dim">
          In Slack: click your profile photo → More → Copy member ID. It starts with U or W. We&apos;ll DM you a code
          there to confirm it&apos;s really you.
        </p>
        <Input
          id="form-slack-id"
          aria-describedby="form-slack-help"
          required
          type="text"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={slackId}
          onChange={(e) => setSlackId(e.target.value)}
          placeholder="U0XXXXXXX"
        />
      </div>
      {questions.map((f) => (
        <label key={f.key} className="block">
          <span className={fieldTitle}>{f.label}</span>
          <Textarea
            required
            rows={4}
            maxLength={4000}
            value={values[f.key] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          />
        </label>
      ))}
      {/* Honeypot - hidden from real users via CSS + off-screen positioning
          (not display:none, some bots skip those), tabIndex/autoComplete off
          so it's never reachable or suggested to a real visitor. */}
      <input
        type="text"
        name="website"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="absolute left-[-9999px] size-px opacity-0"
      />
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? "SENDING CODE..." : "SEND VERIFICATION CODE"}
        </Button>
      </div>
    </form>
  );
}
