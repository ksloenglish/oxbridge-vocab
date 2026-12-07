/** Oxbridge Ledger: a reference to the app's released words, not a whole dictionary. */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, LoaderCircle, RotateCcw, Search } from "lucide-react";
import { BrandLockup } from "@/components/BrandLockup";
import { APP_VERSION } from "@/lib/appVersion";
import { getWordIndex, lookupSuggestions, lookupWord } from "@/lib/wordLookup";
import type { LookupEntry, WordIndex } from "@/lib/wordLookup";
import type { ReleaseCatalogue } from "@/types";
import "./WordLookupView.css";

type IndexState =
  | { status: "loading" | "error"; catalogue: ReleaseCatalogue }
  | { status: "ready"; catalogue: ReleaseCatalogue; index: WordIndex };

type LookupState =
  | { status: "idle" }
  | {
      status: "loading" | "error";
      catalogue: ReleaseCatalogue;
      query: string;
      requestId: number;
    }
  | {
      status: "results";
      catalogue: ReleaseCatalogue;
      query: string;
      requestId: number;
      entries: LookupEntry[];
    };

const POS_LABELS: Record<string, string> = {
  n: "noun",
  v: "verb",
  adj: "adjective",
  adv: "adverb",
  prep: "preposition",
  pron: "pronoun",
  conj: "conjunction",
  det: "determiner",
  exclam: "exclamation",
  modal: "modal verb",
  "modal v": "modal verb",
};

/** Expand only recognised stored labels; never infer or replace unknown metadata. */
function readablePartOfSpeech(value: string): string {
  return value
    .split("/")
    .map(part => {
      const label = part.trim();
      return POS_LABELS[label.toLowerCase().replace(/\.$/, "")] ?? label;
    })
    .join(" / ");
}

export function WordLookupView({
  catalogue,
  onBack,
}: {
  catalogue: ReleaseCatalogue;
  onBack: () => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [indexState, setIndexState] = useState<IndexState>({
    status: "loading",
    catalogue,
  });
  const [indexAttempt, setIndexAttempt] = useState(0);
  const [lookupState, setLookupState] = useState<LookupState>({
    status: "idle",
  });
  const [announcement, setAnnouncement] = useState("");
  const mounted = useRef(false);
  const request = useRef(0);
  const focusRequest = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mounted.current = true;
    inputRef.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
      request.current += 1;
      focusRequest.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    request.current += 1;
    focusRequest.current = null;
    setLookupState({ status: "idle" });
    setIndexState({ status: "loading", catalogue });
    setAnnouncement("Opening word lookup…");

    // Wrapping the call also handles a synchronous loader failure.
    Promise.resolve()
      .then(() => getWordIndex(catalogue))
      .then(index => {
        if (cancelled || !mounted.current) return;
        setIndexState({ status: "ready", catalogue, index });
        setAnnouncement("Word lookup is ready.");
      })
      .catch(() => {
        if (cancelled || !mounted.current) return;
        setIndexState({ status: "error", catalogue });
        setAnnouncement("Couldn’t load the word list. Please try again.");
      });

    return () => {
      cancelled = true;
      request.current += 1;
      focusRequest.current = null;
    };
  }, [catalogue, indexAttempt]);

  // Never render the previous catalogue's index or results during a prop change.
  const index =
    indexState.catalogue === catalogue && indexState.status === "ready"
      ? indexState.index
      : null;
  const indexFailed =
    indexState.catalogue === catalogue && indexState.status === "error";
  const currentLookup: LookupState =
    lookupState.status === "idle" || lookupState.catalogue === catalogue
      ? lookupState
      : { status: "idle" };
  const suggestions = useMemo(
    () =>
      index && text.trim() ? lookupSuggestions(index, text).slice(0, 6) : [],
    [index, text]
  );
  const showSuggestions =
    suggestions.length > 0 &&
    (currentLookup.status === "idle" ||
      currentLookup.status === "error" ||
      (currentLookup.status === "results" &&
        currentLookup.entries.length === 0));

  useEffect(() => {
    if (lookupState.status !== "results" && lookupState.status !== "error")
      return;
    if (
      lookupState.catalogue !== catalogue ||
      focusRequest.current !== lookupState.requestId ||
      request.current !== lookupState.requestId
    )
      return;
    focusRequest.current = null;
    // Do not steal focus if the student has moved away while waiting.
    if (formRef.current?.contains(document.activeElement)) {
      resultHeadingRef.current?.focus();
    }
  }, [lookupState, catalogue]);

  const editText = (value: string) => {
    // Invalidate synchronously: an old promise cannot win a race with an edit.
    request.current += 1;
    focusRequest.current = null;
    setText(value);
    setLookupState({ status: "idle" });
    setAnnouncement("");
  };

  const searchFor = async (value: string, returnToInput = false) => {
    const query = value.trim();
    if (!query || !index) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    const requestId = ++request.current;
    focusRequest.current = requestId;
    setText(value);
    setLookupState({ status: "loading", catalogue, query, requestId });
    setAnnouncement(`Looking up “${query}”…`);
    // A suggestion/retry button may disappear; leave focus on a stable control.
    if (returnToInput) inputRef.current?.focus({ preventScroll: true });

    const isCurrent = () => mounted.current && request.current === requestId;
    try {
      // Suggestions are never membership results. Only the exact-lookup API is.
      const entries = await lookupWord(index, catalogue, query);
      if (!isCurrent()) return;
      setLookupState({
        status: "results",
        catalogue,
        query,
        requestId,
        entries,
      });
      setAnnouncement(
        entries.length === 0
          ? `No match for “${query}” in these app collections.`
          : `${entries.length} ${entries.length === 1 ? "entry" : "entries"} for “${query}”.`
      );
    } catch {
      if (!isCurrent()) return;
      setLookupState({ status: "error", catalogue, query, requestId });
      setAnnouncement(`Couldn’t open “${query}”. Please try again.`);
    }
  };

  const retryIndex = () => {
    request.current += 1;
    focusRequest.current = null;
    setLookupState({ status: "idle" });
    setIndexState({ status: "loading", catalogue });
    setIndexAttempt(value => value + 1);
    inputRef.current?.focus({ preventScroll: true });
  };

  const suggestionsBlock = showSuggestions && (
    <div
      className="word-lookup-suggestions"
      role="group"
      aria-labelledby={`${id}-suggestions`}
    >
      <p id={`${id}-suggestions`}>Suggestions</p>
      <ul>
        {suggestions.map(suggestion => (
          <li key={suggestion}>
            <button
              className="word-lookup-button word-lookup-suggestion"
              type="button"
              onClick={() => void searchFor(suggestion, true)}
            >
              {suggestion}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <main className="word-lookup-page">
      <header className="word-lookup-header">
        <BrandLockup compact />
        <button
          className="word-lookup-button word-lookup-back"
          type="button"
          onClick={onBack}
        >
          <ArrowLeft size={17} aria-hidden="true" />
          <span>Back to Home</span>
        </button>
      </header>

      <section className="word-lookup-folio" aria-labelledby={`${id}-title`}>
        <div className="word-lookup-intro">
          <div>
            <p className="word-lookup-kicker">Vocabulary reference</p>
            <h1 id={`${id}-title`}>Word lookup</h1>
          </div>
          <p className="word-lookup-scope" id={`${id}-scope`}>
            Search the Oxford 3000, Oxford 5000 and Cambridge C2 collections
            used in this app — not a whole dictionary.
          </p>
        </div>

        <div className="word-lookup-desk">
          <form
            className="word-lookup-form"
            ref={formRef}
            role="search"
            aria-label="Look up an app word"
            onSubmit={event => {
              event.preventDefault();
              void searchFor(text);
            }}
          >
            <label className="word-lookup-label" htmlFor={`${id}-input`}>
              Word or phrase
            </label>
            <div className="word-lookup-controls">
              <input
                id={`${id}-input`}
                ref={inputRef}
                className="word-lookup-input"
                type="search"
                name="word"
                value={text}
                maxLength={100}
                onChange={event => editText(event.currentTarget.value)}
                placeholder="e.g. anchor"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="search"
                aria-describedby={`${id}-search-hint ${id}-scope`}
                aria-controls={`${id}-results`}
              />
              <button
                className="word-lookup-button word-lookup-search"
                type="submit"
                disabled={!index || !text.trim()}
              >
                {currentLookup.status === "loading" ? (
                  <LoaderCircle
                    className="word-lookup-spinner"
                    size={18}
                    aria-hidden="true"
                  />
                ) : (
                  <Search size={18} aria-hidden="true" />
                )}
                Search
              </button>
            </div>
            <p className="word-lookup-hint" id={`${id}-search-hint`}>
              Use the complete word or phrase.
            </p>

            {!index && !indexFailed && (
              <p className="word-lookup-loading">
                <LoaderCircle
                  className="word-lookup-spinner"
                  size={18}
                  aria-hidden="true"
                />
                Opening the word list…
              </p>
            )}
            {indexFailed && (
              <div className="word-lookup-index-error">
                <p>Couldn’t load the word list.</p>
                <button
                  className="word-lookup-button word-lookup-retry"
                  type="button"
                  onClick={retryIndex}
                >
                  <RotateCcw size={17} aria-hidden="true" />
                  Try again
                </button>
              </div>
            )}

            {currentLookup.status !== "results" && suggestionsBlock}
          </form>

          <section
            className="word-lookup-results"
            id={`${id}-results`}
            aria-label="Lookup results"
            aria-busy={currentLookup.status === "loading"}
          >
            {currentLookup.status === "idle" && (
              <div className="word-lookup-welcome">
                <span className="word-lookup-folio-number" aria-hidden="true">
                  01
                </span>
                <h2>Try a word you know.</h2>
                <p>
                  Find a meaning in Traditional Chinese and an English example.
                </p>
                {!text.trim() && (
                  <button
                    className="word-lookup-button word-lookup-retry"
                    type="button"
                    disabled={!index}
                    onClick={() => void searchFor("anchor", true)}
                  >
                    Try “anchor”
                  </button>
                )}
              </div>
            )}
            {currentLookup.status === "loading" && (
              <p className="word-lookup-loading word-lookup-loading--result">
                <LoaderCircle
                  className="word-lookup-spinner"
                  size={22}
                  aria-hidden="true"
                />
                <span>Looking up “{currentLookup.query}”…</span>
              </p>
            )}
            {currentLookup.status === "error" && (
              <div className="word-lookup-message word-lookup-message--error">
                <h2 ref={resultHeadingRef} tabIndex={-1}>
                  Couldn’t open “{currentLookup.query}”
                </h2>
                <p>Please try again to see its meanings and examples.</p>
                <button
                  className="word-lookup-button word-lookup-retry"
                  type="button"
                  onClick={() => void searchFor(currentLookup.query, true)}
                >
                  <RotateCcw size={17} aria-hidden="true" />
                  Try again
                </button>
              </div>
            )}
            {currentLookup.status === "results" &&
              currentLookup.entries.length === 0 && (
                <>
                  <div className="word-lookup-message">
                    <h2 ref={resultHeadingRef} tabIndex={-1}>
                      No match for “{currentLookup.query}”
                    </h2>
                    <p>
                      This word or phrase isn’t in these app collections.{" "}
                      {showSuggestions
                        ? "Check the spelling or choose a suggestion below."
                        : "Check the spelling or try the base form, such as ‘run’ instead of ‘running’."}
                    </p>
                    <button
                      className="word-lookup-button word-lookup-retry"
                      type="button"
                      onClick={() => inputRef.current?.focus()}
                    >
                      Edit search
                    </button>
                  </div>
                  {suggestionsBlock}
                </>
              )}
            {currentLookup.status === "results" &&
              currentLookup.entries.length > 0 && (
                <>
                  <div className="word-lookup-result-heading">
                    <h2 ref={resultHeadingRef} tabIndex={-1}>
                      {currentLookup.entries.length}{" "}
                      {currentLookup.entries.length === 1 ? "entry" : "entries"}{" "}
                      for “{currentLookup.query}”
                    </h2>
                    {currentLookup.entries.length > 1 && (
                      <p>
                        Each card shows a separate meaning or collection entry.
                      </p>
                    )}
                  </div>
                  <ol className="word-lookup-entry-list">
                    {currentLookup.entries.map((entry, entryIndex) => {
                      const partOfSpeech = readablePartOfSpeech(
                        entry.partOfSpeech
                      );
                      return (
                        <li key={entry.id}>
                          <article
                            className="word-lookup-entry"
                            aria-labelledby={`${id}-entry-${entryIndex}`}
                          >
                            <div className="word-lookup-entry-tags">
                              <span className="word-lookup-level">
                                CEFR {entry.level}
                              </span>
                              <span className="word-lookup-list">
                                {entry.list}
                              </span>
                              <span
                                className="word-lookup-entry-number"
                                aria-label={`Entry ${entryIndex + 1}`}
                              >
                                {String(entryIndex + 1).padStart(2, "0")}
                              </span>
                            </div>
                            <div className="word-lookup-wordline">
                              <h3 id={`${id}-entry-${entryIndex}`} lang="en">
                                {entry.headword}
                              </h3>
                              <span
                                className="word-lookup-pos"
                                aria-label={`Part of speech: ${partOfSpeech}`}
                              >
                                {partOfSpeech}
                              </span>
                            </div>
                            <dl className="word-lookup-entry-details">
                              <div>
                                <dt>Meaning</dt>
                                <dd
                                  className="word-lookup-definition"
                                  lang="zh-Hant"
                                >
                                  {entry.definition}
                                </dd>
                              </div>
                              <div>
                                <dt>Example</dt>
                                <dd className="word-lookup-example" lang="en">
                                  {entry.example.map((part, partIndex) =>
                                    part.highlight ? (
                                      <mark key={partIndex}>{part.text}</mark>
                                    ) : (
                                      <span key={partIndex}>{part.text}</span>
                                    )
                                  )}
                                </dd>
                              </div>
                            </dl>
                          </article>
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}
          </section>
        </div>
        <p
          className="word-lookup-live"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {announcement ||
            (showSuggestions
              ? `${suggestions.length} ${suggestions.length === 1 ? "suggestion" : "suggestions"} available.`
              : "")}
        </p>
      </section>

      <footer className="word-lookup-footer">
        <span>Version {APP_VERSION}</span>
        <span>
          © {new Date().getFullYear()} K S Lo English. All Rights Reserved.
        </span>
      </footer>
    </main>
  );
}
