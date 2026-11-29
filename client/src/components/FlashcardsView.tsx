/**
 * Oxbridge Ledger flash cards: active recall with spaced review, all in this browser.
 * Overview (deck progress, next round, options) → study round (flip, then Know it or
 * Still learning) → round summary. Ratings are saved as they happen, so leaving mid-round
 * loses nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  LoaderCircle,
  Repeat2,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { BrandLockup } from "@/components/BrandLockup";
import { DeckOverview } from "@/components/flashcards/DeckOverview";
import { RoundSummary } from "@/components/flashcards/RoundSummary";
import { StudyCard } from "@/components/flashcards/StudyCard";
import type { FlashcardProgress } from "@/hooks/useFlashcardProgress";
import { APP_VERSION } from "@/lib/appVersion";
import { loadSegment } from "@/lib/data";
import { getRangeLabel } from "@/lib/exercise";
import {
  beginRound,
  canRate,
  endRound,
  recordRating,
  roundTallies,
  toggleRevealed,
  undoLast,
} from "@/lib/flashcardRound";
import type { RoundState } from "@/lib/flashcardRound";
import {
  buildPractiseAheadRound,
  buildRound,
  dayNumber,
  previewRound,
  summariseDeck,
} from "@/lib/flashcardSchedule";
import type { Rating } from "@/lib/flashcardSchedule";
import {
  getCardChip,
  getCardSourceLabel,
  getRevisionSegments,
} from "@/lib/flashcards";
import { canSpeak, stopSpeaking } from "@/lib/speech";
import type {
  CollectionCatalogueItem,
  ReleaseCatalogue,
  ReleaseQuestion,
  SegmentMode,
} from "@/types";

interface FlashcardsViewProps {
  catalogue: ReleaseCatalogue;
  collection: CollectionCatalogueItem;
  mode: SegmentMode;
  onBack: () => void;
  onExercise: () => void;
  progress: FlashcardProgress;
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; cards: ReleaseQuestion[] };

type FocusTarget = "toggle" | "summary" | "overview";

const RATING_LABEL: Record<Rating, string> = {
  know: "Know it",
  learning: "Still learning",
};

export function FlashcardsView({
  catalogue,
  collection,
  mode,
  onBack,
  onExercise,
  progress,
}: FlashcardsViewProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [round, setRoundState] = useState<RoundState | null>(null);
  // Updated synchronously, so rapid key presses, taps and late swipes see the true state.
  const roundRef = useRef<RoundState | null>(null);
  const roundCount = useRef(0);
  const focusNext = useRef<FocusTarget | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [resetStatus, setResetStatus] = useState("");
  const [speakable] = useState(canSpeak);

  const toggleRef = useRef<HTMLButtonElement>(null);
  const overviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const summaryHeadingRef = useRef<HTMLHeadingElement>(null);
  const resetTriggerRef = useRef<HTMLButtonElement>(null);
  const resetCancelRef = useRef<HTMLButtonElement>(null);
  const resetStatusRef = useRef<HTMLParagraphElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const setRound = useCallback((next: RoundState | null) => {
    roundRef.current = next;
    setRoundState(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    setRound(null);
    Promise.all(
      getRevisionSegments(collection, mode).map(segment =>
        loadSegment(segment.dataFile, catalogue.releaseVersion)
      )
    )
      .then(loaded => {
        if (cancelled) return;
        const cards = loaded.flatMap(segment => segment.questions);
        if (cards.length === 0) throw new Error("This range has no words yet.");
        setState({ status: "ready", cards });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "The flash cards could not be loaded.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [catalogue.releaseVersion, collection, mode, attempt, setRound]);

  useEffect(() => () => stopSpeaking(), []);

  const cards = state.status === "ready" ? state.cards : null;
  const ids = useMemo(() => (cards ?? []).map(card => card.id), [cards]);
  const byId = useMemo(
    () => new Map((cards ?? []).map(card => [card.id, card])),
    [cards]
  );
  const records = progress.store.cards;
  const settings = progress.store.settings;
  const [today, setToday] = useState(() => dayNumber(new Date()));
  useEffect(() => {
    const refreshDay = () => setToday(dayNumber(new Date()));
    let timer: number;
    const schedule = () => {
      const now = new Date();
      const next = new Date(now);
      next.setHours(24, 0, 0, 0);
      timer = window.setTimeout(() => {
        refreshDay();
        schedule();
      }, Math.max(1000, next.getTime() - now.getTime() + 50));
    };
    schedule();
    window.addEventListener("focus", refreshDay);
    document.addEventListener("visibilitychange", refreshDay);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refreshDay);
      document.removeEventListener("visibilitychange", refreshDay);
    };
  }, []);
  const summary = useMemo(
    () => summariseDeck(ids, records, today),
    [ids, records, today]
  );
  const nextMix = useMemo(
    () => previewRound(ids, records, today, settings.roundSize),
    [ids, records, today, settings.roundSize]
  );

  // Move focus only after the new phase or card has rendered.
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    if (target === "toggle") toggleRef.current?.focus({ preventScroll: true });
    else if (target === "summary") summaryHeadingRef.current?.focus();
    else overviewHeadingRef.current?.focus();
  }, [round]);

  const startRound = (ahead: boolean) => {
    const now = dayNumber(new Date());
    setToday(now);
    const options = {
      size: settings.roundSize,
      shuffle: settings.order === "shuffle",
    };
    const built = ahead
      ? buildRound(ids, records, now, options) ??
        buildPractiseAheadRound(ids, records, now, options)
      : buildRound(ids, records, now, options);
    if (!built) return;
    roundCount.current += 1;
    stopSpeaking();
    setResetStatus("");
    focusNext.current = "toggle";
    setRound(beginRound(built, roundCount.current));
    setAnnouncement(
      `${built.ahead ? "Practice round" : "Round"} started with ${built.ids.length} ${
        built.ids.length === 1 ? "card" : "cards"
      }. Card 1 of ${built.ids.length}.`
    );
  };

  const toggle = () => {
    const current = roundRef.current;
    if (!current || current.done) return;
    const next = toggleRevealed(current);
    setRound(next);
    setAnnouncement(next.revealed ? "Answer shown." : "Front of card shown.");
  };

  const rate = (rating: Rating, expectedPosition?: number) => {
    const current = roundRef.current;
    if (!canRate(current, expectedPosition)) return;
    const id = current.ids[current.position];
    const previous = progress.rate(id, rating, dayNumber(new Date()));
    const next = recordRating(current, rating, previous);
    stopSpeaking();
    focusNext.current = next.done ? "summary" : "toggle";
    setRound(next);
    const word = byId.get(id)?.headword ?? "";
    setAnnouncement(
      next.done
        ? `${RATING_LABEL[rating]}: ${word}. Round complete.`
        : `${RATING_LABEL[rating]}: ${word}. Card ${next.position + 1} of ${next.ids.length}.`
    );
  };

  const undo = () => {
    const current = roundRef.current;
    if (!current) return;
    const result = undoLast(current);
    if (!result) return;
    progress.restore(result.entry.id, result.entry.previous);
    focusNext.current = "toggle";
    setRound(result.state);
    const word = byId.get(result.entry.id)?.headword ?? "";
    setAnnouncement(`Rating undone. ${word} is back with its answer showing.`);
  };

  const endRoundEarly = () => {
    const current = roundRef.current;
    if (!current || current.done) return;
    stopSpeaking();
    const ended = endRound(current);
    focusNext.current = ended ? "summary" : "overview";
    setRound(ended);
    setAnnouncement(ended ? "Round ended." : "Round closed.");
  };

  const backToDeck = () => {
    focusNext.current = "overview";
    setRound(null);
  };

  // One listener for the whole visit; it always calls the latest handlers.
  const handlers = useRef({ toggle, rate, undo });
  handlers.current = { toggle, rate, undo };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = roundRef.current;
      if (!current) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      // Never act behind an open confirmation or dialog.
      if (document.querySelector("[aria-modal='true'], dialog[open]")) return;
      const key = event.key;
      if ((key === "z" || key === "Backspace") && current.history.length > 0) {
        event.preventDefault();
        if (!event.repeat) handlers.current.undo();
        return;
      }
      if (current.done) return;
      if (key === " " || key === "Enter") {
        // A focused button or link keeps its own Space/Enter behaviour.
        if (event.shiftKey || target?.closest("button, a, summary")) return;
        event.preventDefault();
        if (!event.repeat) handlers.current.toggle();
        return;
      }
      if (event.shiftKey) return;
      let action: (() => void) | null = null;
      if (key === "ArrowLeft" || key === "1") {
        if (current.revealed) action = () => handlers.current.rate("learning");
      } else if (key === "ArrowRight" || key === "2") {
        if (current.revealed) action = () => handlers.current.rate("know");
      }
      if (!action) return;
      event.preventDefault();
      if (!event.repeat) action();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openReset = () => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    setResetStatus("");
    dialog.showModal();
    resetCancelRef.current?.focus();
  };

  const cancelReset = () => {
    const dialog = dialogRef.current;
    if (!dialog?.open) return;
    dialog.close();
    resetTriggerRef.current?.focus();
  };

  const confirmReset = () => {
    const dialog = dialogRef.current;
    if (!dialog?.open) return;
    // This explicit confirmation handler is the only place that resets progress.
    const { persisted } = progress.reset(ids);
    setResetStatus(
      persisted
        ? "Flash-card progress for this range has been reset."
        : "Flash-card progress for this range has been reset for this visit only."
    );
    dialog.close();
    requestAnimationFrame(() => resetStatusRef.current?.focus());
  };

  const sourceLabel = getCardSourceLabel(collection);
  const selectionLabel =
    mode === "full"
      ? "Full list"
      : (collection.segments.find(item => item.id === mode)?.label ??
        collection.segments[0].label);
  const studying = Boolean(round && !round.done);
  const currentId = round && !round.done ? round.ids[round.position] : null;
  const currentCard = currentId ? byId.get(currentId) : undefined;
  const tallies = round ? roundTallies(round) : { know: 0, learning: 0 };

  return (
    <main className={`flashcards-page${studying ? " is-studying" : ""}`}>
      <header className="high-scores-header flashcards-header">
        <BrandLockup compact />
        <button
          className="button high-scores-back"
          type="button"
          onClick={onBack}
        >
          <ArrowLeft size={17} aria-hidden="true" />
          Back to Home
        </button>
      </header>

      <section className="flashcards-folio" aria-labelledby="flashcards-title">
        <div className="flashcards-intro">
          <div className="flashcards-intro__copy">
            <p className="flashcards-kicker">Revision · flash cards</p>
            <h1 id="flashcards-title">
              {collection.label}
              <span> · {selectionLabel}</span>
            </h1>
            <p className="flashcards-range">{getRangeLabel(collection, mode)}</p>
          </div>
        </div>

        {state.status === "loading" && (
          <div className="flashcards-message" role="status">
            <LoaderCircle className="loading-spinner" size={26} aria-hidden="true" />
            <strong>Opening the flash cards…</strong>
          </div>
        )}

        {state.status === "error" && (
          <div className="flashcards-message" role="alert">
            <strong>Flash cards unavailable.</strong>
            <span>{state.message}</span>
            <button
              className="button button--secondary"
              type="button"
              onClick={() => setAttempt(value => value + 1)}
            >
              <RotateCcw size={17} aria-hidden="true" />
              Try again
            </button>
          </div>
        )}

        {state.status === "ready" && (
          <div className="flashcards-desk">
            {progress.warning && (
              <p className="flashcards-warning" role="status">
                {progress.warning}
              </p>
            )}

            {!round && (
              <>
                <p
                  className="flashcards-reset-status"
                  ref={resetStatusRef}
                  tabIndex={-1}
                  role="status"
                >
                  {resetStatus}
                </p>
                <DeckOverview
                  summary={summary}
                  mix={nextMix}
                  today={today}
                  settings={settings}
                  headingRef={overviewHeadingRef}
                  resetTriggerRef={resetTriggerRef}
                  onStart={() => startRound(false)}
                  onPractiseAhead={() => startRound(true)}
                  onSettings={progress.updateSettings}
                  onReset={openReset}
                  onExercise={onExercise}
                />
              </>
            )}

            {round?.done && (
              <RoundSummary
                round={round}
                headwordFor={id => byId.get(id)?.headword ?? id}
                summary={summary}
                nextMix={nextMix}
                today={today}
                headingRef={summaryHeadingRef}
                onNext={() => startRound(false)}
                onPractiseAhead={() => startRound(true)}
                onBack={backToDeck}
                onUndo={undo}
                onExercise={onExercise}
              />
            )}

            {round && !round.done && currentCard && (
              <div className="study-session">
                <div className="study-bar">
                  <p className="study-bar__count">
                    <strong>
                      Card {round.position + 1}
                      <span> of {round.ids.length}</span>
                    </strong>
                    <span className="study-bar__round">
                      {round.ahead ? "Practice round" : `Round ${round.number}`}
                    </span>
                  </p>
                  <p
                    className="study-bar__tally"
                    aria-label={`So far: ${tallies.learning} still learning, ${tallies.know} known`}
                  >
                    <span className="study-tally study-tally--learning" title="Still learning">
                      <RotateCcw size={14} aria-hidden="true" />
                      {tallies.learning}
                    </span>
                    <span className="study-tally study-tally--know" title="Know it">
                      <Check size={14} aria-hidden="true" />
                      {tallies.know}
                    </span>
                  </p>
                  <div className="study-bar__tools">
                    <button
                      className="study-tool"
                      type="button"
                      onClick={undo}
                      disabled={round.history.length === 0}
                    >
                      <Undo2 size={17} aria-hidden="true" />
                      <span>Undo</span>
                    </button>
                    <button
                      className="study-tool"
                      type="button"
                      onClick={endRoundEarly}
                    >
                      <X size={17} aria-hidden="true" />
                      <span>End round</span>
                    </button>
                  </div>
                  <div
                    className="study-progress"
                    role="progressbar"
                    aria-label="Round progress"
                    aria-valuemin={0}
                    aria-valuemax={round.ids.length}
                    aria-valuenow={round.history.length}
                    aria-valuetext={`${round.history.length} of ${round.ids.length} cards rated`}
                  >
                    <span
                      style={{
                        width: `${(round.history.length / round.ids.length) * 100}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="study-stage">
                  <StudyCard
                    key={`${round.number}-${round.position}`}
                    question={currentCard}
                    cefrLevel={collection.cefrLevel}
                    sourceLabel={sourceLabel}
                    front={settings.front}
                    revealed={round.revealed}
                    chip={getCardChip(records[currentCard.id], today)}
                    speakable={speakable}
                    positionLabel={`Card ${round.position + 1} of ${round.ids.length}`}
                    onToggle={toggle}
                    onSwipe={rating => rate(rating, round.position)}
                  />
                </div>

                <div
                  className={`study-actions${round.revealed ? " is-revealed" : ""}`}
                >
                  {round.revealed && (
                    <button
                      className="button study-rate study-rate--learning"
                      type="button"
                      onClick={() => rate("learning")}
                    >
                      <RotateCcw size={19} aria-hidden="true" />
                      <span>Still learning</span>
                      <kbd aria-hidden="true">←</kbd>
                    </button>
                  )}
                  <button
                    id="study-toggle"
                    ref={toggleRef}
                    className={`button study-toggle ${
                      round.revealed ? "button--secondary" : "button--primary"
                    }`}
                    type="button"
                    onClick={toggle}
                  >
                    {round.revealed ? (
                      <>
                        <Repeat2 size={19} aria-hidden="true" />
                        <span className="study-toggle__label">Flip back</span>
                      </>
                    ) : (
                      <>
                        <span className="study-toggle__label">Show answer</span>
                        <kbd aria-hidden="true">Space</kbd>
                      </>
                    )}
                  </button>
                  {round.revealed && (
                    <button
                      className="button study-rate study-rate--know"
                      type="button"
                      onClick={() => rate("know")}
                    >
                      <Check size={19} aria-hidden="true" />
                      <span>Know it</span>
                      <kbd aria-hidden="true">→</kbd>
                    </button>
                  )}
                </div>
                <p className="study-hint study-hint--keys">
                  Keys: Space flips · ← Still learning · → Know it · Z undoes
                </p>
                <p className="study-hint study-hint--touch">
                  Tap the card to flip it. Then swipe right if you knew it, or
                  left if you are still learning.
                </p>
              </div>
            )}
          </div>
        )}

        <p className="visually-hidden" aria-live="polite">
          {announcement}
        </p>
      </section>

      <footer className="site-footer">
        <span>Version {APP_VERSION}</span>
        <span>
          © {new Date().getFullYear()} K S Lo English. All Rights Reserved.
        </span>
      </footer>

      <dialog
        className="confirm-dialog flashcards-reset-dialog"
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby="flashcards-reset-title"
        aria-describedby="flashcards-reset-description flashcards-reset-consequence"
        onCancel={event => {
          event.preventDefault();
          cancelReset();
        }}
        onKeyDown={event => {
          if (
            event.key !== "Tab" ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey
          )
            return;
          const buttons =
            event.currentTarget.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)"
            );
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <span className="dialog-icon" aria-hidden="true">
          <Trash2 size={24} />
        </span>
        <h2 id="flashcards-reset-title">Reset flash-card progress?</h2>
        <p id="flashcards-reset-description">
          This forgets your ratings for the {ids.length} words in{" "}
          {collection.label} · {selectionLabel}, so every word starts again as
          new. Words outside this range, your exercise progress, retry questions
          and high scores are kept.
        </p>
        <p id="flashcards-reset-consequence">
          <strong>This cannot be undone.</strong>
        </p>
        <div className="dialog-actions">
          <button
            className="button button--secondary"
            type="button"
            ref={resetCancelRef}
            autoFocus
            onClick={cancelReset}
          >
            Cancel
          </button>
          <button
            className="button button--danger"
            type="button"
            onClick={confirmReset}
          >
            Reset progress
          </button>
        </div>
      </dialog>
    </main>
  );
}
