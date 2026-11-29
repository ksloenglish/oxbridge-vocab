/**
 * Flash-card progress state. Every change is merged into the latest stored data for the
 * one card it touches, so another open tab's ratings for other words survive. Changes the
 * browser refuses to store stay pending in memory for this visit and are retried on the
 * next change, focus or storage event.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { rateCard } from "@/lib/flashcardSchedule";
import type { CardRecord, Rating } from "@/lib/flashcardSchedule";
import {
  applyFlashcardChanges,
  emptyFlashcardStore,
  FLASHCARD_STORAGE_KEY,
  readFlashcardStorage,
  removeLegacyRevisionPosition,
  writeFlashcardStorage,
} from "@/lib/flashcardStorage";
import type {
  FlashcardSettings,
  FlashcardStore,
} from "@/lib/flashcardStorage";
import { browserStorage } from "@/lib/trickyWordsStorage";

export const FLASHCARD_UNAVAILABLE_WARNING =
  "Browser storage is unavailable, so flash-card progress is kept for this visit only.";
export const FLASHCARD_SAVE_WARNING =
  "Flash-card progress could not be saved in this browser. It is kept for this visit only; refreshing may lose recent ratings.";
export const FLASHCARD_INCOMPATIBLE_WARNING =
  "Flash-card progress was saved by a newer version of this site. Refresh to load it; until then this visit's ratings are not saved.";
export const FLASHCARD_CONFLICT_WARNING =
  "Some unsaved flash-card changes conflict with changes in another tab. Your changes are kept for this visit only; refreshing may lose them.";

function sameRecord(a: CardRecord | null | undefined, b: CardRecord | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.box === b.box && a.due === b.due && a.last === b.last;
}

export interface FlashcardProgress {
  store: FlashcardStore;
  warning: string | null;
  /** Rates one card and returns its previous record, for Undo. */
  rate: (id: string, rating: Rating, today: number) => CardRecord | undefined;
  /** Puts back a card's previous record exactly (undefined means "never studied"). */
  restore: (id: string, previous: CardRecord | undefined) => void;
  /** Forgets the given cards only. */
  reset: (ids: readonly string[]) => { persisted: boolean };
  updateSettings: (patch: Partial<FlashcardSettings>) => void;
  /** Re-reads the latest stored data (the storage-event and focus path). */
  refresh: () => FlashcardStore;
}

function initialStore(): FlashcardStore {
  const read = readFlashcardStorage(browserStorage());
  return read.status === "ok" ? read.store : emptyFlashcardStore();
}

function initialWarning(): string | null {
  const read = readFlashcardStorage(browserStorage());
  if (read.status === "unavailable") return FLASHCARD_UNAVAILABLE_WARNING;
  if (read.status === "incompatible") return FLASHCARD_INCOMPATIBLE_WARNING;
  return null;
}

export function useFlashcardProgress(): FlashcardProgress {
  const [store, setStore] = useState<FlashcardStore>(initialStore);
  const [warning, setWarning] = useState<string | null>(initialWarning);
  const storeRef = useRef<FlashcardStore>(store);
  const pendingCards = useRef(new Map<string, CardRecord | null>());
  const pendingSettings = useRef<Partial<FlashcardSettings> | null>(null);
  const cardBases = useRef(new Map<string, CardRecord | undefined>());
  const settingsBase = useRef<Partial<FlashcardSettings>>({});
  const conflictedCards = useRef(new Set<string>());
  const conflictedSettings = useRef(new Set<keyof FlashcardSettings>());

  const queueCard = useCallback(
    (id: string, record: CardRecord | null, base: FlashcardStore, readable: boolean) => {
      if (readable || !cardBases.current.has(id)) {
        cardBases.current.set(id, base.cards[id]);
      }
      if (readable) conflictedCards.current.delete(id);
      pendingCards.current.set(id, record);
    },
    []
  );

  /**
   * Reads the latest stored data, lets `mutate` add pending changes based on that view,
   * then writes when anything is pending. Returns true when nothing remains unsaved.
   */
  const commit = useCallback(
    (mutate?: (view: FlashcardStore, base: FlashcardStore, readable: boolean) => void): boolean => {
      const storage = browserStorage();
      const latest = readFlashcardStorage(storage);
      const base = latest.status === "ok" ? latest.store : storeRef.current;
      let view = applyFlashcardChanges(
        base,
        pendingCards.current,
        pendingSettings.current
      );
      if (mutate) {
        mutate(view, base, latest.status === "ok");
        view = applyFlashcardChanges(
          base,
          pendingCards.current,
          pendingSettings.current
        );
      }
      const hasPending =
        pendingCards.current.size > 0 || pendingSettings.current !== null;
      let nextWarning: string | null = null;
      if (latest.status === "unavailable") {
        nextWarning = FLASHCARD_UNAVAILABLE_WARNING;
      } else if (latest.status === "incompatible") {
        // Never overwrite data written by a newer version of the site.
        nextWarning = FLASHCARD_INCOMPATIBLE_WARNING;
      } else if (hasPending) {
        pendingCards.current.forEach((pending, id) => {
          if (!sameRecord(base.cards[id], cardBases.current.get(id)) &&
              !sameRecord(base.cards[id], pending)) {
            conflictedCards.current.add(id);
          }
        });
        const settingKeys = Object.keys(pendingSettings.current ?? {}) as (keyof FlashcardSettings)[];
        settingKeys.forEach(key => {
          if (base.settings[key] !== settingsBase.current[key] &&
              base.settings[key] !== pendingSettings.current?.[key]) {
            conflictedSettings.current.add(key);
          }
        });
        // Once observed, a conflict stays latched even if the other tab later
        // restores the old value. A fresh edit of that item can rebase it.
        const safeCards = new Map(Array.from(pendingCards.current).filter(
          ([id]) => !conflictedCards.current.has(id)
        ));
        const safeKeys = settingKeys.filter(key => !conflictedSettings.current.has(key));
        const safeSettings = Object.fromEntries(safeKeys.map(key =>
          [key, pendingSettings.current?.[key]]
        )) as Partial<FlashcardSettings>;
        let saveFailed = false;
        if (safeCards.size || safeKeys.length) {
          const safeView = applyFlashcardChanges(
            base, safeCards, safeKeys.length ? safeSettings : null
          );
          if (writeFlashcardStorage(safeView, storage)) {
            safeCards.forEach((_record, id) => {
              pendingCards.current.delete(id);
              cardBases.current.delete(id);
            });
            const savedKeys = new Set(safeKeys);
            const remaining = Object.entries(pendingSettings.current ?? {}).filter(
              ([key]) => !savedKeys.has(key as keyof FlashcardSettings)
            );
            safeKeys.forEach(key => { delete settingsBase.current[key]; });
            pendingSettings.current = remaining.length
              ? Object.fromEntries(remaining) as Partial<FlashcardSettings>
              : null;
            view = applyFlashcardChanges(safeView, pendingCards.current, pendingSettings.current);
          } else {
            saveFailed = true;
          }
        }
        const conflict = conflictedCards.current.size > 0 || conflictedSettings.current.size > 0;
        nextWarning = [saveFailed ? FLASHCARD_SAVE_WARNING : "", conflict ? FLASHCARD_CONFLICT_WARNING : ""]
          .filter(Boolean).join(" ") || null;
      }
      storeRef.current = view;
      setStore(view);
      setWarning(nextWarning);
      return (
        pendingCards.current.size === 0 && pendingSettings.current === null
      );
    },
    []
  );

  useEffect(() => {
    removeLegacyRevisionPosition(browserStorage());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === FLASHCARD_STORAGE_KEY) commit();
    };
    const onFocus = () => commit();
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
    };
  }, [commit]);

  const rate = useCallback(
    (id: string, rating: Rating, today: number) => {
      let previous: CardRecord | undefined;
      commit((view, base, readable) => {
        previous = view.cards[id];
        queueCard(id, rateCard(previous, rating, today), base, readable);
      });
      return previous;
    },
    [commit, queueCard]
  );

  const restore = useCallback(
    (id: string, previous: CardRecord | undefined) => {
      commit((_view, base, readable) => {
        queueCard(id, previous ? { ...previous } : null, base, readable);
      });
    },
    [commit, queueCard]
  );

  const reset = useCallback(
    (ids: readonly string[]) => {
      const persisted = commit((view, base, readable) => {
        for (const id of ids) {
          if (view.cards[id] || pendingCards.current.has(id)) {
            queueCard(id, null, base, readable);
          }
        }
      });
      return { persisted };
    },
    [commit, queueCard]
  );

  const updateSettings = useCallback(
    (patch: Partial<FlashcardSettings>) => {
      commit((_view, base, readable) => {
        for (const key of Object.keys(patch) as (keyof FlashcardSettings)[]) {
          if (readable || !(key in (pendingSettings.current ?? {}))) {
            Object.assign(settingsBase.current, { [key]: base.settings[key] });
          }
          if (readable) conflictedSettings.current.delete(key);
        }
        pendingSettings.current = {
          ...(pendingSettings.current ?? {}),
          ...patch,
        };
      });
    },
    [commit]
  );

  const refresh = useCallback(() => {
    commit();
    return storeRef.current;
  }, [commit]);

  return { store, warning, rate, restore, reset, updateSettings, refresh };
}
