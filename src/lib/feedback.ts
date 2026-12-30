import type { FeedbackRow, Thresholds } from '@/lib/supabase';

export interface CategoryAverages {
  taste: number;
  food_quality: number;
  quantity: number;
  variety: number;
}

export interface MealStats {
  total: number;
  dissatisfied: number;
  dissatisfiedPct: number;
  acceptancePct: number;
  neutral: number;
  chooseAgainPct: number;
  avg: CategoryAverages;
  lowest: { category: string; value: number }[];
  suggestions: { text: string; at: string; ratings: number }[];
}

export const CATEGORY_LABELS: Record<string, string> = {
  taste: 'Taste',
  food_quality: 'Food quality',
  quantity: 'Quantity',
  variety: 'Menu variety',
};

/** A respondent is dissatisfied when their average rating is below 3 of 5.
    Neutral (exactly 3) is kept separate from dissatisfied. */
export function respondentAvg(r: FeedbackRow): number {
  return (r.taste + r.food_quality + r.quantity + r.variety) / 4;
}

/** Student Acceptance Score: percentage of valid respondents whose average
    rating is at least 4 out of 5. */
export function computeStats(rows: FeedbackRow[]): MealStats {
  const total = rows.length;
  const avg = { taste: 0, food_quality: 0, quantity: 0, variety: 0 };
  if (total === 0) {
    return {
      total: 0,
      dissatisfied: 0,
      dissatisfiedPct: 0,
      acceptancePct: 0,
      neutral: 0,
      chooseAgainPct: 0,
      avg,
      lowest: [],
      suggestions: [],
    };
  }
  let dissatisfied = 0;
  let neutral = 0;
  let accept = 0;
  let again = 0;
  for (const r of rows) {
    avg.taste += r.taste;
    avg.food_quality += r.food_quality;
    avg.quantity += r.quantity;
    avg.variety += r.variety;
    const a = respondentAvg(r);
    if (a < 3) dissatisfied += 1;
    else if (a === 3) neutral += 1;
    if (a >= 4) accept += 1;
    if (r.would_choose_again) again += 1;
  }
  const mean = (v: number) => v / total;
  const avgRounded = {
    taste: mean(avg.taste),
    food_quality: mean(avg.food_quality),
    quantity: mean(avg.quantity),
    variety: mean(avg.variety),
  };
  const lowest = Object.entries(avgRounded)
    .map(([category, value]) => ({ category, value }))
    .sort((a, b) => a.value - b.value)
    .slice(0, 2);
  return {
    total,
    dissatisfied,
    dissatisfiedPct: (dissatisfied / total) * 100,
    acceptancePct: (accept / total) * 100,
    neutral,
    chooseAgainPct: (again / total) * 100,
    avg: avgRounded,
    lowest,
    suggestions: rows
      .filter((r) => r.suggestion.trim().length > 0)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, 8)
      .map((r) => ({ text: r.suggestion, at: r.created_at, ratings: respondentAvg(r) })),
  };
}

/** Routine alert fires only when BOTH configured thresholds are met. */
export function alertCondition(stats: MealStats, t: Thresholds): boolean {
  return stats.total >= t.min_responses && stats.dissatisfiedPct >= t.dissatisfied_pct;
}

/* Rule-based corrective action recommendations by lowest-rated category. */
export const ACTION_RULES: Record<string, string> = {
  taste: 'Review seasoning and preparation with the cook. Re-train on the standard recipe.',
  quantity: 'Review serving sizes and portion standards. Weigh one standard plate.',
  food_quality: 'Inspect ingredients and preparation. Check freshness and storage.',
  variety: 'Explore alternatives from the Community Recipe Bank and rotate the weekly menu.',
};
