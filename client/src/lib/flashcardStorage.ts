/**
 * Browser-only flash-card progress: one versioned key, compact per-word records,
 * validation with salvage, and no contact with any other key's data.
 */
import { isValidRecord } from "./flashcardSchedule";
import type { CardRecord, ProgressMap } from "./flashcardSchedule";
import { browserStorage } from "./trickyWordsStorage";
import type { BrowserStorage } from "./trickyWordsStorage";

export const FLASHCARD_STORAGE_KEY = "kslo.oxbridge.flashcards.v1";
/** Written only by the first (passive) flash-card version; nothing reads it now. */
export const LEGACY_REVISION_POSITION_KEY = "kslo.oxbridge.revisionPosition.v1";
export const FLASHCARD_SCHEMA_VERSION = 1;
/** Comfortably above the 6,700 released words; the least recently rated go first. */
export const MAX_FLASHCARD_RECORDS = 10_000;
const CARD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const ROUND_SIZES = [10, 20, 50] as const;
export type RoundSize = (typeof ROUND_SIZES)[number];
export type CardFront = "word" | "meaning";
export type CardOrder = "list" | "shuffle";

export interface FlashcardSettings {
  roundSize: RoundSize;
  front: CardFront;
  order: CardOrder;
}

export const DEFAULT_FLASHCARD_SETTINGS: FlashcardSettings = {
  roundSize: 20,
  front: "word",
  order: "list",
};

export interface FlashcardStore {
  cards: ProgressMap;
  settings: FlashcardSettings;
}

export type FlashcardParseResult =
  | { status: "ok"; store: FlashcardStore; salvaged: boolean }
  /** A newer schema from a later version of the site: read nothing, overwrite nothing. */
  | { status: "incompatible" };

export type FlashcardReadResult =
  | FlashcardParseResult
  | { status: "unavailable" };

export function emptyFlashcardStore(): FlashcardStore {
  return { cards: {}, settings: { ...DEFAULT_FLASHCARD_SETTINGS } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseFlashcardSettings(value: unknown): FlashcardSettings {
  const source = isPlainObject(value) ? value : {};
  return {
    roundSize: ROUND_SIZES.includes(source.roundSize as RoundSize)
      ? (source.roundSize as RoundSize)
      : DEFAULT_FLASHCARD_SETTINGS.roundSize,
    front:
      source.front === "word" || source.front === "meaning"
        ? source.front
        : DEFAULT_FLASHCARD_SETTINGS.front,
    order:
      source.order === "list" || source.order === "shuffle"
        ? source.order
        : DEFAULT_FLASHCARD_SETTINGS.order,
  };
}

/** Keeps the most recently rated records when over the bound. */
export function pruneRecords(
  cards: ProgressMap,
  limit = MAX_FLASHCARD_RECORDS,
  protectedIds: ReadonlySet<string> = new Set()
): ProgressMap {
  const entries = Object.entries(cards);
  if (entries.length <= limit) return cards;
  entries.sort(([aId, a], [bId, b]) => {
    const aProtected = protectedIds.has(aId) ? 1 : 0;
    const bProtected = protectedIds.has(bId) ? 1 : 0;
    return bProtected - aProtected || b.last - a.last;
  });
  return Object.fromEntries(entries.slice(0, limit));
}

export function parseFlashcardStore(raw: string | null): FlashcardParseResult {
  if (raw === null) {
    return { status: "ok", store: emptyFlashcardStore(), salvaged: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: "ok", store: emptyFlashcardStore(), salvaged: true };
  }
  if (!isPlainObject(parsed)) {
    return { status: "ok", store: emptyFlashcardStore(), salvaged: true };
  }
  if (parsed.schemaVersion !== FLASHCARD_SCHEMA_VERSION) {
    if (
      typeof parsed.schemaVersion === "number" &&
      parsed.schemaVersion > FLASHCARD_SCHEMA_VERSION
    ) {
      return { status: "incompatible" };
    }
    return { status: "ok", store: emptyFlashcardStore(), salvaged: true };
  }
  let salvaged = false;
  const cards: ProgressMap = {};
  const rawCards = isPlainObject(parsed.cards) ? parsed.cards : {};
  if (!isPlainObject(parsed.cards)) salvaged = true;
  for (const [id, value] of Object.entries(rawCards)) {
    if (
      !CARD_ID.test(id) ||
      !Array.isArray(value) ||
      value.length !== 3 ||
      !value.every(part => typeof part === "number")
    ) {
      salvaged = true;
      continue;
    }
    const record: CardRecord = { box: value[0], due: value[1], last: value[2] };
    if (!isValidRecord(record)) {
      salvaged = true;
      continue;
    }
    cards[id] = record;
  }
  const bounded = pruneRecords(cards);
  return {
    status: "ok",
    store: { cards: bounded, settings: parseFlashcardSettings(parsed.settings) },
    salvaged: salvaged || bounded !== cards,
  };
}

export function serialiseFlashcardStore(store: FlashcardStore): string {
  const cards: Record<string, [number, number, number]> = {};
  for (const [id, record] of Object.entries(pruneRecords(store.cards))) {
    cards[id] = [record.box, record.due, record.last];
  }
  return JSON.stringify({
    schemaVersion: FLASHCARD_SCHEMA_VERSION,
    cards,
    settings: store.settings,
  });
}

/** Applies unsaved changes (null removes a record) on top of a stored base. */
export function applyFlashcardChanges(
  base: FlashcardStore,
  changes: ReadonlyMap<string, CardRecord | null>,
  settings: Partial<FlashcardSettings> | null
): FlashcardStore {
  if (changes.size === 0 && !settings) return base;
  const cards: ProgressMap = { ...base.cards };
  changes.forEach((record, id) => {
    if (record) cards[id] = record;
    else delete cards[id];
  });
  return {
    cards: pruneRecords(cards, MAX_FLASHCARD_RECORDS, new Set(changes.keys())),
    settings: settings ? { ...base.settings, ...settings } : base.settings,
  };
}

export function readFlashcardStorage(
  storage: BrowserStorage | null = browserStorage()
): FlashcardReadResult {
  try {
    if (!storage) return { status: "unavailable" };
    return parseFlashcardStore(storage.getItem(FLASHCARD_STORAGE_KEY));
  } catch {
    return { status: "unavailable" };
  }
}

/** True only when the browser accepted the write. */
export function writeFlashcardStorage(
  store: FlashcardStore,
  storage: BrowserStorage | null = browserStorage()
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(FLASHCARD_STORAGE_KEY, serialiseFlashcardStore(store));
    return true;
  } catch {
    return false;
  }
}

export function removeLegacyRevisionPosition(
  storage: BrowserStorage | null = browserStorage()
): void {
  try {
    storage?.removeItem(LEGACY_REVISION_POSITION_KEY);
  } catch {
    // Harmless: the old key is simply ignored.
  }
}
