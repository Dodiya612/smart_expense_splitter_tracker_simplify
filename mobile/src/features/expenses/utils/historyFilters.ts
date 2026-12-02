/**
 * Pure helpers for the Transaction History filters (US-13 / US-15).
 * No React Native imports, so they are unit tested with `npm test`.
 */

import type { Expense } from '../types';

export interface HistoryFilters {
  categoryId?: string | null;
  query?: string;
}

/**
 * Whether an expense belongs in the filtered list. The server does the real
 * filtering; this mirrors it for a row the screen adds itself (an undone delete),
 * so a Food expense never appears under the Transport filter.
 */
export function matchesHistoryFilters(
  expense: Pick<Expense, 'categoryId' | 'notes' | 'description' | 'merchant'>,
  { categoryId, query }: HistoryFilters
): boolean {
  if (categoryId && expense.categoryId !== categoryId) return false;
  const q = query?.trim().toLowerCase();
  if (!q) return true;
  return [expense.notes, expense.description, expense.merchant].some((text) =>
    (text ?? '').toLowerCase().includes(q)
  );
}

/**
 * first     – first page for new filters: always runs and replaces a request in flight
 * reload    – pull-to-refresh or retry with the same filters
 * next-page – infinite scroll
 */
export type FetchKind = 'first' | 'reload' | 'next-page';

/** Whether a request should be dropped instead of sent. */
export function shouldSkipFetch(kind: FetchKind, inFlight: boolean, hasMore: boolean): boolean {
  if (kind === 'first') return false;
  return inFlight || (kind === 'next-page' && !hasMore);
}
