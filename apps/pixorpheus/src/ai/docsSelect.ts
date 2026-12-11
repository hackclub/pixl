// Picks the few doc pages that matter for one question, so the model call
// carries a few thousand characters of full, relevant pages instead of a
// truncated slice of every page (cheaper AND better answers).

export interface DocPage {
  /** Page URL or a label like "Pixl FAQ". Matched against the question too. */
  title: string;
  text: string;
}

const STOP = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "had", "her", "was", "one", "our",
  "out", "get", "has", "him", "his", "how", "its", "who", "did", "yes", "does", "what", "whats",
  "with", "this", "that", "from", "they", "will", "would", "there", "their", "about", "which",
  "when", "where", "why", "pixl", "pixo", "tell", "mean", "means", "work", "works", "use", "any",
]);

function stem(w: string): string {
  return w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w;
}

export function questionTerms(question: string): string[] {
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map(stem);
  return [...new Set(words)];
}

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1 && n < 20) {
    n++;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

/**
 * Highest-scoring pages first, whole pages only, until maxChars is used.
 * A term in the title/URL counts much more than one in the body. When nothing
 * matches, falls back to the first pages (welcome + FAQ come first).
 */
export function selectRelevant(pages: DocPage[], question: string, maxChars = 7000, maxPages = 3): DocPage[] {
  const terms = questionTerms(question);
  const scored = pages.map((p, order) => {
    const title = p.title.toLowerCase();
    const body = p.text.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (title.includes(t)) score += 6;
      score += countOccurrences(body, t);
    }
    return { p, score, order };
  });
  const matches = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.order - b.order);
  const ranked = matches.length ? matches : scored.slice(0, maxPages);

  const out: DocPage[] = [];
  let used = 0;
  for (const { p } of ranked) {
    if (out.length >= maxPages) break;
    const room = maxChars - used;
    if (room < 400) break;
    const text = p.text.length > room ? p.text.slice(0, room) : p.text;
    out.push({ title: p.title, text });
    used += text.length;
  }
  return out;
}

export function formatPages(pages: DocPage[]): string {
  return pages.map((p) => `# ${p.title}\n${p.text}`).join("\n\n");
}
