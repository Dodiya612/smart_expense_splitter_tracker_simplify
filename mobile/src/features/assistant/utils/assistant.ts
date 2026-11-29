/**
 * Pure helpers for the AI assistant chat (T-58 / US-24): reply mapping, the
 * period line, question checks and error text. No React Native imports, so
 * they are unit tested (scripts/test-assistant.mjs).
 *
 * The reply format is AskResponseData in backend/app/schemas/assistant.py.
 * Every number shown comes from the server (money in integer paise); the app
 * never calculates a figure, it only formats it.
 */

import type { AnswerCount, AnswerFigure, AnswerPeriod, AnswerSource, AssistantAnswer } from '../types';

/** The server's question limit (AskRequest.question, max 500). */
export const QUESTION_MAX = 500;

/**
 * Shown before the first question: the server's own suggestions
 * (backend/app/ai/fallbacks.py), each one answerable without the language model.
 */
export const STARTER_SUGGESTIONS: readonly string[] = [
  'How much did I spend this week?',
  'Show my spending by category this month.',
  'Compare my spending this month with last month.',
  'Who are my top merchants this month?',
  'How am I doing on my budgets?',
  'How much do I owe across my groups?',
  'What recurring expenses are due in the next 7 days?',
  'Show my 5 most recent expenses.',
];

type Raw = Record<string, unknown>;
const asRecord = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** Whole numbers only: money is integer paise, counts are integers. Anything else is not shown. */
const asInt = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (v: unknown): string | null => {
  const s = asString(v);
  return ISO_DATE.test(s) ? s : null;
};
const SOURCES: readonly string[] = ['llm', 'template', 'fallback'];

// ── Display formatting ────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-23" -> "23 Nov 2026", the same format the server uses in answers. */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function capitalise(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** "17 Nov – 23 Nov 2026", "29 Nov 2026", "28 Dec 2025 – 3 Jan 2026". */
function dateRangeText(from: string, to: string): string {
  if (from === to) return formatDay(from);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const start = sameYear ? formatDay(from).replace(/ \d{4}$/, '') : formatDay(from);
  return `${start} – ${formatDay(to)}`;
}

/**
 * "Last week · 16 Nov – 22 Nov 2026", "Today · 29 Nov 2026", or the label alone
 * when it already names the dates ("From 1 Nov 2026 to 5 Nov 2026").
 */
export function periodText(period: AnswerPeriod | null): string | null {
  if (!period) return null;
  const label = capitalise(period.label);
  if (label && label.includes(formatDay(period.from))) return label;
  const dates = dateRangeText(period.from, period.to);
  return label ? `${label} · ${dates}` : dates;
}

// ── Reply mapping ─────────────────────────────────────────────────────────────

function mapPeriod(v: unknown): AnswerPeriod | null {
  const p = asRecord(v);
  const from = asDate(p.from);
  const to = asDate(p.to);
  if (!from || !to) return null;
  return { from, to, label: asString(p.label) };
}

function mapFigure(v: unknown): AnswerFigure | null {
  const f = asRecord(v);
  const label = asString(f.label);
  const amountPaise = asInt(f.amountPaise ?? f.amount_paise);
  return label && amountPaise !== null ? { label, amountPaise } : null;
}

function mapCount(v: unknown): AnswerCount | null {
  const c = asRecord(v);
  const label = asString(c.label);
  const value = asInt(c.value);
  return label && value !== null ? { label, value } : null;
}

function list<T>(v: unknown, map: (x: unknown) => T | null): T[] {
  return (Array.isArray(v) ? v : []).map(map).filter((x): x is T => x !== null);
}

/** POST /api/v1/ai/ask reply -> AssistantAnswer. Missing or bad values are left out. */
export function mapAskResponse(raw: unknown): AssistantAnswer {
  const d = asRecord(asRecord(raw).data);
  const rawSource = asString(d.source);
  const source: AnswerSource = SOURCES.includes(rawSource) ? (rawSource as AnswerSource) : 'fallback';
  const suggestions = list(d.suggestions, (s) => {
    const q = asString(s);
    return q && q.length <= QUESTION_MAX ? q : null;
  });
  return {
    answer: asString(d.answer) || "I couldn't answer that. Try one of these questions:",
    source,
    period: mapPeriod(d.period),
    figures: list(d.figures, mapFigure),
    counts: list(d.counts, mapCount),
    suggestions: Array.from(new Set(suggestions)),
  };
}

// ── Questions and errors ──────────────────────────────────────────────────────

/** Why a question can't be sent, or null when it's fine. */
export function questionProblem(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return 'Type a question first.';
  if (trimmed.length > QUESTION_MAX) return `Questions can be up to ${QUESTION_MAX} characters.`;
  return null;
}

const ASK_ERRORS: Record<string, string> = {
  REQUEST_TIMEOUT: 'The assistant took too long to answer. Try again.',
  NETWORK_ERROR: "Couldn't reach the server. Check your connection and try again.",
  RATE_LIMITED: "You're asking very quickly. Wait a moment and try again.",
  RATE_LIMIT_EXCEEDED: "You're asking very quickly. Wait a moment and try again.",
  RATE_LIMITER_UNAVAILABLE: 'The assistant is busy right now. Try again in a moment.',
  AI_QUOTA_EXCEEDED: "You've used today's assistant questions. Try again tomorrow.",
  VALIDATION_ERROR: `That question can't be sent. Keep it under ${QUESTION_MAX} characters and try again.`,
  INTERNAL_SERVER_ERROR: 'Something went wrong on the server. Try again.',
};

export function askErrorMessage(code: string, fallback: string): string {
  return ASK_ERRORS[code] ?? (fallback || 'Something went wrong. Try again.');
}

/** What a screen reader announces for an answer: the text, the period, each figure and count. */
export function answerAnnouncement(reply: AssistantAnswer, format: (paise: number) => string): string {
  const parts = [reply.answer];
  const period = periodText(reply.period);
  if (period) parts.push(`Period: ${period}.`);
  for (const f of reply.figures) parts.push(`${f.label}: ${format(f.amountPaise)}.`);
  for (const c of reply.counts) parts.push(`${c.label}: ${c.value}.`);
  if (reply.suggestions.length > 0) parts.push('Suggested questions follow.');
  return parts.join(' ');
}

let counter = 0;
/** Local id for a chat message (not sent to the server). */
export function messageId(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}
