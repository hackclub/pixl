import { expect, test } from "bun:test";
import { isStaleDeploy } from "./stale-deploy";

test("recognises errors from a tab running an old build", () => {
  expect(isStaleDeploy('Failed to find Server Action "abc". This request might be from an older or newer deployment.')).toBe(true);
  expect(isStaleDeploy('Server Action "abc" was not found on the server.')).toBe(true);
  expect(isStaleDeploy("project 3 could not be loaded (500)")).toBe(false);
});
