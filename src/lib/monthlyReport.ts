/*
 * Round 3 Module 6: Monthly Impact Report aggregation engine.
 *
 * Honesty & privacy guarantees:
 * - Reuses existing domain helpers from Modules 1–5 (aggregateByPeriod,
 *   computeMonthlyReportSnapshot, computePlanAccuracy, scoreOf/menuScore,
 *   getSmartRecipes, normalizeIngredientName, round2).
 * - Strictly separates `actual` pilot data from `sample` / `is_demo` data.
 *   Never combines sample data with actual pilot records.
 * - Never fabricates carbon savings, water savings, financial savings,
 *   baseline/post improvements, or allergen/nutrition claims.
 * - Displays "Insufficient measured data" flags when actual records are absent.
 * - Prevents double counting of waste logs, pilot measurements, substitutions,
 *   published meals, and student feedback responses.
 * - Exports contain ONLY aggregate indicators — never individual student
 *   feedback text, safety flags, device hashes, or private user details.
 */

import { normalizeIngredientName, round2, type IngredientRecord } from '@/lib/ingredients';
import {
  menuScore,
  STARTING_MENU,
  type Dish,
  type Profile,
  type WeightSet,
} from '@/lib/scoring';
import { getSmartRecipes } from '@/lib/smartRecipes';
import type { ApprovedWeeklySubstitution } from '@/lib/substitutions';
import type { FeedbackRow, MeasurementRow, PublishedMeal } from '@/lib/supabase';
import {
  aggregateByPeriod,
  computeLogMetrics,
  computeMonthlyReportSnapshot,
  computePlanAccuracy,
  type ApprovedForecastPlan,
  type PeriodAggregate,
  type TrackerDataSource,
  type WasteDemandLog,
} from '@/lib/wasteDemand';
import { computeNutritionDatasetSummary, type NutritionDatasetStore } from '@/lib/nutritionDataset';
import { recalculateMenuDishCosts } from '@/lib/nutritionCostService';
import { avgOf } from '@/lib/scoring';
import {
  computeMarketPriceSummary,
  getComparableSpikeAlerts,
  type MarketPriceStore,
} from '@/lib/marketPrices';

export type DataClassification = 'measured' | 'modelled' | 'sample' | 'missing';

export interface DateRangeFilter {
  mode: 'month' | 'custom';
  monthKey: string; // YYYY-MM
  startDate: string; // YYYY-MM-DD (used when mode === 'custom')
  endDate: string; // YYYY-MM-DD (used when mode === 'custom')
}

export interface ResolvedDateRange {
  mode: 'month' | 'custom';
  monthKey: string;
  startDate: string;
  endDate: string;
  label: string;
  days: number;
}

export interface MonthlyReportInputs {
  range: DateRangeFilter;
  source: TrackerDataSource;
  menu: Dish[];
  profile: Profile;
  weights: WeightSet;
  ingredients: IngredientRecord[];
  approvals: ApprovedWeeklySubstitution[];
  wasteLogs: WasteDemandLog[];
  forecastPlans: ApprovedForecastPlan[];
  pilotMeasurements: MeasurementRow[];
  publishedMeals: PublishedMeal[];
  studentFeedback: FeedbackRow[];
  nutritionStore?: NutritionDatasetStore | null;
  marketStore?: MarketPriceStore | null;
}

export interface NutritionImpact {
  /** Measured baseline vs post averages from pilot_measurements (null when absent). */
  baselineCount: number;
  postCount: number;
  measuredBaselinePoshan: number | null;
  measuredPostPoshan: number | null;
  measuredPoshanDelta: number | null;
  measuredBaselineProtein: number | null;
  measuredPostProtein: number | null;
  measuredProteinDelta: number | null;
  measuredBaselineIron: number | null;
  measuredPostIron: number | null;
  measuredIronDelta: number | null;
  measuredBaselineFibre: number | null;
  measuredPostFibre: number | null;
  measuredFibreDelta: number | null;
  /** Modelled current menu vs starting menu baseline (always labelled modelled). */
  modelledBaselineMenuScore: number;
  modelledCurrentMenuScore: number;
  modelledMenuScoreDelta: number;
  /** Count of deduplicated active nutrition-improving swaps intersecting range. */
  approvedNutritionImprovingSwaps: number;
  swapsList: Array<{
    id: string;
    dishName: string;
    originalName: string;
    replacementName: string;
    scoreDelta: number;
    validFrom: string;
    validUntil: string;
    estimatedSavingsInRange: number;
  }>;
  /** Phase 8A Nutrition Dataset readiness counts. */
  authorisedNutritionRecords: number;
  pendingPermissionRecords: number;
  mappedInventoryIngredients: number;
  classification: DataClassification;
}

export interface FinancialImpact {
  /** Measured avg cost/plate from pilot_measurements if recorded, else null. */
  measuredBaselineCostPerPlate: number | null;
  measuredPostCostPerPlate: number | null;
  measuredCostDeltaPerPlate: number | null;
  /** Estimated avg cost/serving from waste demand logs if provided. */
  loggedAvgCostPerServing: number | null;
  loggedCostRecordCount: number;
  /** Original vs substituted recipe cost averages from deduplicated active approvals. */
  avgOriginalRecipeCostPerKg: number | null;
  avgSubstitutedRecipeCostPerKg: number | null;
  /** Modelled/estimated savings prorated strictly to overlapping days in range. */
  estimatedSubstitutionSavings: number | null;
  /** Only populated when BOTH baseline & post cost + servings evidence exist. */
  actualFinancialSavings: number | null;
  actualFinancialSavingsNote: string;
  classification: DataClassification;
}

export interface WasteDemandImpact {
  recordCount: number;
  servingsPrepared: number;
  servingsConsumed: number;
  unservedPortions: number;
  unservedRatePct: number | null;
  discardedFoodKg: number;
  wastePerServingG: number | null;
  estimatedDiscardedCost: number | null;
  /** Pilot baseline vs post waste reduction (g/serving) — only when BOTH exist. */
  baselineWasteGPerServing: number | null;
  postWasteGPerServing: number | null;
  wasteReductionGPerServing: number | null;
  wasteReductionPct: number | null;
  forecastMae: number | null;
  forecastMatchedCount: number;
  dailyTrend: PeriodAggregate[];
  monthlySnapshotNote: string;
  classification: DataClassification;
}

export interface CommunityImpact {
  mealCount: number;
  responseCount: number;
  avgTaste: number | null;
  avgQuality: number | null;
  avgQuantity: number | null;
  avgVariety: number | null;
  overallAvgRating: number | null;
  wouldChooseAgainPct: number | null;
  popularRecipes: Array<{
    recipeName: string;
    totalConsumed: number;
    logCount: number;
    avgTaste: number | null;
  }>;
  substitutedMealAcceptance: Array<{
    dishName: string;
    mealTitle: string;
    responseCount: number;
    avgTaste: number;
    wouldChooseAgainPct: number;
  }>;
  classification: DataClassification;
}

export interface SustainabilityImpact {
  milletMealsServed: number | null;
  pulseMealsServed: number | null;
  /** Unique servings that are millet-based OR pulse-based (avoids double counting). */
  milletOrPulseMealsServed: number | null;
  actualMeasuredFoodWasteKg: number | null;
  /** Count of Module 1 ingredients explicitly tagged 'local' or 'seasonal' in notes. */
  localOrSeasonalIngredientsTagged: number;
  totalIngredientsCatalogued: number;
  /** Always null — no fabricated environmental factors. */
  carbonSavingsClaim: null;
  waterSavingsClaim: null;
  honestyNote: string;
  classification: DataClassification;
}

export interface TrajectoryPoint {
  monthKey: string;
  label: string;
  measuredPoshanScore: number | null;
  discardedFoodKg: number | null;
  wasteRecordCount: number;
  feedbackResponses: number;
}

export interface DataQualityRow {
  moduleName: string;
  sourceLabel: string;
  classification: DataClassification;
  recordsInRange: number;
  statusNote: string;
}

export interface MarketPriceReportSummary {
  totalRecords: number;
  wholesaleCount: number;
  retailCount: number;
  liveCount: number;
  datedGovtCount: number;
  sampleCount: number;
  reportingDates: string[];
  latestPriceDate: string | null;
  eggRecordCount: number;
  latestEggRefPerEgg: number | null;
  latestEggRefSource: string | null;
  latestEggRefDate: string | null;
  comparableSpikeCount: number;
  topSpikes: Array<{
    commodityName: string;
    classification: 'wholesale' | 'retail';
    originalUnit: string;
    latestNormalizedPerKg: number;
    fromDate: string;
    toDate: string;
    pctChange: number;
    isLatestPeriod: boolean;
    sourceName: string;
  }>;
  recalculatedAvgPlateCost: number | null;
  recalculatedBatch100Cost: number | null;
  recalculatedMenuDishCount: number;
  classification: DataClassification;
}

export interface MonthlyImpactReportData {
  range: ResolvedDateRange;
  source: TrackerDataSource;
  profile: Profile;
  weights: WeightSet;
  insufficientMeasuredData: boolean;
  emptyStateMessage: string | null;
  generatedAt: string;
  nutrition: NutritionImpact;
  financial: FinancialImpact;
  waste: WasteDemandImpact;
  community: CommunityImpact;
  sustainability: SustainabilityImpact;
  marketPrices: MarketPriceReportSummary;
  trajectory: TrajectoryPoint[];
  dataQuality: DataQualityRow[];
}

/* --- Date helpers --- */

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function lastDayOfMonth(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m, 0));
  return dt.toISOString().slice(0, 10);
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return monthKey;
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

function daysInclusive(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso}T00:00:00Z`);
  const e = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 0;
  return Math.floor((e - s) / 86400000) + 1;
}

export function resolveDateRange(filter: DateRangeFilter): ResolvedDateRange {
  if (filter.mode === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(filter.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(filter.endDate)) {
    const startDate = filter.startDate <= filter.endDate ? filter.startDate : filter.endDate;
    const endDate = filter.startDate <= filter.endDate ? filter.endDate : filter.startDate;
    const days = daysInclusive(startDate, endDate);
    return {
      mode: 'custom',
      monthKey: startDate.slice(0, 7),
      startDate,
      endDate,
      label: `${startDate} – ${endDate}`,
      days,
    };
  }
  const safeMonth = /^\d{4}-\d{2}$/.test(filter.monthKey)
    ? filter.monthKey
    : new Date().toISOString().slice(0, 7);
  const startDate = `${safeMonth}-01`;
  const endDate = lastDayOfMonth(safeMonth);
  return {
    mode: 'month',
    monthKey: safeMonth,
    startDate,
    endDate,
    label: `${formatMonthLabel(safeMonth)} (${startDate} – ${endDate})`,
    days: daysInclusive(startDate, endDate),
  };
}

export function getAvailableMonths(
  wasteLogs: WasteDemandLog[],
  measurements: MeasurementRow[],
  meals: PublishedMeal[],
  source: TrackerDataSource,
): string[] {
  const set = new Set<string>([new Date().toISOString().slice(0, 7)]);
  wasteLogs.filter((l) => l.source === source).forEach((l) => {
    if (/^\d{4}-\d{2}/.test(l.date)) set.add(l.date.slice(0, 7));
  });
  if (source === 'actual') {
    measurements.forEach((m) => {
      if (/^\d{4}-\d{2}/.test(m.meal_date)) set.add(m.meal_date.slice(0, 7));
    });
  }
  meals
    .filter((m) => (source === 'sample' ? m.is_demo : !m.is_demo))
    .forEach((m) => {
      if (/^\d{4}-\d{2}/.test(m.meal_date)) set.add(m.meal_date.slice(0, 7));
    });
  return Array.from(set).sort((a, b) => b.localeCompare(a));
}

function inRange(dateIso: string, range: ResolvedDateRange): boolean {
  const d = dateIso.slice(0, 10);
  return d >= range.startDate && d <= range.endDate;
}

function overlapDays(aStart: string, aEnd: string, bStart: string, bEnd: string): number {
  const s = aStart > bStart ? aStart : bStart;
  const e = aEnd < bEnd ? aEnd : bEnd;
  return daysInclusive(s, e);
}

function meanOf(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (nums.length === 0) return null;
  return round2(nums.reduce((a, b) => a + b, 0) / nums.length);
}

/* --- Deduplication helpers (prevent double counting) --- */

function dedupeWasteLogs(logs: WasteDemandLog[]): WasteDemandLog[] {
  const seen = new Set<string>();
  const out: WasteDemandLog[] = [];
  for (const row of logs) {
    const key = `${row.source}|${row.date}|${row.mealType}|${normalizeIngredientName(row.recipeId || row.recipeName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function dedupeMeasurements(rows: MeasurementRow[]): MeasurementRow[] {
  const seenIds = new Set<string>();
  const seenSlots = new Set<string>();
  const out: MeasurementRow[] = [];
  for (const row of rows) {
    if (seenIds.has(row.id)) continue;
    const slotKey = `${row.meal_date}|${row.meal_type}|${row.period}`;
    if (seenSlots.has(slotKey)) continue;
    seenIds.add(row.id);
    seenSlots.add(slotKey);
    out.push(row);
  }
  return out;
}

function dedupeApprovals(approvals: ApprovedWeeklySubstitution[]): ApprovedWeeklySubstitution[] {
  const seen = new Set<string>();
  const out: ApprovedWeeklySubstitution[] = [];
  for (const a of approvals) {
    if (a.status !== 'active') continue;
    const key = `${a.recipeId}|${a.originalNormalizedName}|${a.replacementNormalizedName}|${a.validFrom}|${a.validUntil}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

/* --- Keyword classification for Millet / Pulse indicators --- */

const MILLET_RE = /\b(ragi|millet|jowar|bajra|foxtail|kodo|barnyard|little millet|finger millet|pearl millet|sorghum)\b/i;
const PULSE_RE = /\b(dal|gram|moong|chana|toor|urad|masoor|lentil|rajma|sambar|usal|saaru|cowpea|chickpea|bean|pea)\b/i;

function isMilletDish(recipeName: string, ingredientNames: string[]): boolean {
  return MILLET_RE.test(recipeName) || ingredientNames.some((n) => MILLET_RE.test(n));
}

function isPulseDish(recipeName: string, ingredientNames: string[]): boolean {
  return PULSE_RE.test(recipeName) || ingredientNames.some((n) => PULSE_RE.test(n));
}

/* --- Main report builder --- */

export function buildMonthlyImpactReport(inputs: MonthlyReportInputs): MonthlyImpactReportData {
  const range = resolveDateRange(inputs.range);
  const { source, profile, weights } = inputs;
  const smartRecipes = getSmartRecipes();
  const recipeMap = new Map(smartRecipes.map((r) => [r.id, r]));

  // 1. Scope & deduplicate records strictly by source and date range
  const allSourceLogs = dedupeWasteLogs(inputs.wasteLogs.filter((l) => l.source === source));
  const rangeLogs = allSourceLogs.filter((l) => inRange(l.date, range));
  const sourcePlans = inputs.forecastPlans.filter((p) => p.source === source);
  const rangePlans = sourcePlans.filter((p) => inRange(p.targetDate, range));

  // pilot_measurements in Supabase represents actual pilot entries (never mixed into sample reports)
  const allMeasurements = source === 'actual' ? dedupeMeasurements(inputs.pilotMeasurements) : [];
  const rangeMeasurements = allMeasurements.filter((m) => inRange(m.meal_date, range));

  // Meals & feedback strictly matched by demo flag
  const seenMealIds = new Set<string>();
  const allSourceMeals = inputs.publishedMeals.filter((m) => {
    const matchSource = source === 'sample' ? m.is_demo : !m.is_demo;
    if (!matchSource || seenMealIds.has(m.id)) return false;
    seenMealIds.add(m.id);
    return true;
  });
  const rangeMeals = allSourceMeals.filter((m) => inRange(m.meal_date, range));
  const rangeMealIds = new Set(rangeMeals.map((m) => m.id));

  const seenFbIds = new Set<string>();
  const rangeFeedback = inputs.studentFeedback.filter((f) => {
    const matchSource = source === 'sample' ? f.is_demo : !f.is_demo;
    if (!matchSource || !rangeMealIds.has(f.meal_id) || seenFbIds.has(f.id)) return false;
    seenFbIds.add(f.id);
    return true;
  });

  // Deduplicated active substitutions overlapping the selected date range
  const activeApprovals = dedupeApprovals(inputs.approvals)
    .filter((a) => a.scoreDeltaSnapshot > 0)
    .filter((a) => overlapDays(a.validFrom, a.validUntil, range.startDate, range.endDate) > 0);

  // 2. Nutrition Impact
  const baselineMeas = rangeMeasurements.filter((m) => m.period === 'baseline');
  const postMeas = rangeMeasurements.filter((m) => m.period === 'post');

  const measuredBaselinePoshan = meanOf(baselineMeas.map((m) => m.poshan_score));
  const measuredPostPoshan = meanOf(postMeas.map((m) => m.poshan_score));
  const measuredBaselineProtein = meanOf(baselineMeas.map((m) => m.protein_g));
  const measuredPostProtein = meanOf(postMeas.map((m) => m.protein_g));
  const measuredBaselineIron = meanOf(baselineMeas.map((m) => m.iron_mg));
  const measuredPostIron = meanOf(postMeas.map((m) => m.iron_mg));
  const measuredBaselineFibre = meanOf(baselineMeas.map((m) => m.fibre_g));
  const measuredPostFibre = meanOf(postMeas.map((m) => m.fibre_g));

  const delta = (a: number | null, b: number | null) => (a !== null && b !== null ? round2(b - a) : null);

  const modelledBaselineMenuScore = round2(menuScore(STARTING_MENU, profile, weights));
  const modelledCurrentMenuScore = round2(menuScore(inputs.menu, profile, weights));

  const swapsList = activeApprovals.map((a) => {
    const days = overlapDays(a.validFrom, a.validUntil, range.startDate, range.endDate);
    const estSavings = round2(a.estimatedWeeklySavingsSnapshot * (days / 7));
    return {
      id: a.id,
      dishName: a.dishName,
      originalName: a.originalName,
      replacementName: a.replacementName,
      scoreDelta: round2(a.scoreDeltaSnapshot),
      validFrom: a.validFrom,
      validUntil: a.validUntil,
      estimatedSavingsInRange: estSavings,
    };
  });

  const nutritionSummary = inputs.nutritionStore
    ? computeNutritionDatasetSummary(inputs.nutritionStore, inputs.ingredients.map((i) => i.name))
    : null;
  const marketSummary = inputs.marketStore
    ? computeMarketPriceSummary(inputs.marketStore)
    : null;

  const nutrition: NutritionImpact = {
    baselineCount: baselineMeas.length,
    postCount: postMeas.length,
    measuredBaselinePoshan,
    measuredPostPoshan,
    measuredPoshanDelta: delta(measuredBaselinePoshan, measuredPostPoshan),
    measuredBaselineProtein,
    measuredPostProtein,
    measuredProteinDelta: delta(measuredBaselineProtein, measuredPostProtein),
    measuredBaselineIron,
    measuredPostIron,
    measuredIronDelta: delta(measuredBaselineIron, measuredPostIron),
    measuredBaselineFibre,
    measuredPostFibre,
    measuredFibreDelta: delta(measuredBaselineFibre, measuredPostFibre),
    modelledBaselineMenuScore,
    modelledCurrentMenuScore,
    modelledMenuScoreDelta: round2(modelledCurrentMenuScore - modelledBaselineMenuScore),
    approvedNutritionImprovingSwaps: swapsList.length,
    swapsList,
    authorisedNutritionRecords: nutritionSummary?.authorisedAndVerified ?? 0,
    pendingPermissionRecords: nutritionSummary?.pendingPermission ?? 0,
    mappedInventoryIngredients: nutritionSummary?.authorisedMappedCount ?? 0,
    classification:
      measuredBaselinePoshan !== null || measuredPostPoshan !== null
        ? 'measured'
        : swapsList.length > 0
          ? 'modelled'
          : 'modelled',
  };

  // 3. Financial Impact
  const measuredBaselineCostPerPlate = meanOf(baselineMeas.map((m) => m.cost_per_plate));
  const measuredPostCostPerPlate = meanOf(postMeas.map((m) => m.cost_per_plate));
  const measuredCostDeltaPerPlate = delta(measuredBaselineCostPerPlate, measuredPostCostPerPlate);

  const logCosts = rangeLogs
    .map((l) => l.estimatedCostPerServing)
    .filter((v): v is number => v !== null && v > 0);
  const loggedAvgCostPerServing = logCosts.length > 0 ? round2(logCosts.reduce((a, b) => a + b, 0) / logCosts.length) : null;

  const avgOriginalRecipeCostPerKg =
    activeApprovals.length > 0
      ? round2(activeApprovals.reduce((s, a) => s + a.originalPricePerKgSnapshot, 0) / activeApprovals.length)
      : null;
  const avgSubstitutedRecipeCostPerKg =
    activeApprovals.length > 0
      ? round2(activeApprovals.reduce((s, a) => s + a.replacementPricePerKgSnapshot, 0) / activeApprovals.length)
      : null;

  const estimatedSubstitutionSavings =
    swapsList.length > 0 ? round2(swapsList.reduce((s, x) => s + x.estimatedSavingsInRange, 0)) : null;

  // Actual financial savings ONLY when both baseline & post measured plate costs AND post servings exist
  const postServingsSold = postMeas.reduce((s, m) => s + (m.servings_sold ?? 0), 0);
  const hasActualFinancialEvidence =
    source === 'actual' &&
    measuredBaselineCostPerPlate !== null &&
    measuredPostCostPerPlate !== null &&
    postServingsSold > 0;
  const actualFinancialSavings = hasActualFinancialEvidence
    ? round2((measuredBaselineCostPerPlate! - measuredPostCostPerPlate!) * postServingsSold)
    : null;
  const actualFinancialSavingsNote = hasActualFinancialEvidence
    ? `Derived from measured baseline vs post plate costs across ${postServingsSold} post-pilot servings sold.`
    : 'Not claimed: requires verified baseline and post-pilot purchase/plate costs plus recorded consumption counts.';

  const financial: FinancialImpact = {
    measuredBaselineCostPerPlate,
    measuredPostCostPerPlate,
    measuredCostDeltaPerPlate,
    loggedAvgCostPerServing,
    loggedCostRecordCount: logCosts.length,
    avgOriginalRecipeCostPerKg,
    avgSubstitutedRecipeCostPerKg,
    estimatedSubstitutionSavings,
    actualFinancialSavings,
    actualFinancialSavingsNote,
    classification:
      source === 'sample'
        ? 'sample'
        : hasActualFinancialEvidence
          ? 'measured'
          : estimatedSubstitutionSavings !== null || loggedAvgCostPerServing !== null
            ? 'modelled'
            : 'missing',
  };

  // 4. Waste & Demand Impact — directly reuses Module 5 aggregateByPeriod() & computeMonthlyReportSnapshot()
  const dailyTrend = aggregateByPeriod(rangeLogs, 'daily', source);
  const module5Snap = computeMonthlyReportSnapshot(range.monthKey, rangeLogs, rangePlans, source);
  const acc = computePlanAccuracy(rangePlans, rangeLogs, source);

  const servingsPrepared = rangeLogs.reduce((s, r) => s + r.servingsPrepared, 0);
  const servingsConsumed = rangeLogs.reduce((s, r) => s + r.servingsConsumed, 0);
  const unservedPortions = Math.max(0, servingsPrepared - servingsConsumed);
  const unservedRatePct = servingsPrepared > 0 ? round2((unservedPortions / servingsPrepared) * 100) : null;
  const discardedFoodKg = round2(rangeLogs.reduce((s, r) => s + r.discardedFoodKg, 0));
  const wastePerServingG = servingsPrepared > 0 ? round2((discardedFoodKg * 1000) / servingsPrepared) : null;

  const costVals = rangeLogs
    .map((l) => computeLogMetrics(l).estimatedDiscardedCost)
    .filter((v): v is number => v !== null);
  const estimatedDiscardedCost = costVals.length > 0 ? round2(costVals.reduce((a, b) => a + b, 0)) : null;

  const wasteOf = (rows: MeasurementRow[]): number | null => {
    const vals = rows
      .filter((r) => r.leftover_kg !== null && r.servings_sold !== null && r.servings_sold > 0)
      .map((r) => (r.leftover_kg! * 1000) / r.servings_sold!);
    return vals.length > 0 ? round2(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  const baselineWasteGPerServing = wasteOf(baselineMeas);
  const postWasteGPerServing = wasteOf(postMeas);
  const wasteReductionGPerServing =
    baselineWasteGPerServing !== null && postWasteGPerServing !== null
      ? round2(baselineWasteGPerServing - postWasteGPerServing)
      : null;
  const wasteReductionPct =
    wasteReductionGPerServing !== null && baselineWasteGPerServing !== null && baselineWasteGPerServing > 0
      ? round2((wasteReductionGPerServing / baselineWasteGPerServing) * 100)
      : null;

  const waste: WasteDemandImpact = {
    recordCount: rangeLogs.length,
    servingsPrepared,
    servingsConsumed,
    unservedPortions,
    unservedRatePct,
    discardedFoodKg,
    wastePerServingG,
    estimatedDiscardedCost,
    baselineWasteGPerServing,
    postWasteGPerServing,
    wasteReductionGPerServing,
    wasteReductionPct,
    forecastMae: acc.mae,
    forecastMatchedCount: acc.matchedCount,
    dailyTrend,
    monthlySnapshotNote: module5Snap.claimNote,
    classification:
      source === 'sample'
        ? rangeLogs.length > 0
          ? 'sample'
          : 'missing'
        : rangeLogs.length > 0 || baselineWasteGPerServing !== null || postWasteGPerServing !== null
          ? 'measured'
          : 'missing',
  };

  // 5. Community Impact (PoshanVoice aggregates only — zero private student rows exposed)
  const avgTaste = meanOf(rangeFeedback.map((f) => f.taste));
  const avgQuality = meanOf(rangeFeedback.map((f) => f.food_quality));
  const avgQuantity = meanOf(rangeFeedback.map((f) => f.quantity));
  const avgVariety = meanOf(rangeFeedback.map((f) => f.variety));
  const overallAvgRating = meanOf([avgTaste, avgQuality, avgQuantity, avgVariety]);
  const wouldChooseAgainPct =
    rangeFeedback.length > 0
      ? round2((rangeFeedback.filter((f) => f.would_choose_again).length / rangeFeedback.length) * 100)
      : null;

  // Popular recipes from waste logs, enriched with reliable dish-level taste rating when matched
  const mealTasteByNorm = new Map<string, { sum: number; count: number }>();
  for (const meal of rangeMeals) {
    const fb = rangeFeedback.filter((f) => f.meal_id === meal.id);
    if (fb.length === 0) continue;
    const normTitle = normalizeIngredientName(meal.title);
    const prev = mealTasteByNorm.get(normTitle) ?? { sum: 0, count: 0 };
    fb.forEach((r) => {
      prev.sum += r.taste;
      prev.count += 1;
    });
    mealTasteByNorm.set(normTitle, prev);
  }

  const popMap = new Map<string, { name: string; consumed: number; count: number }>();
  for (const row of rangeLogs) {
    const key = normalizeIngredientName(row.recipeId || row.recipeName);
    const prev = popMap.get(key) ?? { name: row.recipeName, consumed: 0, count: 0 };
    prev.consumed += row.servingsConsumed;
    prev.count += 1;
    popMap.set(key, prev);
  }
  const popularRecipes = Array.from(popMap.values())
    .sort((a, b) => b.consumed - a.consumed)
    .slice(0, 6)
    .map((x) => {
      const matched = mealTasteByNorm.get(normalizeIngredientName(x.name));
      return {
        recipeName: x.name,
        totalConsumed: x.consumed,
        logCount: x.count,
        avgTaste: matched && matched.count > 0 ? round2(matched.sum / matched.count) : null,
      };
    });

  // Acceptance of substituted meals ONLY where dish-level title match is reliable
  const substitutedMealAcceptance: CommunityImpact['substitutedMealAcceptance'] = [];
  const seenSubMatches = new Set<string>();
  for (const swap of activeApprovals) {
    const normDish = normalizeIngredientName(swap.dishName);
    for (const meal of rangeMeals) {
      const normTitle = normalizeIngredientName(meal.title);
      const itemNames = (meal.items ?? []).map((it) => normalizeIngredientName(it.name));
      const matched = normTitle.includes(normDish) || itemNames.some((n) => n === normDish || n.includes(normDish));
      if (!matched) continue;
      const matchKey = `${swap.id}|${meal.id}`;
      if (seenSubMatches.has(matchKey)) continue;
      const fb = rangeFeedback.filter((f) => f.meal_id === meal.id);
      if (fb.length === 0) continue;
      seenSubMatches.add(matchKey);
      substitutedMealAcceptance.push({
        dishName: swap.dishName,
        mealTitle: meal.title,
        responseCount: fb.length,
        avgTaste: round2(fb.reduce((s, r) => s + r.taste, 0) / fb.length),
        wouldChooseAgainPct: round2((fb.filter((r) => r.would_choose_again).length / fb.length) * 100),
      });
    }
  }

  const community: CommunityImpact = {
    mealCount: rangeMeals.length,
    responseCount: rangeFeedback.length,
    avgTaste,
    avgQuality,
    avgQuantity,
    avgVariety,
    overallAvgRating,
    wouldChooseAgainPct,
    popularRecipes,
    substitutedMealAcceptance,
    classification:
      source === 'sample'
        ? rangeFeedback.length > 0
          ? 'sample'
          : 'missing'
        : rangeFeedback.length > 0
          ? 'measured'
          : 'missing',
  };

  // 6. Sustainability Indicators (strictly no fabricated carbon or water claims)
  let milletMeals = 0;
  let pulseMeals = 0;
  let eitherMeals = 0;
  for (const row of rangeLogs) {
    const rec = recipeMap.get(row.recipeId);
    const ingNames = rec ? rec.ingredients.map((i) => i.displayName) : [];
    const m = isMilletDish(row.recipeName, ingNames);
    const p = isPulseDish(row.recipeName, ingNames);
    if (m) milletMeals += row.servingsConsumed;
    if (p) pulseMeals += row.servingsConsumed;
    if (m || p) eitherMeals += row.servingsConsumed;
  }

  const localOrSeasonalTagged = inputs.ingredients.filter((ing) => /\b(local|seasonal|regional|farm)\b/i.test(ing.notes ?? '')).length;

  const sustainability: SustainabilityImpact = {
    milletMealsServed: rangeLogs.length > 0 ? milletMeals : null,
    pulseMealsServed: rangeLogs.length > 0 ? pulseMeals : null,
    milletOrPulseMealsServed: rangeLogs.length > 0 ? eitherMeals : null,
    actualMeasuredFoodWasteKg: rangeLogs.length > 0 ? discardedFoodKg : null,
    localOrSeasonalIngredientsTagged: localOrSeasonalTagged,
    totalIngredientsCatalogued: inputs.ingredients.length,
    carbonSavingsClaim: null,
    waterSavingsClaim: null,
    honestyNote: 'No carbon or water savings estimates are included because verified life-cycle emission and water-footprint factors are not connected to this dataset.',
    classification:
      source === 'sample'
        ? rangeLogs.length > 0
          ? 'sample'
          : 'missing'
        : rangeLogs.length > 0
          ? 'measured'
          : 'missing',
  };

  // 7. Historical Monthly Trajectory (up to last 6 months present across sources)
  const trajMonths = new Set<string>([range.monthKey]);
  allSourceLogs.forEach((l) => trajMonths.add(l.date.slice(0, 7)));
  allMeasurements.forEach((m) => trajMonths.add(m.meal_date.slice(0, 7)));
  allSourceMeals.forEach((m) => trajMonths.add(m.meal_date.slice(0, 7)));
  const sortedMonths = Array.from(trajMonths).sort((a, b) => a.localeCompare(b)).slice(-6);

  const trajectory: TrajectoryPoint[] = sortedMonths.map((mk) => {
    const mLogs = allSourceLogs.filter((l) => l.date.startsWith(mk));
    const mAgg = aggregateByPeriod(mLogs, 'monthly', source)[0];
    const mMeas = allMeasurements.filter((m) => m.meal_date.startsWith(mk));
    const mMeals = new Set(allSourceMeals.filter((m) => m.meal_date.startsWith(mk)).map((m) => m.id));
    const mFbCount = inputs.studentFeedback.filter(
      (f) => (source === 'sample' ? f.is_demo : !f.is_demo) && mMeals.has(f.meal_id),
    ).length;

    return {
      monthKey: mk,
      label: formatMonthLabel(mk).replace(/\s(\d{4})$/, ' $1').slice(0, 3) + ' ' + mk.slice(0, 4),
      measuredPoshanScore: meanOf(mMeas.map((m) => m.poshan_score)),
      discardedFoodKg: mAgg ? mAgg.discardedFoodKg : null,
      wasteRecordCount: mLogs.length,
      feedbackResponses: mFbCount,
    };
  });

  // 8. Data Quality & Limitations table
  const dataQuality: DataQualityRow[] = [
    {
      moduleName: 'Poshan Score Engine',
      sourceLabel: 'Modelled recipes (STARTING_MENU vs current)',
      classification: 'modelled',
      recordsInRange: inputs.menu.length,
      statusNote: 'Deterministic nutrition score formula; modelled unless paired with pilot measurements.',
    },
    {
      moduleName: 'Ingredient Prices & Inventory',
      sourceLabel: 'Local dev storage (Module 1)',
      classification: inputs.ingredients.length > 0 ? (inputs.ingredients.every((i) => i.dataSource === 'sample') ? 'sample' : 'modelled') : 'missing',
      recordsInRange: inputs.ingredients.length,
      statusNote: `${localOrSeasonalTagged} ingredient(s) tagged local/seasonal. Nutrition verification pending.`,
    },
    {
      moduleName: 'Smart Substitutions',
      sourceLabel: 'Local dev storage (Module 2)',
      classification: swapsList.length > 0 ? 'modelled' : 'missing',
      recordsInRange: swapsList.length,
      statusNote: 'Active nutrition-improving approvals overlapping date range; savings prorated by day without double counting.',
    },
    {
      moduleName: 'Pilot Baseline vs Post',
      sourceLabel: 'Supabase pilot_measurements',
      classification: source === 'sample' ? 'sample' : rangeMeasurements.length > 0 ? 'measured' : 'missing',
      recordsInRange: rangeMeasurements.length,
      statusNote: source === 'sample'
        ? 'Excluded from sample reports to keep actual pilot data separate.'
        : `${baselineMeas.length} baseline, ${postMeas.length} post-improvement record(s).`,
    },
    {
      moduleName: 'Waste & Demand Tracker',
      sourceLabel: `Local dev storage (${source})`,
      classification: source === 'sample' ? (rangeLogs.length > 0 ? 'sample' : 'missing') : rangeLogs.length > 0 ? 'measured' : 'missing',
      recordsInRange: rangeLogs.length,
      statusNote: `${rangePlans.length} approved forecast plan(s) in range; unserved portions kept separate from weighed waste.`,
    },
    {
      moduleName: 'PoshanVoice Student Feedback',
      sourceLabel: `Supabase published_meals & student_feedback (${source === 'sample' ? 'demo' : 'non-demo'})`,
      classification: source === 'sample' ? (rangeFeedback.length > 0 ? 'sample' : 'missing') : rangeFeedback.length > 0 ? 'measured' : 'missing',
      recordsInRange: rangeFeedback.length,
      statusNote: `${rangeMeals.length} meal(s) published in range. Individual comments and safety flags excluded from exports.`,
    },
    {
      moduleName: 'Nutrition Dataset Repository (Phase 8A)',
      sourceLabel: 'Local dev storage (IFCT 2017 permission pending)',
      classification:
        !nutritionSummary || nutritionSummary.totalRecords === 0
          ? 'missing'
          : nutritionSummary.authorisedAndVerified > 0
            ? 'modelled'
            : 'missing',
      recordsInRange: nutritionSummary?.totalRecords ?? 0,
      statusNote: nutritionSummary
        ? `${nutritionSummary.authorisedAndVerified} authorised & verified, ${nutritionSummary.pendingPermission} pending permission, ${nutritionSummary.authorisedMappedCount} mapped ingredient(s). Zero IFCT records embedded.`
        : 'Dataset store not loaded. Zero IFCT records embedded.',
    },
    {
      moduleName: 'Market Prices & Egg Reference (Phase 9)',
      sourceLabel: 'DoCA PMS (retail + wholesale across 6 dates, incl. 6 egg records) + optional AGMARKNET/NECC',
      classification:
        !marketSummary || marketSummary.totalRecords === 0
          ? 'missing'
          : marketSummary.byStatus.live > 0
            ? 'measured'
            : marketSummary.byStatus.sample > 0
              ? 'sample'
              : 'modelled',
      recordsInRange: (marketSummary?.totalRecords ?? 0) + (marketSummary?.eggRecordCount ?? 0),
      statusNote: marketSummary
        ? `${marketSummary.wholesaleRecordCount} wholesale + ${marketSummary.retailRecordCount} retail across ${marketSummary.reportingDatesCount} dates (${marketSummary.byStatus.live} live API, ${marketSummary.byStatus.cached} Dated Govt Ref — never labelled Live, ${marketSummary.staleCount} stale); egg refs: ${marketSummary.eggRecordCount} record(s)${marketSummary.latestEggAdvisoryPerEgg !== null ? ` (latest Rs ${marketSummary.latestEggAdvisoryPerEgg.toFixed(2)}/egg)` : ''}.`
        : 'Market price store not loaded.',
    },
  ];

  const comparableSpikes = inputs.marketStore ? getComparableSpikeAlerts(inputs.marketStore) : [];
  const prioritizedSpikes = [...comparableSpikes].sort((a, b) => {
    if (a.isLatestPeriod !== b.isLatestPeriod) return a.isLatestPeriod ? -1 : 1;
    return b.pctChange - a.pctChange;
  });
  const reportingDates = inputs.marketStore
    ? Array.from(new Set(inputs.marketStore.records.map((r) => r.priceDate))).sort()
    : [];
  const recalcMenu =
    inputs.menu.length > 0 && (inputs.marketStore || inputs.ingredients.length > 0)
      ? recalculateMenuDishCosts(inputs.menu, inputs.ingredients, inputs.marketStore ?? null)
      : [];
  const recalcDishCount = recalcMenu.filter((m) => m.costStatus !== 'modelled_baseline').length;
  const recalcAvgPlate = recalcMenu.length > 0 ? round2(avgOf(recalcMenu.map((m) => m.dish), 'cost')) : null;

  const marketPrices: MarketPriceReportSummary = {
    totalRecords: marketSummary?.totalRecords ?? 0,
    wholesaleCount: marketSummary?.wholesaleRecordCount ?? 0,
    retailCount: marketSummary?.retailRecordCount ?? 0,
    liveCount: marketSummary?.byStatus.live ?? 0,
    datedGovtCount: marketSummary?.byStatus.cached ?? 0,
    sampleCount: marketSummary?.byStatus.sample ?? 0,
    reportingDates,
    latestPriceDate: marketSummary?.latestDate ?? null,
    eggRecordCount: marketSummary?.eggRecordCount ?? 0,
    latestEggRefPerEgg: marketSummary?.latestEggAdvisoryPerEgg ?? null,
    latestEggRefSource: marketSummary?.latestEggSource ?? null,
    latestEggRefDate: marketSummary?.latestEggDate ?? null,
    comparableSpikeCount: comparableSpikes.length,
    topSpikes: prioritizedSpikes.slice(0, 6).map((s) => ({
      commodityName: s.commodity,
      classification: s.priceClassification,
      originalUnit: s.originalUnit,
      latestNormalizedPerKg: s.toPricePerKg,
      fromDate: s.fromDate,
      toDate: s.toDate,
      pctChange: s.pctChange,
      isLatestPeriod: s.isLatestPeriod,
      sourceName: s.sourceName,
    })),
    recalculatedAvgPlateCost: recalcAvgPlate,
    recalculatedBatch100Cost: recalcAvgPlate !== null ? round2(recalcAvgPlate * 100) : null,
    recalculatedMenuDishCount: recalcDishCount,
    classification:
      !marketSummary || marketSummary.totalRecords === 0
        ? 'missing'
        : marketSummary.byStatus.live > 0
          ? 'measured'
          : marketSummary.byStatus.sample > 0
            ? 'sample'
            : 'modelled',
  };

  const insufficientMeasuredData =
    source === 'actual' &&
    rangeMeasurements.length === 0 &&
    rangeLogs.length === 0 &&
    rangeFeedback.length === 0;

  return {
    range,
    source,
    profile,
    weights,
    insufficientMeasuredData,
    emptyStateMessage: insufficientMeasuredData ? 'Insufficient measured data' : null,
    generatedAt: new Date().toISOString(),
    nutrition,
    financial,
    waste,
    community,
    sustainability,
    marketPrices,
    trajectory,
    dataQuality,
  };
}

/* --- Privacy-safe Exports (aggregate indicators only) --- */

function safeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // Mitigate CSV formula injection in spreadsheet tools
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildMonthlyReportCsv(report: MonthlyImpactReportData): string {
  const rows: Array<[string, string, string | number | null, string, string]> = [
    ['Metadata', 'Reporting period', report.range.label, '', report.source],
    ['Metadata', 'Profile / Weights', `${report.profile} / ${report.weights}`, '', report.source],
    ['Metadata', 'Generated at', report.generatedAt, 'ISO', 'system'],
    ['Nutrition', 'Measured Baseline Poshan Score', report.nutrition.measuredBaselinePoshan, 'pts', 'measured'],
    ['Nutrition', 'Measured Post Poshan Score', report.nutrition.measuredPostPoshan, 'pts', 'measured'],
    ['Nutrition', 'Measured Poshan Score Delta', report.nutrition.measuredPoshanDelta, 'pts', 'measured'],
    ['Nutrition', 'Measured Protein Delta', report.nutrition.measuredProteinDelta, 'g/plate', 'measured'],
    ['Nutrition', 'Measured Iron Delta', report.nutrition.measuredIronDelta, 'mg/plate', 'measured'],
    ['Nutrition', 'Measured Fibre Delta', report.nutrition.measuredFibreDelta, 'g/plate', 'measured'],
    ['Nutrition', 'Modelled Baseline Menu Score', report.nutrition.modelledBaselineMenuScore, 'pts', 'modelled'],
    ['Nutrition', 'Modelled Current Menu Score', report.nutrition.modelledCurrentMenuScore, 'pts', 'modelled'],
    ['Nutrition', 'Approved Nutrition-Improving Swaps', report.nutrition.approvedNutritionImprovingSwaps, 'count', 'modelled'],
    ['Nutrition', 'Authorised & Verified Dataset Records', report.nutrition.authorisedNutritionRecords, 'count', report.nutrition.authorisedNutritionRecords > 0 ? 'modelled' : 'missing'],
    ['Nutrition', 'Pending-Permission Dataset Records', report.nutrition.pendingPermissionRecords, 'count', 'system'],
    ['Nutrition', 'Mapped Authorised Inventory Ingredients', report.nutrition.mappedInventoryIngredients, 'count', 'system'],
    ['Financial', 'Measured Baseline Cost per Plate', report.financial.measuredBaselineCostPerPlate, 'Rs', 'measured'],
    ['Financial', 'Measured Post Cost per Plate', report.financial.measuredPostCostPerPlate, 'Rs', 'measured'],
    ['Financial', 'Logged Avg Cost per Serving', report.financial.loggedAvgCostPerServing, 'Rs', report.source],
    ['Financial', 'Estimated Substitution Savings (prorated)', report.financial.estimatedSubstitutionSavings, 'Rs', 'modelled'],
    ['Financial', 'Actual Financial Savings', report.financial.actualFinancialSavings, 'Rs', report.financial.actualFinancialSavings !== null ? 'measured' : 'missing'],
    ['Waste & Demand', 'Meal Logs Recorded', report.waste.recordCount, 'count', report.source],
    ['Waste & Demand', 'Servings Prepared', report.waste.servingsPrepared, 'servings', report.source],
    ['Waste & Demand', 'Servings Consumed', report.waste.servingsConsumed, 'servings', report.source],
    ['Waste & Demand', 'Unserved Portions (not assumed wasted)', report.waste.unservedPortions, 'portions', report.source],
    ['Waste & Demand', 'Actual Discarded Food Weight', report.waste.discardedFoodKg, 'kg', report.source],
    ['Waste & Demand', 'Waste per Serving Prepared', report.waste.wastePerServingG, 'g/serving', report.source],
    ['Waste & Demand', 'Baseline vs Post Waste Reduction', report.waste.wasteReductionPct, '%', report.waste.wasteReductionPct !== null ? 'measured' : 'missing'],
    ['Waste & Demand', 'Forecast Accuracy (MAE)', report.waste.forecastMae, 'servings', report.source],
    ['Community', 'Published Meals in Range', report.community.mealCount, 'count', report.source],
    ['Community', 'Total Student Feedback Responses', report.community.responseCount, 'count', report.source],
    ['Community', 'Average Taste Rating', report.community.avgTaste, '/5', report.source],
    ['Community', 'Average Food Quality Rating', report.community.avgQuality, '/5', report.source],
    ['Community', 'Average Overall Rating', report.community.overallAvgRating, '/5', report.source],
    ['Community', 'Would Choose Again', report.community.wouldChooseAgainPct, '%', report.source],
    ['Sustainability', 'Millet-based Meals Served', report.sustainability.milletMealsServed, 'servings', report.source],
    ['Sustainability', 'Pulse-based Meals Served', report.sustainability.pulseMealsServed, 'servings', report.source],
    ['Sustainability', 'Unique Millet or Pulse Meals Served', report.sustainability.milletOrPulseMealsServed, 'servings', report.source],
    ['Sustainability', 'Actual Measured Food Waste', report.sustainability.actualMeasuredFoodWasteKg, 'kg', report.source],
    ['Sustainability', 'Local/Seasonal Tagged Ingredients', report.sustainability.localOrSeasonalIngredientsTagged, 'count', 'inventory'],
    ['Market Prices (Phase 9)', 'Wholesale Reference Records', report.marketPrices.wholesaleCount, 'records', report.marketPrices.classification],
    ['Market Prices (Phase 9)', 'Retail Reference Records', report.marketPrices.retailCount, 'records', report.marketPrices.classification],
    ['Market Prices (Phase 9)', 'Reporting Dates Available', report.marketPrices.reportingDates.length, 'dates', report.marketPrices.classification],
    ['Market Prices (Phase 9)', 'Egg Reference Records', report.marketPrices.eggRecordCount, 'records', report.marketPrices.classification],
    ['Market Prices (Phase 9)', 'Latest Egg Reference Rate', report.marketPrices.latestEggRefPerEgg, 'Rs/egg', report.marketPrices.classification],
    ['Market Prices (Phase 9)', 'Comparable Price Spikes (>=15%)', report.marketPrices.comparableSpikeCount, 'alerts', report.marketPrices.classification],
    ['Market Prices (Phase 9)', 'Market-Recalculated Avg Plate Cost', report.marketPrices.recalculatedAvgPlateCost, 'Rs/plate', report.marketPrices.recalculatedMenuDishCount > 0 ? 'modelled' : 'missing'],
    ...report.dataQuality
      .filter((dq) => dq.moduleName.includes('Phase 9'))
      .map((dq) => ['Market Prices (Phase 9)', dq.moduleName, dq.recordsInRange, 'records', dq.classification] as [string, string, number, string, string]),
  ];

  const lines = [
    'section,metric,value,unit,classification',
    ...rows.map((r) => r.map(safeCsvCell).join(',')),
  ];
  return lines.join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildMonthlyReportHtml(report: MonthlyImpactReportData): string {
  const fmt = (v: number | null, suffix = '') => (v === null ? '—' : `${v.toLocaleString('en-IN')}${suffix}`);
  const statusBadge = (cls: DataClassification) => {
    const map: Record<DataClassification, string> = {
      measured: 'background:#e6f4ea;color:#1e5631;',
      modelled: 'background:#fef3c7;color:#92400e;',
      sample: 'background:#fde8e8;color:#9b1c1c;',
      missing: 'background:#f3f4f6;color:#4b5563;',
    };
    return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;text-transform:uppercase;${map[cls]}">${cls}</span>`;
  };

  const dqRows = report.dataQuality
    .map(
      (r) => `<tr>
        <td>${escapeHtml(r.moduleName)}</td>
        <td>${escapeHtml(r.sourceLabel)}</td>
        <td>${statusBadge(r.classification)}</td>
        <td style="text-align:right;">${r.recordsInRange}</td>
        <td>${escapeHtml(r.statusNote)}</td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>PoshanPlate Monthly Impact Report — ${escapeHtml(report.range.label)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #1f2a22; background: #fbf7ee; margin: 0; padding: 24px; line-height: 1.45; }
  .sheet { max-width: 960px; margin: 0 auto; background: #fff; border: 1px solid #e2d9c8; border-radius: 14px; padding: 24px; }
  .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #2f6b3f; padding-bottom: 12px; margin-bottom: 16px; gap: 12px; flex-wrap: wrap; }
  .brand { font-size: 20px; font-weight: 800; color: #2f6b3f; }
  .strip { display: grid; grid-template-columns: repeat(auto-fit,minmax(190px,1fr)); gap: 12px; background: #e8f3eb; border-radius: 10px; padding: 14px; margin-bottom: 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(240px,1fr)); gap: 12px; margin-bottom: 18px; }
  .card { border: 1px solid #e2d9c8; border-radius: 10px; padding: 12px; background: #fffdf9; }
  .lbl { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #5b665e; font-weight: 700; }
  .val { font-size: 22px; font-weight: 800; color: #2f6b3f; margin: 4px 0; }
  .sub { font-size: 12px; color: #5b665e; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #eae2d0; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; color: #5b665e; }
  .warn { background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 10px 12px; font-size: 12px; margin-bottom: 14px; }
  .ftr { margin-top: 18px; padding-top: 10px; border-top: 1px solid #e2d9c8; font-size: 11px; color: #5b665e; }
</style>
</head>
<body>
<div class="sheet">
  <div class="hdr">
    <div>
      <div class="brand">PoshanPlate 2.0 — Monthly Impact Report</div>
      <div style="font-size:13px;color:#5b665e;">Reporting period: <strong>${escapeHtml(report.range.label)}</strong> · Source mode: <strong>${escapeHtml(report.source.toUpperCase())}</strong></div>
    </div>
    <div style="font-size:11px;color:#5b665e;text-align:right;">
      Profile: ${escapeHtml(report.profile)} · Weights: ${escapeHtml(report.weights)}<br/>
      Generated: ${escapeHtml(report.generatedAt.slice(0, 10))}
    </div>
  </div>

  ${report.insufficientMeasuredData ? `<div class="warn"><strong>Insufficient measured data.</strong> No actual pilot measurements, waste logs, or student feedback responses were recorded in this period. Modelled menu figures are clearly labelled below.</div>` : ''}
  ${report.source === 'sample' ? `<div class="warn"><strong>Sample / Demo Report.</strong> Generated strictly from illustrative demo records. Not valid for real pilot impact or savings claims.</div>` : ''}

  <div class="strip">
    <div><div class="lbl">Measured Poshan Score</div><div class="val">${fmt(report.nutrition.measuredBaselinePoshan)} → ${fmt(report.nutrition.measuredPostPoshan)}</div><div class="sub">Modelled menu: ${report.nutrition.modelledBaselineMenuScore} → ${report.nutrition.modelledCurrentMenuScore}</div></div>
    <div><div class="lbl">Avg Cost / Plate</div><div class="val">${report.financial.measuredPostCostPerPlate !== null ? `Rs ${report.financial.measuredPostCostPerPlate}` : report.financial.loggedAvgCostPerServing !== null ? `Rs ${report.financial.loggedAvgCostPerServing} (est.)` : '—'}</div><div class="sub">Est. swap savings: ${report.financial.estimatedSubstitutionSavings !== null ? `Rs ${report.financial.estimatedSubstitutionSavings}` : '—'}</div></div>
    <div><div class="lbl">Actual Waste</div><div class="val">${fmt(report.sustainability.actualMeasuredFoodWasteKg, ' kg')}</div><div class="sub">${report.waste.wastePerServingG !== null ? `${report.waste.wastePerServingG} g / serving prepared` : 'No weighed logs'}</div></div>
  </div>

  <div class="grid">
    <div class="card"><div class="lbl">Nutrition Delta (Measured)</div><div class="val">${report.nutrition.measuredPoshanDelta !== null ? `${report.nutrition.measuredPoshanDelta > 0 ? '+' : ''}${report.nutrition.measuredPoshanDelta} pts` : 'Insufficient data'}</div><div class="sub">Protein ${fmt(report.nutrition.measuredProteinDelta, ' g')} · Iron ${fmt(report.nutrition.measuredIronDelta, ' mg')} · Fibre ${fmt(report.nutrition.measuredFibreDelta, ' g')} · ${report.nutrition.approvedNutritionImprovingSwaps} swap(s) · Dataset: ${report.nutrition.authorisedNutritionRecords} authorised, ${report.nutrition.pendingPermissionRecords} pending permission</div></div>
    <div class="card"><div class="lbl">Financial Impact</div><div class="val">${report.financial.actualFinancialSavings !== null ? `Rs ${report.financial.actualFinancialSavings}` : 'Not claimed'}</div><div class="sub">${escapeHtml(report.financial.actualFinancialSavingsNote)}</div></div>
    <div class="card"><div class="lbl">Community (PoshanVoice)</div><div class="val">${report.community.wouldChooseAgainPct !== null ? `${report.community.wouldChooseAgainPct}% again` : '—'}</div><div class="sub">${report.community.responseCount} aggregate responses · Avg rating ${fmt(report.community.overallAvgRating, '/5')}</div></div>
    <div class="card"><div class="lbl">Sustainability Indicators</div><div class="val">${report.sustainability.milletOrPulseMealsServed !== null ? `${report.sustainability.milletOrPulseMealsServed} meals` : '—'}</div><div class="sub">Millet: ${fmt(report.sustainability.milletMealsServed)} · Pulse: ${fmt(report.sustainability.pulseMealsServed)} · No carbon/water claims</div></div>
  </div>

  <h3 style="font-size:14px;margin:14px 0 4px;">Market Price References &amp; Trends</h3>
  <div class="card" style="margin-bottom:14px;">
    <div class="sub">
      <strong>Coverage:</strong> ${report.marketPrices.wholesaleCount} wholesale + ${report.marketPrices.retailCount} retail records across ${report.marketPrices.reportingDates.length} dates (${report.marketPrices.reportingDates.join(', ') || 'none'}) ·
      ${report.marketPrices.liveCount} live API · ${report.marketPrices.datedGovtCount} Dated Govt Ref (DoCA PMS) · ${report.marketPrices.eggRecordCount} egg ref(s)${report.marketPrices.latestEggRefPerEgg !== null ? ` (latest Rs ${report.marketPrices.latestEggRefPerEgg.toFixed(2)}/egg)` : ''} ·
      Market-recalculated menu avg: ${report.marketPrices.recalculatedAvgPlateCost !== null ? `Rs ${report.marketPrices.recalculatedAvgPlateCost.toFixed(2)}/plate` : '—'}
    </div>
    ${report.marketPrices.topSpikes.length > 0 ? `<div class="sub" style="margin-top:6px;"><strong>Comparable &gt;=15% Spikes (same commodity, unit &amp; classification):</strong> ${report.marketPrices.topSpikes.map((s) => `${escapeHtml(s.commodityName)} (${escapeHtml(s.classification)}, ${escapeHtml(s.originalUnit)}): +${s.pctChange.toFixed(1)}% (${escapeHtml(s.fromDate)} → ${escapeHtml(s.toDate)})`).join(' · ')}</div>` : ''}
  </div>

  <h3 style="font-size:14px;margin:14px 0 4px;">Data Quality, Sources &amp; Limitations</h3>
  <table>
    <thead><tr><th>Module</th><th>Source</th><th>Status</th><th style="text-align:right;">Records</th><th>Notes</th></tr></thead>
    <tbody>${dqRows}</tbody>
  </table>

  <div class="ftr">
    Team ThinkMates · Alliance University · Aggregate management report only — no individual student feedback text, safety reports, or personal details are included. ${escapeHtml(report.sustainability.honestyNote)}
  </div>
</div>
</body>
</html>`;
}
