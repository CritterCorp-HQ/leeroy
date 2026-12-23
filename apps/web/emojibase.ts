/**
 * Serves the emoji picker's data from the app itself (LR-33): in the build as static files, in the
 * dev server from the package. Without this, frimousse loads it from jsDelivr.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

const require = createRequire(import.meta.url);

/** One per UI language. */
const LOCALES = ["de", "en"];
const FILES = LOCALES.flatMap((locale) => [`${locale}/data.json`, `${locale}/messages.json`]);
const read = (file: string) => readFileSync(require.resolve(`emojibase-data/${file}`));

export function emojibase(): Plugin {
  // The version is part of the path, so that a browser never keeps the data of an older one.
  const { version } = JSON.parse(read("package.json").toString()) as { version: string };
  const base = `/emojibase/${version}`;
  return {
    name: "leeroy:emojibase",
    config: () => ({ define: { __EMOJIBASE_URL__: JSON.stringify(base) } }),
    configureServer(server) {
      server.middlewares.use(base, (req, res, next) => {
        const file = FILES.find((name) => req.url?.split("?")[0] === `/${name}`);
        if (!file) return next();
        res.setHeader("content-type", "application/json");
        res.end(read(file));
      });
    },
    generateBundle() {
      for (const file of FILES) {
        this.emitFile({ type: "asset", fileName: `${base.slice(1)}/${file}`, source: read(file) });
      }
    },
  };
}
