import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise storage transactions without adding a DOM or test-renderer dependency.
vi.mock("react", () => ({
  useState: (initial: unknown) => [
    typeof initial === "function" ? initial() : initial,
    vi.fn(),
  ],
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: (callback: unknown) => callback,
  useEffect: () => undefined,
}));

import {
  FLASHCARD_INCOMPATIBLE_WARNING,
  FLASHCARD_SAVE_WARNING,
  FLASHCARD_UNAVAILABLE_WARNING,
  useFlashcardProgress,
} from "./useFlashcardProgress";
import {
  FLASHCARD_STORAGE_KEY,
  parseFlashcardStore,
} from "@/lib/flashcardStorage";

const OTHER_KEYS = {
  "kslo.oxbridge.savedExercise.v1": "saved",
  "kslo.oxbridge.trickyWords.v1": "tricky",
  "kslo.oxbridge.highScores.v1": "scores",
  "kslo.oxbridge.setupPreference.v1": "setup",
};
const today = 20_785;

let values: Map<string, string>;
let blocked: boolean;
let writes: number;

beforeEach(() => {
  values = new Map(Object.entries(OTHER_KEYS));
  blocked = false;
  writes = 0;
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes++;
        if (blocked) throw new Error("Storage blocked");
        values.set(key, value);
      },
      removeItem: (key: string) => values.delete(key),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

function saved() {
  const result = parseFlashcardStore(values.get(FLASHCARD_STORAGE_KEY) ?? null);
  if (result.status !== "ok") throw new Error("Unexpected incompatible store");
  return result.store;
}

function otherTabWrites(cards: Record<string, [number, number, number]>) {
  values.set(
    FLASHCARD_STORAGE_KEY,
    JSON.stringify({ schemaVersion: 1, cards, settings: { roundSize: 20, front: "word", order: "list" } })
  );
}

function expectOtherKeysUntouched() {
  for (const [key, value] of Object.entries(OTHER_KEYS)) {
    expect(values.get(key)).toBe(value);
  }
}

describe("flash-card progress transactions", () => {
  it("rates a card, saves it and returns the previous record for Undo", () => {
    const progress = useFlashcardProgress();
    expect(progress.warning).toBeNull();
    expect(progress.rate("ox3000-a1-0001", "learning", today)).toBeUndefined();
    expect(saved().cards["ox3000-a1-0001"]).toEqual({ box: 0, due: today, last: today });
    expect(progress.rate("ox3000-a1-0001", "know", today)).toEqual({
      box: 0,
      due: today,
      last: today,
    });
    expect(saved().cards["ox3000-a1-0001"]).toEqual({ box: 1, due: today + 1, last: today });
    expect(writes).toBe(2);
    expectOtherKeysUntouched();
  });

  it("merges another tab's ratings instead of overwriting them", () => {
    const progress = useFlashcardProgress();
    otherTabWrites({ "ox3000-a1-0002": [3, today + 7, today] });
    progress.rate("ox3000-a1-0001", "know", today);
    expect(saved().cards).toEqual({
      "ox3000-a1-0001": { box: 2, due: today + 3, last: today },
      "ox3000-a1-0002": { box: 3, due: today + 7, last: today },
    });
    // The other tab's later rating of the same word is the base for ours.
    otherTabWrites({ "ox3000-a1-0001": [4, today, today - 14] });
    expect(progress.rate("ox3000-a1-0001", "know", today)).toEqual({
      box: 4,
      due: today,
      last: today - 14,
    });
    expect(saved().cards["ox3000-a1-0001"]).toEqual({ box: 5, due: today + 30, last: today });
    expect(progress.refresh().cards["ox3000-a1-0001"].box).toBe(5);
  });

  it("restores the exact previous record, including never studied", () => {
    const progress = useFlashcardProgress();
    const previous = progress.rate("ox3000-a1-0003", "know", today);
    progress.restore("ox3000-a1-0003", previous);
    expect(saved().cards["ox3000-a1-0003"]).toBeUndefined();
    otherTabWrites({ "ox3000-a1-0003": [2, today, today - 3] });
    const before = progress.rate("ox3000-a1-0003", "learning", today);
    progress.restore("ox3000-a1-0003", before);
    expect(saved().cards["ox3000-a1-0003"]).toEqual({ box: 2, due: today, last: today - 3 });
  });

  it("keeps failed saves in memory for the visit and retries them", () => {
    const progress = useFlashcardProgress();
    blocked = true;
    progress.rate("ox3000-a1-0004", "learning", today);
    expect(values.has(FLASHCARD_STORAGE_KEY)).toBe(false);
    // The pending change is still part of what the student sees.
    expect(progress.refresh().cards["ox3000-a1-0004"]).toEqual({ box: 0, due: today, last: today });
    blocked = false;
    progress.refresh();
    expect(saved().cards["ox3000-a1-0004"]).toEqual({ box: 0, due: today, last: today });
    expectOtherKeysUntouched();
  });

  it("never overwrites data written by a newer version of the site", () => {
    const newer = JSON.stringify({ schemaVersion: 2, cards: { x: { future: true } } });
    values.set(FLASHCARD_STORAGE_KEY, newer);
    const progress = useFlashcardProgress();
    expect(progress.warning).toBe(FLASHCARD_INCOMPATIBLE_WARNING);
    progress.rate("ox3000-a1-0005", "know", today);
    progress.updateSettings({ front: "meaning" });
    expect(progress.reset(["ox3000-a1-0005"]).persisted).toBe(false);
    expect(values.get(FLASHCARD_STORAGE_KEY)).toBe(newer);
    expect(writes).toBe(0);
  });

  it("resets only the given words and reports whether it was saved", () => {
    otherTabWrites({
      "ox3000-a1-0001": [1, today, today - 1],
      "ox3000-a1-0002": [0, today, today],
      "ox5000-c1-0001": [5, today + 30, today],
    });
    const progress = useFlashcardProgress();
    expect(progress.reset(["ox3000-a1-0001", "ox3000-a1-0002", "ox3000-a1-0009"])).toEqual({
      persisted: true,
    });
    expect(saved().cards).toEqual({
      "ox5000-c1-0001": { box: 5, due: today + 30, last: today },
    });
    blocked = true;
    expect(progress.reset(["ox5000-c1-0001"])).toEqual({ persisted: false });
    expect(progress.refresh().cards).toEqual({});
    expectOtherKeysUntouched();
  });

  it("saves settings with the latest stored progress", () => {
    const progress = useFlashcardProgress();
    otherTabWrites({ "ox3000-a1-0007": [1, today, today - 1] });
    progress.updateSettings({ roundSize: 50 });
    progress.updateSettings({ order: "shuffle" });
    expect(saved()).toEqual({
      cards: { "ox3000-a1-0007": { box: 1, due: today, last: today - 1 } },
      settings: { roundSize: 50, front: "word", order: "shuffle" },
    });
  });

  it("retries only changed settings without erasing another tab's changes", () => {
    const progress = useFlashcardProgress();
    blocked = true;
    progress.updateSettings({ front: "meaning" });
    values.set(FLASHCARD_STORAGE_KEY, JSON.stringify({
      schemaVersion: 1,
      cards: {},
      settings: { roundSize: 50, front: "word", order: "shuffle" },
    }));
    blocked = false;
    progress.refresh();
    expect(saved().settings).toEqual({
      roundSize: 50,
      front: "meaning",
      order: "shuffle",
    });
  });

  it("keeps a newer same-setting change in storage rather than overwriting it on retry", () => {
    const progress = useFlashcardProgress();
    blocked = true;
    progress.updateSettings({ roundSize: 50 });
    values.set(FLASHCARD_STORAGE_KEY, JSON.stringify({
      schemaVersion: 1,
      cards: {},
      settings: { roundSize: 10, front: "word", order: "list" },
    }));
    blocked = false;
    expect(progress.refresh().settings.roundSize).toBe(50);
    expect(saved().settings.roundSize).toBe(10);
    progress.updateSettings({ roundSize: 20 });
    expect(saved().settings.roundSize).toBe(20);
  });

  it("keeps a newer same-card rating in storage rather than overwriting it on retry", () => {
    const progress = useFlashcardProgress();
    blocked = true;
    progress.rate("ox3000-a1-0001", "know", today);
    otherTabWrites({ "ox3000-a1-0001": [0, today, today] });
    blocked = false;
    expect(progress.refresh().cards["ox3000-a1-0001"].box).toBe(2);
    expect(saved().cards["ox3000-a1-0001"].box).toBe(0);
    progress.rate("ox3000-a1-0001", "learning", today);
    expect(saved().cards["ox3000-a1-0001"].box).toBe(0);
  });

  it("latches a detected conflict even if another tab reverts to the original value", () => {
    const progress = useFlashcardProgress();
    blocked = true;
    progress.updateSettings({ roundSize: 10 });
    const writeSetting = (roundSize: number) => values.set(FLASHCARD_STORAGE_KEY, JSON.stringify({
      schemaVersion: 1,
      cards: {},
      settings: { roundSize, front: "word", order: "list" },
    }));
    writeSetting(50);
    blocked = false;
    progress.refresh();
    expect(saved().settings.roundSize).toBe(50);
    writeSetting(20);
    expect(progress.refresh().settings.roundSize).toBe(10);
    expect(saved().settings.roundSize).toBe(20);
    progress.updateSettings({ roundSize: 50 });
    expect(saved().settings.roundSize).toBe(50);
  });

  it("saves unrelated cards and settings while a conflicting card stays pending", () => {
    const progress = useFlashcardProgress();
    blocked = true;
    progress.rate("ox3000-a1-0001", "know", today);
    otherTabWrites({ "ox3000-a1-0001": [0, today, today] });
    blocked = false;
    progress.refresh();
    progress.rate("ox3000-a1-0002", "know", today);
    progress.updateSettings({ front: "meaning" });
    expect(saved().cards["ox3000-a1-0001"].box).toBe(0);
    expect(saved().cards["ox3000-a1-0002"].box).toBe(2);
    expect(saved().settings.front).toBe("meaning");
    expect(progress.refresh().cards["ox3000-a1-0001"].box).toBe(2);
  });

  it("warns when the browser offers no storage at all", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("SecurityError");
      },
    });
    const progress = useFlashcardProgress();
    expect(progress.warning).toBe(FLASHCARD_UNAVAILABLE_WARNING);
    expect(progress.rate("ox3000-a1-0008", "know", today)).toBeUndefined();
    expect(progress.refresh().cards["ox3000-a1-0008"]).toEqual({
      box: 2,
      due: today + 3,
      last: today,
    });
  });

  it("names the save warning for a refused write", () => {
    expect(FLASHCARD_SAVE_WARNING).toContain("could not be saved");
  });
});
