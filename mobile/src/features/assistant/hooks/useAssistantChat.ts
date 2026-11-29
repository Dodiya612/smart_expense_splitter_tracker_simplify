/**
 * Chat state for the AI assistant (T-58 / US-24).
 *
 * The conversation lives only on this screen (it is not stored). Each question
 * is sent on its own; the server keeps no chat history. A failed question stays
 * in the thread marked "Not sent" with Try again.
 */

import { useCallback, useRef, useState } from 'react';
import { ApiError } from '@/services/api/types';
import { askAssistant } from '../services/assistantApi';
import type { ChatMessage } from '../types';
import { messageId, questionProblem } from '../utils/assistant';

export interface UseAssistantChatReturn {
  messages: ChatMessage[];
  isSending: boolean;
  /** Error for the last question that failed, shown with Try again. */
  error: string | null;
  /** Why the typed question can't be sent (empty / too long), shown under the box. */
  inputError: string | null;
  /** Returns true when the question was accepted (the box can be cleared). */
  send: (text: string) => boolean;
  retry: () => void;
  clear: () => void;
  clearInputError: () => void;
}

export function useAssistantChat(): UseAssistantChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const failed = useRef<{ id: string; text: string } | null>(null);
  // Answers from a cleared conversation are ignored.
  const generation = useRef(0);

  const run = useCallback(async (id: string, text: string) => {
    const gen = generation.current;
    setIsSending(true);
    setError(null);
    try {
      const reply = await askAssistant(text);
      if (gen !== generation.current) return;
      failed.current = null;
      setMessages((prev) => [
        ...prev.map((m) => (m.id === id && m.role === 'user' ? { ...m, status: 'sent' as const } : m)),
        { id: messageId('a'), role: 'assistant', reply },
      ]);
    } catch (err) {
      if (gen !== generation.current) return;
      failed.current = { id, text };
      setMessages((prev) =>
        prev.map((m) => (m.id === id && m.role === 'user' ? { ...m, status: 'failed' as const } : m))
      );
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      if (gen === generation.current) setIsSending(false);
    }
  }, []);

  const send = useCallback(
    (text: string): boolean => {
      if (isSending) return false;
      const problem = questionProblem(text);
      if (problem) {
        setInputError(problem);
        return false;
      }
      setInputError(null);
      const question = text.trim();
      const id = messageId('q');
      // A new question replaces an unsent one.
      const unsent = failed.current?.id;
      failed.current = null;
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== unsent),
        { id, role: 'user', text: question, status: 'sent' },
      ]);
      void run(id, question);
      return true;
    },
    [isSending, run]
  );

  const retry = useCallback(() => {
    if (isSending || !failed.current) return;
    const { id, text } = failed.current;
    setMessages((prev) => prev.map((m) => (m.id === id && m.role === 'user' ? { ...m, status: 'sent' as const } : m)));
    void run(id, text);
  }, [isSending, run]);

  const clear = useCallback(() => {
    generation.current += 1;
    failed.current = null;
    setMessages([]);
    setError(null);
    setInputError(null);
    setIsSending(false);
  }, []);

  const clearInputError = useCallback(() => setInputError(null), []);

  return { messages, isSending, error, inputError, send, retry, clear, clearInputError };
}
