import { useSharedMarketPrices } from '@/lib/useSharedMarketPrices';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Database,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  Leaf,
  Printer,
  ShieldCheck,
} from 'lucide-react';
import { ingredientRepository, type IngredientRecord } from '@/lib/ingredients';
import {
  buildMonthlyImpactReport,
  buildMonthlyReportCsv,
  buildMonthlyReportHtml,
  getAvailableMonths,
  type DataClassification,
  type DateRangeFilter,
} from '@/lib/monthlyReport';
import type { Dish, Profile, WeightSet } from '@/lib/scoring';
import { fmtRupeesExact } from '@/lib/smartRecipes';
import { loadSubstitutionStore } from '@/lib/substitutions';
import { loadNutritionDatasetStore } from '@/lib/nutritionDataset';
import {
  formatSupabaseError,
  supabase,
  type FeedbackRow,
  type MeasurementRow,
  type PublishedMeal,
} from '@/lib/supabase';
import { loadWasteDemandStore, type TrackerDataSource } from '@/lib/wasteDemand';
import { Banner, Spinner, Toast, useToast } from '@/components/ui';
import {
  NutritionComparisonChart,
  PeriodWasteDemandChart,
  RatingBreakdownChart,
  ScoreVsWasteTrajectoryChart,
} from '@/components/MonthlyReportCharts';

const CLASS_BADGE: Record<DataClassification, { label: string; style: string }> = {
  measured: { label: 'Measured', style: 'bg-leaf-100 text-leaf-700' },
  modelled: { label: 'Modelled', style: 'bg-turm-100 text-turm-700' },
  sample: { label: 'Sample / Demo', style: 'bg-clay-50 text-clay-500 border border-clay-200' },
  missing: { label: 'Missing', style: 'bg-sand text-ink-soft' },
};

function ClassPill({ type }: { type: DataClassification }) {
  const cfg = CLASS_BADGE[type];
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${cfg.style}`}>
      {cfg.label}
    </span>
  );
}

/**
 * Round 3 Module 6: Administrator-protected Monthly Impact Report (#/report).
 * Styled after the staged Stitch report sheet for compact, management-ready printing.
 */
export function MonthlyReport({
  menu,
  profile,
  weights,
}: {
  menu: Dish[];
  profile: Profile;
  weights: WeightSet;
}) {
  const [source, setSource] = useState<TrackerDataSource>('actual');
  const [range, setRange] = useState<DateRangeFilter>(() => {
    const mk = new Date().toISOString().slice(0, 7);
    return { mode: 'month', monthKey: mk, startDate: `${mk}-01`, endDate: new Date().toISOString().slice(0, 10) };
  });

  // Repositories & Supabase read-only loads
  const [ingredients, setIngredients] = useState<IngredientRecord[]>([]);
  const [measurements, setMeasurements] = useState<MeasurementRow[]>([]);
  const [meals, setMeals] = useState<PublishedMeal[]>([]);
  const [feedback, setFeedback] = useState<FeedbackRow[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast, show } = useToast();

  // Read local stores fresh on render/source switch
  const subStore = useMemo(() => loadSubstitutionStore(), []);
  const wdStore = useMemo(() => loadWasteDemandStore(), []);
  const nutritionStore = useMemo(() => loadNutritionDatasetStore(), []);
  const { store: marketStore, error: marketError } = useSharedMarketPrices();

  useEffect(() => {
    let alive = true;
    const loadAll = async () => {
      setLoading(true);
      try {
        const [ings, measRes, mealRes, fbRes] = await Promise.all([
          ingredientRepository.list().catch(() => [] as IngredientRecord[]),
          supabase.from('pilot_measurements').select('*').order('meal_date', { ascending: true }).limit(1000),
          supabase.from('published_meals').select('*').order('meal_date', { ascending: false }).limit(500),
          // Select ONLY aggregate-safe columns (no suggestion free text, no device_hash)
          supabase
            .from('student_feedback')
            .select('id, meal_id, taste, food_quality, quantity, variety, would_choose_again, is_demo, created_at')
            .limit(2000),
        ]);
        if (!alive) return;
        setIngredients(ings);
        if (measRes.error || mealRes.error || fbRes.error) {
          show(
            formatSupabaseError(
              measRes.error ?? mealRes.error ?? fbRes.error,
              'Some Supabase records could not be loaded for the report.',
            ),
            'error',
          );
        }
        setMeasurements((measRes.data ?? []) as MeasurementRow[]);
        setMeals((mealRes.data ?? []) as PublishedMeal[]);
        setFeedback(
          ((fbRes.data ?? []) as Array<Omit<FeedbackRow, 'suggestion' | 'safety_concern'>>).map((r) => ({
            ...r,
            suggestion: '',
            safety_concern: false,
          })),
        );
      } finally {
        if (alive) setLoading(false);
      }
    };
    loadAll();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const monthOptions = useMemo(
    () => getAvailableMonths(wdStore.logs, measurements, meals, source),
    [wdStore.logs, measurements, meals, source],
  );

  const report = useMemo(
    () =>
      buildMonthlyImpactReport({
        range,
        source,
        menu,
        profile,
        weights,
        ingredients,
        approvals: subStore.approvals,
        wasteLogs: wdStore.logs,
        forecastPlans: wdStore.plans,
        pilotMeasurements: measurements,
        publishedMeals: meals,
        studentFeedback: feedback,
        nutritionStore,
        marketStore,
      }),
    [range, source, menu, profile, weights, ingredients, subStore.approvals, wdStore.logs, wdStore.plans, measurements, meals, feedback, nutritionStore, marketStore],
  );

  const handlePrint = () => {
    document.body.classList.add('pp-printing-sheet');
    const cleanup = () => {
      document.body.classList.remove('pp-printing-sheet');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  const handleDownloadHtml = () => {
    const html = buildMonthlyReportHtml(report);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `poshanplate-impact-report-${report.range.monthKey}-${report.source}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    show('Downloaded aggregate HTML report.');
  };

  const handleDownloadCsv = () => {
    const csv = buildMonthlyReportCsv(report);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `poshanplate-impact-report-${report.range.monthKey}-${report.source}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    show('Exported aggregate CSV summary.');
  };

  const sampleLogCount = wdStore.logs.filter((l) => l.source === 'sample').length;
  const demoMealCount = meals.filter((m) => m.is_demo).length;

  return (
    <div className="flex flex-col gap-5">
      {marketError && <Banner tone="warn">Shared prices unavailable: {marketError}. Showing dated bundled references only.</Banner>}
      {/* Header & Controls (hidden when printing) */}
      <section className="pp-no-print flex flex-col gap-4">
        <div className="pp-hero-forest rounded-3xl p-6 text-white flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <span className="text-[11px] uppercase tracking-[0.07em] font-bold text-turm-200/95 flex items-center gap-1.5">
              <FileBarChart2 size={14} /> Module 6 · Management Summary
            </span>
            <h1 className="font-display text-2xl font-extrabold tracking-tight mt-0.5">Monthly Impact Report</h1>
            <p className="text-[13px] opacity-90 mt-1 max-w-2xl">
              One-page aggregate report connecting nutrition, ingredient pricing, substitutions, waste &amp; demand, and PoshanVoice acceptance. No individual student feedback or unsupported carbon/water claims are included.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button type="button" className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-[#fcf9f2] text-leaf-800 font-bold text-xs shadow-sm hover:bg-white transition-colors" onClick={handleDownloadHtml}>
              <Download size={15} /> HTML Report
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-white/15 text-white border border-white/30 font-bold text-xs hover:bg-white/25 transition-colors" onClick={handleDownloadCsv}>
              <FileSpreadsheet size={15} /> Export CSV
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-white/15 text-white border border-white/30 font-bold text-xs hover:bg-white/25 transition-colors" onClick={handlePrint}>
              <Printer size={15} /> Print / PDF
            </button>
          </div>
        </div>

        <div className="pp-card p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={`pp-chip !min-h-[38px] text-xs ${range.mode === 'month' ? 'pp-chip-on' : ''}`}
              onClick={() => setRange({ ...range, mode: 'month' })}
            >
              By month
            </button>
            <button
              type="button"
              className={`pp-chip !min-h-[38px] text-xs ${range.mode === 'custom' ? 'pp-chip-on' : ''}`}
              onClick={() => setRange({ ...range, mode: 'custom' })}
            >
              Custom range
            </button>
            {range.mode === 'month' ? (
              <select
                aria-label="Select reporting month"
                className="pp-input !min-h-[38px] !py-1 text-xs w-44"
                value={range.monthKey}
                onChange={(e) => setRange({ ...range, monthKey: e.target.value })}
              >
                {monthOptions.map((mk) => (
                  <option key={mk} value={mk}>
                    {mk}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  aria-label="Report start date"
                  className="pp-input !min-h-[38px] !py-1 text-xs w-36"
                  value={range.startDate}
                  onChange={(e) => setRange({ ...range, startDate: e.target.value })}
                />
                <span className="text-xs text-ink-soft">to</span>
                <input
                  type="date"
                  aria-label="Report end date"
                  className="pp-input !min-h-[38px] !py-1 text-xs w-36"
                  value={range.endDate}
                  onChange={(e) => setRange({ ...range, endDate: e.target.value })}
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-ink-soft flex items-center gap-1">
              <Database size={13} /> Source:
            </span>
            <button
              type="button"
              className={`pp-chip !min-h-[38px] text-xs ${source === 'actual' ? 'pp-chip-on' : ''}`}
              onClick={() => setSource('actual')}
            >
              Actual Pilot
            </button>
            <button
              type="button"
              className={`pp-chip !min-h-[38px] text-xs ${source === 'sample' ? 'pp-chip-on' : ''}`}
              onClick={() => setSource('sample')}
            >
              Sample / Demo ({sampleLogCount + demoMealCount})
            </button>
          </div>
        </div>
      </section>

      {loading ? (
        <Spinner label="Aggregating monthly impact data…" />
      ) : (
        /* Printable One-Page Management Report Sheet */
        <section id="pp-print-sheet" className="pp-card p-5 sm:p-6 flex flex-col gap-5">
          {/* Sheet Header */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-leaf-600 pb-3">
            <div>
              <span className="pp-eyebrow">Reporting Period</span>
              <h2 className="text-xl font-extrabold text-ink mt-0.5">{report.range.label}</h2>
              <p className="pp-fine">
                Generated {report.generatedAt.slice(0, 10)} · Aggregate management summary only
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1 rounded-full bg-leaf-100 text-leaf-700 text-xs font-bold capitalize">
                {profile} · {weights} weights
              </span>
              <ClassPill type={source === 'sample' ? 'sample' : report.insufficientMeasuredData ? 'missing' : 'measured'} />
            </div>
          </div>

          {/* Honesty banners */}
          {source === 'sample' && (
            <Banner tone="warn">
              <b>Sample / Demo Report.</b> Showing isolated illustrative demo data only. Never combined with actual pilot measurements or valid for impact claims.
            </Banner>
          )}
          {report.insufficientMeasuredData && (
            <div className="rounded-xl border border-turm-300 bg-turm-50 px-4 py-3 flex items-start gap-2.5 text-sm text-ink">
              <AlertTriangle size={18} className="text-turm-700 shrink-0 mt-0.5" />
              <div>
                <b className="font-extrabold">Insufficient measured data.</b>{' '}
                No actual pilot measurements, waste logs, or non-demo student feedback responses exist in this reporting window. Modelled Score Engine values remain clearly labelled below.
              </div>
            </div>
          )}

          {/* Green Highlight Strip (Stitch reference) */}
          <div className="rounded-2xl bg-leaf-50 border border-leaf-200 p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="pp-eyebrow text-leaf-700">Poshan Score</span>
                <ClassPill type={report.nutrition.measuredBaselinePoshan !== null || report.nutrition.measuredPostPoshan !== null ? 'measured' : 'modelled'} />
              </div>
              {report.nutrition.measuredBaselinePoshan !== null || report.nutrition.measuredPostPoshan !== null ? (
                <p className="text-2xl font-extrabold text-ink tabular-nums">
                  {report.nutrition.measuredBaselinePoshan?.toFixed(1) ?? '—'} →{' '}
                  <span className="text-leaf-700">{report.nutrition.measuredPostPoshan?.toFixed(1) ?? '—'}</span>
                </p>
              ) : (
                <p className="text-2xl font-extrabold text-ink tabular-nums">
                  {report.nutrition.modelledBaselineMenuScore.toFixed(1)} →{' '}
                  <span className="text-leaf-700">{report.nutrition.modelledCurrentMenuScore.toFixed(1)}</span>
                </p>
              )}
              <span className="pp-fine">
                {report.nutrition.measuredBaselinePoshan !== null || report.nutrition.measuredPostPoshan !== null
                  ? 'Measured pilot avg'
                  : 'Modelled starting vs current menu'}
              </span>
            </div>

            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="pp-eyebrow text-leaf-700">Avg Cost / Plate</span>
                <ClassPill type={report.financial.classification} />
              </div>
              <p className="text-2xl font-extrabold text-ink tabular-nums">
                {report.financial.measuredPostCostPerPlate !== null
                  ? fmtRupeesExact(report.financial.measuredPostCostPerPlate)
                  : report.financial.loggedAvgCostPerServing !== null
                    ? fmtRupeesExact(report.financial.loggedAvgCostPerServing)
                    : '—'}
              </p>
              <span className="pp-fine">
                {report.financial.measuredBaselineCostPerPlate !== null
                  ? `Baseline ${fmtRupeesExact(report.financial.measuredBaselineCostPerPlate)}`
                  : report.financial.loggedCostRecordCount > 0
                    ? `Across ${report.financial.loggedCostRecordCount} logged meal(s) (est.)`
                    : 'No plate cost records in range'}
              </span>
            </div>

            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="pp-eyebrow text-leaf-700">Approved Swaps</span>
                <ClassPill type={report.nutrition.approvedNutritionImprovingSwaps > 0 ? 'modelled' : 'missing'} />
              </div>
              <p className="text-2xl font-extrabold text-leaf-700 tabular-nums">
                {report.nutrition.approvedNutritionImprovingSwaps}
              </p>
              <span className="pp-fine">
                Active nutrition-improving swaps overlapping period
              </span>
            </div>
          </div>

          {/* 6-Card Monthly Impact Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {/* 1. Nutrition */}
            <article className="rounded-xl border border-line/85 bg-warm/70 p-4 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="pp-eyebrow">Nutritional Impact</span>
                <ClassPill type={report.nutrition.classification} />
              </div>
              <p className="text-xl font-extrabold text-leaf-700 tabular-nums mt-0.5">
                {report.nutrition.measuredPoshanDelta !== null
                  ? `${report.nutrition.measuredPoshanDelta > 0 ? '+' : ''}${report.nutrition.measuredPoshanDelta.toFixed(1)} pts`
                  : report.nutrition.modelledMenuScoreDelta !== 0
                    ? `${report.nutrition.modelledMenuScoreDelta > 0 ? '+' : ''}${report.nutrition.modelledMenuScoreDelta.toFixed(1)} pts (modelled)`
                    : 'Insufficient data'}
              </p>
              <p className="pp-fine">
                Protein {report.nutrition.measuredProteinDelta !== null ? `${report.nutrition.measuredProteinDelta > 0 ? '+' : ''}${report.nutrition.measuredProteinDelta.toFixed(1)} g` : '—'} ·{' '}
                Iron {report.nutrition.measuredIronDelta !== null ? `${report.nutrition.measuredIronDelta > 0 ? '+' : ''}${report.nutrition.measuredIronDelta.toFixed(1)} mg` : '—'} ·{' '}
                Fibre {report.nutrition.measuredFibreDelta !== null ? `${report.nutrition.measuredFibreDelta > 0 ? '+' : ''}${report.nutrition.measuredFibreDelta.toFixed(1)} g` : '—'}
              </p>
              <p className="pp-fine text-[11px] mt-0.5">
                Dataset readiness: {report.nutrition.authorisedNutritionRecords} authorised &amp; verified · {report.nutrition.pendingPermissionRecords} pending permission
              </p>
            </article>

            {/* 2. Financial */}
            <article className="rounded-xl border border-line/85 bg-warm/70 p-4 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="pp-eyebrow">Financial Impact</span>
                <ClassPill type={report.financial.classification} />
              </div>
              <p className="text-xl font-extrabold text-ink tabular-nums mt-0.5">
                {report.financial.actualFinancialSavings !== null
                  ? fmtRupeesExact(report.financial.actualFinancialSavings)
                  : report.financial.estimatedSubstitutionSavings !== null
                    ? `${fmtRupeesExact(report.financial.estimatedSubstitutionSavings)} (est.)`
                    : '—'}
              </p>
              <p className="pp-fine">
                {report.financial.actualFinancialSavings !== null
                  ? report.financial.actualFinancialSavingsNote
                  : 'Est. swap savings prorated to overlapping days. Actual savings require baseline + post cost & sales proof.'}
              </p>
            </article>

            {/* 3. Waste & Demand */}
            <article className="rounded-xl border border-line/85 bg-warm/70 p-4 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="pp-eyebrow">Waste &amp; Demand</span>
                <ClassPill type={report.waste.classification} />
              </div>
              <p className="text-xl font-extrabold text-clay-500 tabular-nums mt-0.5">
                {report.waste.recordCount > 0 ? `${report.waste.discardedFoodKg.toFixed(2)} kg waste` : '—'}
              </p>
              <p className="pp-fine">
                {report.waste.servingsConsumed}/{report.waste.servingsPrepared} servings consumed ·{' '}
                {report.waste.wastePerServingG !== null ? `${report.waste.wastePerServingG.toFixed(1)} g/srv` : 'no waste/srv'} ·{' '}
                MAE {report.waste.forecastMae !== null ? report.waste.forecastMae.toFixed(1) : '—'}
                {report.waste.wasteReductionPct !== null ? ` · Pilot reduction ${report.waste.wasteReductionPct.toFixed(1)}%` : ''}
              </p>
            </article>

            {/* 4. Community */}
            <article className="rounded-xl border border-line/85 bg-warm/70 p-4 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="pp-eyebrow">Community (PoshanVoice)</span>
                <ClassPill type={report.community.classification} />
              </div>
              <p className="text-xl font-extrabold text-leaf-700 tabular-nums mt-0.5">
                {report.community.wouldChooseAgainPct !== null ? `${report.community.wouldChooseAgainPct.toFixed(0)}% choose again` : '—'}
              </p>
              <p className="pp-fine">
                {report.community.responseCount} aggregate response(s) ·{' '}
                Avg rating {report.community.overallAvgRating !== null ? `${report.community.overallAvgRating.toFixed(1)}/5` : '—'} ·{' '}
                {report.community.mealCount} meal(s)
              </p>
            </article>

            {/* 5. Sustainability */}
            <article className="rounded-xl border border-line/85 bg-warm/70 p-4 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="pp-eyebrow flex items-center gap-1"><Leaf size={12} className="text-leaf-600" /> Sustainability</span>
                <ClassPill type={report.sustainability.classification} />
              </div>
              <p className="text-xl font-extrabold text-leaf-700 tabular-nums mt-0.5">
                {report.sustainability.milletOrPulseMealsServed !== null ? `${report.sustainability.milletOrPulseMealsServed} meals` : '—'}
              </p>
              <p className="pp-fine">
                Millet: {report.sustainability.milletMealsServed ?? '—'} · Pulse: {report.sustainability.pulseMealsServed ?? '—'} ·{' '}
                Local/seasonal tagged: {report.sustainability.localOrSeasonalIngredientsTagged}/{report.sustainability.totalIngredientsCatalogued}. No carbon/water claims.
              </p>
            </article>

            {/* 6. Substitutions Cost Basis */}
            <article className="rounded-xl border border-line/85 bg-warm/70 p-4 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="pp-eyebrow">Substitution Cost Basis</span>
                <ClassPill type={report.nutrition.approvedNutritionImprovingSwaps > 0 ? 'modelled' : 'missing'} />
              </div>
              <p className="text-xl font-extrabold text-ink tabular-nums mt-0.5">
                {report.financial.avgOriginalRecipeCostPerKg !== null && report.financial.avgSubstitutedRecipeCostPerKg !== null
                  ? `Rs ${report.financial.avgOriginalRecipeCostPerKg} → Rs ${report.financial.avgSubstitutedRecipeCostPerKg}`
                  : '—'}
              </p>
              <p className="pp-fine">
                Avg ingredient price/kg across deduplicated active swaps. Unserved portions ({report.waste.unservedPortions}) kept separate from weighed waste.
              </p>
            </article>
          </div>

          {/* Interactive Charts Grid */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-line p-4 bg-white">
              <h3 className="font-bold text-sm text-ink mb-2">Pilot Trajectory (Score vs Recorded Waste)</h3>
              <ScoreVsWasteTrajectoryChart points={report.trajectory} />
            </div>
            <div className="rounded-xl border border-line p-4 bg-white">
              <h3 className="font-bold text-sm text-ink mb-2">Nutrition Comparison</h3>
              <NutritionComparisonChart nutrition={report.nutrition} />
            </div>
            <div className="rounded-xl border border-line p-4 bg-white">
              <h3 className="font-bold text-sm text-ink mb-2">Daily Servings Consumed</h3>
              <PeriodWasteDemandChart data={report.waste.dailyTrend} />
            </div>
            <div className="rounded-xl border border-line p-4 bg-white">
              <h3 className="font-bold text-sm text-ink mb-2">Student Rating Breakdown</h3>
              <RatingBreakdownChart community={report.community} />
            </div>
          </div>

          {/* Popular Recipes & Substituted Meal Acceptance */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-line p-4 bg-white overflow-x-auto">
              <h3 className="font-bold text-sm text-ink mb-2">Popular Recipes (by servings consumed)</h3>
              {report.community.popularRecipes.length === 0 ? (
                <p className="pp-fine">No logged recipes in this period.</p>
              ) : (
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-left text-ink-soft border-b border-line">
                      <th className="py-1.5 pr-2">Recipe</th>
                      <th className="py-1.5 pr-2 text-right">Consumed</th>
                      <th className="py-1.5 text-right">Taste</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.community.popularRecipes.map((r) => (
                      <tr key={r.recipeName} className="border-b border-line/50">
                        <td className="py-1.5 pr-2 font-medium text-ink">{r.recipeName}</td>
                        <td className="py-1.5 pr-2 text-right tabular-nums">{r.totalConsumed}</td>
                        <td className="py-1.5 text-right tabular-nums">{r.avgTaste !== null ? `${r.avgTaste.toFixed(1)}/5` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="rounded-xl border border-line p-4 bg-white overflow-x-auto">
              <h3 className="font-bold text-sm text-ink mb-2">Acceptance of Substituted Meals</h3>
              {report.community.substitutedMealAcceptance.length === 0 ? (
                <p className="pp-fine">No reliable dish-level match between approved swaps and PoshanVoice meal feedback in this period.</p>
              ) : (
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-left text-ink-soft border-b border-line">
                      <th className="py-1.5 pr-2">Dish</th>
                      <th className="py-1.5 pr-2 text-right">Taste</th>
                      <th className="py-1.5 pr-2 text-right">Again</th>
                      <th className="py-1.5 text-right">n</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.community.substitutedMealAcceptance.map((s) => (
                      <tr key={`${s.dishName}-${s.mealTitle}`} className="border-b border-line/50">
                        <td className="py-1.5 pr-2 font-medium text-ink">{s.dishName}</td>
                        <td className="py-1.5 pr-2 text-right tabular-nums">{s.avgTaste.toFixed(1)}/5</td>
                        <td className="py-1.5 pr-2 text-right tabular-nums text-leaf-700 font-semibold">{s.wouldChooseAgainPct.toFixed(0)}%</td>
                        <td className="py-1.5 text-right tabular-nums">{s.responseCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Market Price References & Comparable Trends (Phase 9) */}
          <div className="rounded-xl border border-line p-4 bg-white flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-sm text-ink">Market Price References &amp; Comparable Historical Trends</h3>
                <p className="pp-fine">
                  Canteen actual purchase prices take priority over official government wholesale and retail references. Dated DoCA PMS snapshots are labelled <b>Dated Govt Ref</b> (never <i>Live</i>).
                </p>
              </div>
              <ClassPill type={report.marketPrices.classification} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl bg-[#faf6ea] border border-line/70 p-3">
                <span className="pp-eyebrow">Wholesale vs Retail</span>
                <p className="text-base font-extrabold text-ink mt-0.5 tabular-nums">
                  {report.marketPrices.wholesaleCount} W · {report.marketPrices.retailCount} R
                </p>
                <span className="pp-fine">
                  {report.marketPrices.liveCount} Live API · {report.marketPrices.datedGovtCount} Dated Govt Ref
                </span>
              </div>
              <div className="rounded-xl bg-[#faf6ea] border border-line/70 p-3">
                <span className="pp-eyebrow">Reporting Dates</span>
                <p className="text-base font-extrabold text-ink mt-0.5 tabular-nums">
                  {report.marketPrices.reportingDates.length} dates
                </p>
                <span className="pp-fine">
                  Latest: {report.marketPrices.latestPriceDate ?? '—'}
                </span>
              </div>
              <div className="rounded-xl bg-[#faf6ea] border border-line/70 p-3">
                <span className="pp-eyebrow">Egg Reference Rate</span>
                <p className="text-base font-extrabold text-leaf-700 mt-0.5 tabular-nums">
                  {report.marketPrices.latestEggRefPerEgg !== null
                    ? `${fmtRupeesExact(report.marketPrices.latestEggRefPerEgg)}/egg`
                    : '—'}
                </p>
                <span className="pp-fine">
                  {report.marketPrices.eggRecordCount} record(s) · {report.marketPrices.latestEggRefDate ?? '—'}
                </span>
              </div>
              <div className="rounded-xl bg-[#faf6ea] border border-line/70 p-3">
                <span className="pp-eyebrow">Menu Plate / Batch Est.</span>
                <p className="text-base font-extrabold text-leaf-700 mt-0.5 tabular-nums">
                  {report.marketPrices.recalculatedAvgPlateCost !== null
                    ? `${fmtRupeesExact(report.marketPrices.recalculatedAvgPlateCost)}/plate`
                    : '—'}
                </p>
                <span className="pp-fine">
                  {report.marketPrices.recalculatedBatch100Cost !== null
                    ? `${fmtRupeesExact(report.marketPrices.recalculatedBatch100Cost)} / 100 plates (${report.marketPrices.recalculatedMenuDishCount} linked)`
                    : 'Baseline only'}
                </span>
              </div>
            </div>
            {report.marketPrices.topSpikes.length > 0 && (
              <div className="overflow-x-auto">
                <p className="pp-eyebrow mb-1.5">Comparable Historical Price Spikes (&ge; 15% · Same Commodity, Unit &amp; Classification)</p>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-left text-ink-soft border-b border-line">
                      <th className="py-1.5 pr-2">Commodity</th>
                      <th className="py-1.5 pr-2">Class &amp; Unit</th>
                      <th className="py-1.5 pr-2">Period</th>
                      <th className="py-1.5 pr-2 text-right">Latest Rate</th>
                      <th className="py-1.5 text-right">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.marketPrices.topSpikes.map((s) => (
                      <tr key={`${s.commodityName}-${s.classification}-${s.originalUnit}-${s.toDate}`} className="border-b border-line/50">
                        <td className="py-1.5 pr-2 font-semibold text-ink">{s.commodityName}</td>
                        <td className="py-1.5 pr-2 text-ink-soft capitalize">{s.classification} · {s.originalUnit}</td>
                        <td className="py-1.5 pr-2 text-ink-soft tabular-nums">{s.fromDate} → {s.toDate}</td>
                        <td className="py-1.5 pr-2 text-right tabular-nums font-semibold">{fmtRupeesExact(s.latestNormalizedPerKg)}/kg</td>
                        <td className="py-1.5 text-right tabular-nums font-bold text-clay-500">+{s.pctChange.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Dedicated Data Quality & Verification Section */}
          <div className="rounded-xl border border-line p-4 bg-white overflow-x-auto">
            <h3 className="font-bold text-sm text-ink mb-2 flex items-center gap-1.5">
              <ShieldCheck size={16} className="text-leaf-600" /> Data Quality, Sources &amp; Limitations
            </h3>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-left text-ink-soft border-b border-line">
                  <th className="py-1.5 pr-3">Module</th>
                  <th className="py-1.5 pr-3">Source</th>
                  <th className="py-1.5 pr-3">Status</th>
                  <th className="py-1.5 pr-3 text-right">Records</th>
                  <th className="py-1.5">Limitations / Notes</th>
                </tr>
              </thead>
              <tbody>
                {report.dataQuality.map((dq) => (
                  <tr key={dq.moduleName} className="border-b border-line/50 align-top">
                    <td className="py-2 pr-3 font-semibold text-ink whitespace-nowrap">{dq.moduleName}</td>
                    <td className="py-2 pr-3 text-ink-soft">{dq.sourceLabel}</td>
                    <td className="py-2 pr-3"><ClassPill type={dq.classification} /></td>
                    <td className="py-2 pr-3 text-right tabular-nums font-semibold">{dq.recordsInRange}</td>
                    <td className="py-2 text-ink-soft">{dq.statusNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="pp-fine mt-2.5">{report.sustainability.honestyNote}</p>
          </div>

          {/* Compact Printable Footer */}
          <div className="border-t border-line pt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-soft">
            <span>PoshanPlate 2.0 · Team ThinkMates · Alliance University</span>
            <span>Privacy notice: Aggregate indicators only — individual student comments, safety flags, and personal details are excluded.</span>
          </div>
        </section>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}
