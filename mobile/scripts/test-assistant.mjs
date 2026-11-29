// T-58 / US-24: AI assistant chat helpers and the /ai/ask call. Run: npm test
// Replies follow AskResponseData in backend/app/schemas/assistant.py (T-57).
import test from 'node:test';
import assert from 'node:assert';
import {
  QUESTION_MAX,
  STARTER_SUGGESTIONS,
  answerAnnouncement,
  askErrorMessage,
  formatDay,
  mapAskResponse,
  periodText,
  questionProblem,
} from '../src/features/assistant/utils/assistant.ts';
import { askAssistant } from '../src/features/assistant/services/assistantApi.ts';
import { fastApiClient } from '../src/services/api/fastApiClient.ts';
import { ApiError } from '../src/services/api/types.ts';
import { formatPaise } from '../src/utils/money.ts';

const SERVER_SUGGESTIONS = [
  'How much did I spend this week?',
  'Show my spending by category this month.',
  'Compare my spending this month with last month.',
  'Who are my top merchants this month?',
  'How am I doing on my budgets?',
  'How much do I owe across my groups?',
  'What recurring expenses are due in the next 7 days?',
  'Show my 5 most recent expenses.',
];

/** A reply as the server sends it (camelCase). */
function reply(data) {
  return {
    data: {
      answer: 'You spent ₹12,345.00 this month so far across 9 expenses.',
      source: 'llm',
      tool: 'spend_total',
      period: { from: '2026-11-01', to: '2026-11-29', label: 'this month so far' },
      figures: [
        { label: 'Total spending', amountPaise: 1234500 },
        { label: 'Average per day', amountPaise: 42569 },
      ],
      counts: [{ label: 'Expenses', value: 9 }],
      suggestions: [],
      ...data,
    },
  };
}

const FALLBACK = {
  data: {
    answer: "I couldn't answer that. Try one of these questions:",
    source: 'fallback',
    tool: null,
    period: null,
    figures: [],
    counts: [],
    suggestions: SERVER_SUGGESTIONS,
  },
};

test('llm answer: text, period, every figure in paise and every count', () => {
  const r = mapAskResponse(reply());
  assert.strictEqual(r.source, 'llm');
  assert.strictEqual(r.answer, 'You spent ₹12,345.00 this month so far across 9 expenses.');
  assert.deepStrictEqual(r.period, { from: '2026-11-01', to: '2026-11-29', label: 'this month so far' });
  assert.deepStrictEqual(r.figures, [
    { label: 'Total spending', amountPaise: 1234500 },
    { label: 'Average per day', amountPaise: 42569 },
  ]);
  assert.deepStrictEqual(r.counts, [{ label: 'Expenses', value: 9 }]);
  assert.deepStrictEqual(r.suggestions, []);
  assert.strictEqual(periodText(r.period), 'This month so far · 1 Nov – 29 Nov 2026');
});

test('template answer: top merchants last month, all rows kept', () => {
  const figures = Array.from({ length: 8 }, (_, i) => ({ label: `Merchant ${i + 1}`, amountPaise: 90000 - i * 1000 }));
  const r = mapAskResponse(
    reply({
      answer: 'Your top merchants last month: Merchant 1 ₹900.00, …',
      source: 'template',
      tool: 'top_merchants',
      period: { from: '2026-10-01', to: '2026-10-31', label: 'last month' },
      figures,
      counts: [
        { label: 'Merchants', value: 12 },
        { label: 'Merchants shown', value: 8 },
      ],
    })
  );
  assert.strictEqual(r.source, 'template');
  assert.strictEqual(r.figures.length, 8, 'every figure is shown, none cut off');
  assert.deepStrictEqual(r.figures[0], { label: 'Merchant 1', amountPaise: 90000 });
  assert.deepStrictEqual(r.counts.map((c) => c.value), [12, 8]);
  assert.strictEqual(periodText(r.period), 'Last month · 1 Oct – 31 Oct 2026');
});

test('fallback answer: no figures, the server suggestions are kept for tapping', () => {
  const r = mapAskResponse(FALLBACK);
  assert.strictEqual(r.source, 'fallback');
  assert.strictEqual(r.period, null);
  assert.deepStrictEqual(r.figures, []);
  assert.deepStrictEqual(r.counts, []);
  assert.deepStrictEqual(r.suggestions, SERVER_SUGGESTIONS);
  assert.ok(r.answer.length > 0);
});

test('zero figures and zero counts are still shown', () => {
  const r = mapAskResponse(
    reply({
      tool: 'owed_summary',
      figures: [
        { label: 'Owed to you', amountPaise: 0 },
        { label: 'You owe', amountPaise: 45000 },
      ],
      counts: [{ label: 'Groups', value: 0 }],
    })
  );
  assert.deepStrictEqual(r.figures.map((f) => f.amountPaise), [0, 45000]);
  assert.deepStrictEqual(r.counts, [{ label: 'Groups', value: 0 }]);
});

test('bad values are left out, never rounded or guessed', () => {
  const r = mapAskResponse(
    reply({
      source: 'something-new',
      period: { from: '1 Nov', to: '2026-11-05', label: 'x' },
      figures: [
        { label: 'Float', amountPaise: 1234.5 },
        { label: 'Text', amountPaise: '100' },
        { label: '', amountPaise: 100 },
        { label: 'Snake', amount_paise: 700 },
        null,
      ],
      counts: [{ label: 'Bad', value: 1.5 }, { label: 'Ok', value: 3 }, 'x'],
      suggestions: ['Show my 5 most recent expenses.', 'Show my 5 most recent expenses.', '', 42, 'x'.repeat(QUESTION_MAX + 1)],
    })
  );
  assert.strictEqual(r.source, 'fallback', 'an unknown source is treated as a fallback');
  assert.strictEqual(r.period, null);
  assert.deepStrictEqual(r.figures, [{ label: 'Snake', amountPaise: 700 }]);
  assert.deepStrictEqual(r.counts, [{ label: 'Ok', value: 3 }]);
  assert.deepStrictEqual(r.suggestions, ['Show my 5 most recent expenses.']);

  const empty = mapAskResponse(null);
  assert.ok(empty.answer.length > 0);
  assert.deepStrictEqual(empty.figures, []);
  assert.deepStrictEqual(empty.suggestions, []);
});

test('old reply fields are ignored', () => {
  const r = mapAskResponse({
    data: {
      answer: 'Old style',
      toolUsed: 'get_total_spending',
      toolResult: { total_paise: 5000, transaction_count: 2 },
      grounded: true,
      fallbackSuggestions: ['Old suggestion'],
    },
  });
  assert.deepStrictEqual(r.figures, []);
  assert.deepStrictEqual(r.counts, []);
  assert.deepStrictEqual(r.suggestions, []);
  assert.ok(!('grounded' in r) && !('rows' in r));
});

test('period text for each kind of label', () => {
  const p = (from, to, label) => periodText({ from, to, label });
  assert.strictEqual(formatDay('2026-01-05'), '5 Jan 2026');
  assert.strictEqual(p('2026-11-29', '2026-11-29', 'today'), 'Today · 29 Nov 2026');
  assert.strictEqual(p('2026-11-16', '2026-11-22', 'last week'), 'Last week · 16 Nov – 22 Nov 2026');
  assert.strictEqual(p('2026-03-01', '2026-03-31', 'in March 2026'), 'In March 2026 · 1 Mar – 31 Mar 2026');
  assert.strictEqual(p('2024-11-30', '2026-11-29', 'in the last 2 years'), 'In the last 2 years · 30 Nov 2024 – 29 Nov 2026');
  assert.strictEqual(p('2025-12-29', '2026-01-04', 'in the last 7 days'), 'In the last 7 days · 29 Dec 2025 – 4 Jan 2026');
  assert.strictEqual(p('2026-11-30', '2026-12-06', 'in the next 7 days'), 'In the next 7 days · 30 Nov – 6 Dec 2026');
  assert.strictEqual(p('2026-11-01', '2026-11-05', 'from 1 Nov 2026 to 5 Nov 2026'), 'From 1 Nov 2026 to 5 Nov 2026');
  assert.strictEqual(p('2026-11-01', '2026-11-05', ''), '1 Nov – 5 Nov 2026');
  assert.strictEqual(periodText(null), null);
});

test('question checks match the server limit of 500', () => {
  assert.strictEqual(QUESTION_MAX, 500);
  assert.strictEqual(questionProblem('   '), 'Type a question first.');
  assert.strictEqual(questionProblem('How much did I spend this month?'), null);
  assert.strictEqual(questionProblem('x'.repeat(500)), null);
  assert.match(questionProblem('x'.repeat(501)), /500/);
  assert.deepStrictEqual([...STARTER_SUGGESTIONS], SERVER_SUGGESTIONS);
});

test('errors read plainly', () => {
  assert.match(askErrorMessage('RATE_LIMIT_EXCEEDED', 'x'), /Wait a moment/);
  assert.match(askErrorMessage('REQUEST_TIMEOUT', 'x'), /too long/);
  assert.match(askErrorMessage('NETWORK_ERROR', 'x'), /connection/);
  assert.match(askErrorMessage('VALIDATION_ERROR', 'x'), /500 characters/);
  assert.strictEqual(askErrorMessage('SESSION_EXPIRED', 'Your session expired. Sign in again.'), 'Your session expired. Sign in again.');
  assert.strictEqual(askErrorMessage('SOMETHING_NEW', ''), 'Something went wrong. Try again.');
});

test('screen readers hear the answer, the period, each figure and each count', () => {
  const text = answerAnnouncement(mapAskResponse(reply()), formatPaise);
  assert.ok(text.startsWith('You spent'));
  assert.ok(text.includes('Period: This month so far · 1 Nov – 29 Nov 2026.'));
  assert.ok(text.includes(`Total spending: ${formatPaise(1234500)}.`));
  assert.ok(text.includes(`Average per day: ${formatPaise(42569)}.`));
  assert.ok(text.includes('Expenses: 9.'));
  assert.ok(answerAnnouncement(mapAskResponse(FALLBACK), formatPaise).endsWith('Suggested questions follow.'));
});

test('askAssistant posts the trimmed question, maps the reply and keeps error messages', async () => {
  const original = fastApiClient.post;
  const seen = {};
  fastApiClient.post = async (endpoint, body) => {
    seen.endpoint = endpoint;
    seen.body = body;
    return reply();
  };
  try {
    const r = await askAssistant('  How much did I spend this month?  ');
    assert.strictEqual(seen.endpoint, '/api/v1/ai/ask');
    assert.deepStrictEqual(seen.body, { question: 'How much did I spend this month?' });
    assert.strictEqual(r.figures[0].amountPaise, 1234500);
    assert.ok(!('userId' in seen.body) && !('user_id' in seen.body), 'never sends a user id');

    const fail = (err) => {
      fastApiClient.post = async () => {
        throw err;
      };
    };
    fail(new ApiError('RATE_LIMIT_EXCEEDED', 'Too many requests', true));
    await assert.rejects(askAssistant('hi'), (e) => e instanceof ApiError && /Wait a moment/.test(e.message) && e.isRetryable);

    fail(new ApiError('VALIDATION_ERROR', 'question: too long', false));
    await assert.rejects(askAssistant('hi'), (e) => e.code === 'VALIDATION_ERROR' && /500 characters/.test(e.message));

    fail(new ApiError('SESSION_EXPIRED', 'Your session expired. Sign in again.', false));
    await assert.rejects(askAssistant('hi'), (e) => e.code === 'SESSION_EXPIRED' && e.message === 'Your session expired. Sign in again.');

    fail(new ApiError('REQUEST_TIMEOUT', 'timeout', true));
    await assert.rejects(askAssistant('hi'), (e) => /too long/.test(e.message));

    fail(new TypeError('boom'));
    await assert.rejects(askAssistant('hi'), (e) => e instanceof ApiError && e.code === 'ASK_FAILED');
  } finally {
    fastApiClient.post = original;
  }
});
