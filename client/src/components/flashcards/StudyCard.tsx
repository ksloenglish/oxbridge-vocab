/**
 * Oxbridge Ledger study card: one word, two faces stacked in the same grid cell, so the
 * card keeps its height when it flips. Tap or click flips it; once the answer shows, a
 * horizontal swipe past the threshold rates it (right = Know it, left = Still learning).
 * Keyboard users flip and rate with the action bar or the shortcuts.
 */
import { useEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import { Volume2 } from "lucide-react";
import type { Rating } from "@/lib/flashcardSchedule";
import type { CardFront } from "@/lib/flashcardStorage";
import {
  buildBlankedSentence,
  buildExampleSentence,
} from "@/lib/flashcards";
import type { CardChipTone, SentencePart } from "@/lib/flashcards";
import { speakWord } from "@/lib/speech";
import type { ReleaseQuestion } from "@/types";

interface StudyCardProps {
  question: ReleaseQuestion;
  cefrLevel: string;
  sourceLabel: string | null;
  front: CardFront;
  revealed: boolean;
  chip: { label: string; tone: CardChipTone };
  speakable: boolean;
  /** "Card 3 of 20", for the card's accessible name. */
  positionLabel: string;
  onToggle: () => void;
  /** Called once, after the card has left the desk at the end of a swipe. */
  onSwipe: (rating: Rating) => void;
}

/** Movement below this is a tap, not a drag. */
const TAP_SLOP = 10;
/** Horizontal travel that starts a rating drag. */
const DRAG_START = 12;
const FLY_OUT_MS = 170;

interface Gesture {
  id: number;
  x: number;
  y: number;
  moved: boolean;
  dragging: boolean;
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function Sentence({ parts, blank }: { parts: SentencePart[]; blank: boolean }) {
  return (
    <>
      {parts.map((part, index) =>
        !part.highlight ? (
          <span key={index}>{part.text}</span>
        ) : blank ? (
          <span className="study-card__blank" key={index}>
            <span className="visually-hidden">blank</span>
          </span>
        ) : (
          <mark key={index}>{part.text}</mark>
        )
      )}
    </>
  );
}

function ListenButton({ word }: { word: string }) {
  return (
    <button
      className="study-card__listen"
      type="button"
      aria-label={`Listen to “${word}”`}
      onClick={() => speakWord(word)}
    >
      <Volume2 size={18} aria-hidden="true" />
      <span aria-hidden="true">Listen</span>
    </button>
  );
}

function Face({
  side,
  visible,
  children,
}: {
  side: "front" | "back";
  visible: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`study-card__face study-card__face--${side}`}
      aria-hidden={!visible}
      inert={!visible}
    >
      {children}
    </div>
  );
}

export function StudyCard({
  question,
  cefrLevel,
  sourceLabel,
  front,
  revealed,
  chip,
  speakable,
  positionLabel,
  onToggle,
  onSwipe,
}: StudyCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const timer = useRef<number | null>(null);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [flying, setFlying] = useState<Rating | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  // Flipping back to the front cancels any half-finished rating gesture.
  useEffect(() => {
    if (revealed) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    gesture.current = null;
    setDragging(false);
    setDragX(0);
    setFlying(null);
  }, [revealed]);

  const threshold = () =>
    Math.min(110, (cardRef.current?.offsetWidth ?? 320) * 0.28);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (flying || !event.isPrimary || event.button !== 0) return;
    // The Listen button handles its own presses.
    if ((event.target as Element).closest("button, a")) return;
    gesture.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      dragging: false,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (Math.hypot(dx, dy) > TAP_SLOP) current.moved = true;
    if (!current.dragging) {
      if (
        !revealed ||
        Math.abs(dx) < DRAG_START ||
        Math.abs(dx) < Math.abs(dy) * 1.2
      ) {
        return;
      }
      current.dragging = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Capture is a refinement; the drag still works without it.
      }
    }
    setDragX(dx);
  };

  const settle = () => {
    setDragging(false);
    setDragX(0);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    gesture.current = null;
    if (!current || current.id !== event.pointerId) return;
    if (current.dragging) {
      const dx = event.clientX - current.x;
      if (revealed && Math.abs(dx) >= threshold()) {
        const rating: Rating = dx > 0 ? "know" : "learning";
        setDragging(false);
        setFlying(rating);
        timer.current = window.setTimeout(
          () => {
            timer.current = null;
            onSwipe(rating);
          },
          prefersReducedMotion() ? 0 : FLY_OUT_MS
        );
      } else {
        settle();
      }
      return;
    }
    if (!current.moved) onToggle();
  };

  const onPointerCancel = () => {
    gesture.current = null;
    if (!flying) settle();
  };

  const progress = Math.min(1, Math.abs(dragX) / threshold());
  const style = {
    "--drag-x": `${dragX}px`,
    "--drag-tilt": `${Math.max(-12, Math.min(12, dragX / 22))}deg`,
    "--drag-progress": flying ? 1 : progress,
  } as CSSProperties;

  const leaning = flying ?? (dragX > 0 ? "know" : dragX < 0 ? "learning" : null);
  const classes = [
    "study-card",
    revealed ? "is-revealed" : "",
    dragging ? "is-dragging" : "",
    flying ? `is-flying is-flying--${flying}` : "",
    leaning ? `is-leaning-${leaning}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const tags = (
    <div className="study-card__tags">
      <span
        className="study-card__level"
        aria-label={`CEFR level ${cefrLevel}`}
      >
        {cefrLevel}
      </span>
      {sourceLabel && (
        <span className="study-card__source">{sourceLabel}</span>
      )}
      <span className={`study-card__state study-card__state--${chip.tone}`}>
        {chip.label}
      </span>
    </div>
  );

  const wordLine = (large: boolean) => (
    <div
      className={`study-card__word${large ? " study-card__word--large" : ""}`}
    >
      <h2 lang="en">{question.headword}</h2>
      <span
        className="study-card__pos"
        aria-label={`Part of speech: ${question.partOfSpeech}`}
      >
        {question.partOfSpeech}
      </span>
      {speakable && <ListenButton word={question.headword} />}
    </div>
  );

  return (
    <div
      className={classes}
      ref={cardRef}
      style={style}
      role="group"
      aria-roledescription="flash card"
      aria-label={`${positionLabel}, ${revealed ? "answer side" : "front"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={event => {
        // Touch gives the touched child implicit capture; moving capture to the card
        // fires a bubbling lostpointercapture from that child, which is not a cancel.
        if (event.target !== event.currentTarget) return;
        const current = gesture.current;
        if (current?.dragging && current.id === event.pointerId) onPointerCancel();
      }}
    >
      <span
        className="study-card__stamp study-card__stamp--know"
        aria-hidden="true"
      >
        Know it
      </span>
      <span
        className="study-card__stamp study-card__stamp--learning"
        aria-hidden="true"
      >
        Still learning
      </span>
      <div className="study-card__inner">
        <Face side="front" visible={!revealed}>
          {tags}
          {front === "word" ? (
            <div className="study-card__prompt">{wordLine(true)}</div>
          ) : (
            <div className="study-card__prompt study-card__prompt--meaning">
              <p className="study-card__label">Meaning</p>
              <p
                className="study-card__meaning study-card__meaning--large"
                lang="zh-Hant"
              >
                {question.definition}
              </p>
              <span className="study-card__pos">{question.partOfSpeech}</span>
              <p className="study-card__label">Example</p>
              <p className="study-card__example" lang="en">
                <Sentence parts={buildBlankedSentence(question)} blank />
              </p>
            </div>
          )}
          <p className="study-card__hint">
            {front === "word"
              ? "Recall the meaning, then flip the card to check."
              : "Recall the English word, then flip the card to check."}
          </p>
        </Face>
        <Face side="back" visible={revealed}>
          {tags}
          {wordLine(false)}
          <div className="study-card__details">
            <p className="study-card__label">Meaning</p>
            <p className="study-card__meaning" lang="zh-Hant">
              {question.definition}
            </p>
            <p className="study-card__label">Example</p>
            <p className="study-card__example" lang="en">
              <Sentence parts={buildExampleSentence(question)} blank={false} />
            </p>
          </div>
        </Face>
      </div>
    </div>
  );
}
