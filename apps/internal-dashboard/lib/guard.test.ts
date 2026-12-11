import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AI_DRAFT,
  EDIT_SUBMISSION,
  FRAUD_REVIEW,
  NO_REVIEW,
  REVIEW,
  REVIEW_HARDWARE_ONLY,
  REVIEWER_PERMISSIONS,
  SECOND_PASS,
  resolveAccess,
  reviewerPermsOnly,
  satisfies,
  type RoleInputs,
} from "./roles";
import { clientIp, errorCode, fieldNamesFromArgs, isNavigationSignal, markRefusal, refusalReason, targetFromArgs } from "./auditTarget";

const session = (slackId: string) => ({ slackId, name: slackId, exp: 0 });
const inputs = (over: Partial<RoleInputs> = {}): RoleInputs => ({
  ownerIds: ["UOWNER1"],
  secondPassIds: [],
  adminPermissions: null,
  isHelper: false,
  isFulfiller: false,
  ...over,
});

describe("owner comes from ADMIN_SLACK_IDS only", () => {
  test("an env owner is an owner with every role", () => {
    const a = resolveAccess(session("UOWNER1"), inputs())!;
    expect(a.isOwner).toBe(true);
    expect(a.isReviewer && a.isHelper && a.isFulfiller).toBe(true);
    for (const r of ["owner", "reviewer", "helper", "fulfiller", "staff"] as const)
      expect(satisfies(a, r)).toBe(true);
  });

  test("no admins-row value can make someone an owner", () => {
    const a = resolveAccess(
      session("UOTHER"),
      inputs({ adminPermissions: ["review", "super", "owner", "ban", "shop", "operations", SECOND_PASS] }),
    )!;
    expect(a.isOwner).toBe(false);
    expect(satisfies(a, "owner")).toBe(false);
  });

  test("an owner with NO_REVIEW drops out of the queue but keeps owner rights", () => {
    const a = resolveAccess(session("UOWNER1"), inputs({ adminPermissions: [NO_REVIEW] }))!;
    expect(a.isReviewer).toBe(false);
    expect(satisfies(a, "owner")).toBe(true);
  });
});

describe("reviewer permissions are filtered to review-only values", () => {
  test("only review perms and markers survive", () => {
    expect(reviewerPermsOnly(["review", "ban", "shop", "sponsor", SECOND_PASS, "tickets"]).sort()).toEqual(
      ["review", SECOND_PASS].sort(),
    );
    expect(REVIEWER_PERMISSIONS as readonly string[]).not.toContain("ban");
  });

  test("a reviewer row grants reviewer and nothing owner-level", () => {
    const a = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW, "ban", "shop", "notify"] }))!;
    expect(a.isReviewer).toBe(true);
    expect(satisfies(a, "reviewer")).toBe(true);
    expect(satisfies(a, "owner")).toBe(false);
    expect(satisfies(a, "helper")).toBe(false);
    expect(satisfies(a, "fulfiller")).toBe(false);
  });

  test("a row with only legacy sub-admin perms grants nothing (can't sign in)", () => {
    expect(resolveAccess(session("UOLD"), inputs({ adminPermissions: ["ban", "warn", "shop"] }))).toBeNull();
  });

  test("markers without review grant nothing", () => {
    expect(resolveAccess(session("UX"), inputs({ adminPermissions: [SECOND_PASS, EDIT_SUBMISSION] }))).toBeNull();
  });

  test("second pass needs the marker (or SECOND_PASS_SLACK_IDS) on top of review", () => {
    const plain = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW] }))!;
    expect(plain.canSecondPass).toBe(false);
    expect(satisfies(plain, { review: "second_pass" })).toBe(false);
    const marked = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW, SECOND_PASS] }))!;
    expect(marked.canSecondPass && marked.canEditSubmission).toBe(true);
    const env = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW], secondPassIds: ["UREV"] }))!;
    expect(env.canSecondPass).toBe(true);
  });

  test("SECOND_PASS_SLACK_IDS set: an owner not on it isn't a final reviewer", () => {
    const a = resolveAccess(session("UOWNER1"), inputs({ secondPassIds: ["USOMEONE"] }))!;
    expect(a.canSecondPass).toBe(false);
  });

  test("edit_submission and queue scope markers", () => {
    const a = resolveAccess(
      session("UREV"),
      inputs({ adminPermissions: [REVIEW, EDIT_SUBMISSION, REVIEW_HARDWARE_ONLY] }),
    )!;
    expect(a.canEditSubmission).toBe(true);
    expect(a.canSecondPass).toBe(false);
    expect(a.reviewQueues).toBe("hardware");
  });
});

describe("fraud reviewers only reach the Fraud reviews tab", () => {
  test("the fraud_review marker alone signs in with fraud access and nothing else", () => {
    const a = resolveAccess(session("UFRAUD"), inputs({ adminPermissions: [FRAUD_REVIEW] }))!;
    expect(a).not.toBeNull();
    expect(a.canFraudReview).toBe(true);
    expect(satisfies(a, { review: "fraud" })).toBe(true);
    expect(a.isReviewer || a.canSecondPass || a.canEditSubmission).toBe(false);
    for (const r of ["owner", "reviewer", "helper", "fulfiller"] as const) expect(satisfies(a, r)).toBe(false);
    expect(satisfies(a, { review: "second_pass" })).toBe(false);
    expect(satisfies(a, { review: "edit_submission" })).toBe(false);
  });

  test("final reviewers and owners see fraud reviews without the marker", () => {
    const final = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW, SECOND_PASS] }))!;
    expect(final.canFraudReview).toBe(true);
    expect(resolveAccess(session("UOWNER1"), inputs())!.canFraudReview).toBe(true);
  });

  test("a plain first-pass reviewer does not see fraud reviews", () => {
    const plain = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW] }))!;
    expect(plain.canFraudReview).toBe(false);
    expect(satisfies(plain, { review: "fraud" })).toBe(false);
  });
});

describe("ai_draft marker", () => {
  test("a reviewer needs the marker, an owner always has it", () => {
    const plain = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW] }))!;
    const granted = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW, AI_DRAFT] }))!;
    const owner = resolveAccess(session("UOWNER1"), inputs())!;
    expect(plain.canAiDraft).toBe(false);
    expect(satisfies(plain, { review: "ai_draft" })).toBe(false);
    expect(granted.canAiDraft).toBe(true);
    expect(satisfies(granted, { review: "ai_draft" })).toBe(true);
    expect(satisfies(granted, "owner")).toBe(false);
    expect(owner.canAiDraft).toBe(true);
  });

  test("the marker alone, or with no_review, gives nothing", () => {
    expect(resolveAccess(session("UREV"), inputs({ adminPermissions: [AI_DRAFT] }))).toBeNull();
    const blocked = resolveAccess(session("UREV"), inputs({ adminPermissions: [REVIEW, AI_DRAFT, NO_REVIEW] }));
    expect(blocked?.canAiDraft ?? false).toBe(false);
  });
});

describe("helpers and fulfillers sign in without an admins row", () => {
  test("helper", () => {
    const a = resolveAccess(session("UHELP"), inputs({ isHelper: true }))!;
    expect(a).not.toBeNull();
    expect(satisfies(a, "helper")).toBe(true);
    expect(satisfies(a, "staff")).toBe(true);
    expect(satisfies(a, "reviewer")).toBe(false);
    expect(satisfies(a, "fulfiller")).toBe(false);
    expect(satisfies(a, "owner")).toBe(false);
  });

  test("fulfiller", () => {
    const a = resolveAccess(session("UFUL"), inputs({ isFulfiller: true }))!;
    expect(a).not.toBeNull();
    expect(satisfies(a, "fulfiller")).toBe(true);
    expect(satisfies(a, "helper")).toBe(false);
    expect(satisfies(a, "owner")).toBe(false);
  });

  test("nobody else gets in", () => {
    expect(resolveAccess(session("URANDOM"), inputs())).toBeNull();
  });
});

describe("audit helpers", () => {
  test("target comes from the first id field, values never land in meta", () => {
    const fd = new FormData();
    fd.set("projectId", "123");
    fd.set("note", "player's home address");
    expect(targetFromArgs([fd])).toBe("project:123");
    expect(fieldNamesFromArgs([fd]).sort()).toEqual(["note", "projectId"]);
    expect(targetFromArgs([42])).toBe("id:42");
    expect(targetFromArgs([])).toBeNull();
  });

  test("client ip is the last (ingress-appended) x-forwarded-for hop, not the spoofable first", () => {
    const h = new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" });
    expect(clientIp((n) => h.get(n))).toBe("10.0.0.1");
    const spoofed = new Headers({ "x-forwarded-for": "6.6.6.6, , 203.0.113.9 ,  " });
    expect(clientIp((n) => spoofed.get(n))).toBe("203.0.113.9");
    const h2 = new Headers({ "x-real-ip": "5.6.7.8" });
    expect(clientIp((n) => h2.get(n))).toBe("5.6.7.8");
  });

  test("audit error meta is a class/code, never the message", () => {
    const pgErr = Object.assign(new Error('duplicate key value (email)=(kid@example.com)'), { code: "23505" });
    expect(errorCode(pgErr)).toBe("Error:23505");
    expect(errorCode(new TypeError("Jane Doe, 1 Main St"))).toBe("TypeError");
    expect(errorCode("raw string with PII")).toBe("string");
    expect(errorCode(Object.assign(new Error("x"), { name: "evil name with spaces" }))).toBe("Error");
    for (const v of [pgErr, new TypeError("Jane Doe, 1 Main St")]) expect(errorCode(v)).not.toMatch(/@|Jane|Main/);
  });

  test("redirect() is control flow, not an error", () => {
    expect(isNavigationSignal({ digest: "NEXT_REDIRECT;replace;/x;307;" })).toBe(true);
    expect(isNavigationSignal(new Error("boom"))).toBe(false);
  });
});

// Every exported server action must go through guardedAction - no exceptions.
function useServerFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) useServerFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) {
      const src = readFileSync(p, "utf8");
      if (/^\s*["']use server["']/.test(src)) out.push(p);
    }
  }
  return out;
}

describe("every server action is guarded", () => {
  const files = useServerFiles(join(import.meta.dir, "../app"));
  test("finds the action files", () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
  });
  for (const f of files) {
    test(f.replace(/^.*[\\/]app[\\/]/, "app/"), () => {
      const src = readFileSync(f, "utf8");
      expect(src).not.toMatch(/^export (async )?function /m);
      expect(src).not.toMatch(/^export default /m);
      const consts = [...src.matchAll(/^export const (\w+) = (\w+)/gm)];
      expect(consts.length).toBeGreaterThan(0);
      for (const m of consts) expect(`${m[1]}: ${m[2]}`).toBe(`${m[1]}: guardedAction`);
    });
  }
});

describe("refusal tagging", () => {
  test("a tagged error reports its reason, an untagged one does not", () => {
    const e = new Error("NEXT_REDIRECT");
    expect(refusalReason(e)).toBeNull();
    expect(markRefusal(e, "Order #1: nope")).toBe(e);
    expect(refusalReason(e)).toBe("Order #1: nope");
  });
  test("non-objects are ignored and long reasons are capped", () => {
    expect(markRefusal("x", "y")).toBe("x");
    expect(refusalReason("x")).toBeNull();
    const e = markRefusal(new Error("r"), "a".repeat(500));
    expect(refusalReason(e)!.length).toBe(200);
  });
});

describe("review-flow refusals are audited as denied", () => {
  const src = readFileSync(join(import.meta.dir, "..", "app", "actions.ts"), "utf8");
  const REVIEW_ACTIONS = [
    "reviewProject", "setProjectLevel", "updateFundingAmount", "applySubmissionEdits",
    "sendBackToFirstPass", "unshipProject", "updateSecondPassChecklist", "rejectProject",
    "banProject", "holdReview", "releaseReviewHold",
  ];
  test("a refusal in a review action goes through refusedRedirect, not redirect", () => {
    for (const name of REVIEW_ACTIONS) {
      const start = src.indexOf(`export const ${name} = guardedAction(`);
      expect(start).toBeGreaterThan(-1);
      const next = src.indexOf("\nexport const ", start + 10);
      const body = src.slice(start, next === -1 ? undefined : next);
      for (const m of body.matchAll(/(?<![A-Za-z0-9_.])redirect\(/g)) {
        const call = body.slice(m.index!, m.index! + 330).split(");")[0]!;
        // Only a real save failure may still redirect with ?error= the old way.
        if (call.includes("error=")) expect(call).toMatch(/Couldn't save|Failed to save/);
      }
    }
  });
});

describe("every ?error= redirect is either a tagged refusal or a real failure", () => {
  const src = readFileSync(join(import.meta.dir, "..", "app", "actions.ts"), "utf8");
  // Messages that report something breaking (save failed, upstream down), not a
  // refusal. Anything else that redirects back with ?error= must use
  // refusedRedirect so the audit row says denied.
  const FAILURE = /Couldn't|Could not|Failed to|Slack returned no|Airtable push failed|robert_error|result\.error|\(failure\)|summary|npcError|Robert did not|migration|failed\.length/i;
  test("a plain redirect with ?error= is only used for failures", () => {
    const offenders: string[] = [];
    for (const m of src.matchAll(/(?<![A-Za-z0-9_.])redirect\(/g)) {
      const call = src.slice(m.index!, m.index! + 330).split(");")[0]!;
      if ((call.includes("error=") || call.includes('"error"')) && !FAILURE.test(call)) {
        offenders.push(`line ${src.slice(0, m.index!).split("\n").length}: ${call.slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
