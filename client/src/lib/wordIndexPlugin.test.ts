import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type ResolvedConfig, type ViteDevServer } from "vite";
import type { ReleaseCatalogue } from "@/types";
import { wordIndexAssetPath, validateWordIndex } from "@shared/wordIndex";
import { generateWordIndexAsset, wordIndexPlugin } from "../../../scripts/wordIndexPlugin";

const publicDir = path.resolve(process.cwd(), "client/public");
const releaseDir = path.join(publicDir, "data/releases");
const currentCatalogue = JSON.parse(readFileSync(path.join(releaseDir, "catalog.json"), "utf8")) as ReleaseCatalogue;
const currentIndexPath = wordIndexAssetPath(currentCatalogue.releaseVersion);
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const callHook = async (hook: unknown, context: object, ...arguments_: unknown[]) => {
  const fn = typeof hook === "function" ? hook : (hook as { handler: Function }).handler;
  return fn.apply(context, arguments_);
};

async function fakeDev(base: string, directory = publicDir) {
  const plugin = wordIndexPlugin();
  await callHook(plugin.configResolved, {}, { publicDir: directory, base, command: "serve" } as ResolvedConfig);
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() });
  let middleware: Function = () => { throw new Error("middleware not registered"); };
  await callHook(plugin.configureServer, {}, {
    watcher, middlewares: { use: (fn: Function) => { middleware = fn; } },
    httpServer: createHttpServer(),
  } as unknown as ViteDevServer);
  return {
    watcher,
    request: async (url: string, method = "GET") => {
      const response = { statusCode: 200, headers: {} as Record<string, string>, body: undefined as string | undefined,
        setHeader(name: string, value: string) { this.headers[name] = value; },
        end(body?: string) { this.body = body; },
      };
      const next = vi.fn();
      await middleware({ url, method }, response, next);
      return { ...response, next };
    },
  };
}

describe("generated public lookup asset", () => {
  it("generates a complete versioned asset using only the catalogue's public files", async () => {
    const catalogue = JSON.parse(await readFile(path.join(releaseDir, "catalog.json"), "utf8")) as ReleaseCatalogue;
    const asset = await generateWordIndexAsset(releaseDir);
    expect(asset.fileName).toBe(wordIndexAssetPath(catalogue.releaseVersion));
    validateWordIndex(JSON.parse(asset.source), catalogue);
    expect(asset.source).not.toMatch(/"(?:optionDefinitions|partOfSpeech|definition|question|answer)":/);
  });
  it("emits the generated JSON from buildStart without a tracked public asset", async () => {
    const plugin = wordIndexPlugin();
    await callHook(plugin.configResolved, {}, { publicDir, base: "/oxbridge-vocab/", command: "build" } as ResolvedConfig);
    const emitFile = vi.fn();
    const addWatchFile = vi.fn();
    await callHook(plugin.buildStart, { emitFile, addWatchFile });
    expect(emitFile).toHaveBeenCalledTimes(1);
    expect(emitFile.mock.calls[0][0]).toMatchObject({ type: "asset", fileName: currentIndexPath });
    expect(addWatchFile).toHaveBeenCalledTimes(15);
  });
  it.each(["/", "/oxbridge-vocab/"])("serves JSON under dev base %s and does not swallow app routes", async base => {
    const server = await fakeDev(base);
    const pathname = `${base}${currentIndexPath}`;
    const response = await server.request(pathname + "?test=1");
    expect(response.statusCode).toBe(200);
    expect(response.headers["Content-Type"]).toContain("application/json");
    expect(JSON.parse(response.body!).releasedQuestionCount).toBe(currentCatalogue.releasedQuestionCount);
    expect(response.next).not.toHaveBeenCalled();
    const rootForm = await server.request(`/${currentIndexPath}`);
    expect(rootForm.body).toBe(response.body);
    const head = await server.request(pathname, "HEAD");
    expect(head.statusCode).toBe(200);
    expect(head.body).toBeUndefined();
    expect((await server.request(`${base}src/main.tsx`)).next).toHaveBeenCalledOnce();
    const wrongVersion = await server.request(`${base}lookup/word-index-v1-unavailable.json`);
    expect(wrongVersion.statusCode).toBe(404);
    expect(wrongVersion.headers["Content-Type"]).toBe("application/json");
    expect(wrongVersion.next).not.toHaveBeenCalled();
  });
  it("fails closed and retries missing/invalid linked public files, then invalidates on changes", async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), "oxbridge-index-test-"));
    directories.push(scratch);
    const scratchReleases = path.join(scratch, "data/releases");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(scratchReleases, { recursive: true });
    const catalogueText = await readFile(path.join(releaseDir, "catalog.json"), "utf8");
    const catalogue = JSON.parse(catalogueText) as ReleaseCatalogue;
    await writeFile(path.join(scratchReleases, "catalog.json"), catalogueText);
    const server = await fakeDev("/", scratch);
    const pathname = `/${currentIndexPath}`;
    expect((await server.request(pathname)).statusCode).toBe(503);
    for (const collection of catalogue.collections) for (const segment of collection.segments) {
      await writeFile(path.join(scratchReleases, segment.dataFile), await readFile(path.join(releaseDir, segment.dataFile)));
    }
    expect((await server.request(pathname)).statusCode).toBe(200); // Failed promise was not cached.
    const file = path.join(scratchReleases, catalogue.collections[0].segments[0].dataFile);
    const original = await readFile(file, "utf8");
    await writeFile(file, "{}");
    server.watcher.emit("change", file);
    const invalid = await server.request(pathname);
    expect(invalid.statusCode).toBe(503);
    expect(invalid.next).not.toHaveBeenCalled();
    await writeFile(file, original);
    expect((await server.request(pathname)).statusCode).toBe(200);
  });
  it.each(["/", "/oxbridge-vocab/"])("works through real local Vite middleware with base %s (no build/browser/external request)", async base => {
    const server = await createServer({
      configFile: false, root: path.resolve(process.cwd(), "client"), base,
      plugins: [wordIndexPlugin()], server: { middlewareMode: true },
    });
    const http = createHttpServer((request, response) => server.middlewares(request, response, () => {
      response.statusCode = 404;
      response.end("missing");
    }));
    try {
      await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve));
      const address = http.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${address.port}${base}${currentIndexPath}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect((await response.json()).releasedQuestionCount).toBe(currentCatalogue.releasedQuestionCount);
    } finally {
      await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      await server.close();
    }
  }, 30_000);
});
