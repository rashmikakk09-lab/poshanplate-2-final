/*
 * Round 3 Module 5: Smart Waste & Demand Tracker.
 *
 * Design & honesty guarantees:
 * - Keeps actual discarded food weight (kg) strictly separate from unserved
 *   portions. NEVER assumes all unserved leftovers are wasted.
 * - Strictly separates `source: 'sample'` (demo) from `source: 'actual'`
 *   (measured pilot) records across all metrics, charts, forecasts, and
 *   Module 6 monthly rollups.
 * - Forecasts use a transparent recency-weighted moving average with
 *   damped day-of-week factors and an adjustable safety buffer.
 * - Returns "Insufficient historical data" when fewer than 3 actual (or
 *   selected-source) records exist for the meal type.
 * - Refuses to claim food waste reduction or financial savings without real
 *   baseline AND follow-up measured records.
 * - Integrates PoshanVoice acceptance strictly as a qualitative planning
 *   signal — never invents a numeric demand multiplier from ratings.
 */

import { normalizeIngredientName, round2, type IngredientRecord } from '@/lib/ingredients';
import {
  computeScaledRecipe,
  getSmartRecipes,
  loadRecipePreferences,
  saveRecipePreferences,
  type ScaledRecipeResult,
} from '@/lib/smartRecipes';
import type { Profile, WeightSet } from '@/lib/scoring';
import type { FeedbackRow, PublishedMeal } from '@/lib/supabase';

export type TrackerMealType = 'breakfast' | 'lunch' | 'dinner';
export type TrackerDataSource = 'actual' | 'sample';

export const MIN_FORECAST_RECORDS = 3;
export const DEFAULT_BUFFER_PCT = 8;
/** Illustrative reference plate weight used ONLY to estimate cost of weighed discarded food. */
export const DEFAULT_PORTION_WEIGHT_KG: Record<TrackerMealType, number> = {
  breakfast: 0.2,
  lunch: 0.25,
  dinner: 0.25,
};

export interface WasteDemandLog {
  id: string;
  date: string; // YYYY-MM-DD
  mealType: TrackerMealType;
  recipeId: string;
  recipeName: string;
  servingsPrepared: number;
  servingsConsumed: number;
  discardedFoodKg: number;
  estimatedCostPerServing: number | null;
  attendanceCount: number | null;
  eventNote: string;
  notes: string;
  source: TrackerDataSource;
  createdAt: string;
  updatedAt: string;
}

export interface WasteDemandInput {
  date: string;
  mealType: TrackerMealType;
  recipeId: string;
  recipeName: string;
  servingsPrepared: number;
  servingsConsumed: number;
  discardedFoodKg: number;
  estimatedCostPerServing?: number | null;
  attendanceCount?: number | null;
  eventNote?: string;
  notes?: string;
  source?: TrackerDataSource;
}

export interface ComputedLogMetrics {
  unservedPortions: number;
  unservedRatePct: number;
  prepConsumptionDiff: number;
  wastePerServingG: number;
  wastePerConsumedG: number | null;
  /** Estimated rupee value of weighed discarded food using reference portion weight assumption. */
  estimatedDiscardedCost: number | null;
  /** Reference rupee value of unserved portions (NOT assumed wasted!). */
  unservedValueEstimate: number | null;
  portionWeightAssumptionKg: number;
}

export interface ApprovedForecastPlan {
  id: string;
  targetDate: string;
  mealType: TrackerMealType;
  recipeId: string;
  recipeName: string;
  predictedConsumption: number | null;
  recommendedServings: number | null;
  approvedServings: number;
  bufferPct: number;
  expectedAttendance: number | null;
  historicalCount: number;
  confidence: 'insufficient' | 'low' | 'medium' | 'high';
  source: TrackerDataSource;
  notes: string;
  approvedAt: string;
  approvedBy: string;
}

export interface ForecastResult {
  status: 'ok' | 'insufficient_data';
  message: string;
  targetDate: string;
  mealType: TrackerMealType;
  recipeId: string | null;
  historicalCount: number;
  scope: 'dish_specific' | 'meal_type' | 'none';
  predictedConsumption: number | null;
  dayOfWeekFactor: number | null;
  bufferPct: number;
  recommendedServings: number | null;
  confidence: 'insufficient' | 'low' | 'medium' | 'high';
  backtestMae: number | null;
  assumptions: string[];
  dataSource: TrackerDataSource;
}

export interface PeriodAggregate {
  periodKey: string;
  label: string;
  recordCount: number;
  servingsPrepared: number;
  servingsConsumed: number;
  unservedPortions: number;
  unservedRatePct: number;
  discardedFoodKg: number;
  wastePerServingG: number;
  estimatedDiscardedCost: number | null;
  costRecordCount: number;
  source: TrackerDataSource;
}

export interface MonthlyReportSnapshot {
  monthKey: string;
  source: TrackerDataSource;
  recordCount: number;
  servingsPrepared: number;
  servingsConsumed: number;
  unservedPortions: number;
  unservedRatePct: number;
  discardedFoodKg: number;
  avgWastePerServingG: number;
  estimatedDiscardedCost: number | null;
  forecastMae: number | null;
  forecastMatchedCount: number;
  /** Always false unless backed by actual baseline & follow-up measured records. */
  verifiedSavingsClaimAllowed: boolean;
  claimNote: string;
}

export interface FeedbackSignal {
  mealId: string;
  mealDate: string;
  mealType: TrackerMealType;
  title: string;
  responseCount: number;
  avgTaste: number;
  avgQuality: number;
  wouldChooseAgainPct: number;
  isDemo: boolean;
}

export interface TrackerValidationResult {
  valid: boolean;
  errors: string[];
}

export interface WasteDemandStore {
  logs: WasteDemandLog[];
  plans: ApprovedForecastPlan[];
}

export const STORAGE_KEY_WASTE_DEMAND = 'poshanplate2.wasteDemand.v1';

/* --- Core Calculations (never assume leftovers === wasted) --- */

export function computeLogMetrics(
  log: Pick<
    WasteDemandLog,
    'mealType' | 'servingsPrepared' | 'servingsConsumed' | 'discardedFoodKg' | 'estimatedCostPerServing'
  >,
  portionWeightKg: number = DEFAULT_PORTION_WEIGHT_KG[log.mealType],
): ComputedLogMetrics {
  const prep = Math.max(0, log.servingsPrepared);
  const cons = Math.max(0, log.servingsConsumed);
  const discKg = Math.max(0, log.discardedFoodKg);
  const unservedPortions = Math.max(0, prep - cons);
  const unservedRatePct = prep > 0 ? round2((unservedPortions / prep) * 100) : 0;
  const prepConsumptionDiff = prep - cons;
  const wastePerServingG = prep > 0 ? round2((discKg * 1000) / prep) : 0;
  const wastePerConsumedG = cons > 0 ? round2((discKg * 1000) / cons) : null;

  const hasCost = log.estimatedCostPerServing !== null && log.estimatedCostPerServing > 0;
  const estimatedDiscardedCost =
    hasCost && discKg > 0 && portionWeightKg > 0
      ? round2((discKg / portionWeightKg) * log.estimatedCostPerServing!)
      : hasCost && discKg === 0
        ? 0
        : null;
  const unservedValueEstimate = hasCost ? round2(unservedPortions * log.estimatedCostPerServing!) : null;

  return {
    unservedPortions,
    unservedRatePct,
    prepConsumptionDiff,
    wastePerServingG,
    wastePerConsumedG,
    estimatedDiscardedCost,
    unservedValueEstimate,
    portionWeightAssumptionKg: portionWeightKg,
  };
}

export function validateWasteDemandInput(
  input: WasteDemandInput,
  existing: WasteDemandLog[],
  editingId?: string,
): TrackerValidationResult {
  const errors: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test((input.date ?? '').trim())) {
    errors.push('Date must be in YYYY-MM-DD format.');
  }
  if (!['breakfast', 'lunch', 'dinner'].includes(input.mealType)) {
    errors.push('Meal type must be Breakfast, Lunch, or Dinner.');
  }
  if (!input.recipeName.trim()) {
    errors.push('Select or enter a recipe/dish name.');
  }
  if (!Number.isFinite(input.servingsPrepared) || input.servingsPrepared < 0) {
    errors.push('Servings prepared cannot be negative.');
  }
  if (!Number.isFinite(input.servingsConsumed) || input.servingsConsumed < 0) {
    errors.push('Servings consumed cannot be negative.');
  }
  if (
    Number.isFinite(input.servingsPrepared) &&
    Number.isFinite(input.servingsConsumed) &&
    input.servingsConsumed > input.servingsPrepared
  ) {
    errors.push('Servings consumed cannot exceed servings prepared.');
  }
  if (!Number.isFinite(input.discardedFoodKg) || input.discardedFoodKg < 0) {
    errors.push('Actual discarded food weight (kg) cannot be negative.');
  }
  if (
    input.estimatedCostPerServing !== undefined &&
    input.estimatedCostPerServing !== null &&
    (!Number.isFinite(input.estimatedCostPerServing) || input.estimatedCostPerServing < 0)
  ) {
    errors.push('Estimated cost per serving cannot be negative.');
  }
  if (
    input.attendanceCount !== undefined &&
    input.attendanceCount !== null &&
    (!Number.isFinite(input.attendanceCount) || input.attendanceCount < 0)
  ) {
    errors.push('Attendance count cannot be negative.');
  }

  const src: TrackerDataSource = input.source ?? 'actual';
  const normRecipe = normalizeIngredientName(input.recipeId || input.recipeName);
  const dup = existing.find(
    (row) =>
      row.id !== editingId &&
      row.source === src &&
      row.date === input.date.trim() &&
      row.mealType === input.mealType &&
      normalizeIngredientName(row.recipeId || row.recipeName) === normRecipe,
  );
  if (dup) {
    errors.push(`Duplicate record: ${input.recipeName} (${input.mealType}) is already logged for ${input.date}.`);
  }

  return { valid: errors.length === 0, errors };
}

/* --- Transparent Demand Forecasting (WMA + damped Day-of-Week + Buffer) --- */

function dayOfWeek(dateIso: string): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function weightedMovingAverage(values: number[]): number {
  if (values.length === 0) return 0;
  let num = 0;
  let den = 0;
  values.forEach((v, idx) => {
    const w = idx + 1; // linear recency weights: oldest=1 .. newest=n
    num += v * w;
    den += w;
  });
  return den > 0 ? num / den : 0;
}

function computeRollingBacktestMae(sorted: WasteDemandLog[]): number | null {
  if (sorted.length < MIN_FORECAST_RECORDS + 1) return null;
  let absSum = 0;
  let count = 0;
  for (let i = MIN_FORECAST_RECORDS; i < sorted.length; i++) {
    const window = sorted.slice(Math.max(0, i - 14), i).map((r) => r.servingsConsumed);
    const pred = weightedMovingAverage(window);
    absSum += Math.abs(pred - sorted[i].servingsConsumed);
    count++;
  }
  return count > 0 ? round2(absSum / count) : null;
}

export interface ForecastOptions {
  logs: WasteDemandLog[];
  source: TrackerDataSource;
  targetDate: string;
  mealType: TrackerMealType;
  recipeId?: string | null;
  bufferPct?: number;
  expectedAttendance?: number | null;
}

export function forecastDemand(opts: ForecastOptions): ForecastResult {
  const {
    logs,
    source,
    targetDate,
    mealType,
    recipeId = null,
    expectedAttendance = null,
  } = opts;
  const safeBuffer = Math.max(0, Math.min(30, Number.isFinite(opts.bufferPct) ? opts.bufferPct! : DEFAULT_BUFFER_PCT));

  const mealLogs = logs
    .filter((l) => l.source === source && l.mealType === mealType)
    .sort((a, b) => a.date.localeCompare(b.date));

  const dishLogs = recipeId
    ? mealLogs.filter((l) => l.recipeId === recipeId)
    : [];

  const useDishScope = dishLogs.length >= MIN_FORECAST_RECORDS;
  const series = (useDishScope ? dishLogs : mealLogs).slice(-14);
  const scope: ForecastResult['scope'] = useDishScope
    ? 'dish_specific'
    : mealLogs.length >= MIN_FORECAST_RECORDS
      ? 'meal_type'
      : 'none';

  if (series.length < MIN_FORECAST_RECORDS) {
    const hasExpected = expectedAttendance !== null && Number.isFinite(expectedAttendance) && expectedAttendance > 0;
    const rec = hasExpected ? Math.ceil(expectedAttendance * (1 + safeBuffer / 100) - 1e-9) : null;
    return {
      status: 'insufficient_data',
      message: 'Insufficient historical data',
      targetDate,
      mealType,
      recipeId,
      historicalCount: series.length,
      scope: 'none',
      predictedConsumption: hasExpected ? Math.round(expectedAttendance) : null,
      dayOfWeekFactor: null,
      bufferPct: safeBuffer,
      recommendedServings: rec,
      confidence: 'insufficient',
      backtestMae: null,
      assumptions: [
        `At least ${MIN_FORECAST_RECORDS} historical ${mealType} logs (${source}) are required before forecasting.`,
        hasExpected
          ? `Using manager-entered expected attendance (${Math.round(expectedAttendance)}) + ${safeBuffer}% safety buffer.`
          : 'Enter an expected attendance estimate to compute a buffered preparation target.',
      ],
      dataSource: source,
    };
  }

  const consumedValues = series.map((r) => r.servingsConsumed);
  const wma = weightedMovingAverage(consumedValues);

  // Damped day-of-week factor when >= 2 same-weekday records exist
  const targetDow = dayOfWeek(targetDate);
  const sameDow = series.filter((r) => dayOfWeek(r.date) === targetDow);
  const overallMean = consumedValues.reduce((a, b) => a + b, 0) / consumedValues.length;
  let dowFactor = 1;
  let dowApplied = false;
  if (sameDow.length >= 2 && overallMean > 0) {
    const dowMean = sameDow.reduce((a, b) => a + b.servingsConsumed, 0) / sameDow.length;
    dowFactor = round2(Math.max(0.75, Math.min(1.25, dowMean / overallMean)));
    dowApplied = true;
  }

  const predicted = Math.max(0, wma * dowFactor);
  const recommended = Math.ceil(predicted * (1 + safeBuffer / 100) - 1e-9);

  // Coefficient of variation for confidence band
  const variance = consumedValues.reduce((acc, v) => acc + Math.pow(v - overallMean, 2), 0) / consumedValues.length;
  const cv = overallMean > 0 ? Math.sqrt(variance) / overallMean : 1;
  const confidence: ForecastResult['confidence'] =
    series.length >= 10 && cv <= 0.15 ? 'high' : series.length >= 5 && cv <= 0.25 ? 'medium' : 'low';

  const backtestMae = computeRollingBacktestMae(useDishScope ? dishLogs : mealLogs);

  const assumptions = [
    `Linear recency-weighted moving average across ${series.length} ${useDishScope ? 'dish-specific' : mealType} ${source} logs (newest weighted highest).`,
    dowApplied
      ? `Day-of-week factor ${dowFactor.toFixed(2)}× applied from ${sameDow.length} matching weekday observations (clamped 0.75–1.25).`
      : `Day-of-week adjustment skipped (fewer than 2 matching weekday logs).`,
    `Safety buffer +${safeBuffer}% applied to reduce stockout risk (rounded up).`,
    source === 'sample'
      ? 'Based on SAMPLE / DEMO data — not real pilot observations.'
      : 'Based on recorded actual pilot logs.',
  ];

  return {
    status: 'ok',
    message: `Forecast ready (${confidence} confidence)`,
    targetDate,
    mealType,
    recipeId,
    historicalCount: series.length,
    scope,
    predictedConsumption: round2(predicted),
    dayOfWeekFactor: dowApplied ? dowFactor : 1,
    bufferPct: safeBuffer,
    recommendedServings: recommended,
    confidence,
    backtestMae,
    assumptions,
    dataSource: source,
  };
}

/* --- Forecast Accuracy (MAE against actual observations) --- */

export function computePlanAccuracy(
  plans: ApprovedForecastPlan[],
  logs: WasteDemandLog[],
  source: TrackerDataSource,
): { mae: number | null; matchedCount: number; comparisons: Array<{ date: string; mealType: TrackerMealType; predicted: number; actual: number; absError: number }> } {
  const relevantPlans = plans.filter((p) => p.source === source);
  const comparisons: Array<{ date: string; mealType: TrackerMealType; predicted: number; actual: number; absError: number }> = [];

  for (const plan of relevantPlans) {
    const match = logs.find(
      (l) =>
        l.source === source &&
        l.date === plan.targetDate &&
        l.mealType === plan.mealType &&
        (l.recipeId === plan.recipeId || normalizeIngredientName(l.recipeName) === normalizeIngredientName(plan.recipeName)),
    );
    if (!match) continue;
    const predicted = plan.predictedConsumption ?? plan.approvedServings;
    comparisons.push({
      date: match.date,
      mealType: match.mealType,
      predicted: round2(predicted),
      actual: match.servingsConsumed,
      absError: round2(Math.abs(predicted - match.servingsConsumed)),
    });
  }

  if (comparisons.length === 0) {
    return { mae: null, matchedCount: 0, comparisons: [] };
  }
  const mae = round2(comparisons.reduce((s, c) => s + c.absError, 0) / comparisons.length);
  return { mae, matchedCount: comparisons.length, comparisons };
}

/* --- Daily / Weekly / Monthly Aggregations (prepared for Module 6) --- */

function isoWeekKey(dateIso: string): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function aggregateByPeriod(
  logs: WasteDemandLog[],
  granularity: 'daily' | 'weekly' | 'monthly',
  source: TrackerDataSource,
): PeriodAggregate[] {
  const scoped = logs.filter((l) => l.source === source);
  const buckets = new Map<string, WasteDemandLog[]>();

  for (const row of scoped) {
    const key =
      granularity === 'daily'
        ? row.date
        : granularity === 'weekly'
          ? isoWeekKey(row.date)
          : row.date.slice(0, 7);
    const list = buckets.get(key) ?? [];
    list.push(row);
    buckets.set(key, list);
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, rows]) => {
      const servingsPrepared = rows.reduce((s, r) => s + r.servingsPrepared, 0);
      const servingsConsumed = rows.reduce((s, r) => s + r.servingsConsumed, 0);
      const unservedPortions = Math.max(0, servingsPrepared - servingsConsumed);
      const discardedFoodKg = round2(rows.reduce((s, r) => s + r.discardedFoodKg, 0));
      const costMetrics = rows
        .map((r) => computeLogMetrics(r).estimatedDiscardedCost)
        .filter((v): v is number => v !== null);
      const estimatedDiscardedCost =
        costMetrics.length > 0 ? round2(costMetrics.reduce((a, b) => a + b, 0)) : null;

      return {
        periodKey: key,
        label: key,
        recordCount: rows.length,
        servingsPrepared,
        servingsConsumed,
        unservedPortions,
        unservedRatePct: servingsPrepared > 0 ? round2((unservedPortions / servingsPrepared) * 100) : 0,
        discardedFoodKg,
        wastePerServingG: servingsPrepared > 0 ? round2((discardedFoodKg * 1000) / servingsPrepared) : 0,
        estimatedDiscardedCost,
        costRecordCount: costMetrics.length,
        source,
      };
    });
}

/**
 * Reusable aggregation function prepared for Module 6: Monthly Impact Report.
 * Never claims waste reduction or financial savings without actual measured records.
 */
export function computeMonthlyReportSnapshot(
  monthKey: string,
  logs: WasteDemandLog[],
  plans: ApprovedForecastPlan[],
  source: TrackerDataSource,
): MonthlyReportSnapshot {
  const monthLogs = logs.filter((l) => l.source === source && l.date.startsWith(monthKey));
  const monthPlans = plans.filter((p) => p.source === source && p.targetDate.startsWith(monthKey));
  const agg = aggregateByPeriod(monthLogs, 'monthly', source)[0];
  const acc = computePlanAccuracy(monthPlans, monthLogs, source);

  const verifiedSavingsClaimAllowed = false; // Requires baseline vs post comparison in actual pilot
  const claimNote =
    source === 'sample'
      ? 'Sample/demo records only — cannot be used to claim achieved waste reduction or savings.'
      : monthLogs.length === 0
        ? 'No actual pilot measurements recorded for this month.'
        : 'Measured totals reflect logged pilot activity; savings claims require a verified baseline vs follow-up comparison.';

  return {
    monthKey,
    source,
    recordCount: monthLogs.length,
    servingsPrepared: agg?.servingsPrepared ?? 0,
    servingsConsumed: agg?.servingsConsumed ?? 0,
    unservedPortions: agg?.unservedPortions ?? 0,
    unservedRatePct: agg?.unservedRatePct ?? 0,
    discardedFoodKg: agg?.discardedFoodKg ?? 0,
    avgWastePerServingG: agg?.wastePerServingG ?? 0,
    estimatedDiscardedCost: agg?.estimatedDiscardedCost ?? null,
    forecastMae: acc.mae,
    forecastMatchedCount: acc.matchedCount,
    verifiedSavingsClaimAllowed,
    claimNote,
  };
}

/* --- PoshanVoice acceptance matching (planning signal only) --- */

export function matchPoshanVoiceSignals(
  meals: PublishedMeal[],
  feedback: FeedbackRow[],
  includeDemo: boolean,
): FeedbackSignal[] {
  const relevantMeals = includeDemo ? meals : meals.filter((m) => !m.is_demo);
  return relevantMeals
    .map((meal) => {
      const rows = feedback.filter((f) => f.meal_id === meal.id && (includeDemo || !f.is_demo));
      if (rows.length === 0) return null;
      const n = rows.length;
      return {
        mealId: meal.id,
        mealDate: meal.meal_date,
        mealType: meal.meal_type,
        title: meal.title,
        responseCount: n,
        avgTaste: round2(rows.reduce((s, r) => s + r.taste, 0) / n),
        avgQuality: round2(rows.reduce((s, r) => s + r.food_quality, 0) / n),
        wouldChooseAgainPct: round2((rows.filter((r) => r.would_choose_again).length / n) * 100),
        isDemo: meal.is_demo,
      };
    })
    .filter((x): x is FeedbackSignal => x !== null)
    .sort((a, b) => b.mealDate.localeCompare(a.mealDate));
}

/* --- Module 3 (Smart Recipe Cards) & Module 1 (Inventory) Integration --- */

export function projectInventoryForPlan(
  recipeId: string,
  servings: number,
  ingredients: IngredientRecord[],
  profile: Profile = 'mixed',
  weights: WeightSet = 'equal',
): ScaledRecipeResult | null {
  const recipe = getSmartRecipes().find((r) => r.id === recipeId || r.chefSlug === recipeId);
  if (!recipe) return null;
  return computeScaledRecipe({
    recipe,
    servings,
    ingredients,
    profile,
    weights,
    applyApprovedSwap: false,
  });
}

export function applyApprovedServingsToRecipeCards(
  recipeId: string,
  approvedServings: number,
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null,
): void {
  const prefs = loadRecipePreferences(storage ?? undefined);
  saveRecipePreferences(
    {
      ...prefs,
      customServingsByRecipe: {
        ...prefs.customServingsByRecipe,
        [recipeId]: Math.max(1, Math.min(5000, Math.round(approvedServings))),
      },
    },
    storage ?? undefined,
  );
}

/* --- CSV Parsing & Export --- */

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseWasteDemandCsv(
  csvText: string,
  existing: WasteDemandLog[],
  source: TrackerDataSource = 'actual',
): { validRows: WasteDemandInput[]; issues: string[] } {
  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (rawLines.length < 2) {
    return { validRows: [], issues: ['CSV must include a header row and at least one data row.'] };
  }

  const headers = splitCsvLine(rawLines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const idx = (k: string) => headers.indexOf(k);
  const req = ['date', 'meal_type', 'recipe_name', 'servings_prepared', 'servings_consumed', 'discarded_food_kg'];
  const missing = req.filter((k) => idx(k) === -1);
  if (missing.length > 0) {
    return { validRows: [], issues: [`Missing required CSV header(s): ${missing.join(', ')}`] };
  }

  const validRows: WasteDemandInput[] = [];
  const issues: string[] = [];
  const recipes = getSmartRecipes();
  const seenKeys = new Set(
    existing
      .filter((r) => r.source === source)
      .map((r) => `${r.date}|${r.mealType}|${normalizeIngredientName(r.recipeId || r.recipeName)}`),
  );

  for (let i = 1; i < rawLines.length; i++) {
    const cols = splitCsvLine(rawLines[i]);
    const date = cols[idx('date')] ?? '';
    const mealTypeRaw = (cols[idx('meal_type')] ?? '').toLowerCase() as TrackerMealType;
    const recipeName = cols[idx('recipe_name')] ?? '';
    const prep = Number(cols[idx('servings_prepared')]);
    const cons = Number(cols[idx('servings_consumed')]);
    const disc = Number(cols[idx('discarded_food_kg')]);
    const costIdx = idx('estimated_cost_per_serving');
    const costRaw = costIdx >= 0 ? cols[costIdx] : '';
    const cost = costRaw === '' ? null : Number(costRaw);
    const attIdx = idx('attendance_count');
    const attRaw = attIdx >= 0 ? cols[attIdx] : '';
    const attendance = attRaw === '' ? null : Number(attRaw);
    const eventIdx = idx('event_note');
    const notesIdx = idx('notes');

    const matchedRecipe = recipes.find(
      (r) => normalizeIngredientName(r.dish.name) === normalizeIngredientName(recipeName) || r.id === recipeName,
    );
    const recipeId = matchedRecipe?.id ?? normalizeIngredientName(recipeName);

    const candidate: WasteDemandInput = {
      date,
      mealType: mealTypeRaw,
      recipeId,
      recipeName: matchedRecipe?.dish.name ?? recipeName,
      servingsPrepared: prep,
      servingsConsumed: cons,
      discardedFoodKg: disc,
      estimatedCostPerServing: cost,
      attendanceCount: attendance,
      eventNote: eventIdx >= 0 ? cols[eventIdx] ?? '' : '',
      notes: notesIdx >= 0 ? cols[notesIdx] ?? '' : '',
      source,
    };

    const key = `${date}|${mealTypeRaw}|${normalizeIngredientName(recipeId || recipeName)}`;
    if (seenKeys.has(key)) {
      issues.push(`Row ${i + 1}: duplicate record skipped (${recipeName}, ${date}, ${mealTypeRaw}).`);
      continue;
    }

    const v = validateWasteDemandInput(candidate, existing);
    if (!v.valid) {
      issues.push(`Row ${i + 1}: ${v.errors.join(' ')}`);
      continue;
    }

    seenKeys.add(key);
    validRows.push(candidate);
  }

  return { validRows, issues };
}

export function exportWasteDemandCsv(logs: WasteDemandLog[]): string {
  const esc = (s: string) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const header = [
    'date',
    'meal_type',
    'recipe_id',
    'recipe_name',
    'servings_prepared',
    'servings_consumed',
    'unserved_portions',
    'discarded_food_kg',
    'waste_per_serving_g',
    'estimated_cost_per_serving',
    'estimated_discarded_cost',
    'attendance_count',
    'source',
    'event_note',
    'notes',
  ];
  const rows = logs.map((r) => {
    const m = computeLogMetrics(r);
    return [
      r.date,
      r.mealType,
      esc(r.recipeId),
      esc(r.recipeName),
      r.servingsPrepared,
      r.servingsConsumed,
      m.unservedPortions,
      r.discardedFoodKg,
      m.wastePerServingG,
      r.estimatedCostPerServing ?? '',
      m.estimatedDiscardedCost ?? '',
      r.attendanceCount ?? '',
      r.source,
      esc(r.eventNote),
      esc(r.notes),
    ].join(',');
  });
  return [header.join(','), ...rows].join('\n');
}

/* --- Illustrative Sample Data Generator (strictly tagged source='sample') --- */

export function createSampleWasteDemandLogs(): WasteDemandLog[] {
  const now = new Date().toISOString();
  const base: Array<[string, TrackerMealType, string, string, number, number, number, number, number, string]> = [
    ['2026-12-23', 'lunch', 'menu-sambar', 'Rice + sambar meals', 120, 106, 2.4, 48, 130, 'Regular weekday'],
    ['2026-12-24', 'lunch', 'ragimudde', 'Ragi mudde + horse gram saaru', 120, 112, 1.5, 45, 132, ''],
    ['2026-12-25', 'lunch', 'menu-friedrice', 'Veg fried rice', 120, 102, 2.9, 50, 118, 'Holiday week'],
    ['2026-12-26', 'lunch', 'menu-sambar', 'Rice + sambar meals', 120, 110, 1.9, 48, 128, ''],
    ['2026-12-27', 'lunch', 'menu-curdrice', 'Curd rice', 120, 104, 2.6, 35, 122, ''],
    ['2026-12-28', 'lunch', 'ragimudde', 'Ragi mudde + horse gram saaru', 120, 111, 1.6, 45, 130, ''],
    ['2026-12-29', 'lunch', 'menu-sambar', 'Rice + sambar meals', 120, 108, 2.1, 48, 127, ''],
    ['2026-12-27', 'breakfast', 'ragidosa', 'Ragi dosa + peanut chutney', 100, 92, 1.2, 35, 115, ''],
    ['2026-12-28', 'breakfast', 'chapati', 'Chapati + sprouted moong usal', 100, 88, 1.7, 40, 112, ''],
    ['2026-12-29', 'breakfast', 'ragidosa', 'Ragi dosa + peanut chutney', 100, 94, 1.0, 35, 116, ''],
  ];
  return base.map(([date, mealType, recipeId, recipeName, prep, cons, discKg, cost, att, eventNote], i) => ({
    id: `sample-wd-${i + 1}`,
    date,
    mealType,
    recipeId,
    recipeName,
    servingsPrepared: prep,
    servingsConsumed: cons,
    discardedFoodKg: discKg,
    estimatedCostPerServing: cost,
    attendanceCount: att,
    eventNote,
    notes: 'Illustrative SAMPLE log (not a measured pilot result).',
    source: 'sample',
    createdAt: now,
    updatedAt: now,
  }));
}

/* --- Local storage persistence --- */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadWasteDemandStore(storage: StorageLike | null = defaultStorage()): WasteDemandStore {
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY_WASTE_DEMAND);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<WasteDemandStore>;
        return {
          logs: Array.isArray(parsed.logs) ? parsed.logs : [],
          plans: Array.isArray(parsed.plans) ? parsed.plans : [],
        };
      }
    } catch {
      /* ignore corrupt storage */
    }
  }
  return { logs: [], plans: [] };
}

export function saveWasteDemandStore(
  store: WasteDemandStore,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY_WASTE_DEMAND, JSON.stringify(store));
  } catch {
    /* ignore storage quota errors */
  }
}
