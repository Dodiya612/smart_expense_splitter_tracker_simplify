/**
 * AI assistant chat types (T-58 / US-24), mirroring AskResponseData in
 * backend/app/schemas/assistant.py (POST /api/v1/ai/ask).
 *
 * The backend computes every figure; the app only displays them.
 */

/** The dates the answer covers, resolved by the server in Asia/Kolkata time. */
export interface AnswerPeriod {
  /** e.g. "last week", "this month" (server wording), or null. */
  label: string | null;
  /** YYYY-MM-DD, or null for "all time". */
  start: string | null;
  end: string | null;
}

/** One figure under the answer. Money is integer paise; counts are plain numbers. */
export type AnswerFigure =
  | { kind: 'money'; label: string; paise: number }
  | { kind: 'count'; label: string; value: number };

/** One row of a list the tool returned (recent expenses, category breakdown, largest expense). */
export interface AnswerRow {
  label: string;
  detail: string | null;
  paise: number;
}

export interface AssistantAnswer {
  answer: string;
  /** False when the server's grounding guard replaced the answer with a safe template. */
  grounded: boolean;
  period: AnswerPeriod | null;
  figures: AnswerFigure[];
  rows: AnswerRow[];
  /** Questions to try next (shown as tappable chips). */
  suggestions: string[];
}

export type ChatMessage =
  | { id: string; role: 'user'; text: string; status: 'sent' | 'failed' }
  | { id: string; role: 'assistant'; reply: AssistantAnswer };
