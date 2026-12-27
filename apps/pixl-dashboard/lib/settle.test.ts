import { expect, test } from "bun:test";
import { settle } from "./settle";

test("passes results through untouched", async () => {
  expect(await settle(Promise.resolve({ ok: true as const, data: 3 }))).toEqual({ ok: true, data: 3 });
  expect(await settle(Promise.resolve({ ok: false as const, error: "removed" }))).toEqual({ ok: false, error: "removed" });
});

test("a dropped connection becomes a network error instead of throwing", async () => {
  expect(await settle(Promise.reject(new TypeError("Failed to fetch")))).toEqual({ ok: false, error: "network" });
});
