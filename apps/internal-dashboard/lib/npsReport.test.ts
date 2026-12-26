import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import type { NpsRow } from "./npsMath";
import { REPORT_SCRIPT, reportHtml } from "./npsReport";

function row(score: number, extra: Partial<NpsRow> = {}): NpsRow {
  return {
    id: 1, dismissed: false, wave: "2026-12", score, reason: "", fixText: "", ratings: {},
    createdAt: "2026-12-15T10:00:00.000Z", hasApproved: false, hasOrder: false, isStaff: false,
    tenureDays: 10, shipped: 0, approvedHours: 0, hackatimeHours: 0, avgReviewWaitHours: null,
    waitingOnReview: false, changesRequested: false, orders: 0, avgFulfilDays: null, openOrders: 0,
    tickets: 0, ...extra,
  };
}

const now = new Date("2026-12-26T12:00:00Z");
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("reportHtml", () => {
  const hostile = '<script>alert(1)</script><img src=x onerror="steal()">';
  const html = reportHtml(
    [row(10, { reason: hostile, fixText: hostile, name: "Ann Example", slackId: "UANN", ratings: { shop: 4 } }), row(2, { reason: "slow" })],
    "all time",
    now,
  );

  test("player text cannot become markup or script", () => {
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(count(html, "<script>")).toBe(1);
    expect(html).toContain(`<script>${REPORT_SCRIPT}</script>`);
  });

  test("carries no names", () => {
    expect(html).not.toContain("Ann Example");
    expect(html).not.toContain("UANN");
  });

  test("loads nothing but the Hack Club font", () => {
    expect(html).not.toMatch(/<link|src=["']http|@import/);
    for (const url of html.match(/url\([^)]*\)/g) ?? []) expect(url).toStartWith("url(https://assets.hackclub.com/fonts/");
  });

  test("uses only colors the dashboard uses", () => {
    const dashboard = readFileSync(new URL("../app/_ui/admin.css", import.meta.url), "utf8");
    for (const hex of html.split("<style>")[1].split("</style>")[0].match(/#[0-9a-f]{6}/g)!) expect(dashboard).toContain(hex);
  });

  test("shows the score, one column per score and both groups of answers", () => {
    expect(html).toContain('<dd>0</dd>');
    expect(count(html, '<i class="gy"')).toBe(11);
    expect(html).toContain("<h3>Happy (9-10)</h3>");
    expect(html).toContain("<h3>Unhappy (0-6)</h3>");
    expect(html).not.toContain("<h3>Neutral (7-8)</h3>");
    expect(html).toContain("December 26, 2026");
    expect(html).not.toContain("NaN");
  });

  test("caps the written answers shown per group", () => {
    const many = reportHtml(Array.from({ length: 40 }, () => row(9, { reason: "great" })), "2026-12", now);
    expect(count(many, "<p>great</p>")).toBe(10);
    expect(many).toContain("30 more not shown.");
  });

  test("says so when there are no answers", () => {
    const empty = reportHtml([], "2026-12", now);
    expect(empty).toContain("No answers yet");
    expect(empty).not.toContain("NaN");
  });
});
