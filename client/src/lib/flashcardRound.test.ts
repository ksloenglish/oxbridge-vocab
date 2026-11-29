import { describe, expect, it } from "vitest";
import {
  beginRound,
  canRate,
  currentCardId,
  endRound,
  recordRating,
  roundTallies,
  stillLearningIds,
  toggleRevealed,
  undoLast,
} from "./flashcardRound";
import type { Round } from "./flashcardSchedule";

const round: Round = {
  ids: ["a", "b", "c"],
  ahead: false,
  mix: { learning: 1, review: 0, new: 2 },
};

describe("study round transitions", () => {
  it("starts on the first card with the answer hidden", () => {
    const state = beginRound(round, 1);
    expect(state).toMatchObject({ position: 0, revealed: false, done: false, number: 1 });
    expect(currentCardId(state)).toBe("a");
    // The round copies its input.
    expect(state.ids).not.toBe(round.ids);
  });

  it("rates only a revealed current card, and only the expected one", () => {
    const hidden = beginRound(round, 1);
    expect(canRate(hidden)).toBe(false);
    expect(canRate(null)).toBe(false);
    const shown = toggleRevealed(hidden);
    expect(canRate(shown)).toBe(true);
    expect(canRate(shown, 0)).toBe(true);
    // A late swipe from the previous card can never rate this one.
    expect(canRate(shown, 1)).toBe(false);
    expect(toggleRevealed(shown).revealed).toBe(false);
  });

  it("moves through the round and finishes after the last rating", () => {
    let state = toggleRevealed(beginRound(round, 1));
    state = recordRating(state, "know", undefined);
    expect(state).toMatchObject({ position: 1, revealed: false, done: false });
    state = recordRating(toggleRevealed(state), "learning", { box: 3, due: 1, last: 0 });
    state = recordRating(toggleRevealed(state), "know", undefined);
    expect(state).toMatchObject({ position: 3, done: true, endedEarly: false });
    expect(currentCardId(state)).toBeNull();
    expect(canRate(toggleRevealed(state))).toBe(false);
    expect(toggleRevealed(state)).toBe(state);
    expect(roundTallies(state)).toEqual({ know: 2, learning: 1 });
    expect(stillLearningIds(state)).toEqual(["b"]);
  });

  it("undoes the last rating and shows that card's answer again", () => {
    let state = toggleRevealed(beginRound(round, 2));
    state = recordRating(state, "learning", undefined);
    state = recordRating(toggleRevealed(state), "know", { box: 1, due: 4, last: 3 });
    const undone = undoLast(state);
    expect(undone?.entry).toEqual({
      position: 1,
      id: "b",
      previous: { box: 1, due: 4, last: 3 },
      rating: "know",
    });
    expect(undone?.state).toMatchObject({ position: 1, revealed: true, done: false });
    expect(undone?.state.history).toHaveLength(1);
    expect(canRate(undone!.state, 1)).toBe(true);
    expect(undoLast(beginRound(round, 1))).toBeNull();
  });

  it("undo from the summary returns to the final card", () => {
    let state = toggleRevealed(beginRound({ ...round, ids: ["only"] }, 1));
    state = recordRating(state, "know", undefined);
    expect(state.done).toBe(true);
    const undone = undoLast(state)!;
    expect(undone.state).toMatchObject({ done: false, position: 0, revealed: true });
    expect(currentCardId(undone.state)).toBe("only");
  });

  it("ends early with a summary of rated cards only", () => {
    const fresh = toggleRevealed(beginRound(round, 1));
    expect(endRound(fresh)).toBeNull();
    const rated = recordRating(fresh, "learning", undefined);
    const ended = endRound(rated)!;
    expect(ended).toMatchObject({ done: true, endedEarly: true, position: 1 });
    expect(roundTallies(ended)).toEqual({ know: 0, learning: 1 });
    // Undo from an early ending resumes the round.
    expect(undoLast(ended)?.state).toMatchObject({ done: false, endedEarly: false, position: 0 });
  });
});
