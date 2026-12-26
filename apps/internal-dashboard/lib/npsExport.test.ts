import { describe, expect, test } from "bun:test";
import { parseCsv } from "./csv";
import { EXPORT_KINDS, answersCsv, commentsMarkdown, isExportKind, scoresCsv, statsCsv, summaryMarkdown } from "./npsExport";
import type { NpsRow } from "./npsMath";

function row(score: number, extra: Partial<NpsRow> = {}): NpsRow {
  return {
    id: 1, dismissed: false, wave: "2026-12", score, reason: "", fixText: "", ratings: {},
    createdAt: "2026-12-15T10:00:00.000Z", hasApproved: false, hasOrder: false, isStaff: false,
    tenureDays: 10, shipped: 0, approvedHours: 0, hackatimeHours: 0, avgReviewWaitHours: null,
    waitingOnReview: false, changesRequested: false, orders: 0, avgFulfilDays: null, openOrders: 0,
    tickets: 0, ...extra,
  };
}

const parse = (text: string) => parseCsv(text.replace(/^\uFEFF/, ""));
const named = row(3, { name: "Ann Example", slackId: "UANN", reason: 'slow, "very" slow\nsecond line', ratings: { reviews: 2 } });

describe("answersCsv", () => {
  test("keeps commas, quotes and newlines inside their cell", () => {
    const [header, first] = parse(answersCsv([named]));
    expect(first![header!.indexOf("reason")]).toBe(named.reason);
    expect(first![header!.indexOf("name")]).toBe("Ann Example");
    expect(first![header!.indexOf("rating_reviews")]).toBe("2");
  });
  test("player text cannot become a spreadsheet formula", () => {
    const [header, first] = parse(answersCsv([row(1, { reason: "=HYPERLINK(1)", name: "@x" })]));
    expect(first![header!.indexOf("reason")]).toBe("'=HYPERLINK(1)");
    expect(first![header!.indexOf("name")]).toBe("'@x");
  });
  test("still has its column names with no answers", () => {
    expect(parse(answersCsv([]))[0]).toContain("slack_id");
  });
});

describe("files that leave names out", () => {
  for (const [label, build] of Object.entries({
    scores: () => scoresCsv([named]),
    stats: () => statsCsv([named]),
    summary: () => summaryMarkdown([named], "all time"),
    comments: () => commentsMarkdown([named], "all time"),
  })) {
    test(label, () => {
      expect(build()).not.toContain("Ann Example");
      expect(build()).not.toContain("UANN");
    });
  }
  test("scores has no written answers either", () => {
    expect(scoresCsv([named])).not.toContain("slow");
  });
});

describe("statsCsv", () => {
  test("a negative NPS stays a number", () => {
    const nps = parse(statsCsv([row(0)])).find((r) => r[1] === "NPS")!;
    expect(nps[2]).toBe("-100");
  });
});

describe("markdown", () => {
  test("summary gives the score and shares", () => {
    const text = summaryMarkdown([row(10), row(10), row(0)], "2026-12");
    expect(text).toContain("2026-12");
    expect(text).toContain("NPS *+33* from 3 answers");
  });
  test("summary and comments cope with nothing to say", () => {
    expect(summaryMarkdown([], "all time")).toContain("No answers yet.");
    expect(commentsMarkdown([row(5)], "all time")).toContain("Nothing written yet.");
  });
});

test("only known export kinds are accepted", () => {
  for (const kind of Object.keys(EXPORT_KINDS)) expect(isExportKind(kind)).toBe(true);
  expect(isExportKind("toString")).toBe(false);
  expect(isExportKind("../answers-csv")).toBe(false);
});
