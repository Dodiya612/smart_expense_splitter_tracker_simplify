import test from 'node:test';
import assert from 'node:assert';
import { DEFAULT_BUDGET_CATEGORIES, getCategoryMeta } from '../src/features/budgets/utils/categories.ts';
import { hasSuggestedLimit } from '../src/features/budgets/utils/recommendation.ts';

// Budget categories and the suggested limit (US-25).

const FOOD_ID = '00000000-0000-4000-8000-000000000001';

test('the twelve categories have their own id, form id, name and icon', () => {
  assert.strictEqual(DEFAULT_BUDGET_CATEGORIES.length, 12);
  for (const field of ['id', 'formId', 'name', 'icon']) {
    assert.strictEqual(new Set(DEFAULT_BUDGET_CATEGORIES.map((c) => c[field])).size, 12, field);
  }
});

test('ids keep their full length when the number has two digits', () => {
  const ids = DEFAULT_BUDGET_CATEGORIES.map((c) => c.id);
  assert.strictEqual(ids[0], FOOD_ID);
  assert.strictEqual(ids[8], '00000000-0000-4000-8000-000000000009');
  assert.strictEqual(ids[9], '00000000-0000-4000-8000-000000000010');
  assert.strictEqual(ids[11], '00000000-0000-4000-8000-000000000012');
});

test('every category is found by its id', () => {
  for (const category of DEFAULT_BUDGET_CATEGORIES) {
    assert.deepStrictEqual(getCategoryMeta(category.id), category);
  }
  assert.deepStrictEqual(getCategoryMeta(FOOD_ID), {
    id: FOOD_ID,
    formId: 'food',
    name: 'Food & Dining',
    icon: 'restaurant-outline',
  });
});

test('an overall budget has no category', () => {
  for (const none of [null, undefined, '']) {
    assert.strictEqual(getCategoryMeta(none), null);
  }
});

test('a category the app does not know is shown as a custom one and keeps its id', () => {
  const ids = ['7c9e6679-7425-40de-944b-e07fc1f90ae7', '00000000-0000-4000-8000-000000000013', 'food', ` ${FOOD_ID}`];
  for (const id of ids) {
    assert.deepStrictEqual(getCategoryMeta(id), {
      id,
      formId: id,
      name: 'Custom Category',
      icon: 'pricetag-outline',
    });
  }
});

test('only an amount above ₹0 is a suggestion', () => {
  const cases = [
    [0, false],
    [-1, false],
    [1, true],
    [10000, true],
    [Number.MAX_SAFE_INTEGER, true],
    [undefined, false],
    [null, false],
    [Number.NaN, false],
  ];
  for (const [recommendedLimitPaise, expected] of cases) {
    assert.strictEqual(hasSuggestedLimit({ recommendedLimitPaise }), expected, String(recommendedLimitPaise));
  }
});
