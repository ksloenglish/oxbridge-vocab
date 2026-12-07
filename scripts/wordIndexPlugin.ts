import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";
import type { ReleaseCatalogue, SegmentRelease } from "../client/src/types";
import {
  buildWordIndex,
  catalogueSegments,
  validateCatalogue,
  wordIndexAssetPath,
} from "../shared/wordIndex";

/** Read only catalog.json and its linked public files; never author release data. */
export async function generateWordIndexAsset(releaseDirectory: string) {
  const catalogue: unknown = JSON.parse(await readFile(path.join(releaseDirectory, "catalog.json"), "utf8"));
  validateCatalogue(catalogue);
  const releases = await Promise.all(catalogueSegments(catalogue).map(async ({ segment }) =>
    JSON.parse(await readFile(path.join(releaseDirectory, segment.dataFile), "utf8")) as SegmentRelease,
  ));
  return {
    fileName: wordIndexAssetPath(catalogue.releaseVersion),
    source: JSON.stringify(buildWordIndex(catalogue as ReleaseCatalogue, releases)),
  };
}

/**
 * The same validated asset serves dev Preview and is emitted by Rollup for Pages.
 * Nothing is generated in client/public or data/releases. Dev requests are coalesced;
 * any linked-file/catalogue change invalidates the tiny in-memory asset. Failures
 * respond as errors (not Vite's HTML fallback) and can be retried immediately.
 */
export function wordIndexPlugin(): Plugin {
  let config: ResolvedConfig;
  let releaseDirectory: string;
  let asset: ReturnType<typeof generateWordIndexAsset> | undefined;
  const generate = () => {
    if (!asset) {
      const pending = generateWordIndexAsset(releaseDirectory);
      asset = pending;
      void pending.catch(() => { if (asset === pending) asset = undefined; });
    }
    return asset;
  };
  return {
    name: "oxbridge-public-word-index",
    configResolved(resolved) {
      config = resolved;
      releaseDirectory = path.join(config.publicDir, "data", "releases");
    },
    async buildStart() {
      if (config.command !== "build") return;
      const generated = await generate();
      this.addWatchFile(path.join(releaseDirectory, "catalog.json"));
      const catalogue = JSON.parse(await readFile(path.join(releaseDirectory, "catalog.json"), "utf8")) as ReleaseCatalogue;
      catalogueSegments(catalogue).forEach(({ segment }) => this.addWatchFile(path.join(releaseDirectory, segment.dataFile)));
      this.emitFile({ type: "asset", ...generated });
    },
    watchChange() { asset = undefined; },
    configureServer(server) {
      server.watcher.add(releaseDirectory);
      const invalidate = (filename: string) => {
        const relative = path.relative(releaseDirectory, filename);
        if (!relative.startsWith("..") && !path.isAbsolute(relative)) asset = undefined;
      };
      server.watcher.on("add", invalidate).on("change", invalidate).on("unlink", invalidate);
      server.httpServer?.once("close", () => {
        server.watcher.off("add", invalidate).off("change", invalidate).off("unlink", invalidate);
      });
      // A pre-middleware sees base-prefixed URLs before Vite strips its base. The
      // root-relative form also supports Preview proxies which have already stripped it.
      server.middlewares.use(async (request, response, next) => {
        const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
        const basePath = new URL(config.base, "http://localhost").pathname;
        const relative = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname.slice(1);
        if (!relative.startsWith("lookup/word-index-")) return next();
        try {
          const generated = await generate();
          if (relative !== generated.fileName) {
            response.statusCode = 404;
            response.setHeader("Content-Type", "application/json");
            response.setHeader("Cache-Control", "no-store");
            response.end(JSON.stringify({ error: "Lookup index does not match the current release." }));
            return;
          }
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Cache-Control", "no-cache");
          response.end(request.method === "HEAD" ? undefined : generated.source);
        } catch {
          response.statusCode = 503;
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify({ error: "Complete vocabulary lookup data could not be loaded; please retry." }));
        }
      });
    },
  };
}
