/** Oxbridge Ledger: pure revision-card helpers; every card field comes from the released record. */
import type {
  CollectionCatalogueItem,
  ReleaseQuestion,
  SegmentMode,
} from "@/types";
import type { CardRecord } from "./flashcardSchedule";


export interface SentencePart {
  text: string;
  highlight: boolean;
}

const LEADING_ARTICLE = /^(a|an|the)\s+(?=\S)/i;

/**
 * The example sentence is the stored cloze sentence with its single `{BLANK}` replaced by
 * the stored answer. The inserted form is the headword as used in the sentence (it may be
 * inflected), so that span is highlighted. A grammatical leading article supplied with the
 * answer ("an abrupt") stays unhighlighted unless the headword itself begins with it.
 */
export function buildExampleSentence(
  question: Pick<ReleaseQuestion, "question" | "answer" | "headword">
): SentencePart[] {
  const index = question.question.indexOf("{BLANK}");
  if (index < 0) return [{ text: question.question, highlight: false }];
  const before = question.question.slice(0, index);
  const after = question.question.slice(index + "{BLANK}".length);
  let article = "";
  let target = question.answer;
  const match = LEADING_ARTICLE.exec(question.answer);
  if (match) {
    const headwordStart = question.headword.trim().split(/\s+/)[0]?.toLowerCase();
    if (headwordStart !== match[1].toLowerCase()) {
      article = match[0];
      target = question.answer.slice(match[0].length);
    }
  }
  const parts: SentencePart[] = [];
  const lead = before + article;
  if (lead) parts.push({ text: lead, highlight: false });
  parts.push({ text: target, highlight: true });
  if (after) parts.push({ text: after, highlight: false });
  return parts;
}

/** B2 exists in both Oxford lists, so B2 cards name their list; other levels need no source tag. */
export function getCardSourceLabel(
  collection: Pick<CollectionCatalogueItem, "id" | "cefrLevel">
): string | null {
  if (collection.cefrLevel !== "B2") return null;
  if (collection.id.startsWith("ox3000")) return "Oxford 3000";
  if (collection.id.startsWith("ox5000")) return "Oxford 5000";
  return null;
}

/** Segments in catalogue order: the selected half, or both halves for Full list. */
export function getRevisionSegments(
  collection: CollectionCatalogueItem,
  mode: SegmentMode
) {
  return mode === "full"
    ? collection.segments
    : collection.segments.filter(segment => segment.id === mode);
}

/** What the meaning-first front shows in place of the word: a fixed-width gap. */
export const SENTENCE_BLANK = "_____";

/**
 * The example sentence for the meaning-first front: the highlighted word becomes a blank
 * so the card asks for the word without giving it away. A grammatical leading article
 * stays visible ("an _____ answer").
 */
export function buildBlankedSentence(
  question: Pick<ReleaseQuestion, "question" | "answer" | "headword">
): SentencePart[] {
  return buildExampleSentence(question).map(part =>
    part.highlight ? { text: SENTENCE_BLANK, highlight: true } : part
  );
}

export type CardChipTone = "new" | "learning" | "review" | "ahead";

/** The small status chip on a study card, from the word's record before this rating. */
export function getCardChip(
  record: CardRecord | undefined,
  today: number
): { label: string; tone: CardChipTone } {
  if (!record) return { label: "New", tone: "new" };
  if (record.box === 0) return { label: "Still learning", tone: "learning" };
  if (record.due <= today) return { label: "Review", tone: "review" };
  return { label: "Practice", tone: "ahead" };
}

const DUE_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/**
 * "today", "tomorrow" or a short British date such as "Tue 2 Dec". Built from parts,
 * because some engines' locale data add a comma ("Tue, 2 Dec").
 */
export function formatDueDay(day: number, today: number): string {
  if (day <= today) return "today";
  if (day === today + 1) return "tomorrow";
  const parts = DUE_DATE_FORMAT.formatToParts(new Date(day * 86_400_000));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(item => item.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}
