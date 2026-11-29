/** Oxbridge Ledger round summary: what was recalled, what returns next, and the way on. */
import type { RefObject } from "react";
import { ArrowRight, Check, Play, RotateCcw, Undo2 } from "lucide-react";
import type { DeckSummary, RoundMix } from "@/lib/flashcardSchedule";
import {
  roundTallies,
  stillLearningIds,
} from "@/lib/flashcardRound";
import type { RoundState } from "@/lib/flashcardRound";
import { formatDueDay } from "@/lib/flashcards";
import { DeckProgress } from "./DeckProgress";
import { describeMix, mixTotal } from "./DeckOverview";

interface RoundSummaryProps {
  round: RoundState;
  headwordFor: (id: string) => string;
  summary: DeckSummary;
  nextMix: RoundMix;
  today: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onNext: () => void;
  onPractiseAhead: () => void;
  onBack: () => void;
  onUndo: () => void;
  onExercise: () => void;
}

export function RoundSummary({
  round,
  headwordFor,
  summary,
  nextMix,
  today,
  headingRef,
  onNext,
  onPractiseAhead,
  onBack,
  onUndo,
  onExercise,
}: RoundSummaryProps) {
  const { know, learning } = roundTallies(round);
  const rated = know + learning;
  const learningWords = stillLearningIds(round).map(headwordFor);
  const nextTotal = mixTotal(nextMix);

  const message =
    learning === 0
      ? rated === 1
        ? "You recalled the only card you rated."
        : `You recalled all ${rated} cards. Well done.`
      : learning === 1
        ? "One word to keep practising. It comes first in your next round."
        : `${learning} words to keep practising. They come first in your next round.`;

  return (
    <section className="round-summary" aria-labelledby="round-summary-title">
      <div className="round-summary__head">
        <p className="round-summary__kicker">
          {round.ahead ? "Practice round" : `Round ${round.number}`}
          {round.endedEarly
            ? ` · ended after ${rated} of ${round.ids.length}`
            : ""}
        </p>
        <h2 id="round-summary-title" tabIndex={-1} ref={headingRef}>
          {round.endedEarly ? "Round ended" : "Round complete"}
        </h2>
        <p className="round-summary__message">{message}</p>
      </div>

      <div className="round-summary__tallies">
        <div className="round-tally round-tally--know">
          <Check size={22} aria-hidden="true" />
          <strong>{know}</strong>
          <span>Know it</span>
        </div>
        <div className="round-tally round-tally--learning">
          <RotateCcw size={22} aria-hidden="true" />
          <strong>{learning}</strong>
          <span>Still learning</span>
        </div>
      </div>

      {learningWords.length > 0 && (
        <div className="round-summary__words">
          <h3>Still learning</h3>
          <ul>
            {learningWords.map((word, index) => (
              <li key={`${word}-${index}`} lang="en">
                {word}
              </li>
            ))}
          </ul>
        </div>
      )}

      {round.ahead && (
        <p className="round-summary__note">
          These words were not due yet, so <strong>Know it</strong> kept their
          review dates. Words you marked Still learning come back in your next
          round.
        </p>
      )}

      <div className="round-summary__deck">
        <h3>Your deck now</h3>
        <DeckProgress summary={summary} />
      </div>

      <div className="round-summary__actions">
        {nextTotal > 0 ? (
          <button
            className="button button--primary"
            type="button"
            onClick={onNext}
          >
            <Play size={19} fill="currentColor" aria-hidden="true" />
            <span>
              Next round
              <small>
                {nextTotal} {nextTotal === 1 ? "card" : "cards"} ·{" "}
                {describeMix(nextMix)}
              </small>
            </span>
          </button>
        ) : summary.nextDueDay !== null ? (
          <>
            <p className="round-summary__caught-up">
              All caught up. Your next review is{" "}
              {formatDueDay(summary.nextDueDay, today)}.
            </p>
            <button
              className="button button--secondary"
              type="button"
              onClick={onPractiseAhead}
            >
              Practise anyway
            </button>
          </>
        ) : null}
        <button
          className="button button--secondary"
          type="button"
          onClick={onBack}
        >
          Back to deck
        </button>
        <button className="round-summary__undo" type="button" onClick={onUndo}>
          <Undo2 size={17} aria-hidden="true" />
          Undo last rating
        </button>
      </div>

      <button
        className="flashcards-exercise-link"
        type="button"
        onClick={onExercise}
      >
        Test yourself: set up an exercise on this range
        <ArrowRight size={17} aria-hidden="true" />
      </button>
    </section>
  );
}
