import { describe, expect, it } from "vitest";
import {
  BOX_INTERVAL_DAYS,
  FIRST_SIGHT_KNOWN_BOX,
  MASTERED_BOX,
  buildPractiseAheadRound,
  buildRound,
  cardState,
  dayNumber,
  isDue,
  previewRound,
  rateCard,
  shuffled,
  summariseDeck,
} from "./flashcardSchedule";
import type { ProgressMap } from "./flashcardSchedule";

const today = dayNumber(new Date(2026, 10, 28));
const ids = Array.from({ length: 30 }, (_, index) =>
  `ox3000-a1-${String(index + 1).padStart(4, "0")}`
);

/** A deterministic pseudo-random source (mulberry32). */
function seeded(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("local calendar days", () => {
  it("counts whole local days and ignores the time of day", () => {
    expect(dayNumber(new Date(2026, 10, 28, 0, 0, 1))).toBe(
      dayNumber(new Date(2026, 10, 28, 23, 59, 59))
    );
    expect(dayNumber(new Date(2026, 10, 29)) - today).toBe(1);
    expect(dayNumber(new Date(2027, 0, 1)) - today).toBe(34);
    // Across the March and October daylight-saving changes in Europe and the US.
    expect(dayNumber(new Date(2026, 2, 30)) - dayNumber(new Date(2026, 2, 28))).toBe(2);
    expect(dayNumber(new Date(2026, 10, 2)) - dayNumber(new Date(2026, 9, 31))).toBe(2);
  });
});

describe("Leitner ratings", () => {
  it("sends Still learning back to box 0, due today", () => {
    expect(rateCard(undefined, "learning", today)).toEqual({
      box: 0,
      due: today,
      last: today,
    });
    expect(
      rateCard({ box: 4, due: today, last: today - 14 }, "learning", today)
    ).toEqual({ box: 0, due: today, last: today });
  });

  it("lets a word known at first sight skip ahead to a three-day check", () => {
    expect(FIRST_SIGHT_KNOWN_BOX).toBe(2);
    expect(rateCard(undefined, "know", today)).toEqual({
      box: 2,
      due: today + 3,
      last: today,
    });
  });

  it("climbs one box per due Know it, with 1/3/7/14/30-day gaps", () => {
    expect(BOX_INTERVAL_DAYS).toEqual([0, 1, 3, 7, 14, 30]);
    let record = rateCard(undefined, "learning", today);
    let day = today;
    const gaps: number[] = [];
    for (let step = 0; step < 7; step += 1) {
      record = rateCard(record, "know", day);
      gaps.push(record.due - day);
      day = record.due;
    }
    expect(gaps).toEqual([1, 3, 7, 14, 30, 30, 30]);
    expect(record.box).toBe(MASTERED_BOX);
    expect(cardState(record)).toBe("mastered");
  });

  it("never promotes a card practised before it is due", () => {
    const waiting = { box: 2, due: today + 3, last: today };
    const early = rateCard(waiting, "know", today + 1);
    expect(early).toEqual({ box: 2, due: today + 3, last: today + 1 });
    // Repeating the same deck all evening cannot fast-forward a word to mastered.
    let record = rateCard(undefined, "know", today);
    for (let repeat = 0; repeat < 10; repeat += 1) {
      record = rateCard(record, "know", today);
    }
    expect(record).toEqual({ box: 2, due: today + 3, last: today });
    // Still learning always counts, even early.
    expect(rateCard(waiting, "learning", today + 1).box).toBe(0);
  });

  it("classifies states and due cards", () => {
    expect(cardState(undefined)).toBe("new");
    expect(cardState({ box: 0, due: today, last: today })).toBe("learning");
    expect(cardState({ box: 3, due: today, last: today })).toBe("known");
    expect(isDue(undefined, today)).toBe(false);
    expect(isDue({ box: 1, due: today, last: today - 1 }, today)).toBe(true);
    expect(isDue({ box: 1, due: today + 1, last: today }, today)).toBe(false);
  });
});

function progressFixture(): ProgressMap {
  return {
    // Still learning, rated on different days.
    [ids[9]]: { box: 0, due: today - 1, last: today - 1 },
    [ids[4]]: { box: 0, due: today, last: today },
    // Due reviews, most overdue first.
    [ids[20]]: { box: 2, due: today - 5, last: today - 8 },
    [ids[2]]: { box: 1, due: today, last: today - 1 },
    // Waiting and mastered.
    [ids[1]]: { box: 3, due: today + 2, last: today - 5 },
    [ids[0]]: { box: 5, due: today + 20, last: today - 10 },
  };
}

describe("deck summaries", () => {
  it("counts each state, due reviews and the next due day", () => {
    expect(summariseDeck(ids, progressFixture(), today)).toEqual({
      total: 30,
      new: 24,
      learning: 2,
      known: 3,
      mastered: 1,
      reviewsDue: 2,
      nextDueDay: today + 2,
    });
    expect(summariseDeck(ids, {}, today)).toMatchObject({
      new: 30,
      reviewsDue: 0,
      nextDueDay: null,
    });
  });

  it("ignores records for words outside the range", () => {
    const progress = { ...progressFixture(), "ox5000-c1-0001": { box: 0, due: today, last: today } };
    expect(summariseDeck(ids, progress, today).learning).toBe(2);
  });
});

describe("study rounds", () => {
  it("fills a round with still-learning, then due reviews, then new cards", () => {
    const progress = progressFixture();
    expect(previewRound(ids, progress, today, 10)).toEqual({
      learning: 2,
      review: 2,
      new: 6,
    });
    const round = buildRound(ids, progress, today, { size: 10, shuffle: false });
    expect(round?.mix).toEqual({ learning: 2, review: 2, new: 6 });
    expect(round?.ahead).toBe(false);
    // List order keeps a predictable path; waiting and mastered cards stay out.
    expect(round?.ids).toEqual([
      ids[2], ids[3], ids[4], ids[5], ids[6], ids[7], ids[8], ids[9], ids[10], ids[20],
    ]);
  });

  it("gives the oldest still-learning and most overdue cards priority in a small round", () => {
    const progress = progressFixture();
    expect(buildRound(ids, progress, today, { size: 1, shuffle: false })?.ids).toEqual([
      ids[9],
    ]);
    expect(buildRound(ids, progress, today, { size: 3, shuffle: false })?.ids).toEqual([
      ids[4], ids[9], ids[20],
    ]);
  });

  it("shuffles deterministically with an injected random source", () => {
    const options = { size: 20, shuffle: true };
    const first = buildRound(ids, {}, today, options, seeded(7));
    const again = buildRound(ids, {}, today, options, seeded(7));
    expect(first?.ids).toEqual(again?.ids);
    expect(new Set(first?.ids).size).toBe(20);
    expect(first?.ids).not.toEqual(ids.slice(0, 20));
    expect(shuffled([1, 2, 3, 4], seeded(3)).sort()).toEqual([1, 2, 3, 4]);
  });

  it("returns null when nothing is due or new, and offers practice ahead", () => {
    const caughtUp: ProgressMap = Object.fromEntries(
      ids.map((id, index) => [id, { box: 2, due: today + 1 + (index % 4), last: today }])
    );
    expect(buildRound(ids, caughtUp, today, { size: 20, shuffle: false })).toBeNull();
    expect(previewRound(ids, caughtUp, today, 20)).toEqual({
      learning: 0,
      review: 0,
      new: 0,
    });
    const ahead = buildPractiseAheadRound(ids, caughtUp, today, {
      size: 5,
      shuffle: false,
    });
    expect(ahead?.ahead).toBe(true);
    expect(ahead?.ids).toEqual([ids[0], ids[4], ids[8], ids[12], ids[16]]);
    expect(ahead?.mix).toEqual({ learning: 0, review: 5, new: 0 });
    expect(buildPractiseAheadRound(ids, {}, today, { size: 5, shuffle: false })).toBeNull();
  });

  it("treats a fractional or zero size as at least one card", () => {
    expect(buildRound(ids, {}, today, { size: 0, shuffle: false })?.ids).toEqual([ids[0]]);
    expect(buildRound(ids, {}, today, { size: 2.7, shuffle: false })?.ids).toHaveLength(2);
  });
});
