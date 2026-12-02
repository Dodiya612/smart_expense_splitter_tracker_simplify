/**
 * T-23b / US-26 – Category suggestion API (B5: now calls the real backend).
 *
 *   POST /api/v1/ai/category-suggestion           { description }
 *   POST /api/v1/ai/category-suggestion/feedback  { description, suggestedCategoryId,
 *                                                   chosenCategoryId, accepted, confidence, source }
 *
 * The backend runs the three-layer pipeline (user history -> ML classifier ->
 * LLM fallback below 60% confidence) and answers with a category UUID. The
 * form uses short ids ('food', ...), so UUIDs are mapped both ways with
 * utils/categoryIds.ts, the same mapping the expense API uses.
 *
 * A suggestion is best-effort and must never block saving (US-26):
 *  - every request has its own timeout (SUGGESTION_TIMEOUT_MS);
 *  - any error, timeout or unexpected reply gives `null` (no chip), never a throw;
 *  - a category the form doesn't know (e.g. a custom one) is not shown.
 *
 * `fetchCategorySuggestion` is debounced at the call-site (useCategorySuggestion);
 * this function itself makes one API request per call.
 */

import { fastApiClient } from '@/services/api/fastApiClient';
import { CATEGORIES } from '../types';
import type { SuggestionFeedback, SuggestionResponse, SuggestionSource } from '../types';
import { fromServerCategoryId, toServerCategoryId } from '../utils/categoryIds';

// Re-exported from types; declared here for documentation proximity.
export type { SuggestionResponse, SuggestionFeedback };

export const SUGGESTION_ENDPOINT = '/api/v1/ai/category-suggestion';
export const SUGGESTION_FEEDBACK_ENDPOINT = '/api/v1/ai/category-suggestion/feedback';

/**
 * Give up on a suggestion after this long; the user just picks a category.
 * The deployed server takes about 10 s to answer, so 5 s never showed a chip.
 * Waiting costs nothing: the form stays usable and can be saved meanwhile.
 */
export const SUGGESTION_TIMEOUT_MS = 15000;

/** The backend rejects descriptions longer than this (CategorySuggestionRequest). */
export const SUGGESTION_DESCRIPTION_MAX = 500;

const SOURCES: readonly SuggestionSource[] = ['history', 'classifier', 'llm', 'rule_fallback'];
const KNOWN_FORM_IDS = new Set(CATEGORIES.map((c) => c.id));

/** The suggestion to show: none when it's what the form already has selected. */
export function suggestionToShow(
  result: SuggestionResponse | null,
  currentCategoryId: string
): SuggestionResponse | null {
  return result && result.categoryId !== currentCategoryId ? result : null;
}

/** Trim and cut to the backend's limit; '' means "nothing to send". */
export function normaliseDescription(description: string): string {
  return description.trim().slice(0, SUGGESTION_DESCRIPTION_MAX).trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Turn the server reply `{ data: { categoryId, confidence, source, ... } }`
 * into a form suggestion, or `null` when it can't be used. Accepts camelCase
 * (what the server sends) and snake_case.
 */
export function parseSuggestionResponse(raw: unknown): SuggestionResponse | null {
  const data = asRecord(asRecord(raw)?.data);
  if (!data) return null;

  const serverId = firstString(data, [
    'categoryId',
    'suggestedCategoryId',
    'category_id',
    'suggested_category_id',
  ]);
  if (!serverId) return null;

  const categoryId = fromServerCategoryId(serverId);
  if (!KNOWN_FORM_IDS.has(categoryId)) return null;

  const confidence = data.confidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return null;
  if (confidence < 0 || confidence > 1) return null;

  const rawSource = data.source;
  const source: SuggestionSource = SOURCES.includes(rawSource as SuggestionSource)
    ? (rawSource as SuggestionSource)
    : 'classifier';

  return { categoryId, confidence, source };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SUGGESTION_TIMEOUT')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export interface SuggestionRequestOptions {
  /** Overrides SUGGESTION_TIMEOUT_MS (used by tests). */
  timeoutMs?: number;
}

/**
 * Ask the backend for a category. Resolves to `null` when there is nothing to
 * suggest or anything goes wrong, so the caller never has to handle an error.
 */
export async function fetchCategorySuggestion(
  description: string,
  options: SuggestionRequestOptions = {}
): Promise<SuggestionResponse | null> {
  const text = normaliseDescription(description);
  if (!text) return null;

  try {
    const raw = await withTimeout(
      fastApiClient.post<unknown>(SUGGESTION_ENDPOINT, { description: text }),
      options.timeoutMs ?? SUGGESTION_TIMEOUT_MS
    );
    return parseSuggestionResponse(raw);
  } catch {
    return null;
  }
}

/** The request body for the feedback endpoint (server category UUIDs). */
export function buildFeedbackBody(feedback: SuggestionFeedback): Record<string, unknown> | null {
  const description = normaliseDescription(feedback.description);
  if (!description) return null;

  const body: Record<string, unknown> = {
    description,
    suggestedCategoryId: toServerCategoryId(feedback.suggestedCategoryId),
    chosenCategoryId: toServerCategoryId(feedback.chosenCategoryId),
    accepted: feedback.accepted,
  };
  if (
    typeof feedback.confidence === 'number' &&
    Number.isFinite(feedback.confidence) &&
    feedback.confidence >= 0 &&
    feedback.confidence <= 1
  ) {
    body.confidence = feedback.confidence;
  }
  if (feedback.source && SOURCES.includes(feedback.source)) {
    body.source = feedback.source;
  }
  return body;
}

/**
 * Send the user's final choice so the history layer learns (US-26).
 * Fire-and-forget: never throws and never blocks the form save.
 */
export async function postSuggestionFeedback(
  feedback: SuggestionFeedback,
  options: SuggestionRequestOptions = {}
): Promise<void> {
  const body = buildFeedbackBody(feedback);
  if (!body) return;

  try {
    await withTimeout(
      fastApiClient.post<unknown>(SUGGESTION_FEEDBACK_ENDPOINT, body),
      options.timeoutMs ?? SUGGESTION_TIMEOUT_MS
    );
  } catch {
    // Feedback is optional; a failure must not reach the user.
  }
}
