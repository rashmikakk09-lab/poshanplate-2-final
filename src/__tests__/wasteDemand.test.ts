import { describe, expect, it } from 'vitest';
import {
  aggregateByPeriod,
  applyApprovedServingsToRecipeCards,
  computeLogMetrics,
  computeMonthlyReportSnapshot,
  computePlanAccuracy,
  createSampleWasteDemandLogs,
  exportWasteDemandCsv,
  forecastDemand,
  matchPoshanVoiceSignals,
  MIN_FORECAST_RECORDS,
  parseWasteDemandCsv,
  projectInventoryForPlan,
  validateWasteDemandInput,
  type ApprovedForecastPlan,
  type WasteDemandLog,
} from '@/lib/wasteDemand';
import { createSampleIngredients } from '@/lib/ingredients';
import { loadRecipePreferences } from '@/lib/smartRecipes';
import type { FeedbackRow, PublishedMeal } from '@/lib/supabase';

function makeLog(overrides: Partial<WasteDemandLog> = {}): WasteDemandLog {
  return {
    id: overrides.id ?? 'log-1',
    date: overrides.date ?? '2026-12-20',
    mealType: overrides.mealType ?? 'lunch',
    recipeId: overrides.recipeId ?? 'ragimudde',
    recipeName: overrides.recipeName ?? 'Ragi mudde + horse gram saaru',
    servingsPrepared: overrides.servingsPrepared ?? 100,
    servingsConsumed: overrides.servingsConsumed ?? 80,
    discardedFoodKg: overrides.discardedFoodKg ?? 1.5,
    estimatedCostPerServing: overrides.estimatedCostPerServing !== undefined ? overrides.estimatedCostPerServing : 40,
    attendanceCount: overrides.attendanceCount !== undefined ? overrides.attendanceCount : 110,
    eventNote: overrides.eventNote ?? '',
    notes: overrides.notes ?? '',
    source: overrides.source ?? 'actual',
    createdAt: '2026-12-20T12:00:00Z',
    updatedAt: '2026-12-20T12:00:00Z',
  };
}

function makeMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

describe('Module 5: Smart Waste & Demand Tracker', () => {
  it('keeps actual discarded food separate from unserved portions', () => {
    const log = makeLog({
      mealType: 'lunch',
      servingsPrepared: 120,
      servingsConsumed: 90,
      discardedFoodKg: 1.0, // far less than 30 unserved portions * 0.25kg = 7.5kg
      estimatedCostPerServing: 50,
    });
    const m = computeLogMetrics(log);
    expect(m.unservedPortions).toBe(30);
    expect(m.unservedRatePct).toBe(25);
    expect(m.prepConsumptionDiff).toBe(30);
    expect(m.wastePerServingG).toBeCloseTo(8.33, 2);
    // Reference weight 0.25kg -> 1.0kg = 4 plates * Rs 50 = Rs 200 (vs unserved Rs 1500)
    expect(m.estimatedDiscardedCost).toBe(200);
    expect(m.unservedValueEstimate).toBe(1500);
    expect(m.portionWeightAssumptionKg).toBe(0.25);

    const zero = computeLogMetrics(makeLog({ servingsPrepared: 0, servingsConsumed: 0, discardedFoodKg: 0, estimatedCostPerServing: null }));
    expect(zero.unservedRatePct).toBe(0);
    expect(zero.wastePerServingG).toBe(0);
    expect(zero.estimatedDiscardedCost).toBeNull();
  });

  it('rejects negative values, consumed > prepared, invalid dates, and duplicates while allowing edit of same id', () => {
    const existing = [makeLog({ id: 'a1', date: '2026-12-20', mealType: 'lunch', recipeId: 'ragimudde', source: 'actual' })];

    const bad = validateWasteDemandInput(
      {
        date: '20-12-2026',
        mealType: 'lunch',
        recipeId: 'ragimudde',
        recipeName: 'Ragi mudde + horse gram saaru',
        servingsPrepared: -5,
        servingsConsumed: 10,
        discardedFoodKg: -1,
        estimatedCostPerServing: -20,
        attendanceCount: -2,
        source: 'actual',
      },
      existing,
    );
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(5);

    const dup = validateWasteDemandInput(
      {
        date: '2026-12-20',
        mealType: 'lunch',
        recipeId: 'ragimudde',
        recipeName: 'Ragi mudde + horse gram saaru',
        servingsPrepared: 100,
        servingsConsumed: 90,
        discardedFoodKg: 1,
        source: 'actual',
      },
      existing,
    );
    expect(dup.valid).toBe(false);
    expect(dup.errors.some((e) => e.toLowerCase().includes('duplicate'))).toBe(true);

    const editSelf = validateWasteDemandInput(
      {
        date: '2026-12-20',
        mealType: 'lunch',
        recipeId: 'ragimudde',
        recipeName: 'Ragi mudde + horse gram saaru',
        servingsPrepared: 110,
        servingsConsumed: 95,
        discardedFoodKg: 1.2,
        source: 'actual',
      },
      existing,
      'a1',
    );
    expect(editSelf.valid).toBe(true);

    const otherSource = validateWasteDemandInput(
      {
        date: '2026-12-20',
        mealType: 'lunch',
        recipeId: 'ragimudde',
        recipeName: 'Ragi mudde + horse gram saaru',
        servingsPrepared: 110,
        servingsConsumed: 95,
        discardedFoodKg: 1.2,
        source: 'sample',
      },
      existing,
    );
    expect(otherSource.valid).toBe(true);
  });

  it('returns "Insufficient historical data" below minimum records and falls back to expected attendance + buffer', () => {
    const logs = [
      makeLog({ id: '1', date: '2026-12-20', servingsConsumed: 90 }),
      makeLog({ id: '2', date: '2026-12-21', servingsConsumed: 95 }),
    ];
    expect(logs.length).toBeLessThan(MIN_FORECAST_RECORDS);

    const resNoAtt = forecastDemand({
      logs,
      source: 'actual',
      targetDate: '2026-12-22',
      mealType: 'lunch',
      recipeId: 'ragimudde',
      bufferPct: 10,
    });
    expect(resNoAtt.status).toBe('insufficient_data');
    expect(resNoAtt.message).toBe('Insufficient historical data');
    expect(resNoAtt.recommendedServings).toBeNull();
    expect(resNoAtt.confidence).toBe('insufficient');

    const resWithAtt = forecastDemand({
      logs,
      source: 'actual',
      targetDate: '2026-12-22',
      mealType: 'lunch',
      recipeId: 'ragimudde',
      bufferPct: 10,
      expectedAttendance: 100,
    });
    expect(resWithAtt.status).toBe('insufficient_data');
    expect(resWithAtt.recommendedServings).toBe(110);
  });

  it('computes recency-weighted demand forecast, buffer ceiling, backtest MAE, and keeps sample separate from actual', () => {
    const actualLogs = [
      makeLog({ id: 'a1', date: '2026-12-01', servingsConsumed: 80, source: 'actual' }),
      makeLog({ id: 'a2', date: '2026-12-08', servingsConsumed: 100, source: 'actual' }), // Tuesday
      makeLog({ id: 'a3', date: '2026-12-15', servingsConsumed: 120, source: 'actual' }), // Tuesday
      makeLog({ id: 'a4', date: '2026-12-16', servingsConsumed: 90, source: 'actual' }),
    ];
    const sampleLogs = createSampleWasteDemandLogs();
    const combined = [...actualLogs, ...sampleLogs];

    const actualForecast = forecastDemand({
      logs: combined,
      source: 'actual',
      targetDate: '2026-12-22', // Tuesday (2 same-weekday records: 100, 120)
      mealType: 'lunch',
      recipeId: 'ragimudde',
      bufferPct: 10,
    });
    expect(actualForecast.status).toBe('ok');
    expect(actualForecast.historicalCount).toBe(4); // MUST ignore sample logs
    expect(actualForecast.scope).toBe('dish_specific');
    expect(actualForecast.predictedConsumption).not.toBeNull();
    expect(actualForecast.recommendedServings).toBeGreaterThanOrEqual(Math.ceil(actualForecast.predictedConsumption! * 1.1));
    expect(actualForecast.dayOfWeekFactor).not.toBeNull();
    expect(actualForecast.backtestMae).not.toBeNull();

    // Buffer clamps strictly between 0 and 30
    const clamped = forecastDemand({
      logs: actualLogs,
      source: 'actual',
      targetDate: '2026-12-22',
      mealType: 'lunch',
      recipeId: 'ragimudde',
      bufferPct: 99,
    });
    expect(clamped.bufferPct).toBe(30);
  });

  it('calculates forecast accuracy MAE only against matching plans in the same source', () => {
    const plans: ApprovedForecastPlan[] = [
      {
        id: 'p1',
        targetDate: '2026-12-20',
        mealType: 'lunch',
        recipeId: 'ragimudde',
        recipeName: 'Ragi mudde + horse gram saaru',
        predictedConsumption: 100,
        recommendedServings: 108,
        approvedServings: 108,
        bufferPct: 8,
        expectedAttendance: null,
        historicalCount: 5,
        confidence: 'medium',
        source: 'actual',
        notes: '',
        approvedAt: '2026-12-19T10:00:00Z',
        approvedBy: 'admin@example.com',
      },
      {
        id: 'p2',
        targetDate: '2026-12-21',
        mealType: 'lunch',
        recipeId: 'ragimudde',
        recipeName: 'Ragi mudde + horse gram saaru',
        predictedConsumption: 90,
        recommendedServings: 97,
        approvedServings: 97,
        bufferPct: 8,
        expectedAttendance: null,
        historicalCount: 5,
        confidence: 'medium',
        source: 'actual',
        notes: '',
        approvedAt: '2026-12-20T10:00:00Z',
        approvedBy: 'admin@example.com',
      },
    ];
    const logs = [
      makeLog({ id: 'l1', date: '2026-12-20', servingsConsumed: 110, source: 'actual' }), // |100-110| = 10
      makeLog({ id: 'l2', date: '2026-12-21', servingsConsumed: 84, source: 'actual' }), // |90-84| = 6
      makeLog({ id: 'l3', date: '2026-12-20', servingsConsumed: 50, source: 'sample' }), // ignored
    ];

    const acc = computePlanAccuracy(plans, logs, 'actual');
    expect(acc.matchedCount).toBe(2);
    expect(acc.mae).toBe(8);

    const sampleAcc = computePlanAccuracy(plans, logs, 'sample');
    expect(sampleAcc.matchedCount).toBe(0);
    expect(sampleAcc.mae).toBeNull();
  });

  it('aggregates daily/weekly/monthly trends and disallows savings claims without baseline vs follow-up', () => {
    const logs = [
      makeLog({ id: '1', date: '2026-12-28', servingsPrepared: 100, servingsConsumed: 90, discardedFoodKg: 1.5, source: 'actual' }),
      makeLog({ id: '2', date: '2026-12-29', servingsPrepared: 120, servingsConsumed: 100, discardedFoodKg: 2.0, source: 'actual' }),
      makeLog({ id: '3', date: '2026-12-29', servingsPrepared: 999, servingsConsumed: 500, discardedFoodKg: 50, source: 'sample' }),
    ];

    expect(aggregateByPeriod(logs, 'daily', 'actual')).toHaveLength(2);
    expect(aggregateByPeriod(logs, 'weekly', 'actual')).toHaveLength(1);
    const monthly = aggregateByPeriod(logs, 'monthly', 'actual');
    expect(monthly).toHaveLength(1);
    expect(monthly[0].servingsPrepared).toBe(220);
    expect(monthly[0].servingsConsumed).toBe(190);
    expect(monthly[0].discardedFoodKg).toBe(3.5);

    const snap = computeMonthlyReportSnapshot('2026-12', logs, [], 'actual');
    expect(snap.verifiedSavingsClaimAllowed).toBe(false);
    expect(snap.recordCount).toBe(2);
    expect(snap.claimNote).toContain('baseline vs follow-up');

    const sampleSnap = computeMonthlyReportSnapshot('2026-12', logs, [], 'sample');
    expect(sampleSnap.verifiedSavingsClaimAllowed).toBe(false);
    expect(sampleSnap.claimNote.toLowerCase()).toContain('sample');
  });

  it('integrates Module 1 inventory shortage projection and Module 3 approved servings persistence', () => {
    const ingredients = createSampleIngredients().map((ing) =>
      ing.normalizedName.includes('ragi flour') ? { ...ing, stockKg: 1 } : ing,
    );
    const scaled = projectInventoryForPlan('ragimudde', 200, ingredients);
    expect(scaled).not.toBeNull();
    expect(scaled!.shortageCount + scaled!.outOfStockCount).toBeGreaterThan(0);

    const storage = makeMemoryStorage();
    applyApprovedServingsToRecipeCards('ragimudde', 175, storage);
    const prefs = loadRecipePreferences(storage);
    expect(prefs.customServingsByRecipe['ragimudde']).toBe(175);
  });

  it('excludes demo PoshanVoice records when matching signals for actual mode', () => {
    const meals: PublishedMeal[] = [
      { id: 'm1', meal_code: 'L1', meal_type: 'lunch', meal_date: '2026-12-28', title: 'Ragi mudde', items: [], poshan_score: 75, is_open: false, is_demo: false, created_at: '' },
      { id: 'm2', meal_code: 'L2', meal_type: 'lunch', meal_date: '2026-12-29', title: 'Demo Lunch', items: [], poshan_score: 60, is_open: false, is_demo: true, created_at: '' },
    ];
    const fb: FeedbackRow[] = [
      { id: 'f1', meal_id: 'm1', taste: 4, food_quality: 5, quantity: 4, variety: 4, would_choose_again: true, suggestion: '', safety_concern: false, is_demo: false, created_at: '' },
      { id: 'f2', meal_id: 'm2', taste: 5, food_quality: 5, quantity: 5, variety: 5, would_choose_again: true, suggestion: '', safety_concern: false, is_demo: true, created_at: '' },
    ];

    const actualSignals = matchPoshanVoiceSignals(meals, fb, false);
    expect(actualSignals).toHaveLength(1);
    expect(actualSignals[0].mealId).toBe('m1');

    const withDemo = matchPoshanVoiceSignals(meals, fb, true);
    expect(withDemo).toHaveLength(2);
  });

  it('round-trips CSV export and import while rejecting invalid and duplicate rows', () => {
    const original = [makeLog({ id: 'e1', date: '2026-12-25', notes: 'Holiday, reduced attendance' })];
    const csv = exportWasteDemandCsv(original);
    // Import against empty existing list succeeds
    const ok = parseWasteDemandCsv(csv, [], 'actual');
    expect(ok.validRows).toHaveLength(1);
    expect(ok.validRows[0].notes).toBe('Holiday, reduced attendance');
    expect(ok.issues).toHaveLength(0);

    // Re-importing against existing skips duplicate
    const dup = parseWasteDemandCsv(csv, original, 'actual');
    expect(dup.validRows).toHaveLength(0);
    expect(dup.issues).toHaveLength(1);

    // Rejects bad rows
    const badCsv = [
      'date,meal_type,recipe_name,servings_prepared,servings_consumed,discarded_food_kg',
      '2026-12-26,lunch,Rice + sambar meals,80,100,1.0',
      '2026-12-27,lunch,Rice + sambar meals,100,90,-0.5',
    ].join('\n');
    const bad = parseWasteDemandCsv(badCsv, [], 'actual');
    expect(bad.validRows).toHaveLength(0);
    expect(bad.issues).toHaveLength(2);
  });
});
