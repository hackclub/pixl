import { describe, expect, test } from "bun:test";
import { formatPages, questionTerms, selectRelevant, type DocPage } from "./docsSelect.js";

const pages: DocPage[] = [
  { title: "Pixl FAQ", text: "Q: what is pixl\nA: a game where you ship projects." },
  { title: "https://x/docs/vault/", text: "The Core Vault pools Restoration Energy from every maker and funds unlocks for everyone." },
  { title: "https://x/docs/shop/", text: "Spend pixels in the shop on hardware grants and prizes." },
  { title: "https://x/docs/energy/", text: "Restoration Energy raises your level." },
];

describe("questionTerms", () => {
  test("drops stopwords, stems plurals, dedupes", () => {
    expect(questionTerms("how do pixels work? pixels!")).toEqual(["pixel"]);
  });
});

describe("selectRelevant", () => {
  test("ranks the page whose title and body match the question first", () => {
    const r = selectRelevant(pages, "what is the core vault");
    expect(r[0].title).toBe("https://x/docs/vault/");
  });
  test("falls back to the first pages when nothing matches", () => {
    const r = selectRelevant(pages, "zzzz qqqq", 7000, 2);
    expect(r.map((p) => p.title)).toEqual(["Pixl FAQ", "https://x/docs/vault/"]);
  });
  test("respects the page and character caps", () => {
    const big: DocPage[] = Array.from({ length: 5 }, (_, i) => ({ title: `p${i}`, text: "vault ".repeat(2000) }));
    const r = selectRelevant(big, "vault", 7000, 3);
    expect(r.length).toBeLessThanOrEqual(3);
    expect(r.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(7000);
  });
  test("formats pages with a heading each", () => {
    expect(formatPages([{ title: "T", text: "body" }])).toBe("# T\nbody");
  });
});
