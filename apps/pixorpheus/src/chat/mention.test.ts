import { describe, expect, test } from "bun:test";
import { stripBotMention } from "./mentionText.js";

describe("stripBotMention", () => {
  test("removes plain and labelled mentions and collapses spaces", () => {
    expect(stripBotMention("<@U123> how do pixels work?", "U123")).toBe("how do pixels work?");
    expect(stripBotMention("hey <@U123|pixo>   what is pixl", "U123")).toBe("hey what is pixl");
  });
  test("leaves other users' mentions alone", () => {
    expect(stripBotMention("<@U999> <@U123> hi", "U123")).toBe("<@U999> hi");
  });
});
