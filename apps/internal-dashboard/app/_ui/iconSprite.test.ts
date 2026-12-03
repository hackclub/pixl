import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { glyphs } from "@hackclub/icons";
import { ICON_SPRITE } from "./iconSprite";
import Icon from "./Icon";

// The icon sprite is generated (scripts/build-icon-sprite.ts). If someone adds
// `glyph="new-icon"` without running `bun run icons:build`, the icon would
// silently render blank in production; this catches it in CI instead.

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(entry) && !entry.includes(".test.")) out.push(path);
  }
  return out;
}

function usedGlyphs(): Set<string> {
  const known = glyphs as Record<string, unknown>;
  const found = new Set<string>();
  for (const file of [
    ...walk(join(root, "app")),
    ...walk(join(root, "lib")),
    ...walk(join(root, "components")),
  ]) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/"([^"\n]{2,40})"|'([^'\n]{2,40})'/g)) {
      const value = match[1] ?? match[2];
      if (value && Object.prototype.hasOwnProperty.call(known, value)) found.add(value);
    }
  }
  return found;
}

describe("icon sprite", () => {
  test("the generated sprite file exists", () => {
    expect(ICON_SPRITE).toMatch(/^\/icons-[0-9a-f]+\.svg$/);
    expect(existsSync(join(root, "public", ICON_SPRITE))).toBe(true);
  });

  test("every glyph used in source is in the sprite", () => {
    const sprite = readFileSync(join(root, "public", ICON_SPRITE), "utf8");
    const missing = [...usedGlyphs()].filter((name) => !sprite.includes(`<symbol id="${name}"`));
    if (missing.length > 0) {
      throw new Error(
        `Icons missing from the generated sprite: ${missing.join(", ")}. ` +
          "Run `bun run --cwd apps/internal-dashboard icons:build`.",
      );
    }
    expect(missing).toEqual([]);
  });

  test("Icon points at the generated sprite", () => {
    const html = renderToStaticMarkup(createElement(Icon, { glyph: "flag", size: 20 }));
    expect(html).toContain(`<use href="${ICON_SPRITE}#flag"`);
    expect(html).toContain('width="20"');
    expect(html).toContain('height="20"');
  });
});
