import { describe, expect, it } from "vitest";
import {
  DEFAULT_FLASHCARD_SETTINGS,
  FLASHCARD_SCHEMA_VERSION,
  FLASHCARD_STORAGE_KEY,
  LEGACY_REVISION_POSITION_KEY,
  MAX_FLASHCARD_RECORDS,
  applyFlashcardChanges,
  emptyFlashcardStore,
  parseFlashcardSettings,
  parseFlashcardStore,
  pruneRecords,
  readFlashcardStorage,
  removeLegacyRevisionPosition,
  serialiseFlashcardStore,
  writeFlashcardStorage,
} from "./flashcardStorage";
import type { CardRecord, ProgressMap } from "./flashcardSchedule";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

const record: CardRecord = { box: 2, due: 20_790, last: 20_787 };

describe("flash-card storage format", () => {
  it("uses its own versioned key", () => {
    expect(FLASHCARD_STORAGE_KEY).toBe("kslo.oxbridge.flashcards.v1");
    expect(FLASHCARD_SCHEMA_VERSION).toBe(1);
    expect(MAX_FLASHCARD_RECORDS).toBe(10_000);
  });

  it("round-trips compact records and settings", () => {
    const store = {
      cards: { "ox3000-a1-0001": record, "cambridge-c2-0020": { box: 0, due: 5, last: 5 } },
      settings: { roundSize: 50 as const, front: "meaning" as const, order: "shuffle" as const },
    };
    const raw = serialiseFlashcardStore(store);
    expect(JSON.parse(raw)).toEqual({
      schemaVersion: 1,
      cards: { "ox3000-a1-0001": [2, 20_790, 20_787], "cambridge-c2-0020": [0, 5, 5] },
      settings: { roundSize: 50, front: "meaning", order: "shuffle" },
    });
    expect(parseFlashcardStore(raw)).toEqual({ status: "ok", store, salvaged: false });
  });

  it("starts empty with the default settings when nothing is stored", () => {
    expect(parseFlashcardStore(null)).toEqual({
      status: "ok",
      store: emptyFlashcardStore(),
      salvaged: false,
    });
    expect(DEFAULT_FLASHCARD_SETTINGS).toEqual({
      roundSize: 20,
      front: "word",
      order: "list",
    });
  });

  it("salvages valid records from damaged data", () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      cards: {
        "ox3000-a1-0001": [2, 20_790, 20_787],
        "ox3000-a1-0002": [6, 1, 1],
        "ox3000-a1-0003": [1.5, 1, 1],
        "ox3000-a1-0004": [1, 1],
        "ox3000-a1-0005": ["1", 1, 1],
        "ox3000-a1-0006": [1, -1, 1],
        "bad id with spaces": [1, 1, 1],
        "<script>": [1, 1, 1],
      },
      settings: { roundSize: 13, front: "picture", order: "list" },
    });
    const result = parseFlashcardStore(raw);
    expect(result).toEqual({
      status: "ok",
      salvaged: true,
      store: {
        cards: { "ox3000-a1-0001": record },
        settings: { roundSize: 20, front: "word", order: "list" },
      },
    });
  });

  it("treats unreadable or older data as empty, and newer data as incompatible", () => {
    for (const raw of ["not json", "[]", "42", JSON.stringify({ schemaVersion: 0, cards: {} })]) {
      expect(parseFlashcardStore(raw)).toEqual({
        status: "ok",
        store: emptyFlashcardStore(),
        salvaged: true,
      });
    }
    expect(
      parseFlashcardStore(JSON.stringify({ schemaVersion: 1, cards: [] }))
    ).toMatchObject({ status: "ok", salvaged: true });
    expect(
      parseFlashcardStore(JSON.stringify({ schemaVersion: 2, cards: {} }))
    ).toEqual({ status: "incompatible" });
  });

  it("parses settings field by field", () => {
    expect(parseFlashcardSettings({ roundSize: 10, front: "meaning", order: "nope" })).toEqual({
      roundSize: 10,
      front: "meaning",
      order: "list",
    });
    expect(parseFlashcardSettings(null)).toEqual(DEFAULT_FLASHCARD_SETTINGS);
  });
});

describe("bounded records", () => {
  it("keeps the most recently rated records over the bound", () => {
    const cards: ProgressMap = {};
    for (let index = 0; index < 8; index += 1) {
      cards[`ox3000-a1-${index}`] = { box: 1, due: 100 + index, last: index };
    }
    const kept = pruneRecords(cards, 5);
    expect(Object.keys(kept).sort()).toEqual([
      "ox3000-a1-3",
      "ox3000-a1-4",
      "ox3000-a1-5",
      "ox3000-a1-6",
      "ox3000-a1-7",
    ]);
    expect(pruneRecords(cards, 8)).toBe(cards);
  });

  it("prunes oversized stored data to 10,000 records when read", () => {
    const cards: Record<string, [number, number, number]> = {};
    for (let index = 0; index < MAX_FLASHCARD_RECORDS + 5; index += 1) {
      cards[`w-${index}`] = [1, 30_000, index];
    }
    const result = parseFlashcardStore(JSON.stringify({ schemaVersion: 1, cards }));
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(Object.keys(result.store.cards)).toHaveLength(MAX_FLASHCARD_RECORDS);
    expect(result.store.cards["w-0"]).toBeUndefined();
    expect(result.store.cards["w-10004"]).toBeDefined();
    expect(result.salvaged).toBe(true);
  });

  it("keeps a newly touched record when the full store has same-day ties", () => {
    const cards: ProgressMap = {};
    for (let index = 0; index < MAX_FLASHCARD_RECORDS; index += 1) {
      cards[`w-${index}`] = { box: 1, due: 20_788, last: 20_787 };
    }
    const updated = applyFlashcardChanges(
      { cards, settings: DEFAULT_FLASHCARD_SETTINGS },
      new Map([["new-word", record]]),
      null
    );
    expect(Object.keys(updated.cards)).toHaveLength(MAX_FLASHCARD_RECORDS);
    expect(updated.cards["new-word"]).toEqual(record);
    expect(parseFlashcardStore(serialiseFlashcardStore(updated))).toMatchObject({
      status: "ok",
      store: { cards: { "new-word": record } },
    });
  });
});

describe("merging unsaved changes", () => {
  it("adds, replaces and removes records without touching others", () => {
    const base = {
      cards: { a: record, b: { box: 0, due: 1, last: 1 }, c: { box: 5, due: 9, last: 2 } },
      settings: DEFAULT_FLASHCARD_SETTINGS,
    };
    const changes = new Map<string, CardRecord | null>([
      ["a", { box: 3, due: 30, last: 23 }],
      ["b", null],
      ["d", { box: 0, due: 7, last: 7 }],
    ]);
    const merged = applyFlashcardChanges(base, changes, null);
    expect(merged.cards).toEqual({
      a: { box: 3, due: 30, last: 23 },
      c: { box: 5, due: 9, last: 2 },
      d: { box: 0, due: 7, last: 7 },
    });
    expect(merged.settings).toBe(base.settings);
    expect(base.cards.b).toBeDefined();
    expect(applyFlashcardChanges(base, new Map(), null)).toBe(base);
    const withSettings = applyFlashcardChanges(base, new Map(), {
      ...DEFAULT_FLASHCARD_SETTINGS,
      front: "meaning",
    });
    expect(withSettings.settings.front).toBe("meaning");
  });
});

describe("browser boundary", () => {
  it("reads, writes and reports failures without throwing", () => {
    const storage = memoryStorage({ "other.key": "keep" });
    expect(writeFlashcardStorage({ cards: { a: record }, settings: DEFAULT_FLASHCARD_SETTINGS }, storage)).toBe(true);
    expect(readFlashcardStorage(storage)).toMatchObject({
      status: "ok",
      store: { cards: { a: record } },
    });
    expect(storage.values.get("other.key")).toBe("keep");

    const blocked = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readFlashcardStorage(blocked)).toEqual({ status: "unavailable" });
    expect(readFlashcardStorage(null)).toEqual({ status: "unavailable" });
    expect(writeFlashcardStorage(emptyFlashcardStore(), blocked)).toBe(false);
    expect(writeFlashcardStorage(emptyFlashcardStore(), null)).toBe(false);
    expect(() => removeLegacyRevisionPosition(blocked)).not.toThrow();
  });

  it("removes only the retired revision-position key", () => {
    const storage = memoryStorage({
      [LEGACY_REVISION_POSITION_KEY]: "{}",
      "kslo.oxbridge.highScores.v1": "scores",
    });
    removeLegacyRevisionPosition(storage);
    expect(LEGACY_REVISION_POSITION_KEY).toBe("kslo.oxbridge.revisionPosition.v1");
    expect(Array.from(storage.values.keys())).toEqual(["kslo.oxbridge.highScores.v1"]);
  });
});
