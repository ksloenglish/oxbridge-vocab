/**
 * The study round as pure transitions, so every guard (rating only after the answer is
 * shown, never past the end, a delayed swipe never rating the next card, Undo restoring
 * the exact card) is testable without a browser.
 */
import type { CardRecord, Rating, Round, RoundMix } from "./flashcardSchedule";

export interface RoundEntry {
  position: number;
  id: string;
  /** The card's record before this rating; undefined means it was new. */
  previous: CardRecord | undefined;
  rating: Rating;
}

export interface RoundState {
  ids: string[];
  ahead: boolean;
  mix: RoundMix;
  /** 1 for the first round of this visit, and so on. */
  number: number;
  position: number;
  revealed: boolean;
  done: boolean;
  endedEarly: boolean;
  history: RoundEntry[];
}

export function beginRound(round: Round, number: number): RoundState {
  return {
    ids: [...round.ids],
    ahead: round.ahead,
    mix: { ...round.mix },
    number,
    position: 0,
    revealed: false,
    done: false,
    endedEarly: false,
    history: [],
  };
}

export function currentCardId(state: RoundState): string | null {
  return state.done ? null : (state.ids[state.position] ?? null);
}

export function toggleRevealed(state: RoundState): RoundState {
  if (state.done) return state;
  return { ...state, revealed: !state.revealed };
}

/** A rating counts only for a revealed, current card (and the expected one, for swipes). */
export function canRate(
  state: RoundState | null,
  expectedPosition?: number
): state is RoundState {
  return Boolean(
    state &&
      !state.done &&
      state.revealed &&
      state.position < state.ids.length &&
      (expectedPosition === undefined || expectedPosition === state.position)
  );
}

export function recordRating(
  state: RoundState,
  rating: Rating,
  previous: CardRecord | undefined
): RoundState {
  const id = state.ids[state.position];
  const position = state.position + 1;
  return {
    ...state,
    history: [
      ...state.history,
      { position: state.position, id, previous, rating },
    ],
    position: Math.min(position, state.ids.length),
    revealed: false,
    done: position >= state.ids.length,
    endedEarly: false,
  };
}

/** Steps back to the last rated card, answer showing, so it can be rated again. */
export function undoLast(
  state: RoundState
): { state: RoundState; entry: RoundEntry } | null {
  const entry = state.history[state.history.length - 1];
  if (!entry) return null;
  return {
    entry,
    state: {
      ...state,
      history: state.history.slice(0, -1),
      position: entry.position,
      revealed: true,
      done: false,
      endedEarly: false,
    },
  };
}

/** Ends early: a summary of the cards rated so far, or null when nothing was rated. */
export function endRound(state: RoundState): RoundState | null {
  if (state.history.length === 0) return null;
  return { ...state, revealed: false, done: true, endedEarly: true };
}

export function roundTallies(state: RoundState): {
  know: number;
  learning: number;
} {
  let know = 0;
  let learning = 0;
  for (const entry of state.history) {
    if (entry.rating === "know") know += 1;
    else learning += 1;
  }
  return { know, learning };
}

/** Words marked Still learning in this round, in the order they were rated. */
export function stillLearningIds(state: RoundState): string[] {
  return state.history
    .filter(entry => entry.rating === "learning")
    .map(entry => entry.id);
}
