import { describe, expect, it } from 'vitest';
import {
  buildMonthlyImpactReport,
  buildMonthlyReportCsv,
  buildMonthlyReportHtml,
  getAvailableMonths,
  resolveDateRange,
} from '@/lib/monthlyReport';
import { createSampleIngredients } from '@/lib/ingredients';
import { loadMarketPriceStore } from '@/lib/marketPrices';
import { STARTING_MENU } from '@/lib/scoring';
import type { ApprovedWeeklySubstitution } from '@/lib/substitutions';
import type { FeedbackRow, MeasurementRow, PublishedMeal } from '@/lib/supabase';
import type { ApprovedForecastPlan, WasteDemandLog } from '@/lib/wasteDemand';

function makeMeasurement(overrides: Partial<MeasurementRow> = {}): MeasurementRow {
  return {
    id: overrides.id ?? 'meas-1',
    meal_type: overrides.meal_type ?? 'lunch',
    meal_date: overrides.meal_date ?? '2026-12-10',
    period: overrides.period ?? 'baseline',
    poshan_score: overrides.poshan_score ?? 40,
    protein_g: overrides.protein_g ?? 12,
    iron_mg: overrides.iron_mg ?? 3,
    fibre_g: overrides.fibre_g ?? 5,
    cost_per_plate: overrides.cost_per_plate ?? 50,
    servings_sold: overrides.servings_sold ?? 100,
    leftover_kg: overrides.leftover_kg ?? 5,
    acceptance_pct: overrides.acceptance_pct ?? 70,
    choose_again_pct: overrides.choose_again_pct ?? 65,
    dissatisfied_pct: overrides.dissatisfied_pct ?? 15,
    notes: overrides.notes ?? '',
  };
}

function makeWasteLog(overrides: Partial<WasteDemandLog> = {}): WasteDemandLog {
  return {
    id: overrides.id ?? 'wd-1',
    date: overrides.date ?? '2026-12-15',
    mealType: overrides.mealType ?? 'lunch',
    recipeId: overrides.recipeId ?? 'ragimudde',
    recipeName: overrides.recipeName ?? 'Ragi mudde + horse gram saaru',
    servingsPrepared: overrides.servingsPrepared ?? 120,
    servingsConsumed: overrides.servingsConsumed ?? 100,
    discardedFoodKg: overrides.discardedFoodKg ?? 2.0,
    estimatedCostPerServing: overrides.estimatedCostPerServing ?? 45,
    attendanceCount: overrides.attendanceCount ?? 120,
    eventNote: '',
    notes: '',
    source: overrides.source ?? 'actual',
    createdAt: '',
    updatedAt: '',
  };
}

function makeApproval(overrides: Partial<ApprovedWeeklySubstitution> = {}): ApprovedWeeklySubstitution {
  return {
    id: overrides.id ?? 'swap-1',
    recipeId: overrides.recipeId ?? 'recipe-sambar',
    dishName: overrides.dishName ?? 'Rice + sambar meals',
    roleTag: 'sambar_base',
    originalNormalizedName: 'toor dal',
    originalName: 'Toor dal',
    replacementNormalizedName: 'horse gram',
    replacementName: 'Horse gram',
    servingsPerWeekSnapshot: 1200,
    originalPricePerKgSnapshot: 160,
    replacementPricePerKgSnapshot: 90,
    originalPoshanScoreSnapshot: 40,
    alternativePoshanScoreSnapshot: 49,
    scoreDeltaSnapshot: 9,
    costSavingsPctSnapshot: 20,
    estimatedWeeklySavingsSnapshot: 700,
    validFrom: overrides.validFrom ?? '2026-12-01',
    validUntil: overrides.validUntil ?? '2026-12-07',
    approvedAt: '2026-12-01T00:00:00Z',
    approvedByEmail: 'admin@example.com',
    reason: 'Higher score & lower cost',
    status: overrides.status ?? 'active',
    reevaluationIssues: [],
  };
}

describe('Module 6: Monthly Impact Report', () => {
  it('resolves monthly and custom date ranges accurately', () => {
    const m = resolveDateRange({ mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' });
    expect(m.startDate).toBe('2026-12-01');
    expect(m.endDate).toBe('2026-12-31');
    expect(m.days).toBe(31);

    const feb = resolveDateRange({ mode: 'month', monthKey: '2026-02', startDate: '', endDate: '' });
    expect(feb.endDate).toBe('2026-02-28');

    // Swapped start/end dates auto-normalize
    const custom = resolveDateRange({ mode: 'custom', monthKey: '2026-12', startDate: '2026-12-15', endDate: '2026-12-10' });
    expect(custom.startDate).toBe('2026-12-10');
    expect(custom.endDate).toBe('2026-12-15');
    expect(custom.days).toBe(6);
  });

  it('reports "Insufficient measured data" when no actual records exist and refuses fabricated claims', () => {
    const report = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' },
      source: 'actual',
      menu: [...STARTING_MENU],
      profile: 'mixed',
      weights: 'equal',
      ingredients: createSampleIngredients(),
      approvals: [],
      wasteLogs: [],
      forecastPlans: [],
      pilotMeasurements: [],
      publishedMeals: [],
      studentFeedback: [],
    });

    expect(report.insufficientMeasuredData).toBe(true);
    expect(report.emptyStateMessage).toBe('Insufficient measured data');
    expect(report.nutrition.measuredBaselinePoshan).toBeNull();
    expect(report.nutrition.measuredPoshanDelta).toBeNull();
    expect(report.financial.actualFinancialSavings).toBeNull();
    expect(report.waste.wasteReductionPct).toBeNull();
    expect(report.sustainability.carbonSavingsClaim).toBeNull();
    expect(report.sustainability.waterSavingsClaim).toBeNull();
  });

  it('computes nutrition comparisons, financial savings, and waste reduction when baseline & post exist', () => {
    const report = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' },
      source: 'actual',
      menu: [...STARTING_MENU],
      profile: 'mixed',
      weights: 'equal',
      ingredients: createSampleIngredients(),
      approvals: [makeApproval()], // 7 overlapping days -> Rs 700
      wasteLogs: [makeWasteLog({ date: '2026-12-15', servingsPrepared: 120, servingsConsumed: 100, discardedFoodKg: 2.0 })],
      forecastPlans: [
        {
          id: 'p1',
          targetDate: '2026-12-15',
          mealType: 'lunch',
          recipeId: 'ragimudde',
          recipeName: 'Ragi mudde + horse gram saaru',
          predictedConsumption: 105,
          recommendedServings: 113,
          approvedServings: 113,
          bufferPct: 8,
          expectedAttendance: null,
          historicalCount: 5,
          confidence: 'medium',
          source: 'actual',
          notes: '',
          approvedAt: '',
          approvedBy: 'admin@example.com',
        } satisfies ApprovedForecastPlan,
      ],
      pilotMeasurements: [
        makeMeasurement({ id: 'b1', period: 'baseline', meal_date: '2026-12-02', poshan_score: 40, protein_g: 12, iron_mg: 3, fibre_g: 5, cost_per_plate: 50, leftover_kg: 5, servings_sold: 100 }), // 50 g/srv
        makeMeasurement({ id: 'p1', period: 'post', meal_date: '2026-12-20', poshan_score: 52, protein_g: 16, iron_mg: 5, fibre_g: 8, cost_per_plate: 46, leftover_kg: 3, servings_sold: 100 }), // 30 g/srv
      ],
      publishedMeals: [],
      studentFeedback: [],
    });

    expect(report.insufficientMeasuredData).toBe(false);
    expect(report.nutrition.measuredPoshanDelta).toBe(12);
    expect(report.nutrition.measuredProteinDelta).toBe(4);
    expect(report.nutrition.measuredIronDelta).toBe(2);
    expect(report.nutrition.measuredFibreDelta).toBe(3);
    expect(report.nutrition.approvedNutritionImprovingSwaps).toBe(1);
    expect(report.financial.estimatedSubstitutionSavings).toBe(700);
    // (50 - 46) * 100 post servings = Rs 400
    expect(report.financial.actualFinancialSavings).toBe(400);
    // (50 - 30) / 50 = 40% reduction
    expect(report.waste.wasteReductionGPerServing).toBe(20);
    expect(report.waste.wasteReductionPct).toBe(40);
    expect(report.waste.forecastMae).toBe(5);
    // Ragi mudde + horse gram saaru is BOTH millet & pulse; unique count must NOT double count
    expect(report.sustainability.milletMealsServed).toBe(100);
    expect(report.sustainability.pulseMealsServed).toBe(100);
    expect(report.sustainability.milletOrPulseMealsServed).toBe(100);
  });

  it('prevents double counting of duplicate logs, measurements, substitutions, meals, and feedback', () => {
    const dupApproval = makeApproval({ id: 'swap-dup' });
    const meal: PublishedMeal = {
      id: 'm1',
      meal_code: 'L1',
      meal_type: 'lunch',
      meal_date: '2026-12-12',
      title: 'Rice + sambar meals',
      items: [{ name: 'Rice + sambar meals', price: 48 }],
      poshan_score: 50,
      is_open: false,
      is_demo: false,
      created_at: '',
    };
    const fb: FeedbackRow = {
      id: 'f1',
      meal_id: 'm1',
      taste: 4,
      food_quality: 5,
      quantity: 4,
      variety: 4,
      would_choose_again: true,
      suggestion: 'CONFIDENTIAL_STUDENT_NOTE',
      safety_concern: true,
      is_demo: false,
      created_at: '',
    };

    const report = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' },
      source: 'actual',
      menu: [...STARTING_MENU],
      profile: 'mixed',
      weights: 'equal',
      ingredients: [],
      approvals: [makeApproval({ id: 'swap-1' }), dupApproval],
      wasteLogs: [makeWasteLog({ id: 'w1' }), makeWasteLog({ id: 'w2' })],
      forecastPlans: [],
      pilotMeasurements: [makeMeasurement({ id: 'b1' }), makeMeasurement({ id: 'b2' })], // same slot
      publishedMeals: [meal, { ...meal }],
      studentFeedback: [fb, { ...fb }],
    });

    expect(report.nutrition.approvedNutritionImprovingSwaps).toBe(1);
    expect(report.financial.estimatedSubstitutionSavings).toBe(700);
    expect(report.waste.recordCount).toBe(1);
    expect(report.nutrition.baselineCount).toBe(1);
    expect(report.community.mealCount).toBe(1);
    expect(report.community.responseCount).toBe(1);
    // Dish-level acceptance match succeeds cleanly
    expect(report.community.substitutedMealAcceptance).toHaveLength(1);
  });

  it('strictly separates sample/demo data from actual reports and filters by date', () => {
    const actualMeal: PublishedMeal = {
      id: 'm-actual',
      meal_code: 'A1',
      meal_type: 'lunch',
      meal_date: '2026-12-10',
      title: 'Actual Lunch',
      items: [],
      poshan_score: 50,
      is_open: false,
      is_demo: false,
      created_at: '',
    };
    const demoMeal: PublishedMeal = {
      ...actualMeal,
      id: 'm-demo',
      title: 'Demo Lunch',
      is_demo: true,
    };
    const octLog = makeWasteLog({ id: 'oct', date: '2026-10-05', source: 'actual' });
    const decSample = makeWasteLog({ id: 'samp', date: '2026-12-10', source: 'sample', discardedFoodKg: 99 });

    const actualReport = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' },
      source: 'actual',
      menu: [...STARTING_MENU],
      profile: 'mixed',
      weights: 'equal',
      ingredients: [],
      approvals: [],
      wasteLogs: [octLog, decSample],
      forecastPlans: [],
      pilotMeasurements: [],
      publishedMeals: [actualMeal, demoMeal],
      studentFeedback: [
        { id: 'fa', meal_id: 'm-actual', taste: 4, food_quality: 4, quantity: 4, variety: 4, would_choose_again: true, suggestion: '', safety_concern: false, is_demo: false, created_at: '' },
        { id: 'fd', meal_id: 'm-demo', taste: 1, food_quality: 1, quantity: 1, variety: 1, would_choose_again: false, suggestion: '', safety_concern: false, is_demo: true, created_at: '' },
      ],
    });

    expect(actualReport.waste.recordCount).toBe(0); // Oct log out of range; sample excluded
    expect(actualReport.community.responseCount).toBe(1);
    expect(actualReport.community.avgTaste).toBe(4);
    expect(getAvailableMonths([octLog, decSample], [], [actualMeal, demoMeal], 'actual')).toContain('2026-10');
  });

  it('produces privacy-safe HTML and CSV exports with zero individual student comments or safety flags', () => {
    const meal: PublishedMeal = {
      id: 'm1',
      meal_code: 'L1',
      meal_type: 'lunch',
      meal_date: '2026-12-10',
      title: 'Ragi mudde + horse gram saaru',
      items: [],
      poshan_score: 65,
      is_open: false,
      is_demo: false,
      created_at: '',
    };
    const report = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' },
      source: 'actual',
      menu: [...STARTING_MENU],
      profile: 'mixed',
      weights: 'equal',
      ingredients: [],
      approvals: [],
      wasteLogs: [makeWasteLog()],
      forecastPlans: [],
      pilotMeasurements: [],
      publishedMeals: [meal],
      studentFeedback: [
        {
          id: 'secret-fb-id',
          meal_id: 'm1',
          taste: 5,
          food_quality: 5,
          quantity: 5,
          variety: 5,
          would_choose_again: true,
          suggestion: 'PRIVATE_COMMENT_DO_NOT_EXPORT',
          safety_concern: true,
          is_demo: false,
          created_at: '',
        },
      ],
    });

    const csv = buildMonthlyReportCsv(report);
    const html = buildMonthlyReportHtml(report);

    expect(csv).toContain('section,metric,value,unit,classification');
    expect(csv).not.toContain('PRIVATE_COMMENT_DO_NOT_EXPORT');
    expect(csv).not.toContain('secret-fb-id');

    expect(html).toContain('PoshanPlate 2.0');
    expect(html).toContain('Data Quality, Sources &amp; Limitations');
    expect(html).not.toContain('PRIVATE_COMMENT_DO_NOT_EXPORT');
    expect(html).not.toContain('secret-fb-id');
  });

  it('includes DoCA market price summary, 6 reporting dates, egg reference & comparable spikes without altering empty measured state', () => {
    const marketStore = loadMarketPriceStore(null);
    const report = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '', endDate: '' },
      source: 'actual',
      menu: [...STARTING_MENU],
      profile: 'mixed',
      weights: 'equal',
      ingredients: createSampleIngredients(),
      approvals: [],
      wasteLogs: [],
      forecastPlans: [],
      pilotMeasurements: [],
      publishedMeals: [],
      studentFeedback: [],
      marketStore,
    });

    // Empty measured data contract remains intact
    expect(report.insufficientMeasuredData).toBe(true);
    // Market prices section populated cleanly from 388-observation DoCA dataset
    expect(report.marketPrices.wholesaleCount).toBe(142);
    expect(report.marketPrices.retailCount).toBe(240);
    expect(report.marketPrices.eggRecordCount).toBe(6);
    expect(report.marketPrices.reportingDates).toHaveLength(6);
    expect(report.marketPrices.liveCount).toBe(0);
    expect(report.marketPrices.latestEggRefPerEgg).toBeCloseTo(7.2692, 3);
    expect(report.marketPrices.recalculatedAvgPlateCost).not.toBeNull();
    expect(report.marketPrices.recalculatedBatch100Cost).not.toBeNull();

    const marketQualityRow = report.dataQuality.find((r) => r.moduleName.includes('Market Prices'));
    expect(marketQualityRow).toBeDefined();
    expect(marketQualityRow!.statusNote).not.toContain('egg prices pending');
    expect(marketQualityRow!.statusNote).toContain('142 wholesale + 240 retail');

    const csv = buildMonthlyReportCsv(report);
    const html = buildMonthlyReportHtml(report);
    expect(csv).toContain('Market Prices (Phase 9),Wholesale Reference Records');
    expect(csv).toContain('Market Prices (Phase 9),Latest Egg Reference Rate');
    expect(html).toContain('Market Price References &amp; Trends');
    expect(html).toContain('142 wholesale + 240 retail');
  });
});
