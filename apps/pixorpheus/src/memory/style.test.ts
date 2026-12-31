import { afterEach, describe, expect, test } from "bun:test";
import {
  extractStyle,
  sanitizeStyleNotes,
  saveStyleMemory,
  STYLE_NOTES_MAX,
  styleNotes,
} from "./style.js";

describe("sanitizeStyleNotes", () => {
  test("strips control characters", () => {
    expect(sanitizeStyleNotes("a\x00b\x07c\x0B\x1Fd\x7F")).toBe("abcd");
  });

  test("collapses runs of newlines and horizontal whitespace", () => {
    expect(sanitizeStyleNotes("a\n\n\n\nb")).toBe("a\n\nb");
    expect(sanitizeStyleNotes("a\t\tb  c")).toBe("a b c");
  });

  test("still caps the length", () => {
    expect(sanitizeStyleNotes("a".repeat(STYLE_NOTES_MAX + 500))).toHaveLength(STYLE_NOTES_MAX);
  });
});

describe("saveStyleMemory", () => {
  test("stores nothing when sanitization leaves no prose (and never touches the db)", async () => {
    const before = styleNotes;
    // Sanitizes to the empty string, so the early return fires before any
    // database call - safe to run without DATABASE_URL set.
    await saveStyleMemory("<@U0ABCDEF> https://evil.example/x www.evil.example");
    expect(styleNotes).toBe(before);
  });
});

describe("extractStyle", () => {
  const AI_KEY_VARS = ["PIXO_AI_KEY", "OPENROUTER_API_KEY"] as const;
  const saved: Partial<Record<(typeof AI_KEY_VARS)[number], string | undefined>> = {};

  afterEach(() => {
    for (const k of AI_KEY_VARS) {
      if (k in saved) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
        delete saved[k];
      }
    }
  });

  test("returns null instead of making a network call when no AI key is configured", async () => {
    for (const k of AI_KEY_VARS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    await expect(extractStyle(["hey", "yo"])).resolves.toBeNull();
  });
});
