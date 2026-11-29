/**
 * Pure helpers for the AI assistant chat (T-58 / US-24): reply mapping, the
 * period line, figures, question checks and error text. No React Native
 * imports, so they are unit tested (scripts/test-assistant.mjs).
 *
 * Every number shown comes from the server's tool result (integer paise).
 * The app never calculates or rounds a figure itself, except formatting for display.
 */

import type { AnswerFigure, AnswerPeriod, AnswerRow, AssistantAnswer } from '../types';

/** The server's question limit (AskRequest.question, max 1000). */
export const QUESTION_MAX = 1000;

/** Shown before the first question; the same as the server's default fallback suggestions. */
export const STARTER_SUGGESTIONS: readonly string[] = [
  'How much did I spend this week?',
  'Show my food expenses.',
  'What were my expenses yesterday?',
  'Show my monthly spending.',
];

/** At most this many list rows are shown under an answer. */
export const MAX_ROWS = 5;

type Raw = Record<string, unknown>;
const asRecord = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** Money must be a whole, non-negative number of paise; anything else is not shown. */
const asPaise = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const asCount = asPaise;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (v: unknown): string | null => {
  const s = asString(v);
  return ISO_DATE.test(s) ? s : null;
};

/** Reads `snake_case` first (tool results are plain dicts), then camelCase. */
function pick(r: Raw, snake: string): unknown {
  if (snake in r) return r[snake];
  const camel = snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return r[camel];
}

// ── Display formatting ────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-23" -> "23 Nov 2026" (no time zone conversion: it's already a Kolkata date). */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function capitalise(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** "17 Nov – 23 Nov 2026", "29 Nov 2026", "28 Dec 2025 – 3 Jan 2026". */
function dateRangeText(start: string, end: string): string {
  if (start === end) return formatDay(start);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const from = sameYear ? formatDay(start).replace(/ \d{4}$/, '') : formatDay(start);
  return `${from} – ${formatDay(end)}`;
}

/**
 * "Last week · 17 Nov – 23 Nov 2026", "Today · 29 Nov 2026", "All time", or null.
 * Server labels that are just dates ("2026-11-23", "… to …", "custom period") show the dates only.
 */
export function periodText(period: AnswerPeriod | null): string | null {
  if (!period) return null;
  const raw = period.label ?? '';
  const label = raw && !/\d{4}-\d{2}-\d{2}/.test(raw) && raw !== 'custom period' ? capitalise(raw) : null;
  const dates = period.start && period.end ? dateRangeText(period.start, period.end) : null;
  if (label && dates) return `${label} · ${dates}`;
  return label ?? dates;
}

// ── Reply mapping ─────────────────────────────────────────────────────────────

function periodOf(r: Raw): AnswerPeriod | null {
  const label = asString(pick(r, 'period_label')) || null;
  const start = asDate(pick(r, 'start_date'));
  const end = asDate(pick(r, 'end_date'));
  if (!label && !start && !end) return null;
  return { label, start, end };
}

function expenseRow(raw: unknown): AnswerRow | null {
  const e = asRecord(raw);
  const paise = asPaise(pick(e, 'amount_paise'));
  if (paise === null) return null;
  const label = asString(e.merchant) || asString(e.description) || asString(e.category) || 'Expense';
  const date = asDate(e.date);
  const category = asString(e.category);
  const detail = [date ? formatDay(date) : '', category && category !== label ? category : '']
    .filter(Boolean)
    .join(' · ');
  return { label, detail: detail || null, paise };
}

function breakdownRow(raw: unknown): AnswerRow | null {
  const c = asRecord(raw);
  const paise = asPaise(pick(c, 'total_paise'));
  const label = asString(c.category);
  if (paise === null || !label) return null;
  const count = asCount(pick(c, 'transaction_count'));
  return { label, detail: count !== null ? expensesText(count) : null, paise };
}

function expensesText(count: number): string {
  return `${count} ${count === 1 ? 'expense' : 'expenses'}`;
}

function figuresAndRows(tool: string, r: Raw): { figures: AnswerFigure[]; rows: AnswerRow[] } {
  const figures: AnswerFigure[] = [];
  const rows: AnswerRow[] = [];
  const total = asPaise(pick(r, 'total_paise'));
  const count = asCount(pick(r, 'transaction_count')) ?? asCount(r.count);
  const category = asString(r.category);
  const merchant = asString(r.merchant);

  if (tool === 'get_highest_expense') {
    const row = expenseRow(r.expense);
    if (row) {
      figures.push({ kind: 'money', label: 'Largest expense', paise: row.paise });
      rows.push(row);
    }
    return { figures, rows };
  }

  if (tool === 'get_daily_average_spending') {
    const avg = asPaise(pick(r, 'average_daily_paise'));
    const days = asCount(r.days);
    if (avg !== null) figures.push({ kind: 'money', label: 'Daily average', paise: avg });
    if (total !== null) figures.push({ kind: 'money', label: 'Total spent', paise: total });
    if (days !== null) figures.push({ kind: 'count', label: 'Days', value: days });
  } else if (total !== null) {
    const label = category ? `Spent on ${category}` : merchant ? `Spent at ${merchant}` : 'Total spent';
    figures.push({ kind: 'money', label, paise: total });
  }

  if (count !== null) {
    figures.push({ kind: 'count', label: category && tool === 'get_expenses_count' ? `${category} expenses` : 'Expenses', value: count });
  }

  if (Array.isArray(r.breakdown)) {
    rows.push(
      ...r.breakdown.map(breakdownRow).filter((x): x is AnswerRow => x !== null).slice(0, MAX_ROWS)
    );
  }
  if (Array.isArray(r.expenses)) {
    rows.push(...r.expenses.map(expenseRow).filter((x): x is AnswerRow => x !== null).slice(0, MAX_ROWS));
  }
  return { figures, rows };
}

/** POST /api/v1/ai/ask reply -> AssistantAnswer. Missing or bad values are left out. */
export function mapAskResponse(raw: unknown): AssistantAnswer {
  const d = asRecord(asRecord(raw).data);
  const answer = asString(d.answer) || "I couldn't answer that. Try one of these questions:";
  const grounded = pick(d, 'grounded') !== false;
  const toolResult = asRecord(pick(d, 'tool_result'));
  const tool = asString(pick(d, 'tool_used')) || asString(toolResult.tool);
  const hasResult = Object.keys(toolResult).length > 0;
  const { figures, rows } = hasResult ? figuresAndRows(tool, toolResult) : { figures: [], rows: [] };
  const suggestionsRaw = pick(d, 'fallback_suggestions');
  const suggestions = (Array.isArray(suggestionsRaw) ? suggestionsRaw : [])
    .map(asString)
    .filter((s) => s.length > 0 && s.length <= QUESTION_MAX);
  return {
    answer,
    grounded,
    period: hasResult ? periodOf(toolResult) : null,
    figures,
    rows,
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
  AI_QUOTA_EXCEEDED: "You've used today's assistant questions. Try again tomorrow.",
  INTERNAL_SERVER_ERROR: 'Something went wrong on the server. Try again.',
};

export function askErrorMessage(code: string, fallback: string): string {
  return ASK_ERRORS[code] ?? (fallback || 'Something went wrong. Try again.');
}

/** What a screen reader announces for an answer: the text, then the period and figures. */
export function answerAnnouncement(reply: AssistantAnswer, format: (paise: number) => string): string {
  const parts = [reply.answer];
  const period = periodText(reply.period);
  if (period) parts.push(`Period: ${period}.`);
  for (const f of reply.figures) {
    parts.push(`${f.label}: ${f.kind === 'money' ? format(f.paise) : f.value}.`);
  }
  return parts.join(' ');
}

let counter = 0;
/** Local id for a chat message (not sent to the server). */
export function messageId(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}
