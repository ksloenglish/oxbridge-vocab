import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SENTENCE_BLANK,
  buildBlankedSentence,
  buildExampleSentence,
  formatDueDay,
  getCardChip,
  getCardSourceLabel,
  getRevisionSegments,
} from "./flashcards";
import { dayNumber } from "./flashcardSchedule";
import {
  readSetupPreference,
  resolveSetupPreference,
  writeSetupPreference,
} from "./setupPreference";
import type { ReleaseCatalogue, ReleaseQuestion, SegmentRelease } from "@/types";

const releaseRoot = resolve(process.cwd(), "client/public/data/releases");
const catalogue = JSON.parse(
  readFileSync(resolve(releaseRoot, "catalog.json"), "utf8"),
) as ReleaseCatalogue;
const releases = catalogue.collections.flatMap(collection =>
  collection.segments.map(
    segment =>
      JSON.parse(
        readFileSync(resolve(releaseRoot, segment.dataFile), "utf8"),
      ) as SegmentRelease,
  ),
);
const allQuestions = releases.flatMap(release => release.questions);
const byId = new Map(allQuestions.map(question => [question.id, question]));
const find = (id: string) => byId.get(id) as ReleaseQuestion;

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

describe("flash-card example sentences", () => {
  it("rebuilds every released sentence exactly, with one non-empty highlight", () => {
    expect(allQuestions).toHaveLength(catalogue.releasedQuestionCount);
    for (const question of allQuestions) {
      const parts = buildExampleSentence(question);
      expect(parts.map(part => part.text).join("")).toBe(
        question.question.replace("{BLANK}", question.answer),
      );
      const highlighted = parts.filter(part => part.highlight);
      expect(highlighted).toHaveLength(1);
      expect(highlighted[0].text.trim()).not.toBe("");
      expect(question.answer.endsWith(highlighted[0].text)).toBe(true);
    }
  });

  it("highlights the inserted form, including inflections", () => {
    const arched = buildExampleSentence(find("cambridge-c2-0017"));
    expect(arched.find(part => part.highlight)?.text).toBe("arched");
    const taught = buildExampleSentence(find("ox3000-a1-0872"));
    expect(taught.find(part => part.highlight)?.text).toBe("taught");
  });

  it("leaves a grammatical leading article outside the highlight", () => {
    const abrupt = buildExampleSentence(find("cambridge-c2-0001"));
    expect(abrupt.find(part => part.highlight)?.text).toBe("abrupt");
    expect(abrupt.some(part => !part.highlight && part.text.endsWith("an "))).toBe(
      true,
    );
    const sentenceStart = allQuestions.find(
      question =>
        question.question.startsWith("{BLANK}") && /^An /.test(question.answer),
    ) as ReleaseQuestion;
    const parts = buildExampleSentence(sentenceStart);
    expect(parts[0]).toEqual({ text: "An ", highlight: false });
  });

  it("keeps an article that belongs to the headword itself", () => {
    const parts = buildExampleSentence({
      headword: "a",
      answer: "a",
      question: "There is {BLANK} cat.",
    });
    expect(parts.find(part => part.highlight)?.text).toBe("a");
    const phrase = buildExampleSentence({
      headword: "the press",
      answer: "the press",
      question: "She spoke to {BLANK}.",
    });
    expect(phrase.find(part => part.highlight)?.text).toBe("the press");
  });
});

describe("flash-card source labels and ranges", () => {
  it("names the Oxford list only for the two B2 collections", () => {
    const labels = Object.fromEntries(
      catalogue.collections.map(item => [item.id, getCardSourceLabel(item)]),
    );
    expect(labels).toEqual({
      "ox3000-a1": null,
      "ox3000-a2": null,
      "ox3000-b1": null,
      "ox3000-b2": "Oxford 3000",
      "ox5000-b2": "Oxford 5000",
      "ox5000-c1": null,
      "cambridge-c2": null,
    });
  });

  it("uses the selected half, or both halves in order for Full list", () => {
    for (const collection of catalogue.collections) {
      const [first, second] = collection.segments;
      expect(getRevisionSegments(collection, first.id)).toEqual([first]);
      expect(getRevisionSegments(collection, second.id)).toEqual([second]);
      expect(getRevisionSegments(collection, "full")).toEqual([first, second]);
    }
  });

  it("released files are in ID order and match catalogue counts", () => {
    for (const collection of catalogue.collections) {
      for (const segment of collection.segments) {
        const release = releases.find(item => item.segmentId === segment.id);
        const ids = release?.questions.map(question => question.id) ?? [];
        expect(ids).toEqual([...ids].sort());
        expect(ids).toHaveLength(segment.availableCount);
        expect(release?.questions.every(q => q.partOfSpeech.trim() !== "")).toBe(
          true,
        );
      }
    }
  });
});

describe("meaning-first blanked sentences", () => {
  it("blanks exactly the highlighted word in every released sentence", () => {
    for (const question of allQuestions) {
      const shown = buildExampleSentence(question);
      const blanked = buildBlankedSentence(question);
      expect(blanked).toHaveLength(shown.length);
      const blanks = blanked.filter(part => part.highlight);
      expect(blanks).toEqual([{ text: SENTENCE_BLANK, highlight: true }]);
      blanked.forEach((part, index) => {
        if (!part.highlight) expect(part).toEqual(shown[index]);
      });
      const [before, after] = question.question.split("{BLANK}");
      const text = blanked.map(part => part.text).join("");
      expect(text.startsWith(before)).toBe(true);
      expect(text.endsWith(after)).toBe(true);
    }
  });

  it("keeps a grammatical article visible before the gap", () => {
    const parts = buildBlankedSentence(find("cambridge-c2-0001"));
    const index = parts.findIndex(part => part.highlight);
    expect(parts[index - 1].text.endsWith("an ")).toBe(true);
    expect(parts.map(part => part.text).join("")).not.toContain("abrupt");
  });
});

describe("study-card chips and review dates", () => {
  const today = dayNumber(new Date(2026, 10, 28));

  it("labels new, still-learning, due and early cards", () => {
    expect(getCardChip(undefined, today)).toEqual({ label: "New", tone: "new" });
    expect(getCardChip({ box: 0, due: today, last: today }, today).tone).toBe(
      "learning"
    );
    expect(getCardChip({ box: 3, due: today, last: today - 7 }, today)).toEqual({
      label: "Review",
      tone: "review",
    });
    expect(getCardChip({ box: 5, due: today - 4, last: today - 34 }, today).tone).toBe(
      "review"
    );
    expect(getCardChip({ box: 2, due: today + 2, last: today - 1 }, today)).toEqual({
      label: "Practice",
      tone: "ahead",
    });
  });

  it("describes the next review in British English", () => {
    expect(formatDueDay(today, today)).toBe("today");
    expect(formatDueDay(today - 3, today)).toBe("today");
    expect(formatDueDay(today + 1, today)).toBe("tomorrow");
    expect(formatDueDay(today + 4, today)).toBe("Wed 2 Dec");
    expect(formatDueDay(today + 34, today)).toBe("Fri 1 Jan");
  });
});

describe("remembered activity choice", () => {
  it("defaults old preferences to Exercise and keeps a stored Revision choice", () => {
    const storage = memoryStorage();
    storage.setItem(
      "kslo.oxbridge.setupPreference.v1",
      JSON.stringify({ collectionId: "ox3000-b2", mode: "full", count: 20 }),
    );
    const legacy = resolveSetupPreference(catalogue, readSetupPreference(storage));
    expect(legacy.activity).toBe("exercise");
    writeSetupPreference({ ...legacy, activity: "revision" }, storage);
    const restored = resolveSetupPreference(catalogue, readSetupPreference(storage));
    expect(restored).toEqual({
      collectionId: "ox3000-b2",
      mode: "full",
      count: 20,
      activity: "revision",
    });
    storage.setItem(
      "kslo.oxbridge.setupPreference.v1",
      JSON.stringify({ ...restored, activity: "bogus" }),
    );
    expect(
      resolveSetupPreference(catalogue, readSetupPreference(storage)).activity,
    ).toBe("exercise");
  });
});
