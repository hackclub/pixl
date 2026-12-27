// Pure helpers and copy for the public forms, unit tested in form-lib.test.ts.

export const SLACK_ID_RE = /^[UW][A-Z0-9]{6,}$/;
export const CODE_RE = /^\d{6}$/;

/** Slack ids are uppercase; people paste them with spaces, "@" or in lowercase. */
export function normalizeSlackId(raw: string): string {
  return raw.replace(/[\s@<>]/g, "").toUpperCase();
}

/** Digits only, so "123 456" from the DM pastes cleanly. */
export function normalizeCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 6);
}

const RATE_LIMITED = "Too many tries. Wait a few minutes, then try again.";
const UNREACHABLE = "Pixl's server is unreachable right now. Your answers are still here, try again in a bit.";

export function requestCodeError(code: string): string {
  if (code === "rate_limited" || code === "http_429") return RATE_LIMITED;
  if (code === "server_unreachable" || code === "network") return UNREACHABLE;
  return "Something went wrong sending that code. Try again in a bit.";
}

export function submitFormError(code: string): string {
  switch (code) {
    case "already_pending":
      return "You've already got a submission pending review - hang tight, we'll DM you.";
    case "invalid_code":
      return "That code's wrong. Double check the DM we sent, or resend a new one.";
    case "code_expired_or_missing":
      return "That code's expired or was never requested for this Slack ID. Resend one below.";
    case "too_many_attempts":
      return "Too many wrong codes - resend a new one below.";
    case "rate_limited":
    case "http_429":
      return RATE_LIMITED;
    case "server_unreachable":
    case "network":
      return UNREACHABLE;
    default:
      return "Something went wrong submitting that. Try again in a bit.";
  }
}
