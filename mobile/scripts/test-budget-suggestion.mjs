import test from 'node:test';
import assert from 'node:assert';
import { mapBudgetRecommendation } from '../src/features/budgets/services/budgetsApi.ts';
import { hasSuggestedLimit } from '../src/features/budgets/utils/recommendation.ts';

const raw = (recommendedLimitPaise) => ({
  categoryId: null,
  categoryName: null,
  savingsLevelPercent: 10,
  hasSufficientHistory: recommendedLimitPaise > 0,
  historicalMonths: [],
  baselinePaise: 0,
  rawMedianPaise: 0,
  savingsPaise: 0,
  recommendedLimitPaise,
  explanation: 'x',
  source: 'template_fallback',
});

test('US-25: a zero or missing limit is not shown as a budget to apply', () => {
  assert.strictEqual(hasSuggestedLimit(mapBudgetRecommendation(raw(0))), false);
  assert.strictEqual(hasSuggestedLimit(mapBudgetRecommendation(raw(undefined))), false);
});

test('US-25: the smallest real suggestion (₹100) is shown', () => {
  assert.strictEqual(hasSuggestedLimit(mapBudgetRecommendation(raw(10000))), true);
});
