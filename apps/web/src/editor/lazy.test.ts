/** The editor is loaded on demand, and the public intake form never loads it. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Everything a module imports statically, packages by name. */
function imports(entry: string) {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(/^(?:import|export)\s+(?!type\s)[^;]*?"([^"]+)";/gms)) {
      const name = match[1] as string;
      if (!name.startsWith(".")) seen.add(name);
      else {
        const next = resolve(dirname(file), name);
        if (/\.tsx?$/.test(next) && existsSync(next)) walk(next);
      }
    }
  };
  walk(resolve(src, entry));
  return [...seen];
}

describe("the editor", () => {
  it.each(["routes/intake-form.tsx", "main.tsx"])("is not part of what %s loads", (entry) => {
    const loaded = imports(entry);
    expect(loaded.length).toBeGreaterThan(3);
    expect(loaded.filter((x) => x.includes("@milkdown") || x.includes("rich-text"))).toEqual([]);
  });
});
