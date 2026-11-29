/** Oxbridge Ledger deck progress: one segmented rule, read left to right from mastered to new. */
import type { DeckSummary } from "@/lib/flashcardSchedule";

const SEGMENTS = [
  { key: "mastered", label: "Mastered" },
  { key: "known", label: "Known" },
  { key: "learning", label: "Still learning" },
  { key: "new", label: "New" },
] as const;

export function describeDeck(summary: DeckSummary): string {
  return SEGMENTS.map(
    segment => `${summary[segment.key]} ${segment.label.toLowerCase()}`
  ).join(", ");
}

export function DeckProgress({ summary }: { summary: DeckSummary }) {
  const total = Math.max(summary.total, 1);
  return (
    <div className="deck-progress">
      <div
        className="deck-progress__bar"
        role="img"
        aria-label={`Deck progress: ${describeDeck(summary)}, of ${summary.total} words`}
      >
        {SEGMENTS.map(segment =>
          summary[segment.key] > 0 ? (
            <span
              key={segment.key}
              className={`deck-progress__segment deck-progress__segment--${segment.key}`}
              style={{ width: `${(summary[segment.key] / total) * 100}%` }}
            />
          ) : null
        )}
      </div>
      <ul className="deck-progress__legend" aria-hidden="true">
        {SEGMENTS.map(segment => (
          <li key={segment.key}>
            <span
              className={`deck-progress__swatch deck-progress__segment--${segment.key}`}
            />
            <strong>{summary[segment.key]}</strong>
            {segment.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
