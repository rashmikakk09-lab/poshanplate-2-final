import { describe, expect, it } from 'vitest';
import { alertCondition, computeStats, respondentAvg } from '@/lib/feedback';
import type { FeedbackRow } from '@/lib/supabase';

function row(overrides: Partial<FeedbackRow> & { id: string }): FeedbackRow {
  return {
    meal_id: 'meal-1',
    taste: 4,
    food_quality: 4,
    quantity: 4,
    variety: 4,
    would_choose_again: true,
    suggestion: '',
    safety_concern: false,
    is_demo: true,
    created_at: '2026-12-01T12:00:00Z',
    ...overrides,
  };
}

describe('Feedback stats and alert rules', () => {
  it('handles empty input cleanly', () => {
    const stats = computeStats([]);
    expect(stats.total).toBe(0);
    expect(stats.dissatisfiedPct).toBe(0);
    expect(stats.acceptancePct).toBe(0);
    expect(stats.lowest).toEqual([]);
  });

  it('classifies dissatisfied (<3), neutral (=3), and accepted (>=4) accurately', () => {
    const rows = [
      row({ id: '1', taste: 2, food_quality: 2, quantity: 3, variety: 2, would_choose_again: false }), // avg 2.25 dissatisfied
      row({ id: '2', taste: 3, food_quality: 3, quantity: 3, variety: 3, would_choose_again: true }), // avg 3 neutral
      row({ id: '3', taste: 4, food_quality: 4, quantity: 4, variety: 4, would_choose_again: true }), // avg 4 accepted
      row({ id: '4', taste: 5, food_quality: 5, quantity: 5, variety: 5, would_choose_again: true }), // avg 5 accepted
    ];
    expect(respondentAvg(rows[0])).toBeCloseTo(2.25, 5);
    const stats = computeStats(rows);
    expect(stats.total).toBe(4);
    expect(stats.dissatisfied).toBe(1);
    expect(stats.neutral).toBe(1);
    expect(stats.dissatisfiedPct).toBeCloseTo(25, 5);
    expect(stats.acceptancePct).toBeCloseTo(50, 5);
    expect(stats.chooseAgainPct).toBeCloseTo(75, 5);
    expect(stats.lowest).toHaveLength(2);
  });

  it('fires alerts only when BOTH response count and dissatisfaction % thresholds are met', () => {
    const thresholds = { min_responses: 20, dissatisfied_pct: 30 };
    const lowCount = computeStats(
      Array.from({ length: 19 }, (_, i) =>
        row({ id: `a${i}`, taste: 1, food_quality: 1, quantity: 1, variety: 1, would_choose_again: false }),
      ),
    );
    expect(alertCondition(lowCount, thresholds)).toBe(false);

    const lowPct = computeStats(
      Array.from({ length: 20 }, (_, i) =>
        row({
          id: `b${i}`,
          taste: i < 5 ? 1 : 4,
          food_quality: i < 5 ? 1 : 4,
          quantity: i < 5 ? 1 : 4,
          variety: i < 5 ? 1 : 4,
          would_choose_again: i >= 5,
        }),
      ),
    );
    expect(lowPct.dissatisfiedPct).toBeCloseTo(25, 5);
    expect(alertCondition(lowPct, thresholds)).toBe(false);

    const meetsBoth = computeStats(
      Array.from({ length: 20 }, (_, i) =>
        row({
          id: `c${i}`,
          taste: i < 6 ? 1 : 4,
          food_quality: i < 6 ? 1 : 4,
          quantity: i < 6 ? 1 : 4,
          variety: i < 6 ? 1 : 4,
          would_choose_again: i >= 6,
        }),
      ),
    );
    expect(meetsBoth.dissatisfiedPct).toBeCloseTo(30, 5);
    expect(alertCondition(meetsBoth, thresholds)).toBe(true);
  });
});
