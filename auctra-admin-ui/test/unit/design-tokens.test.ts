import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

describe("design tokens", () => {
  it("uses named colour tokens instead of raw hex classes", () => {
    const offenders = sourceFiles("src").flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/\[#[0-9a-fA-F]{3,8}\]/g)].map(
        (match) => `${path}: ${match[0]}`,
      ),
    );
    // Add the colour to the @theme palette in src/app/globals.css and use its name.
    expect(offenders).toEqual([]);
  });
});
