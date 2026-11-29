/** Oxbridge Ledger deck overview: progress, what the next round holds, and study options. */
import { useSyncExternalStore, type RefObject } from "react";
import { ArrowRight, CalendarCheck, Play, Trash2 } from "lucide-react";
import type { DeckSummary, RoundMix } from "@/lib/flashcardSchedule";
import { ROUND_SIZES } from "@/lib/flashcardStorage";
import type {
  CardFront,
  CardOrder,
  FlashcardSettings,
  RoundSize,
} from "@/lib/flashcardStorage";
import { formatDueDay } from "@/lib/flashcards";
import { DeckProgress } from "./DeckProgress";

export function describeMix(mix: RoundMix): string {
  const parts = [
    mix.learning > 0 ? `${mix.learning} still learning` : "",
    mix.review > 0 ? `${mix.review} to review` : "",
    mix.new > 0 ? `${mix.new} new` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

export function mixTotal(mix: RoundMix): number {
  return mix.learning + mix.review + mix.new;
}

interface ChoiceOption<T> {
  value: T;
  label: string;
}

function ChoiceGroup<T extends string | number>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: ChoiceOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="deck-option">
      <legend>{legend}</legend>
      <div className="deck-option__chips">
        {options.map(option => (
          <label
            key={String(option.value)}
            className={`study-chip${option.value === value ? " is-selected" : ""}`}
          >
            <input
              type="radio"
              name={name}
              value={String(option.value)}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Matches the CSS breakpoint at which the overview collapses to one column. */
const STACKED_QUERY = "(max-width: 820px)";

function subscribeStacked(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(STACKED_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function readStacked() {
  return typeof window !== "undefined" && !!window.matchMedia
    ? window.matchMedia(STACKED_QUERY).matches
    : false;
}

/** True when the overview is a single column (phones and portrait tablets). */
function useStackedOverview() {
  return useSyncExternalStore(subscribeStacked, readStacked, () => false);
}

interface DeckOverviewProps {
  summary: DeckSummary;
  mix: RoundMix;
  today: number;
  settings: FlashcardSettings;
  headingRef: RefObject<HTMLHeadingElement | null>;
  resetTriggerRef: RefObject<HTMLButtonElement | null>;
  onStart: () => void;
  onPractiseAhead: () => void;
  onSettings: (patch: Partial<FlashcardSettings>) => void;
  onReset: () => void;
  onExercise: () => void;
}

export function DeckOverview({
  summary,
  mix,
  today,
  settings,
  headingRef,
  resetTriggerRef,
  onStart,
  onPractiseAhead,
  onSettings,
  onReset,
  onExercise,
}: DeckOverviewProps) {
  const total = mixTotal(mix);
  const studied = summary.total - summary.new;
  const started = studied > 0;
  // In the one-column layout the settings would otherwise fall below the
  // round card, so render them before it (DOM order, not just visual order).
  const stacked = useStackedOverview();

  const settingsPanel = (
    <div
      className={`deck-overview__settings${stacked ? " deck-overview__settings--first" : ""}`}
      role="group"
      aria-label="Card settings"
    >
      <ChoiceGroup<RoundSize>
        legend="Cards per round"
        name="flashcard-round-size"
        value={settings.roundSize}
        options={ROUND_SIZES.map(size => ({ value: size, label: String(size) }))}
        onChange={roundSize => onSettings({ roundSize })}
      />
      <ChoiceGroup<CardFront>
        legend="Show first"
        name="flashcard-front"
        value={settings.front}
        options={[
          { value: "word", label: "Word" },
          { value: "meaning", label: "Meaning" },
        ]}
        onChange={front => onSettings({ front })}
      />
      <ChoiceGroup<CardOrder>
        legend="Order"
        name="flashcard-order"
        value={settings.order}
        options={[
          { value: "list", label: "List order" },
          { value: "shuffle", label: "Shuffle" },
        ]}
        onChange={order => onSettings({ order })}
      />
    </div>
  );

  return (
    <section className="deck-overview" aria-labelledby="deck-title">
      <div className="deck-overview__main">
        <div className="deck-overview__heading">
          <h2 id="deck-title" tabIndex={-1} ref={headingRef}>
            Your deck
          </h2>
          <p>
            {summary.total} words ·{" "}
            {started ? `${studied} studied` : "not started yet"}
          </p>
        </div>
        <DeckProgress summary={summary} />
        {stacked && settingsPanel}

        <div className={`deck-next${total === 0 ? " is-caught-up" : ""}`}>
          {total > 0 ? (
            <>
              <div className="deck-next__copy">
                <p className="deck-next__kicker">
                  {summary.learning + summary.reviewsDue > 0
                    ? "Due today"
                    : "Next round"}
                </p>
                <p className="deck-next__title">
                  {total} {total === 1 ? "card" : "cards"}
                </p>
                <p className="deck-next__mix">{describeMix(mix)}</p>
              </div>
              <button
                className="button button--primary deck-next__start"
                type="button"
                onClick={onStart}
              >
                <Play size={19} fill="currentColor" aria-hidden="true" />
                {started ? "Start round" : "Start learning"}
              </button>
            </>
          ) : (
            <>
              <div className="deck-next__copy">
                <p className="deck-next__kicker">
                  <CalendarCheck size={16} aria-hidden="true" />
                  All caught up
                </p>
                <p className="deck-next__title">Nothing is due today</p>
                <p className="deck-next__mix">
                  {summary.nextDueDay !== null
                    ? `Your next review is ${formatDueDay(summary.nextDueDay, today)}. Coming back then helps the words stick.`
                    : "Every word in this range is mastered."}
                </p>
              </div>
              {summary.nextDueDay !== null && (
                <button
                  className="button button--secondary deck-next__start"
                  type="button"
                  onClick={onPractiseAhead}
                >
                  Practise anyway
                </button>
              )}
            </>
          )}
        </div>

        <div className="deck-how">
          <h3>How it works</h3>
          <p>
            Try to recall the answer before you flip the card, then be honest:
            choose <strong>Know it</strong> only if you remembered it. Words you
            are still learning come back in your next round. Known words return
            after longer and longer gaps (1, 3, 7, 14 and 30 days) until they
            are mastered.
          </p>
        </div>
      </div>

      <div
        className={`deck-overview__side${stacked ? " deck-overview__side--links" : ""}`}
      >
        {!stacked && settingsPanel}
        <div className="deck-overview__links">
          <button
            className="flashcards-exercise-link"
            type="button"
            onClick={onExercise}
          >
            Set up an exercise on this range
            <ArrowRight size={17} aria-hidden="true" />
          </button>
          <button
            className="deck-reset"
            type="button"
            ref={resetTriggerRef}
            disabled={!started}
            onClick={onReset}
          >
            <Trash2 size={16} aria-hidden="true" />
            Reset progress for this range
          </button>
        </div>
      </div>
    </section>
  );
}
