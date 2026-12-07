/** Oxbridge Ledger: cache-aware loading of public release data; no private content enters runtime. */
import type { ReleaseCatalogue, SegmentRelease } from "@/types";
import { RELEASE_SCHEMA_VERSION } from "@shared/wordIndex";

/** Preserve document-relative assets: Preview / and Pages /oxbridge-vocab/ both work. */
export function publicAssetUrl(filename: string): string {
  return new URL(filename, document.baseURI).toString();
}

function releaseUrl(filename: string, releaseVersion?: string): string {
  const url = new URL(publicAssetUrl(`data/releases/${filename}`));
  if (releaseVersion) url.searchParams.set("v", releaseVersion);
  return url.toString();
}

async function fetchJson<T>(url: string, cache: RequestCache): Promise<T> {
  const response = await fetch(url, { cache });
  if (!response.ok) {
    throw new Error(`Release data could not be loaded (${response.status}).`);
  }
  return (await response.json()) as T;
}

export async function loadCatalogue(): Promise<ReleaseCatalogue> {
  const catalogue = await fetchJson<ReleaseCatalogue>(releaseUrl("catalog.json"), "no-store");
  if (catalogue.schemaVersion !== RELEASE_SCHEMA_VERSION || catalogue.collections.length !== 7) {
    throw new Error("The release catalogue has an unsupported format.");
  }
  return catalogue;
}

const MAX_CACHED_SEGMENTS = 4;
const segmentCache = new Map<string, Promise<SegmentRelease>>();
const segmentCacheKey = (filename: string, releaseVersion: string) =>
  JSON.stringify([releaseVersion, filename]);

/** @internal Evict a mismatched index/detail pair so a subsequent request can retry. */
export function invalidateSegment(filename: string, releaseVersion: string): void {
  segmentCache.delete(segmentCacheKey(filename, releaseVersion));
}

/**
 * Shared, bounded LRU cache for exercise, revision and lookup. Requests for the same
 * release + file share an in-flight promise. Network, JSON and schema failures are
 * removed (never cached as an empty segment), so retry needs no page refresh.
 * Existing release-schema/version guards are unchanged; lookup additionally validates
 * completeness against its catalogue and index. No browser storage or personal data.
 */
export function loadSegment(
  filename: string,
  releaseVersion: string,
): Promise<SegmentRelease> {
  const key = segmentCacheKey(filename, releaseVersion);
  const cached = segmentCache.get(key);
  if (cached) {
    segmentCache.delete(key);
    segmentCache.set(key, cached);
    return cached;
  }
  const promise = (async () => {
    const segment = await fetchJson<SegmentRelease>(releaseUrl(filename, releaseVersion), "default");
    if (segment.schemaVersion !== RELEASE_SCHEMA_VERSION || segment.releaseVersion !== releaseVersion) {
      throw new Error("The question data and catalogue versions do not match.");
    }
    return segment;
  })();
  segmentCache.set(key, promise);
  while (segmentCache.size > MAX_CACHED_SEGMENTS) {
    segmentCache.delete(segmentCache.keys().next().value!);
  }
  void promise.catch(() => {
    // An older evicted request must not remove a newer retry for the same key.
    if (segmentCache.get(key) === promise) segmentCache.delete(key);
  });
  return promise;
}
