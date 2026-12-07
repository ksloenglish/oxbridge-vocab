import type {
  ReleaseCatalogue,
  ReleaseQuestion,
  SegmentRelease,
} from "../client/src/types";

/** Public release schema, independent of lookup and saved-exercise schemas. */
export const RELEASE_SCHEMA_VERSION = 3;
export const WORD_INDEX_SCHEMA_VERSION = 1;

/** A locator retains every sense without repeating definitions, examples, or stable IDs. */
export type WordLocator = [segment: number, offset: number];
export interface WordIndexData {
  schemaVersion: number;
  releaseSchemaVersion: number;
  releaseVersion: string;
  definitionLanguage: "zh-Hant";
  releasedQuestionCount: number;
  /** Exact ordered catalogue metadata, not a collision-prone hash. */
  catalogueKey: string;
  headwords: [headword: string, senses: WordLocator[]][];
}

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Vocabulary lookup data is invalid: ${message}.`);
}
function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only orthographic equivalents are exact matches: no stemming or fuzzy membership.
 * Typographic hyphens become ASCII hyphens; spaces and hyphens remain distinct.
 * Apostrophes remain significant; curly/modifier apostrophes become straight ones.
 */
export function normaliseHeadword(text: string): string {
  return text.normalize("NFC").toLowerCase()
    .replace(/[\u2018\u2019\u02bc\uff07]/g, "'")
    .replace(/[\u2010\u2011\ufe63\uff0d]/g, "-")
    .replace(/\s+/g, " ").trim();
}

/** Validate before fetching or confirming absence; never accept a partial catalogue. */
export function validateCatalogue(value: unknown): asserts value is ReleaseCatalogue {
  requireValid(record(value), "catalogue must be an object");
  requireValid(value.schemaVersion === RELEASE_SCHEMA_VERSION, "unsupported release schema");
  requireValid(typeof value.releaseVersion === "string" && /^\d{8}\.\d{4}$/.test(value.releaseVersion), "release version");
  requireValid(nonempty(value.generatedAtUtc), "catalogue generation time");
  requireValid(value.definitionLanguage === "zh-Hant", "definition language must be zh-Hant");
  requireValid(Number.isSafeInteger(value.releasedQuestionCount) && Number(value.releasedQuestionCount) > 0, "released count");
  requireValid(Array.isArray(value.collections) && value.collections.length > 0, "collections");
  const collections = new Set<string>();
  const segments = new Set<string>();
  const files = new Set<string>();
  let total = 0;
  for (const collection of value.collections) {
    requireValid(record(collection) && nonempty(collection.id) && nonempty(collection.label) && nonempty(collection.cefrLevel), "collection metadata");
    requireValid(!collections.has(collection.id), "duplicate collection");
    collections.add(collection.id);
    requireValid(Array.isArray(collection.segments) && collection.segments.length === 2, "collection segments");
    for (const segment of collection.segments) {
      requireValid(record(segment) && nonempty(segment.id) && nonempty(segment.label), "segment metadata");
      requireValid(nonempty(segment.dataFile) && /^[a-z0-9][a-z0-9-]*\.json$/.test(segment.dataFile) && segment.dataFile !== "catalog.json", "unsafe segment filename");
      requireValid(!segments.has(segment.id) && !files.has(segment.dataFile), "duplicate segment or file");
      segments.add(segment.id);
      files.add(segment.dataFile);
      requireValid(Number.isSafeInteger(segment.availableCount) && Number(segment.availableCount) > 0, "segment count");
      requireValid(Number.isSafeInteger(segment.rangeStart) && Number(segment.rangeStart) > 0 && Number.isSafeInteger(segment.rangeEnd) && Number(segment.rangeEnd) >= Number(segment.rangeStart), "segment range");
      requireValid(nonempty(segment.firstHeadword) && nonempty(segment.lastHeadword), "segment endpoints");
      total += Number(segment.availableCount);
    }
  }
  requireValid(total === value.releasedQuestionCount, "catalogue total does not cover every segment");
}

/** Catalogue order is the lookup result order, independent of network completion order. */
export function catalogueSegments(catalogue: ReleaseCatalogue) {
  return catalogue.collections.flatMap(collection =>
    collection.segments.map(segment => ({ collection, segment })),
  );
}

export function catalogueKey(catalogue: ReleaseCatalogue): string {
  validateCatalogue(catalogue);
  return JSON.stringify([
    catalogue.schemaVersion, catalogue.releaseVersion, catalogue.generatedAtUtc,
    catalogue.definitionLanguage, catalogue.releasedQuestionCount,
    catalogue.collections.map(collection => [
      collection.id, collection.label, collection.cefrLevel,
      collection.segments.map(segment => [segment.id, segment.label, segment.dataFile,
        segment.availableCount, segment.rangeStart, segment.rangeEnd,
        segment.firstHeadword, segment.lastHeadword]),
    ]),
  ]);
}

export function wordIndexAssetPath(releaseVersion: string): string {
  requireValid(/^\d{8}\.\d{4}$/.test(releaseVersion), "release version");
  return `lookup/word-index-v${WORD_INDEX_SCHEMA_VERSION}-${releaseVersion}.json`;
}

const QUESTION_KEYS = ["id", "headword", "partOfSpeech", "collectionId", "segmentId", "question", "answer", "distractors", "definition", "optionDefinitions"].sort();

/** Validate the public fields used by all consumers, without rewriting released values. */
export function validateSegment(value: unknown, releaseVersion: string): asserts value is SegmentRelease {
  requireValid(record(value) && value.schemaVersion === RELEASE_SCHEMA_VERSION && value.releaseVersion === releaseVersion, "segment and catalogue versions do not match");
  requireValid(nonempty(value.collectionId) && nonempty(value.segmentId) && Array.isArray(value.questions) && value.questions.length > 0, "segment classification or questions");
  const ids = new Set<string>();
  for (const question of value.questions) {
    requireValid(record(question) && JSON.stringify(Object.keys(question).sort()) === JSON.stringify(QUESTION_KEYS), "public question fields");
    for (const key of ["id", "headword", "partOfSpeech", "question", "answer", "definition"]) {
      requireValid(nonempty(question[key]), `missing ${key}`);
    }
    requireValid(nonempty(question.id) && !ids.has(question.id), "duplicate question ID");
    ids.add(question.id);
    requireValid(question.collectionId === value.collectionId && question.segmentId === value.segmentId, "question classification");
    requireValid(typeof question.question === "string" && question.question.split("{BLANK}").length === 2, "exactly one sentence blank is required");
    requireValid(Array.isArray(question.distractors) && question.distractors.length === 3 && question.distractors.every(nonempty), "three distractors are required");
    const options = [question.answer as string, ...question.distractors as string[]];
    requireValid(new Set(options.map(option => option.trim().toLowerCase())).size === 4, "duplicate visible options");
    requireValid(record(question.optionDefinitions) && Object.keys(question.optionDefinitions).length === 4 && options.every(option => nonempty((question.optionDefinitions as Record<string, unknown>)[option])), "option definitions");
    requireValid(question.optionDefinitions[question.answer as string] === question.definition, "answer definition mismatch");
  }
}

export function validateCataloguedSegment(
  value: unknown,
  catalogue: ReleaseCatalogue,
  segmentNumber: number,
): asserts value is SegmentRelease {
  validateSegment(value, catalogue.releaseVersion);
  const descriptor = catalogueSegments(catalogue)[segmentNumber];
  requireValid(descriptor && value.collectionId === descriptor.collection.id && value.segmentId === descriptor.segment.id, "wrong segment identity");
  requireValid(value.questions.length === descriptor.segment.availableCount, "incomplete segment");
  requireValid(value.questions[0].headword === descriptor.segment.firstHeadword && value.questions.at(-1)?.headword === descriptor.segment.lastHeadword, "segment endpoints differ from catalogue");
}

/** Build from every linked public file. Missing files, counts or IDs fail the whole index. */
export function buildWordIndex(catalogue: ReleaseCatalogue, releases: readonly SegmentRelease[]): WordIndexData {
  const key = catalogueKey(catalogue);
  const descriptors = catalogueSegments(catalogue);
  requireValid(releases.length === descriptors.length, "missing linked segment");
  const seenIds = new Set<string>();
  const groups = new Map<string, WordLocator[]>();
  releases.forEach((release, segmentNumber) => {
    validateCataloguedSegment(release, catalogue, segmentNumber);
    release.questions.forEach((question: ReleaseQuestion, offset: number) => {
      requireValid(!seenIds.has(question.id), "duplicate released ID across segments");
      seenIds.add(question.id);
      const senses = groups.get(question.headword) ?? [];
      senses.push([segmentNumber, offset]);
      groups.set(question.headword, senses);
    });
  });
  const data: WordIndexData = {
    schemaVersion: WORD_INDEX_SCHEMA_VERSION,
    releaseSchemaVersion: catalogue.schemaVersion,
    releaseVersion: catalogue.releaseVersion,
    definitionLanguage: catalogue.definitionLanguage,
    releasedQuestionCount: catalogue.releasedQuestionCount,
    catalogueKey: key,
    headwords: Array.from(groups),
  };
  validateWordIndex(data, catalogue);
  return data;
}

/** Prove every segment offset is indexed exactly once, not just a plausible total. */
export function validateWordIndex(value: unknown, catalogue: ReleaseCatalogue): asserts value is WordIndexData {
  const key = catalogueKey(catalogue);
  requireValid(record(value) && value.schemaVersion === WORD_INDEX_SCHEMA_VERSION && value.releaseSchemaVersion === catalogue.schemaVersion && value.releaseVersion === catalogue.releaseVersion, "unsupported or stale index");
  requireValid(value.definitionLanguage === catalogue.definitionLanguage && value.releasedQuestionCount === catalogue.releasedQuestionCount && value.catalogueKey === key, "index catalogue binding");
  requireValid(Array.isArray(value.headwords) && value.headwords.length > 0, "index headwords");
  const rows = value.headwords;
  const descriptors = catalogueSegments(catalogue);
  const coverage = descriptors.map(({ segment }) => new Uint8Array(segment.availableCount));
  const headwords = new Set<string>();
  let total = 0;
  let previousFirst = -1;
  const segmentStarts = descriptors.map((_, i) => descriptors.slice(0, i).reduce((sum, item) => sum + item.segment.availableCount, 0));
  for (const row of value.headwords) {
    requireValid(Array.isArray(row) && row.length === 2 && nonempty(row[0]) && normaliseHeadword(row[0]).length > 0 && !headwords.has(row[0]), "duplicate or invalid headword");
    headwords.add(row[0]);
    requireValid(Array.isArray(row[1]) && row[1].length > 0, "missing headword senses");
    let previous = -1;
    for (const locator of row[1]) {
      requireValid(Array.isArray(locator) && locator.length === 2 && Number.isSafeInteger(locator[0]) && Number.isSafeInteger(locator[1]), "invalid sense locator");
      const [segmentNumber, offset] = locator;
      requireValid(segmentNumber >= 0 && segmentNumber < coverage.length && offset >= 0 && offset < coverage[segmentNumber].length, "out-of-range sense locator");
      requireValid(coverage[segmentNumber][offset] === 0, "duplicate indexed sense");
      coverage[segmentNumber][offset] = 1;
      const position = segmentStarts[segmentNumber] + offset;
      requireValid(position > previous, "sense order is not catalogue order");
      if (previous === -1) {
        requireValid(position > previousFirst, "headword order is not catalogue order");
        previousFirst = position;
      }
      previous = position;
      total++;
    }
  }
  requireValid(total === catalogue.releasedQuestionCount && coverage.every(segment => segment.every(Boolean)), "incomplete headword index");
  descriptors.forEach(({ segment }, number) => {
    const first = rows.find((row: [string, WordLocator[]]) => row[1].some(([s, offset]) => s === number && offset === 0));
    const last = rows.find((row: [string, WordLocator[]]) => row[1].some(([s, offset]) => s === number && offset === segment.availableCount - 1));
    requireValid(first?.[0] === segment.firstHeadword && last?.[0] === segment.lastHeadword, "index endpoints differ from catalogue");
  });
}
