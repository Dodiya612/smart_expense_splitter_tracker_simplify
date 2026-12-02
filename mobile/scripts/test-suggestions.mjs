import test from 'node:test';
import assert from 'node:assert';

import {
  SUGGESTION_DESCRIPTION_MAX,
  SUGGESTION_ENDPOINT,
  SUGGESTION_FEEDBACK_ENDPOINT,
  buildFeedbackBody,
  fetchCategorySuggestion,
  normaliseDescription,
  parseSuggestionResponse,
  postSuggestionFeedback,
  suggestionToShow,
} from '../src/features/expenses/services/suggestionApi.ts';
import { fastApiClient } from '../src/services/api/fastApiClient.ts';
import { ApiError } from '../src/services/api/types.ts';

// Seeded category UUIDs (backend migration 004, mobile utils/categoryIds.ts).
const FOOD = '00000000-0000-4000-8000-000000000001';
const TRANSPORT = '00000000-0000-4000-8000-000000000003';
const OTHER = '00000000-0000-4000-8000-000000000012';

function serverReply(overrides = {}) {
  return {
    data: {
      suggestedCategoryId: TRANSPORT,
      categoryId: TRANSPORT,
      categoryName: 'Travel & Transport',
      confidence: 0.91,
      requiresConfirmation: true,
      source: 'classifier',
      ...overrides,
    },
  };
}

async function withPost(fake, run) {
  const original = fastApiClient.post;
  fastApiClient.post = fake;
  try {
    await run();
  } finally {
    fastApiClient.post = original;
  }
}

// ── parseSuggestionResponse ───────────────────────────────────────────────────

test('maps the server UUID to the form category id', () => {
  assert.deepStrictEqual(parseSuggestionResponse(serverReply()), {
    categoryId: 'transport',
    confidence: 0.91,
    source: 'classifier',
  });
});

test('accepts snake_case and an upper-case UUID', () => {
  const r = parseSuggestionResponse({
    data: { suggested_category_id: FOOD.toUpperCase(), confidence: 0.7, source: 'history' },
  });
  assert.deepStrictEqual(r, { categoryId: 'food', confidence: 0.7, source: 'history' });
});

test('keeps llm and rule_fallback sources; unknown source becomes classifier', () => {
  assert.strictEqual(parseSuggestionResponse(serverReply({ source: 'llm' })).source, 'llm');
  assert.strictEqual(
    parseSuggestionResponse(serverReply({ source: 'rule_fallback' })).source,
    'rule_fallback'
  );
  assert.strictEqual(parseSuggestionResponse(serverReply({ source: 'magic' })).source, 'classifier');
});

test('a category the form does not know (custom UUID) gives no suggestion', () => {
  const custom = '7d9c1f2e-1111-4222-8333-444455556666';
  assert.strictEqual(
    parseSuggestionResponse(serverReply({ categoryId: custom, suggestedCategoryId: custom })),
    null
  );
});

test('bad or missing confidence gives no suggestion', () => {
  for (const confidence of [undefined, null, '0.9', Number.NaN, -0.1, 1.5]) {
    assert.strictEqual(parseSuggestionResponse(serverReply({ confidence })), null, String(confidence));
  }
  assert.strictEqual(parseSuggestionResponse(serverReply({ confidence: 0 })).confidence, 0);
  assert.strictEqual(parseSuggestionResponse(serverReply({ confidence: 1 })).confidence, 1);
});

test('replies without usable data give no suggestion', () => {
  for (const raw of [null, undefined, 'x', 42, [], {}, { data: null }, { data: [] }, { data: {} }]) {
    assert.strictEqual(parseSuggestionResponse(raw), null);
  }
  assert.strictEqual(
    parseSuggestionResponse(serverReply({ categoryId: '', suggestedCategoryId: '  ' })),
    null
  );
});

// ── fetchCategorySuggestion ───────────────────────────────────────────────────

test('calls the real endpoint with the trimmed description (no keyword stub)', async () => {
  const calls = [];
  await withPost(
    async (endpoint, body) => {
      calls.push([endpoint, body]);
      return serverReply();
    },
    async () => {
      const r = await fetchCategorySuggestion('  Uber to campus  ');
      assert.deepStrictEqual(r, { categoryId: 'transport', confidence: 0.91, source: 'classifier' });
    }
  );
  assert.deepStrictEqual(calls, [[SUGGESTION_ENDPOINT, { description: 'Uber to campus' }]]);
  assert.strictEqual(SUGGESTION_ENDPOINT, '/api/v1/ai/category-suggestion');
});

test('the answer comes from the server, not from keywords', async () => {
  // "uber" was mapped to transport by the old stub; the server says food here.
  await withPost(
    async () => serverReply({ categoryId: FOOD, suggestedCategoryId: FOOD }),
    async () => {
      const r = await fetchCategorySuggestion('Uber Eats dinner');
      assert.strictEqual(r.categoryId, 'food');
    }
  );
});

test('empty or blank text makes no request', async () => {
  let called = 0;
  await withPost(
    async () => {
      called += 1;
      return serverReply();
    },
    async () => {
      assert.strictEqual(await fetchCategorySuggestion(''), null);
      assert.strictEqual(await fetchCategorySuggestion('   \n '), null);
    }
  );
  assert.strictEqual(called, 0);
});

test('long text is cut to the server limit instead of failing with 422', async () => {
  let sent;
  await withPost(
    async (_endpoint, body) => {
      sent = body.description;
      return serverReply();
    },
    async () => {
      await fetchCategorySuggestion('a'.repeat(SUGGESTION_DESCRIPTION_MAX + 200));
    }
  );
  assert.strictEqual(sent.length, SUGGESTION_DESCRIPTION_MAX);
  assert.strictEqual(normaliseDescription(' ab '), 'ab');
});

// Fault tests: a failing or slow AI path never breaks the form.
test('server errors give null instead of throwing', async () => {
  const errors = [
    new ApiError('RATE_LIMITED', 'Too many requests', true),
    new ApiError('INTERNAL_SERVER_ERROR', 'boom', true),
    new ApiError('NETWORK_ERROR', 'offline', true),
    new Error('anything'),
  ];
  for (const err of errors) {
    await withPost(
      async () => {
        throw err;
      },
      async () => {
        assert.strictEqual(await fetchCategorySuggestion('Lunch'), null);
      }
    );
  }
});

test('a request that never answers times out to null', async () => {
  await withPost(
    () => new Promise(() => {}),
    async () => {
      const started = Date.now();
      assert.strictEqual(await fetchCategorySuggestion('Lunch', { timeoutMs: 30 }), null);
      assert.ok(Date.now() - started < 1000);
    }
  );
});

test('a reply that takes 10 s still gives a suggestion (the live server is slow)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withPost(
    () => new Promise((resolve) => setTimeout(() => resolve(serverReply()), 10_000)),
    async () => {
      const pending = fetchCategorySuggestion('Uber to campus');
      t.mock.timers.tick(10_000);
      assert.strictEqual((await pending)?.categoryId, 'transport');
    }
  );
});

test('it stops waiting after 15 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withPost(
    () => new Promise(() => {}),
    async () => {
      const pending = fetchCategorySuggestion('Uber to campus');
      t.mock.timers.tick(15_000);
      assert.strictEqual(await pending, null);
    }
  );
});

test('a suggestion equal to the selected category is not shown', () => {
  const result = { categoryId: 'transport', confidence: 0.9, source: 'classifier' };
  assert.strictEqual(suggestionToShow(result, 'transport'), null);
  assert.strictEqual(suggestionToShow(result, 'food'), result);
  assert.strictEqual(suggestionToShow(result, ''), result);
  assert.strictEqual(suggestionToShow(null, ''), null);
});

test('a malformed reply gives null', async () => {
  await withPost(
    async () => ({ unexpected: true }),
    async () => {
      assert.strictEqual(await fetchCategorySuggestion('Lunch'), null);
    }
  );
});

// ── feedback ──────────────────────────────────────────────────────────────────

test('feedback sends server UUIDs, confidence and source', () => {
  assert.deepStrictEqual(
    buildFeedbackBody({
      description: ' Uber to campus ',
      suggestedCategoryId: 'transport',
      chosenCategoryId: 'other',
      accepted: false,
      confidence: 0.91,
      source: 'llm',
    }),
    {
      description: 'Uber to campus',
      suggestedCategoryId: TRANSPORT,
      chosenCategoryId: OTHER,
      accepted: false,
      confidence: 0.91,
      source: 'llm',
    }
  );
});

test('feedback leaves out bad optional fields and skips blank text', () => {
  const body = buildFeedbackBody({
    description: 'Lunch',
    suggestedCategoryId: 'food',
    chosenCategoryId: 'food',
    accepted: true,
    confidence: 3,
    source: 'magic',
  });
  assert.deepStrictEqual(body, {
    description: 'Lunch',
    suggestedCategoryId: FOOD,
    chosenCategoryId: FOOD,
    accepted: true,
  });
  assert.strictEqual(
    buildFeedbackBody({ description: '  ', suggestedCategoryId: 'food', chosenCategoryId: 'food', accepted: true }),
    null
  );
});

test('postSuggestionFeedback calls the feedback endpoint and never throws', async () => {
  const calls = [];
  await withPost(
    async (endpoint, body) => {
      calls.push([endpoint, body]);
      return { data: { success: true } };
    },
    async () => {
      await postSuggestionFeedback({
        description: 'Lunch',
        suggestedCategoryId: 'food',
        chosenCategoryId: 'food',
        accepted: true,
      });
    }
  );
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0][0], SUGGESTION_FEEDBACK_ENDPOINT);

  await withPost(
    async () => {
      throw new ApiError('NOT_FOUND', 'Category does not exist', false);
    },
    async () => {
      await postSuggestionFeedback({
        description: 'Lunch',
        suggestedCategoryId: 'food',
        chosenCategoryId: 'food',
        accepted: true,
      });
    }
  );

  await withPost(
    () => new Promise(() => {}),
    async () => {
      await postSuggestionFeedback(
        { description: 'Lunch', suggestedCategoryId: 'food', chosenCategoryId: 'food', accepted: true },
        { timeoutMs: 30 }
      );
    }
  );
});
