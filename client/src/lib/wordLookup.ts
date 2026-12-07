/** Exact, source-grounded vocabulary lookup. No personal data or browser storage. */
import type { ReleaseCatalogue, SegmentRelease } from "@/types";
import {
  catalogueKey,
  catalogueSegments,
  normaliseHeadword,
  validateCataloguedSegment,
  validateWordIndex,
  wordIndexAssetPath,
  type WordIndexData,
  type WordLocator,
} from "@shared/wordIndex";
import { invalidateSegment, loadSegment, publicAssetUrl } from "./data";
import { buildExampleSentence, type SentencePart } from "./flashcards";

export type { SentencePart } from "./flashcards";

/** Every field is copied from a released sense or its catalogue label. */
export type LookupEntry = {
  id: string;
  headword: string;
  list: string;
  level: string;
  partOfSpeech: string;
  definition: string;
  example: SentencePart[];
};

/** Opaque validated index. Obtain it with getWordIndex; do not construct it manually. */
export interface WordIndex {
  readonly releaseVersion: string;
  readonly definitionLanguage: "zh-Hant";
  readonly releasedQuestionCount: number;
  readonly headwordCount: number;
}

type Suggestion = { headword: string; key: string; relatedKey: string; order: number };
type PreparedIndex = {
  catalogueKey: string;
  exact: Map<string, WordLocator[]>;
  suggestions: Suggestion[];
  /** Position-indexed literal headwords validate all details in any matched segment. */
  segmentHeadwords: string[][];
  /** Weak references retain no evicted segment payloads; scoped to this exact index. */
  validatedSegments: WeakSet<SegmentRelease>[];
};
const prepared = new WeakMap<WordIndex, PreparedIndex>();
const indexCache = new Map<string, Promise<WordIndex>>();
const MAX_CACHED_INDICES = 2;
const separatorVariant = (key: string) => key.replace(/-/g, " ").replace(/\s+/g, " ");

function compile(data: WordIndexData, catalogue: ReleaseCatalogue): WordIndex {
  const exact = new Map<string, WordLocator[]>();
  const suggestions: Suggestion[] = [];
  const segmentHeadwords = catalogueSegments(catalogue).map(({ segment }) => new Array<string>(segment.availableCount));
  data.headwords.forEach(([headword, locators], order) => {
    const key = normaliseHeadword(headword);
    const existing = exact.get(key);
    if (!existing) suggestions.push({ headword, key, relatedKey: separatorVariant(key), order });
    exact.set(key, [...(existing ?? []), ...locators]);
    for (const [segment, offset] of locators) segmentHeadwords[segment][offset] = headword;
  });
  exact.forEach(senses => senses.sort(([as, ao], [bs, bo]) => as - bs || ao - bo));
  const index: WordIndex = Object.freeze({
    releaseVersion: data.releaseVersion,
    definitionLanguage: data.definitionLanguage,
    releasedQuestionCount: data.releasedQuestionCount,
    headwordCount: exact.size,
  });
  prepared.set(index, { catalogueKey: data.catalogueKey, exact, suggestions, segmentHeadwords,
    validatedSegments: segmentHeadwords.map(() => new WeakSet<SegmentRelease>()),
  });
  return index;
}

function getPrepared(index: WordIndex): PreparedIndex {
  const value = prepared.get(index);
  if (!value) throw new Error("The vocabulary index has not been validated; please reload it.");
  return value;
}

/**
 * On-demand fetch of the build/dev generated, versioned headword index (no definitions).
 * Validates release, language, ordered catalogue metadata and every indexed offset before
 * allowing absence to be confirmed. Two release-specific promises are cached in memory;
 * failed HTTP/JSON/validation loads are removed so the next call retries.
 */
export function getWordIndex(catalogue: ReleaseCatalogue): Promise<WordIndex> {
  // Return contract is always a Promise, including malformed catalogue failures.
  return (async () => {
    const key = catalogueKey(catalogue);
    const existing = indexCache.get(key);
    if (existing) {
      indexCache.delete(key);
      indexCache.set(key, existing);
      return existing;
    }
    const pending = (async () => {
      const response = await fetch(publicAssetUrl(wordIndexAssetPath(catalogue.releaseVersion)), { cache: "no-cache" });
      if (!response.ok) throw new Error(`Vocabulary index could not be loaded (${response.status}); please retry.`);
      const data: unknown = await response.json();
      validateWordIndex(data, catalogue);
      return compile(data, catalogue);
    })();
    indexCache.set(key, pending);
    while (indexCache.size > MAX_CACHED_INDICES) indexCache.delete(indexCache.keys().next().value!);
    void pending.catch(() => { if (indexCache.get(key) === pending) indexCache.delete(key); });
    return pending;
  })();
}

/** Bounded optimal-string-alignment distance includes common adjacent transpositions. */
function typoDistance(left: string, right: string, maximum: number): number {
  if (Math.abs(left.length - right.length) > maximum) return maximum + 1;
  let previousPrevious: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    let minimum = i;
    for (let j = 1; j <= right.length; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        current[j] = Math.min(current[j], previousPrevious[j - 2] + 1);
      }
      minimum = Math.min(minimum, current[j]);
    }
    if (minimum > maximum) return maximum + 1;
    previousPrevious = previous;
    previous = current;
  }
  return previous[right.length];
}

/**
 * At most six listed headwords, deterministically ranked: exact spelling, hyphen/space
 * alternatives, full-headword prefixes, then word-prefixes in phrases. For an exact miss,
 * conservative edit-distance suggestions fill remaining slots (including transpositions).
 * Suggestions never confirm membership, invent spellings, or expose unrelated defaults.
 */
export function lookupSuggestions(index: WordIndex, text: string): string[] {
  const source = getPrepared(index);
  const key = normaliseHeadword(text);
  if (!key || key.length > 128) return [];
  const related = separatorVariant(key);
  const isExact = source.exact.has(key);
  const threshold = key.length >= 7 ? 2 : key.length >= 3 ? 1 : 0;
  const ranked: { suggestion: Suggestion; rank: number; distance: number }[] = [];
  for (const suggestion of source.suggestions) {
    let rank = -1;
    let distance = 0;
    if (suggestion.key === key) rank = 0;
    else if (suggestion.relatedKey === related) rank = 1;
    else if (suggestion.key.startsWith(key) || suggestion.relatedKey.startsWith(related)) rank = 2;
    else if (suggestion.relatedKey.split(" ").some(word => word.startsWith(related))) rank = 3;
    else if (!isExact && threshold > 0) {
      distance = typoDistance(key, suggestion.key, threshold);
      if (distance <= threshold) rank = 4;
    }
    if (rank >= 0) ranked.push({ suggestion, rank, distance });
  }
  return ranked.sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.suggestion.order - b.suggestion.order)
    .slice(0, 6).map(item => item.suggestion.headword);
}

/** Catalogue labels are authoritative; strip only a separately supplied trailing level. */
function listLabel(label: string, level: string): string {
  const trimmed = label.trim();
  const suffix = ` ${level}`;
  // "Cambridge C2" is the published name; never invent "Proficiency" metadata.
  if (/^Oxford\s+(3000|5000)\s/i.test(trimmed) && trimmed.endsWith(suffix)) return trimmed.slice(0, -suffix.length);
  return trimmed;
}

/**
 * Exact listed headword only (case/whitespace/typographic apostrophe or hyphen variants).
 * Misses return [] without loading segments. Hits load only matching files through the
 * shared release+file cache, validate their entire headword coverage, and preserve every
 * sense and stable ID in catalogue order. Examples reuse the existing article/highlight
 * helper and stored answer, never authored text. Failed details throw, not false misses.
 */
export async function lookupWord(index: WordIndex, catalogue: ReleaseCatalogue, text: string): Promise<LookupEntry[]> {
  const source = getPrepared(index);
  if (source.catalogueKey !== catalogueKey(catalogue)) throw new Error("The vocabulary index and catalogue do not match; please reload the index.");
  const locators = source.exact.get(normaliseHeadword(text));
  if (!locators) return [];
  const descriptors = catalogueSegments(catalogue);
  const numbers = Array.from(new Set(locators.map(([segment]) => segment)));
  const releases = new Map(await Promise.all(numbers.map(async number => {
    const { segment } = descriptors[number];
    const release = await loadSegment(segment.dataFile, catalogue.releaseVersion);
    if (!source.validatedSegments[number].has(release)) {
      try {
        validateCataloguedSegment(release, catalogue, number);
        if (release.questions.some((question, offset) => question.headword !== source.segmentHeadwords[number][offset])) {
          throw new Error("The vocabulary index and segment headwords do not match; please retry.");
        }
        source.validatedSegments[number].add(release);
      } catch (error) {
        invalidateSegment(segment.dataFile, catalogue.releaseVersion);
        throw error;
      }
    }
    return [number, release] as const;
  })));
  const seenIds = new Set<string>();
  return locators.map(([number, offset]) => {
    const question = releases.get(number)!.questions[offset];
    if (seenIds.has(question.id)) {
      for (const matched of numbers) invalidateSegment(descriptors[matched].segment.dataFile, catalogue.releaseVersion);
      throw new Error("Duplicate vocabulary sense IDs were loaded; please retry.");
    }
    seenIds.add(question.id);
    const { collection } = descriptors[number];
    return {
      id: question.id,
      headword: question.headword,
      list: listLabel(collection.label, collection.cefrLevel),
      level: collection.cefrLevel,
      partOfSpeech: question.partOfSpeech,
      definition: question.definition,
      example: buildExampleSentence(question),
    };
  });
}
