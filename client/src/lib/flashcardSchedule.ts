/**
 * Oxbridge Ledger flash cards: a small Leitner spaced-repetition scheduler.
 *
 * Every released word has at most one record, keyed by its stable question ID, so the
 * same word shares its progress between a half-list and the Full list. Days are local
 * calendar days, so "due tomorrow" means after midnight on the student's device.
 *
 * Boxes:
 *   0     still learning – due again straight away (next round)
 *   1–4   known – reviewed after 1, 3, 7 and 14 days
 *   5     mastered – reviewed after 30 days
 */

export type Rating = "know" | "learning";

export interface CardRecord {
  /** Leitner box 0–5. */
  box: number;
  /** Local day number on or after which the card is due. */
  due: number;
  /** Local day number of the latest rating. */
  last: number;
}

export type ProgressMap = Record<string, CardRecord>;

export type CardState = "new" | "learning" | "known" | "mastered";

export const MASTERED_BOX = 5;
export const BOX_INTERVAL_DAYS = [0, 1, 3, 7, 14, 30] as const;
/** A word recalled at first sight was already known: check it again in three days. */
export const FIRST_SIGHT_KNOWN_BOX = 2;

const DAY_MS = 86_400_000;

/** Whole local calendar days since 1 January 1970; daylight-saving changes cannot skew it. */
export function dayNumber(date: Date): number {
  return Math.round(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
  );
}

export function isValidRecord(value: CardRecord): boolean {
  return (
    Number.isInteger(value.box) &&
    value.box >= 0 &&
    value.box <= MASTERED_BOX &&
    Number.isInteger(value.due) &&
    value.due >= 0 &&
    value.due <= 1_000_000 &&
    Number.isInteger(value.last) &&
    value.last >= 0 &&
    value.last <= 1_000_000
  );
}

/**
 * The next record after a rating.
 * - Still learning always returns the card to box 0, due now.
 * - Know it on a new card skips the first step (the student already knew it).
 * - Know it on a due card moves it up one box.
 * - Know it on a card that is not yet due (practising early) keeps its box and due day,
 *   so repeating a deck the same evening cannot fast-forward a word to mastered.
 */
export function rateCard(
  record: CardRecord | undefined,
  rating: Rating,
  today: number
): CardRecord {
  if (rating === "learning") return { box: 0, due: today, last: today };
  if (!record) {
    return {
      box: FIRST_SIGHT_KNOWN_BOX,
      due: today + BOX_INTERVAL_DAYS[FIRST_SIGHT_KNOWN_BOX],
      last: today,
    };
  }
  if (record.due > today) return { ...record, last: today };
  const box = Math.min(record.box + 1, MASTERED_BOX);
  return { box, due: today + BOX_INTERVAL_DAYS[box], last: today };
}

export function cardState(record: CardRecord | undefined): CardState {
  if (!record) return "new";
  if (record.box === 0) return "learning";
  if (record.box >= MASTERED_BOX) return "mastered";
  return "known";
}

export function isDue(record: CardRecord | undefined, today: number): boolean {
  return Boolean(record && record.due <= today);
}

export interface DeckSummary {
  total: number;
  new: number;
  learning: number;
  known: number;
  mastered: number;
  /** Known or mastered cards whose review day has arrived. */
  reviewsDue: number;
  /** Earliest future due day among cards that are not due, or null. */
  nextDueDay: number | null;
}

export function summariseDeck(
  ids: readonly string[],
  progress: ProgressMap,
  today: number
): DeckSummary {
  const summary: DeckSummary = {
    total: ids.length,
    new: 0,
    learning: 0,
    known: 0,
    mastered: 0,
    reviewsDue: 0,
    nextDueDay: null,
  };
  for (const id of ids) {
    const record = progress[id];
    const state = cardState(record);
    summary[state] += 1;
    if (!record) continue;
    if (record.box > 0 && record.due <= today) summary.reviewsDue += 1;
    if (record.due > today) {
      summary.nextDueDay =
        summary.nextDueDay === null
          ? record.due
          : Math.min(summary.nextDueDay, record.due);
    }
  }
  return summary;
}

export interface RoundMix {
  learning: number;
  review: number;
  new: number;
}

export interface RoundOptions {
  size: number;
  shuffle: boolean;
}

export interface Round {
  ids: string[];
  /** True when nothing was due and the student chose to practise early. */
  ahead: boolean;
  mix: RoundMix;
}

/** Fisher–Yates on a copy; `random` is injectable for deterministic tests. */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function orderRound(
  chosen: string[],
  listIndex: Map<string, number>,
  shuffle: boolean,
  random: () => number
): string[] {
  if (shuffle) return shuffled(chosen, random);
  // List order keeps a predictable path through the word list.
  return [...chosen].sort(
    (left, right) => (listIndex.get(left) ?? 0) - (listIndex.get(right) ?? 0)
  );
}

function candidates(
  ids: readonly string[],
  progress: ProgressMap,
  today: number
) {
  const listIndex = new Map(ids.map((id, index) => [id, index]));
  const learning: string[] = [];
  const review: string[] = [];
  const fresh: string[] = [];
  for (const id of ids) {
    const record = progress[id];
    if (!record) fresh.push(id);
    else if (record.box === 0) learning.push(id);
    else if (record.due <= today) review.push(id);
  }
  const byList = (id: string) => listIndex.get(id) ?? 0;
  // Oldest still-learning ratings first, then the most overdue reviews.
  learning.sort(
    (a, b) => progress[a].last - progress[b].last || byList(a) - byList(b)
  );
  review.sort(
    (a, b) => progress[a].due - progress[b].due || byList(a) - byList(b)
  );
  return { listIndex, learning, review, fresh };
}

/** How the next round would be made up, without drawing any random new cards. */
export function previewRound(
  ids: readonly string[],
  progress: ProgressMap,
  today: number,
  size: number
): RoundMix {
  const { learning, review, fresh } = candidates(ids, progress, today);
  const fromLearning = Math.min(learning.length, size);
  const fromReview = Math.min(review.length, size - fromLearning);
  const fromNew = Math.min(fresh.length, size - fromLearning - fromReview);
  return { learning: fromLearning, review: fromReview, new: fromNew };
}

/**
 * A study round: still-learning cards first, then due reviews, then new cards
 * (in list order, or drawn at random when shuffling). Null when nothing is due or new.
 */
export function buildRound(
  ids: readonly string[],
  progress: ProgressMap,
  today: number,
  options: RoundOptions,
  random: () => number = Math.random
): Round | null {
  const size = Math.max(1, Math.floor(options.size));
  const { listIndex, learning, review, fresh } = candidates(
    ids,
    progress,
    today
  );
  const newPool = options.shuffle ? shuffled(fresh, random) : fresh;
  const fromLearning = learning.slice(0, size);
  const fromReview = review.slice(0, size - fromLearning.length);
  const fromNew = newPool.slice(
    0,
    size - fromLearning.length - fromReview.length
  );
  const chosen = [...fromLearning, ...fromReview, ...fromNew];
  if (chosen.length === 0) return null;
  return {
    ids: orderRound(chosen, listIndex, options.shuffle, random),
    ahead: false,
    mix: {
      learning: fromLearning.length,
      review: fromReview.length,
      new: fromNew.length,
    },
  };
}

/** Practise early when everything is caught up: the soonest-due cards first. */
export function buildPractiseAheadRound(
  ids: readonly string[],
  progress: ProgressMap,
  today: number,
  options: RoundOptions,
  random: () => number = Math.random
): Round | null {
  const size = Math.max(1, Math.floor(options.size));
  const listIndex = new Map(ids.map((id, index) => [id, index]));
  const waiting = ids
    .filter(id => progress[id] && progress[id].due > today)
    .sort(
      (a, b) =>
        progress[a].due - progress[b].due ||
        (listIndex.get(a) ?? 0) - (listIndex.get(b) ?? 0)
    )
    .slice(0, size);
  if (waiting.length === 0) return null;
  return {
    ids: orderRound(waiting, listIndex, options.shuffle, random),
    ahead: true,
    mix: { learning: 0, review: waiting.length, new: 0 },
  };
}
