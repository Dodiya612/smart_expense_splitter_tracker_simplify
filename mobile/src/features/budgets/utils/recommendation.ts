import type { BudgetRecommendation } from '../services/budgetsApi';

/**
 * Whether there is an amount to suggest (US-25). The server sends 0 when there isn't
 * enough spending to work one out; ₹0 is never a budget to apply.
 */
export function hasSuggestedLimit(recommendation: Pick<BudgetRecommendation, 'recommendedLimitPaise'>): boolean {
  return recommendation.recommendedLimitPaise > 0;
}
