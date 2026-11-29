// T-58 / US-24: AI assistant chat helpers and the /ai/ask call. Run: npm test
import test from 'node:test';
import assert from 'node:assert';
import {
  MAX_ROWS,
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

/** A reply as the server sends it: camelCase envelope, snake_case tool result. */
function reply(data) {
  return {
    data: {
      answer: 'You spent ₹2,450.00 on Food & Dining across 4 transactions last week.',
      toolUsed: 'get_spending_by_category',
      toolParameters: { category: 'Food & Dining', period: 'last week' },
      toolResult: {
        tool: 'get_spending_by_category',
        category: 'Food & Dining',
        total_paise: 245000,
        total_rupees: 2450.0,
        transaction_count: 4,
        start_date: '2026-11-16',
        end_date: '2026-11-22',
        period_label: 'last week',
      },
      grounded: true,
      fallbackSuggestions: [],
      ...data,
    },
  };
}

test('category answer: period and figures come from the tool result in paise', () => {
  const r = mapAskResponse(reply());
  assert.strictEqual(r.grounded, true);
  assert.deepStrictEqual(r.period, { label: 'last week', start: '2026-11-16', end: '2026-11-22' });
  assert.deepStrictEqual(r.figures, [
    { kind: 'money', label: 'Spent on Food & Dining', paise: 245000 },
    { kind: 'count', label: 'Expenses', value: 4 },
  ]);
  assert.deepStrictEqual(r.rows, []);
  assert.strictEqual(periodText(r.period), 'Last week · 16 Nov – 22 Nov 2026');
});

test('rupee floats are never used; bad money values are dropped', () => {
  const r = mapAskResponse(
    reply({ toolResult: { tool: 'get_total_spending', total_paise: 1234.5, total_rupees: 12.345, transaction_count: -1 } })
  );
  assert.deepStrictEqual(r.figures, []);
  const ok = mapAskResponse(reply({ toolResult: { tool: 'get_total_spending', total_paise: 0, transaction_count: 0 } }));
  assert.deepStrictEqual(ok.figures, [
    { kind: 'money', label: 'Total spent', paise: 0 },
    { kind: 'count', label: 'Expenses', value: 0 },
  ]);
});

test('breakdown and recent expenses become rows (at most five)', () => {
  const breakdown = Array.from({ length: 7 }, (_, i) => ({
    category: `Cat ${i}`,
    total_paise: 1000 * (i + 1),
    transaction_count: i + 1,
  }));
  const b = mapAskResponse(
    reply({
      toolUsed: 'get_category_breakdown',
      toolResult: { tool: 'get_category_breakdown', breakdown, total_paise: 28000, transaction_count: 28, period_label: 'this month', start_date: '2026-11-01', end_date: '2026-11-30' },
    })
  );
  assert.strictEqual(b.rows.length, MAX_ROWS);
  assert.deepStrictEqual(b.rows[0], { label: 'Cat 0', detail: '1 expense', paise: 1000 });
  assert.strictEqual(b.rows[1].detail, '2 expenses');

  const recent = mapAskResponse(
    reply({
      toolUsed: 'get_recent_expenses',
      toolResult: {
        tool: 'get_recent_expenses',
        expenses: [
          { id: 'e1', description: 'Lunch', amount_paise: 32000, amount_rupees: 320, date: '2026-11-28', category: 'Food & Dining', merchant: 'Blue Tokai' },
          { id: 'e2', description: 'Auto', amount_paise: 8000, date: '2026-11-28', category: 'Travel & Transport', merchant: null },
          { id: 'e3', description: 'Bad', amount_paise: 'lots', date: '2026-11-28' },
        ],
        count: 2,
        total_paise: 40000,
        period_label: 'yesterday',
        start_date: '2026-11-28',
        end_date: '2026-11-28',
      },
    })
  );
  assert.deepStrictEqual(recent.rows, [
    { label: 'Blue Tokai', detail: '28 Nov 2026 · Food & Dining', paise: 32000 },
    { label: 'Auto', detail: '28 Nov 2026 · Travel & Transport', paise: 8000 },
  ]);
  assert.deepStrictEqual(recent.figures, [
    { kind: 'money', label: 'Total spent', paise: 40000 },
    { kind: 'count', label: 'Expenses', value: 2 },
  ]);
  assert.strictEqual(periodText(recent.period), 'Yesterday · 28 Nov 2026');
});

test('largest expense, daily average and count tools', () => {
  const high = mapAskResponse(
    reply({
      toolUsed: 'get_highest_expense',
      toolResult: {
        tool: 'get_highest_expense',
        expense: { description: 'Rent', amount_paise: 1500000, date: '2026-11-01', category: 'Rent & Housing', merchant: null },
        period_label: 'this month',
      },
    })
  );
  assert.deepStrictEqual(high.figures, [{ kind: 'money', label: 'Largest expense', paise: 1500000 }]);
  assert.strictEqual(high.rows[0].label, 'Rent');

  const none = mapAskResponse(reply({ toolUsed: 'get_highest_expense', toolResult: { tool: 'get_highest_expense', expense: null, period_label: 'today' } }));
  assert.deepStrictEqual(none.figures, []);
  assert.strictEqual(periodText(none.period), 'Today');

  const avg = mapAskResponse(
    reply({
      toolUsed: 'get_daily_average_spending',
      toolResult: { tool: 'get_daily_average_spending', average_daily_paise: 50000, total_paise: 350000, days: 7, transaction_count: 9, start_date: '2026-11-23', end_date: '2026-11-29', period_label: 'last 7 days' },
    })
  );
  assert.deepStrictEqual(avg.figures.map((f) => f.label), ['Daily average', 'Total spent', 'Days', 'Expenses']);

  const count = mapAskResponse(
    reply({ toolUsed: 'get_expenses_count', toolResult: { tool: 'get_expenses_count', transaction_count: 3, category: 'Groceries', period_label: 'this week' } })
  );
  assert.deepStrictEqual(count.figures, [{ kind: 'count', label: 'Groceries expenses', value: 3 }]);
});

test('fallback answers keep their suggestions and show no figures', () => {
  const r = mapAskResponse({
    data: {
      answer: 'I can only help with questions about your recorded expenses…',
      toolUsed: null,
      toolResult: null,
      grounded: true,
      fallbackSuggestions: ['Show my food expenses.', 'Show my food expenses.', '', 42],
    },
  });
  assert.deepStrictEqual(r.figures, []);
  assert.strictEqual(r.period, null);
  assert.deepStrictEqual(r.suggestions, ['Show my food expenses.']);
});

test('a guarded answer is marked; an empty reply still shows text', () => {
  assert.strictEqual(mapAskResponse(reply({ grounded: false })).grounded, false);
  const empty = mapAskResponse(null);
  assert.ok(empty.answer.length > 0);
  assert.deepStrictEqual(empty.figures, []);
});

test('period text', () => {
  assert.strictEqual(formatDay('2026-01-05'), '5 Jan 2026');
  assert.strictEqual(periodText({ label: 'all time', start: null, end: null }), 'All time');
  assert.strictEqual(periodText({ label: 'this year', start: '2026-01-01', end: '2026-12-31' }), 'This year · 1 Jan – 31 Dec 2026');
  assert.strictEqual(periodText({ label: 'last 7 days', start: '2025-12-29', end: '2026-01-04' }), 'Last 7 days · 29 Dec 2025 – 4 Jan 2026');
  assert.strictEqual(periodText({ label: '2026-11-01 to 2026-11-05', start: '2026-11-01', end: '2026-11-05' }), '1 Nov – 5 Nov 2026');
  assert.strictEqual(periodText({ label: 'custom period', start: null, end: null }), null);
  assert.strictEqual(periodText(null), null);
});

test('question checks match the server limits', () => {
  assert.strictEqual(questionProblem('   '), 'Type a question first.');
  assert.strictEqual(questionProblem('How much on food?'), null);
  assert.strictEqual(questionProblem('x'.repeat(QUESTION_MAX)), null);
  assert.match(questionProblem('x'.repeat(QUESTION_MAX + 1)), /1000/);
  assert.strictEqual(STARTER_SUGGESTIONS.length, 4);
});

test('errors read plainly', () => {
  assert.match(askErrorMessage('RATE_LIMIT_EXCEEDED', 'x'), /Wait a moment/);
  assert.match(askErrorMessage('REQUEST_TIMEOUT', 'x'), /too long/);
  assert.match(askErrorMessage('NETWORK_ERROR', 'x'), /connection/);
  assert.strictEqual(askErrorMessage('SOMETHING_NEW', 'Server text'), 'Server text');
});

test('screen readers hear the answer, the period and each figure', () => {
  const text = answerAnnouncement(mapAskResponse(reply()), formatPaise);
  assert.ok(text.startsWith('You spent'));
  assert.ok(text.includes('Period: Last week · 16 Nov – 22 Nov 2026.'));
  assert.ok(text.includes(`Spent on Food & Dining: ${formatPaise(245000)}.`));
  assert.ok(text.includes('Expenses: 4.'));
});

test('askAssistant posts the trimmed question and maps the reply', async () => {
  const original = fastApiClient.post;
  const seen = {};
  fastApiClient.post = async (endpoint, body) => {
    seen.endpoint = endpoint;
    seen.body = body;
    return reply();
  };
  try {
    const r = await askAssistant('  How much on food last week?  ');
    assert.strictEqual(seen.endpoint, '/api/v1/ai/ask');
    assert.deepStrictEqual(seen.body, { question: 'How much on food last week?' });
    assert.strictEqual(r.figures[0].paise, 245000);
    assert.ok(!('userId' in seen.body) && !('user_id' in seen.body), 'never sends a user id');

    fastApiClient.post = async () => {
      throw new ApiError('RATE_LIMIT_EXCEEDED', 'Too many requests', true);
    };
    await assert.rejects(askAssistant('hi'), (err) => err instanceof ApiError && /Wait a moment/.test(err.message) && err.isRetryable);

    fastApiClient.post = async () => {
      throw new TypeError('boom');
    };
    await assert.rejects(askAssistant('hi'), (err) => err instanceof ApiError && err.code === 'ASK_FAILED');
  } finally {
    fastApiClient.post = original;
  }
});
