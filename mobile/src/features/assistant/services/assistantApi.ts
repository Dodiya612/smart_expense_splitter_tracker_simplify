/**
 * AI assistant API (T-58 / US-24): POST /api/v1/ai/ask (T-57).
 *
 * The server picks one of eight query tools, computes the figures for the
 * signed-in user only, and checks the answer against them. When it can't
 * answer it still replies 200 with fallback suggestions.
 */

import { fastApiClient } from '@/services/api/fastApiClient';
import { ApiError } from '@/services/api/types';
import type { AssistantAnswer } from '../types';
import { askErrorMessage, mapAskResponse } from '../utils/assistant';

export async function askAssistant(question: string): Promise<AssistantAnswer> {
  try {
    const raw = await fastApiClient.post<unknown>('/api/v1/ai/ask', { question: question.trim() });
    return mapAskResponse(raw);
  } catch (err) {
    if (err instanceof ApiError) {
      throw new ApiError(err.code, askErrorMessage(err.code, err.message), err.isRetryable, err.detail);
    }
    throw new ApiError('ASK_FAILED', 'Something went wrong. Try again.', true);
  }
}
