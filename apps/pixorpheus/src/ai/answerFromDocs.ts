// "Answer from the docs" pipeline. Given a question:
//   1. check the answered-questions cache (pixo_qa_cache), an exact or very
//      similar past question is answered instantly, no docs fetch, no model call
//   2. otherwise fetch the (cached) docs corpus and ask the model to answer
//      using ONLY the docs; if the docs don't cover it, we return null
//   3. a fresh answer is stored so the next similar question is a cache hit
//
// The docs text only ever enters this dedicated call, never the main chat
// system prompt, so ordinary messages don't pay the doc token cost.

import { aiPost } from "./client.js";
import { sanitizeAIOutput } from "./outputFilter.js";
import { getDocsPages } from "./docs.js";
import { formatPages, selectRelevant } from "./docsSelect.js";
import { programMemory } from "../memory/program.js";
import { db } from "../db/client.js";

export interface DocsAnswer {
  answer: string;
  source: "cache" | "docs";
}

const NO_ANSWER = "NO_ANSWER";

function normalize(q: string): string {
  return q
    .toLowerCase()
    .replace(/<@[a-z0-9]+>/gi, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(norm: string): Set<string> {
  return new Set(norm.split(" ").filter((w) => w.length > 2));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

// Small in-memory mirror of the cache rows, refreshed periodically, so a lookup
// doesn't hit the DB on every question.
let rowCache: { rows: { question_norm: string; answer: string }[]; at: number } | null = null;
const ROWS_TTL_MS = 60 * 1000;

async function cacheRows(): Promise<{ question_norm: string; answer: string }[]> {
  if (rowCache && Date.now() - rowCache.at < ROWS_TTL_MS) return rowCache.rows;
  try {
    const { data } = await db()
      .from("pixo_qa_cache")
      .select("question_norm, answer")
      .order("created_at", { ascending: false })
      .limit(300);
    rowCache = { rows: (data as any) || [], at: Date.now() };
  } catch {
    rowCache = { rows: [], at: Date.now() };
  }
  return rowCache.rows;
}

/** Exact-normalized or high token-overlap match against past answers. */
async function findCached(norm: string): Promise<string | null> {
  const rows = await cacheRows();
  if (!rows.length) return null;
  const exact = rows.find((r) => r.question_norm === norm);
  if (exact) return exact.answer;
  const qt = tokens(norm);
  let best: { answer: string; score: number } | null = null;
  for (const r of rows) {
    const score = jaccard(qt, tokens(r.question_norm));
    if (score > (best?.score ?? 0)) best = { answer: r.answer, score };
  }
  return best && best.score >= 0.8 ? best.answer : null;
}

async function storeAnswer(question: string, norm: string, answer: string): Promise<void> {
  try {
    await db()
      .from("pixo_qa_cache")
      .upsert({ question, question_norm: norm, answer, source: "docs" }, { onConflict: "question_norm", ignoreDuplicates: true });
    rowCache = null; // invalidate so the new answer is matchable right away
  } catch {
    /* best-effort cache write */
  }
}

/**
 * Answer a question from the docs, or return null if the docs don't cover it
 * (the signal to fall back to a human helper). Only ever called on messages
 * already posted in the #pixl-help channel (see tickets/service.ts),
 * so an answer that tells the asker to go post in #pixl-help is nonsensical,
 * they're already there. The system prompt below rules that out statically
 * rather than interpolating the channel per-message, which would bust the
 * prompt cache (see the "never interpolate per-message values" invariant).
 */
export async function answerQuestion(
  rawQuestion: string,
  { store = true }: { store?: boolean } = {},
): Promise<DocsAnswer | null> {
  const question = (rawQuestion || "").trim();
  if (question.length < 8) return null;
  const norm = normalize(question);
  if (!norm) return null;

  const cached = await findCached(norm);
  if (cached) return { answer: cached, source: "cache" };

  // Only the few pages that match this question, in full (cheaper and a lot
  // more useful than a truncated slice of every page).
  const corpus = formatPages(selectRelevant(await getDocsPages(), question));
  const facts = programMemory.length
    ? `\n\n=== REMEMBERED FACTS (from /pixl-remember, set by the support team) ===\n` +
      programMemory.map((f) => `- ${f}`).join("\n")
    : "";
  if (!corpus && !facts) return null;

  let content = "";
  try {
    const res = await aiPost({
      messages: [
        {
          role: "system",
          content:
            "You are pixo, the Pixl help bot. Answer the user's question using ONLY the Pixl docs and the remembered facts provided below, the remembered facts are hand-entered by the support team and take priority over the docs if they conflict. " +
            "Be concise, friendly and clear (casual lowercase is fine, no markdown headers, 1-4 sentences). " +
            "Explain what the thing actually is and what it does for the player in practical terms (how to use it, what you get), skip world lore and flavour text unless the question is about the story. " +
            `If neither the docs nor the remembered facts contain the answer, reply with exactly ${NO_ANSWER} and nothing else. ` +
            "Never invent facts that aren't in the docs or the remembered facts. " +
            "This answer is always posted as a reply in the #pixl-help channel, where the user already is, never tell them to ask in #pixl-help or contact the support team, they're already talking to a helper thread there.\n\n=== PIXL DOCS ===\n" +
            corpus +
            facts,
        },
        { role: "user", content: question },
      ],
      max_tokens: 180,
    });
    content = (res.data.choices?.[0]?.message?.content || "").trim();
  } catch {
    return null;
  }

  // Temporary diagnostic: a reply this short can't be a real answer, and it
  // is too short to carry meaningful user text, so it is safe to log verbatim.
  // Remove once the short-reply cause is understood.
  if (content.length < 40) console.log("[answerFromDocs] short model reply:", JSON.stringify(content));

  if (!content || content.toUpperCase().includes(NO_ANSWER)) return null;
  content = sanitizeAIOutput(content);
  if (!content) return null;

  if (store) await storeAnswer(question, norm, content);
  return { answer: content, source: "docs" };
}
