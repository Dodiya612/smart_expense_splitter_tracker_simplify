/**
 * AI assistant chat types (T-58 / US-24), mirroring AskResponseData in
 * backend/app/schemas/assistant.py (POST /api/v1/ai/ask, T-57).
 *
 * The backend computes every figure and count; the app only displays them.
 */

/**
 * How the answer was produced:
 * - 'llm': worded by the language model, figures filled in by the backend
 * - 'template': a fixed sentence built from the figures
 * - 'fallback': the question couldn't be answered (see suggestions)
 */
export type AnswerSource = 'llm' | 'template' | 'fallback';

/** The dates the answer covers (Asia/Kolkata calendar days, inclusive). */
export interface AnswerPeriod {
  /** YYYY-MM-DD */
  from: string;
  /** YYYY-MM-DD */
  to: string;
  /** How the answer names the range, e.g. "last week", "in March 2026". */
  label: string;
}

/** A money figure from the answer, in integer paise. */
export interface AnswerFigure {
  label: string;
  amountPaise: number;
}

/** A count from the answer (expenses, days, categories…). */
export interface AnswerCount {
  label: string;
  value: number;
}

export interface AssistantAnswer {
  answer: string;
  source: AnswerSource;
  period: AnswerPeriod | null;
  figures: AnswerFigure[];
  counts: AnswerCount[];
  /** Questions to try next (tappable). Sent with fallbacks. */
  suggestions: string[];
}

export type ChatMessage =
  | { id: string; role: 'user'; text: string; status: 'sent' | 'failed' }
  | { id: string; role: 'assistant'; reply: AssistantAnswer };
