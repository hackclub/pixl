import { describe, expect, test } from "bun:test";
import { CUSTOM_EMOJIS, extractReaction, fixEmojiName, fixInlineEmojiMentions } from "./emoji.js";

describe("fixEmojiName", () => {
  test("normalizes hyphen/underscore mixups to the canonical name", () => {
    expect(fixEmojiName("yay_gay")).toBe("yay-gay");
    expect(fixEmojiName("YAY-GAY")).toBe("yay-gay");
    expect(fixEmojiName("blobhajparty")).toBe("blobhaj_party");
    expect(fixEmojiName("eyes-wtf")).toBe("eyes_wtf");
  });

  test("leaves an already-canonical name unchanged", () => {
    for (const name of CUSTOM_EMOJIS) expect(fixEmojiName(name)).toBe(name);
  });

  test("repairs a close typo via edit distance", () => {
    expect(fixEmojiName("huhj3d")).toBe("huh3d");
  });

  test("returns unknown names unchanged instead of guessing", () => {
    expect(fixEmojiName("smile")).toBe("smile");
    expect(fixEmojiName("notarealemoji")).toBe("notarealemoji");
  });
});

describe("fixInlineEmojiMentions", () => {
  test("rewrites custom emoji written inline and leaves the rest alone", () => {
    expect(fixInlineEmojiMentions("gg :huhj3d: and :smile:")).toBe("gg :huh3d: and :smile:");
    expect(fixInlineEmojiMentions("nice :yay_gay: build")).toBe("nice :yay-gay: build");
  });
});

describe("extractReaction", () => {
  test("null and undefined yield no text and no emoji", () => {
    expect(extractReaction(null)).toEqual({ text: null, emoji: null });
    expect(extractReaction(undefined)).toEqual({ text: null, emoji: null });
  });

  test("empty string yields empty text and no emoji", () => {
    expect(extractReaction("")).toEqual({ text: "", emoji: null });
  });

  test("pulls a REACT line off the end and normalizes the emoji", () => {
    expect(extractReaction("hello there\nREACT: :yay_gay:")).toEqual({
      text: "hello there",
      emoji: "yay-gay",
    });
  });

  test("tolerates a reply that is only the REACT line, missing colons, lowercase", () => {
    expect(extractReaction("REACT: yesyes")).toEqual({ text: "", emoji: "yesyes" });
    expect(extractReaction("react: :loll:\n")).toEqual({ text: "", emoji: "loll" });
  });

  test("leaves REACT mentioned mid-line alone", () => {
    expect(extractReaction("look at REACT: inline")).toEqual({
      text: "look at REACT: inline",
      emoji: null,
    });
  });

  test("the first REACT line wins when the model emits two", () => {
    expect(extractReaction("REACT: :yay:\nREACT: :loll:")).toEqual({ text: "", emoji: "yay" });
  });

  test("still normalizes inline custom emoji in the remaining text", () => {
    expect(extractReaction("gg :huhj3d:\nREACT: :loll:")).toEqual({
      text: "gg :huh3d:",
      emoji: "loll",
    });
  });
});
