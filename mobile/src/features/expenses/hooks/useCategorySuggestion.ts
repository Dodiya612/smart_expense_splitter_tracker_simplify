/**
 * useCategorySuggestion – T-23b / US-26
 *
 * Debounces the description input by 400 ms (per US-26 spec) then calls the
 * suggestion API.  Returns the current suggestion state.
 *
 * Rules enforced:
 *  - Input debounced 400 ms; clears instantly on empty input.
 *  - Never blocks saving: errors are swallowed (suggestion is best-effort).
 *  - `accept(categoryId)` and `override(categoryId)` both post feedback so the
 *    user-history layer improves.
 *  - Suggestion is cleared whenever the user manually selects a category, or
 *    when the notes/description field is cleared. A suggestion still on its way
 *    is dropped too, so a slow reply never questions a choice already made.
 *
 * Usage:
 *   const { suggestion, isLoading, accept, override, dismiss } =
 *     useCategorySuggestion({ description: values.notes, currentCategoryId: values.categoryId });
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchCategorySuggestion,
  postSuggestionFeedback,
  suggestionToShow,
} from '../services/suggestionApi';
import type { SuggestionResponse } from '../types';

const DEBOUNCE_MS = 400;

export interface UseCategorySuggestionOptions {
  /** The free-text description the user is typing (the Notes field, US-26). */
  description: string;
  /** The category currently selected so we can decide whether to show the chip. */
  currentCategoryId: string;
}

export interface UseCategorySuggestionReturn {
  /** The latest suggestion from the API, or null. */
  suggestion: SuggestionResponse | null;
  /** True while a debounced request is in flight. */
  isLoading: boolean;
  /**
   * Call when the user taps "Accept" on the suggestion chip.
   * Posts feedback (accepted = true) and clears the chip.
   * Returns the accepted categoryId so the caller can update the form.
   */
  accept: () => string | null;
  /**
   * Call whenever the user manually picks a category. Clears the chip, stops waiting
   * for a suggestion that hasn't arrived, and posts feedback (accepted = false) if
   * the pick differs from the suggestion on screen.
   */
  override: (chosenCategoryId: string) => void;
  /** Dismiss the chip without sending feedback (e.g. user clears the field). */
  dismiss: () => void;
}

export function useCategorySuggestion({
  description,
  currentCategoryId,
}: UseCategorySuggestionOptions): UseCategorySuggestionReturn {
  const [suggestion, setSuggestion] = useState<SuggestionResponse | null>(null);
  // Loading from the first render when there is already text to suggest for.
  const [isLoading, setIsLoading] = useState(() => Boolean(description.trim()));

  // B10: react to a new description while rendering, not with a setState inside the
  // effect (https://react.dev/learn/you-might-not-need-an-effect). Blank text clears
  // the chip at once; any other text shows "Suggesting…" until the reply arrives.
  const [prevDescription, setPrevDescription] = useState(description);
  if (description !== prevDescription) {
    setPrevDescription(description);
    if (description.trim()) {
      setIsLoading(true);
    } else {
      setSuggestion(null);
      setIsLoading(false);
    }
  }

  // Keep the last description that produced a suggestion for feedback.
  const lastDescriptionRef = useRef<string>('');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // B5: the real API can answer out of order; only the newest request may
  // update the chip, so a slow reply for old text never replaces a newer one.
  const requestIdRef = useRef(0);
  // The category can change while a request is out, so compare with the latest one.
  const currentCategoryRef = useRef(currentCategoryId);
  useEffect(() => {
    currentCategoryRef.current = currentCategoryId;
  }, [currentCategoryId]);

  useEffect(() => {
    // Clear previous debounce
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const requestId = ++requestIdRef.current;

    // Blank text: nothing to ask. The bump above drops any reply still on its way;
    // the chip itself was already cleared during render.
    if (!description.trim()) return;

    debounceRef.current = setTimeout(async () => {
      try {
        const result = await fetchCategorySuggestion(description);
        if (requestId !== requestIdRef.current) return;
        lastDescriptionRef.current = description;

        // Only show if the suggestion differs from what's already selected.
        setSuggestion(suggestionToShow(result, currentCategoryRef.current));
      } catch {
        // Never block the form on a suggestion error (US-26).
        if (requestId === requestIdRef.current) setSuggestion(null);
      } finally {
        if (requestId === requestIdRef.current) setIsLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [description]);

  const accept = useCallback((): string | null => {
    if (!suggestion) return null;
    const accepted = suggestion.categoryId;

    // Fire-and-forget feedback (never blocks saving).
    postSuggestionFeedback({
      description: lastDescriptionRef.current,
      suggestedCategoryId: suggestion.categoryId,
      chosenCategoryId: accepted,
      accepted: true,
      confidence: suggestion.confidence,
      source: suggestion.source,
    }).catch(() => {});

    setSuggestion(null);
    return accepted;
  }, [suggestion]);

  const override = useCallback(
    (chosenCategoryId: string) => {
      // Stop waiting: the user has decided.
      if (debounceRef.current) clearTimeout(debounceRef.current);
      requestIdRef.current += 1;
      setIsLoading(false);

      if (!suggestion) return;
      setSuggestion(null);
      if (chosenCategoryId === suggestion.categoryId) return;

      postSuggestionFeedback({
        description: lastDescriptionRef.current,
        suggestedCategoryId: suggestion.categoryId,
        chosenCategoryId,
        accepted: false,
        confidence: suggestion.confidence,
        source: suggestion.source,
      }).catch(() => {});
    },
    [suggestion]
  );

  const dismiss = useCallback(() => {
    setSuggestion(null);
  }, []);

  return { suggestion, isLoading, accept, override, dismiss };
}
