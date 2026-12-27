import { describe, expect, test } from "bun:test";
import { countJournalImages, journalCharsNeeded, journalImagesNeeded, journalTextLength, insertImage } from "./format";

const image = (name: string) => `![screenshot](https://cdn.hackclub.com/${"a".repeat(80)}/${name}.png)`;

describe("journalTextLength", () => {
  test("does not count image embeds toward the writing minimum", () => {
    expect(image("one").length).toBeGreaterThan(journalCharsNeeded(1));
    expect(journalTextLength(image("one"))).toBe(0);
  });

  test("counts only the written text around images", () => {
    const content = `Built the save system today.\n\n${image("one")}`;
    expect(journalTextLength(content)).toBe("Built the save system today.".length);
  });
});

describe("journal image rules", () => {
  test("images still count toward the image requirement", () => {
    expect(countJournalImages(`${image("one")} ${image("two")}`)).toBe(2);
    expect(journalImagesNeeded(0)).toBe(1);
    expect(journalImagesNeeded(4)).toBe(1);
    expect(journalImagesNeeded(4.1)).toBe(2);
  });
});

describe("insertImage", () => {
  const md = "![screenshot](https://cdn.hackclub.com/a.png)\n";
  const url = "https://cdn.hackclub.com/a.png";

  test("goes on its own line at the caret and keeps everything around it", () => {
    expect(insertImage("before after", 6, url)).toBe(`before\n${md} after`);
    expect(insertImage("line\n", 5, url)).toBe(`line\n${md}`);
    expect(insertImage("", 0, url)).toBe(md);
  });

  test("a caret past the end (text deleted during the upload) appends", () => {
    expect(insertImage("short", 99, url)).toBe(`short\n${md}`);
  });
});
