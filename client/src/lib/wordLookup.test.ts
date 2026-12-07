import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReleaseCatalogue, ReleaseQuestion, SegmentRelease } from "@/types";
import { buildWordIndex, normaliseHeadword, validateWordIndex } from "@shared/wordIndex";
import { buildExampleSentence } from "./flashcards";

type Fixture = { catalogue: ReleaseCatalogue; releases: SegmentRelease[]; index: ReturnType<typeof buildWordIndex> };
function fixture(version = "20261115.1718"): Fixture {
  const words = [
    [["anchor", "anchor", "long-term", "o'clock", "artificial intelligence"], ["a", "the press", "abrupt"]],
    [["anchor", "arch", "an"], ["last", "last", "last", "last"]],
  ];
  const releases: SegmentRelease[] = [];
  const collections = words.map((halves, c) => {
    const id = c === 0 ? "ox5000-c1" : "cambridge-c2";
    let count = 0;
    const segments = halves.map((headwords, part) => {
      const segmentId = `${id}-p${part + 1}`;
      const questions: ReleaseQuestion[] = headwords.map(headword => {
        const answer = headword === "abrupt" ? "an abrupt" : headword;
        const distractors: [string, string, string] = ["wrong one", "wrong two", "wrong three"];
        return {
          id: `${id}-${String(++count).padStart(4, "0")}`, headword,
          partOfSpeech: headword === "anchor" && count === 2 ? "v" : "n",
          collectionId: id, segmentId, question: "They chose {BLANK} yesterday.", answer, distractors,
          definition: `傳統中文釋義 ${headword} ${count}`,
          optionDefinitions: { [answer]: `傳統中文釋義 ${headword} ${count}`, "wrong one": "一", "wrong two": "二", "wrong three": "三" },
        };
      });
      releases.push({ schemaVersion: 3, releaseVersion: version, collectionId: id, segmentId, questions });
      return {
        id: segmentId, label: part === 0 ? "First half" : "Second half",
        rangeStart: count - headwords.length + 1, rangeEnd: count,
        firstHeadword: headwords[0], lastHeadword: headwords.at(-1)!, availableCount: headwords.length,
        dataFile: `${segmentId}.json`,
      };
    }) as ReleaseCatalogue["collections"][number]["segments"];
    return { id, label: c === 0 ? "Oxford 5000 C1" : "Cambridge C2", cefrLevel: c === 0 ? "C1" : "C2", segments };
  });
  const catalogue: ReleaseCatalogue = {
    schemaVersion: 3, releaseVersion: version, generatedAtUtc: "2026-11-15T09:20:52+00:00",
    definitionLanguage: "zh-Hant", releasedQuestionCount: releases.reduce((sum, release) => sum + release.questions.length, 0), collections,
  };
  return { catalogue, releases, index: buildWordIndex(catalogue, releases) };
}
const jsonResponse = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
const badResponse = (status: number) => ({ ok: false, status, json: async () => ({}) }) as Response;
function mockReleaseFetch(fixtures: Fixture[]) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/lookup/")) {
      const found = fixtures.find(f => url.pathname.endsWith(`-${f.catalogue.releaseVersion}.json`));
      return found ? jsonResponse(found.index) : badResponse(404);
    }
    if (url.pathname.endsWith("/catalog.json")) return jsonResponse(fixtures[0].catalogue);
    const found = fixtures.find(f => f.catalogue.releaseVersion === url.searchParams.get("v"));
    const release = found?.releases.find(r => url.pathname.endsWith(`/${r.segmentId}.json`));
    return release ? jsonResponse(release) : badResponse(404);
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("document", { baseURI: "https://example.test/oxbridge-vocab/" });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function setup(data = fixture()) {
  const fetchMock = mockReleaseFetch([data]);
  vi.stubGlobal("fetch", fetchMock);
  const lookup = await import("./wordLookup");
  const index = await lookup.getWordIndex(data.catalogue);
  return { ...data, ...lookup, index, fetchMock };
}

describe("exact lookup and listed suggestions", () => {
  it("normalises case, whitespace and curly apostrophes, but not punctuation or separators", () => {
    expect(normaliseHeadword("  O’CLOCK \n")).toBe("o'clock");
    expect(normaliseHeadword("  ARTIFICIAL\t INTELLIGENCE ")).toBe("artificial intelligence");
    expect(normaliseHeadword("long‑term")).toBe("long-term");
    expect(normaliseHeadword("-anchor-")).toBe("-anchor-");
    expect(normaliseHeadword("o`clock")).toBe("o`clock");
    expect(normaliseHeadword("long term")).not.toBe(normaliseHeadword("long-term"));
  });
  it("returns all same-word senses with stable IDs and catalogue ordering", async () => {
    const { index, catalogue, lookupWord, fetchMock } = await setup();
    const result = await lookupWord(index, catalogue, "  ANCHOR ");
    expect(result.map(q => q.id)).toEqual(["ox5000-c1-0001", "ox5000-c1-0002", "cambridge-c2-0001"]);
    expect(result.map(q => q.list)).toEqual(["Oxford 5000", "Oxford 5000", "Cambridge C2"]);
    expect(result.map(q => q.level)).toEqual(["C1", "C1", "C2"]);
    expect(result.map(q => q.partOfSpeech)).toEqual(["n", "v", "n"]);
    expect(fetchMock).toHaveBeenCalledTimes(3); // Index and exactly two matched files.
  });
  it("keeps four duplicate senses in their released order", async () => {
    const { index, catalogue, lookupWord } = await setup();
    expect((await lookupWord(index, catalogue, "last")).map(q => q.id)).toEqual([
      "cambridge-c2-0004", "cambridge-c2-0005", "cambridge-c2-0006", "cambridge-c2-0007",
    ]);
  });
  it("supports curly apostrophes, multi-word entries and a non-breaking hyphen", async () => {
    const { index, catalogue, lookupWord } = await setup();
    expect((await lookupWord(index, catalogue, "O’CLOCK"))[0].headword).toBe("o'clock");
    expect((await lookupWord(index, catalogue, "  Artificial\n  intelligence  "))[0].headword).toBe("artificial intelligence");
    expect((await lookupWord(index, catalogue, "long‑term"))[0].headword).toBe("long-term");
  });
  it.each(["", "   ", "anchro", "anchors", "-anchor-", "anchor!", "long term", "o`clock", "oclock", "artificialintelligence"])("does not fuzzy-confirm %j or fetch detail files", async text => {
    const { index, catalogue, lookupWord, fetchMock } = await setup();
    expect(await lookupWord(index, catalogue, text)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("returns related listed prefixes, phrases and typo suggestions, at most six, deterministically", async () => {
    const { index, lookupSuggestions } = await setup();
    expect(lookupSuggestions(index, "an")).toEqual(["an", "anchor"]);
    expect(lookupSuggestions(index, "intell")).toEqual(["artificial intelligence"]);
    expect(lookupSuggestions(index, "anchro")).toContain("anchor");
    expect(lookupSuggestions(index, "long term")).toEqual(["long-term"]);
    expect(lookupSuggestions(index, "zzzzzzzz")).toEqual([]);
    expect(lookupSuggestions(index, "")).toEqual([]);
    expect(lookupSuggestions(index, "a").length).toBeLessThanOrEqual(6);
    expect(lookupSuggestions(index, "a")).toEqual(lookupSuggestions(index, "a"));
    const listed = new Set(fixture().releases.flatMap(r => r.questions.map(q => q.headword)));
    for (const text of ["a", "an", "anchro", "long term", "intell"]) {
      for (const word of lookupSuggestions(index, text)) expect(listed.has(word)).toBe(true);
    }
  });
  it("uses released Traditional Chinese definitions and the shared article/highlight helper", async () => {
    const { index, catalogue, releases, lookupWord } = await setup();
    for (const text of ["abrupt", "a", "the press"]) {
      const entry = (await lookupWord(index, catalogue, text))[0];
      const original = releases.flatMap(r => r.questions).find(q => q.id === entry.id)!;
      expect(entry.definition).toBe(original.definition);
      expect(entry.example).toEqual(buildExampleSentence(original));
      expect(entry.example.filter(part => part.highlight)).toHaveLength(1);
      expect(entry.example.map(part => part.text).join("")).toBe(original.question.replace("{BLANK}", original.answer));
    }
    const abrupt = (await lookupWord(index, catalogue, "abrupt"))[0];
    expect(abrupt.example.find(p => p.highlight)?.text).toBe("abrupt");
    expect(abrupt.example.some(p => !p.highlight && p.text.endsWith("an "))).toBe(true);
    expect((await lookupWord(index, catalogue, "the press"))[0].example.find(p => p.highlight)?.text).toBe("the press");
  });
  it("reads arbitrary published labels rather than inferring from collection IDs", async () => {
    const data = fixture();
    data.catalogue.collections[0].label = "Approved public vocabulary list";
    data.index = buildWordIndex(data.catalogue, data.releases);
    const { index, catalogue, lookupWord } = await setup(data);
    expect((await lookupWord(index, catalogue, "anchor"))[0].list).toBe("Approved public vocabulary list");
  });
});

describe("index validation, failures and cache isolation", () => {
  it("coalesces concurrent index and segment requests and reuses loadSegment for revision/exercise", async () => {
    const data = fixture();
    const fetchMock = mockReleaseFetch([data]);
    vi.stubGlobal("fetch", fetchMock);
    const { getWordIndex, lookupWord } = await import("./wordLookup");
    const [index, again] = await Promise.all([getWordIndex(data.catalogue), getWordIndex(data.catalogue)]);
    expect(index).toBe(again);
    const { loadSegment } = await import("./data");
    const [one, two] = await Promise.all([loadSegment("ox5000-c1-p1.json", data.catalogue.releaseVersion), loadSegment("ox5000-c1-p1.json", data.catalogue.releaseVersion)]);
    expect(one).toBe(two);
    await lookupWord(index, data.catalogue, "anchor");
    await lookupWord(index, data.catalogue, "anchor");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it.each(["HTTP", "JSON", "incomplete", "schema", "version", "language"])("retries after %s index failure instead of caching an empty result", async failure => {
    const data = fixture();
    const valid = mockReleaseFetch([data]);
    const broken = structuredClone(data.index);
    if (failure === "incomplete") broken.headwords.pop();
    if (failure === "schema") broken.schemaVersion = 99;
    if (failure === "version") broken.releaseVersion = "20261116.1718";
    if (failure === "language") (broken as { definitionLanguage: string }).definitionLanguage = "en";
    const fetchMock = vi.fn().mockImplementationOnce(async () => failure === "HTTP" ? badResponse(503) : failure === "JSON" ? { ok: true, json: async () => { throw new SyntaxError("bad JSON"); } } : jsonResponse(broken)).mockImplementation(valid);
    vi.stubGlobal("fetch", fetchMock);
    const { getWordIndex } = await import("./wordLookup");
    await expect(getWordIndex(data.catalogue)).rejects.toThrow();
    expect((await getWordIndex(data.catalogue)).releasedQuestionCount).toBe(data.catalogue.releasedQuestionCount);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each(["HTTP", "JSON", "schema", "version", "count", "classification", "headword", "definition", "blank", "POS"])("retries after %s detail failure instead of a false miss", async failure => {
    const { index, catalogue, releases, lookupWord, fetchMock } = await setup();
    const broken = structuredClone(releases[0]);
    if (failure === "schema") broken.schemaVersion = 99;
    if (failure === "version") broken.releaseVersion = "20261116.1718";
    if (failure === "count") broken.questions.pop();
    if (failure === "classification") broken.collectionId = "wrong";
    if (failure === "headword") broken.questions[1].headword = "renamed";
    if (failure === "definition") broken.questions[0].definition = "";
    if (failure === "blank") broken.questions[0].question = "Missing gap.";
    if (failure === "POS") broken.questions[0].partOfSpeech = "";
    fetchMock.mockImplementationOnce(async () => failure === "HTTP" ? badResponse(500) : failure === "JSON" ? { ok: true, json: async () => { throw new SyntaxError("bad JSON"); } } as Response : jsonResponse(broken));
    await expect(lookupWord(index, catalogue, "o'clock")).rejects.toThrow();
    expect((await lookupWord(index, catalogue, "o'clock"))[0].headword).toBe("o'clock");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("rejects a different release catalogue even for an absent word", async () => {
    const { index, lookupWord, fetchMock } = await setup();
    await expect(lookupWord(index, fixture("20261116.1718").catalogue, "not listed")).rejects.toThrow(/do not match/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("isolates same filenames across releases", async () => {
    const oldData = fixture();
    const newData = fixture("20261116.1718");
    newData.releases[0].questions[0].definition = "新版本中文釋義";
    newData.releases[0].questions[0].optionDefinitions.anchor = "新版本中文釋義";
    newData.index = buildWordIndex(newData.catalogue, newData.releases);
    const fetchMock = mockReleaseFetch([oldData, newData]);
    vi.stubGlobal("fetch", fetchMock);
    const { getWordIndex, lookupWord } = await import("./wordLookup");
    const oldIndex = await getWordIndex(oldData.catalogue);
    const newIndex = await getWordIndex(newData.catalogue);
    expect(oldIndex).not.toBe(newIndex);
    expect((await lookupWord(oldIndex, oldData.catalogue, "anchor"))[0].definition).not.toBe("新版本中文釋義");
    expect((await lookupWord(newIndex, newData.catalogue, "anchor"))[0].definition).toBe("新版本中文釋義");
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
  it("binds catalogue counts, labels, language and segment filenames, not just version", () => {
    const data = fixture();
    for (const mutate of [
      (c: ReleaseCatalogue) => { c.releasedQuestionCount--; },
      (c: ReleaseCatalogue) => { c.collections[0].label = "Other list"; },
      (c: ReleaseCatalogue) => { c.collections[0].segments[0].dataFile = "other.json"; },
      (c: ReleaseCatalogue) => { (c as { definitionLanguage: string }).definitionLanguage = "en"; },
    ]) {
      const catalogue = structuredClone(data.catalogue);
      mutate(catalogue);
      expect(() => validateWordIndex(data.index, catalogue)).toThrow();
    }
  });
  it("rejects invalid index offsets, duplicate coverage, omissions and reordered senses", () => {
    const data = fixture();
    for (const mutate of [
      (i: Fixture["index"]) => { i.headwords[0][1][0][1] = -1; },
      (i: Fixture["index"]) => { i.headwords[0][1][0][0] = 99; },
      (i: Fixture["index"]) => { i.headwords[0][1].push(i.headwords[0][1][0]); },
      (i: Fixture["index"]) => { i.headwords[0][1].pop(); },
      (i: Fixture["index"]) => { i.headwords[0][1].reverse(); },
      (i: Fixture["index"]) => { i.headwords.reverse(); },
      (i: Fixture["index"]) => { i.headwords.push(i.headwords[0]); },
    ]) {
      const index = structuredClone(data.index);
      mutate(index);
      expect(() => validateWordIndex(index, data.catalogue)).toThrow();
    }
  });
  it("rejects missing files and global duplicate IDs during generation", () => {
    const data = fixture();
    expect(() => buildWordIndex(data.catalogue, data.releases.slice(1))).toThrow(/missing linked segment/);
    const broken = structuredClone(data.releases);
    broken[2].questions[0].id = broken[0].questions[0].id;
    expect(() => buildWordIndex(data.catalogue, broken)).toThrow(/duplicate released ID/);
  });
  it("rejects invalid catalogues asynchronously before any network request", async () => {
    const data = fixture();
    data.catalogue.collections[0].segments[0].dataFile = "../private.json";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { getWordIndex } = await import("./wordLookup");
    await expect(getWordIndex(data.catalogue)).rejects.toThrow(/unsafe segment filename/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects fabricated index objects rather than claiming absence", async () => {
    const { index, catalogue, lookupWord, lookupSuggestions } = await setup();
    await expect(lookupWord({ ...index }, catalogue, "absent")).rejects.toThrow(/not been validated/);
    expect(() => lookupSuggestions({ ...index }, "an")).toThrow(/not been validated/);
  });
  it("bounds the release-index cache to two entries", async () => {
    const data = [fixture(), fixture("20261116.1718"), fixture("20261117.1718")];
    const fetchMock = mockReleaseFetch(data);
    vi.stubGlobal("fetch", fetchMock);
    const { getWordIndex } = await import("./wordLookup");
    for (const f of data) await getWordIndex(f.catalogue);
    await getWordIndex(data[0].catalogue);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
  it("bounds the shared segment cache to four entries with LRU reuse", async () => {
    const data = [fixture(), fixture("20261116.1718")];
    const fetchMock = mockReleaseFetch(data);
    vi.stubGlobal("fetch", fetchMock);
    const { loadSegment } = await import("./data");
    for (const release of data[0].releases) await loadSegment(`${release.segmentId}.json`, data[0].catalogue.releaseVersion);
    await loadSegment(`${data[0].releases[0].segmentId}.json`, data[0].catalogue.releaseVersion); // promote oldest
    await loadSegment(`${data[1].releases[0].segmentId}.json`, data[1].catalogue.releaseVersion); // evict original second
    await loadSegment(`${data[0].releases[0].segmentId}.json`, data[0].catalogue.releaseVersion);
    await loadSegment(`${data[0].releases[1].segmentId}.json`, data[0].catalogue.releaseVersion);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
  it.each(["https://example.test/", "https://example.test/oxbridge-vocab/", "https://example.test/oxbridge-vocab/index.html#lookup"])("preserves document-relative index and release URLs for %s", async baseURI => {
    vi.stubGlobal("document", { baseURI });
    const { index, catalogue, lookupWord, fetchMock } = await setup();
    await lookupWord(index, catalogue, "o'clock");
    const base = new URL(".", baseURI).toString();
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${base}lookup/word-index-v1-${catalogue.releaseVersion}.json`);
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${base}data/releases/ox5000-c1-p1.json?v=${catalogue.releaseVersion}`);
  });
});

describe("complete real-catalogue parity", () => {
  const releaseRoot = resolve(process.cwd(), "client/public/data/releases");
  const catalogue = JSON.parse(readFileSync(resolve(releaseRoot, "catalog.json"), "utf8")) as ReleaseCatalogue;
  const releases = catalogue.collections.flatMap(collection => collection.segments.map(segment => JSON.parse(readFileSync(resolve(releaseRoot, segment.dataFile), "utf8")) as SegmentRelease));
  const indexData = buildWordIndex(catalogue, releases);
  const allQuestions = releases.flatMap(release => release.questions);
  const grouped = new Map<string, ReleaseQuestion[]>();
  for (const question of allQuestions) {
    const key = normaliseHeadword(question.headword);
    grouped.set(key, [...(grouped.get(key) ?? []), question]);
  }
  it("indexes every real sense and returns only source fields, IDs and exact examples", async () => {
    const data = { catalogue, releases, index: indexData };
    vi.stubGlobal("fetch", mockReleaseFetch([data]));
    const { getWordIndex, lookupWord, lookupSuggestions } = await import("./wordLookup");
    const index = await getWordIndex(catalogue);
    expect(index.releasedQuestionCount).toBe(allQuestions.length);
    expect(index.headwordCount).toBe(grouped.size);
    const returnedIds: string[] = [];
    for (const [key, original] of grouped) {
      const entries = await lookupWord(index, catalogue, key.toUpperCase());
      expect(entries.map(entry => entry.id)).toEqual(original.map(question => question.id));
      entries.forEach((entry, i) => {
        const question = original[i];
        expect(entry.headword).toBe(question.headword);
        expect(entry.partOfSpeech).toBe(question.partOfSpeech);
        expect(entry.definition).toBe(question.definition);
        expect(entry.example).toEqual(buildExampleSentence(question));
        expect(entry.example.filter(part => part.highlight)).toHaveLength(1);
        expect(entry.example.map(part => part.text).join("")).toBe(question.question.replace("{BLANK}", question.answer));
        expect(entry.example.find(part => part.highlight)?.text.trim()).not.toBe("");
        returnedIds.push(entry.id);
      });
    }
    expect(returnedIds).toHaveLength(catalogue.releasedQuestionCount);
    expect(new Set(returnedIds)).toEqual(new Set(allQuestions.map(question => question.id)));
    expect((await lookupWord(index, catalogue, "anchor")).map(entry => entry.id)).toEqual(["ox5000-c1-0072", "cambridge-c2-0010"]);
    expect(await lookupWord(index, catalogue, "-anchor-")).toEqual([]);
    expect((await lookupWord(index, catalogue, "O’CLOCK"))[0].headword).toBe("o'clock");
    expect((await lookupWord(index, catalogue, "artificial\t intelligence"))[0].headword).toBe("artificial intelligence");
    expect((await lookupWord(index, catalogue, "abrupt"))[0].example.find(part => part.highlight)?.text).toBe("abrupt");
    expect(lookupSuggestions(index, "anchro")).toContain("anchor");
    expect(lookupSuggestions(index, "long term")).toContain("long-term");
    expect(lookupSuggestions(index, "a")).toHaveLength(6);
    const json = JSON.stringify(indexData);
    expect(json).not.toMatch(/"(?:optionDefinitions|partOfSpeech|definition|question|answer)":/);
    console.log(JSON.stringify({ releaseVersion: catalogue.releaseVersion, segments: releases.length, senses: allQuestions.length, normalisedHeadwords: grouped.size, indexBytes: Buffer.byteLength(json), gzipBytes: gzipSync(json).length, originalReleaseBytes: ["catalog.json", ...catalogue.collections.flatMap(c => c.segments.map(s => s.dataFile))].reduce((sum, file) => sum + Buffer.byteLength(readFileSync(resolve(releaseRoot, file))), 0) }));
  }, 120_000);
});
