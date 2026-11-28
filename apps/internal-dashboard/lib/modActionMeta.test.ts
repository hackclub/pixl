import { describe, expect, test } from "bun:test";
import { modActionDisplay, parseActivityFilter } from "./modActionMeta";

describe("modActionDisplay", () => {
  test("categorizes the main action families", () => {
    expect(modActionDisplay("project_approved", "Gabin (U02ASJ7B739)")).toMatchObject({
      label: "Project approved",
      category: "review",
    });
    expect(modActionDisplay("order_reserved", "SSoggyTacoMan (U091GMQ14KV)").category).toBe("orders");
    expect(modActionDisplay("pixels_granted", "Gabin (U02ASJ7B739)").category).toBe("pixels");
    expect(modActionDisplay("warn", "jerry (U0ASP2HOZDX)").category).toBe("staff");
  });

  test("keeps serious actions visually distinct", () => {
    expect(modActionDisplay("ban", "jerry").tone).toBe("danger");
    expect(modActionDisplay("project_approved", "Gabin").tone).toBe("cyan");
    expect(modActionDisplay("pixels_granted", "Gabin").tone).toBe("success");
  });

  test("marks system actors as automated regardless of the action", () => {
    const display = modActionDisplay("project_approved", "system");
    expect(display.system).toBe(true);
    expect(display.category).toBe("system");
    expect(display.tone).toBe("info");
  });

  test("humanizes an unknown action", () => {
    const display = modActionDisplay("new_thing_done", "someone");
    expect(display.label).toBe("New thing done");
    expect(display.category).toBe("staff");
    expect(display.system).toBe(false);
  });
});

describe("parseActivityFilter", () => {
  test("accepts the visible tabs", () => {
    expect(parseActivityFilter("review")).toBe("review");
    expect(parseActivityFilter("orders")).toBe("orders");
    expect(parseActivityFilter("pixels")).toBe("pixels");
    expect(parseActivityFilter("staff")).toBe("staff");
    expect(parseActivityFilter("system")).toBe("system");
    expect(parseActivityFilter("all")).toBe("all");
  });

  test("falls back to all for anything else", () => {
    expect(parseActivityFilter(undefined)).toBe("all");
    expect(parseActivityFilter("nope")).toBe("all");
  });
});
