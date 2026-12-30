import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Database,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
} from 'lucide-react';
import { ingredientRepository, type IngredientRecord } from '@/lib/ingredients';
import { fmtRupeesExact, getSmartRecipes } from '@/lib/smartRecipes';
import { supabase, type FeedbackRow, type PublishedMeal } from '@/lib/supabase';
import {
  aggregateByPeriod,
  applyApprovedServingsToRecipeCards,
  computeLogMetrics,
  computeMonthlyReportSnapshot,
  computePlanAccuracy,
  createSampleWasteDemandLogs,
  DEFAULT_BUFFER_PCT,
  DEFAULT_PORTION_WEIGHT_KG,
  exportWasteDemandCsv,
  forecastDemand,
  loadWasteDemandStore,
  matchPoshanVoiceSignals,
  MIN_FORECAST_RECORDS,
  parseWasteDemandCsv,
  projectInventoryForPlan,
  saveWasteDemandStore,
  validateWasteDemandInput,
  type ApprovedForecastPlan,
  type FeedbackSignal,
  type TrackerDataSource,
  type TrackerMealType,
  type WasteDemandInput,
  type WasteDemandLog,
  type WasteDemandStore,
} from '@/lib/wasteDemand';
import { Banner, EmptyState, MetricCard, Modal, Toast, useToast } from '@/components/ui';
import {
  DiscardedWasteChart,
  ForecastVsActualChart,
  MealPopularityChart,
  PreparedVsConsumedChart,
  WastePerServingChart,
} from '@/components/WasteDemandCharts';

const MEAL_TYPES: TrackerMealType[] = ['breakfast', 'lunch', 'dinner'];

interface FormState {
  date: string;
  mealType: TrackerMealType;
  recipeId: string;
  customRecipeName: string;
  servingsPrepared: string;
  servingsConsumed: string;
  discardedFoodKg: string;
  estimatedCostPerServing: string;
  attendanceCount: string;
  eventNote: string;
  notes: string;
}

const makeEmptyForm = (defaultRecipeId: string): FormState => ({
  date: new Date().toISOString().slice(0, 10),
  mealType: 'lunch',
  recipeId: defaultRecipeId,
  customRecipeName: '',
  servingsPrepared: '',
  servingsConsumed: '',
  discardedFoodKg: '',
  estimatedCostPerServing: '',
  attendanceCount: '',
  eventNote: '',
  notes: '',
});

const CONFIDENCE_STYLE: Record<'insufficient' | 'low' | 'medium' | 'high', string> = {
  insufficient: 'bg-clay-50 text-clay-500 border-clay-200',
  low: 'bg-turm-50 text-turm-700 border-turm-200',
  medium: 'bg-leaf-50 text-leaf-700 border-leaf-200',
  high: 'bg-leaf-100 text-leaf-700 border-leaf-300',
};

export function WasteDemandTracker({ userEmail }: { userEmail?: string | null }) {
  const recipes = useMemo(() => getSmartRecipes(), []);
  const defaultRecipeId = recipes[0]?.id ?? 'ragimudde';

  const [store, setStore] = useState<WasteDemandStore>(() => loadWasteDemandStore());
  const [dataSource, setDataSource] = useState<TrackerDataSource>('actual');
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [mealFilter, setMealFilter] = useState<'all' | TrackerMealType>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Log Add/Edit form state
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => makeEmptyForm(defaultRecipeId));
  const [formErrors, setFormErrors] = useState<string[]>([]);

  // CSV Import modal
  const [showImport, setShowImport] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importIssues, setImportIssues] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Demand Forecast & Approval state
  const [targetDate, setTargetDate] = useState(() => {
    const dt = new Date();
    dt.setDate(dt.getDate() + 1);
    return dt.toISOString().slice(0, 10);
  });
  const [forecastMealType, setForecastMealType] = useState<TrackerMealType>('lunch');
  const [forecastRecipeId, setForecastRecipeId] = useState(defaultRecipeId);
  const [bufferPct, setBufferPct] = useState(DEFAULT_BUFFER_PCT);
  const [expectedAttendance, setExpectedAttendance] = useState('');
  const [approvedServingsInput, setApprovedServingsInput] = useState('');
  const [planNotes, setPlanNotes] = useState('');
  const [lastSentRecipe, setLastSentRecipe] = useState<{ name: string; servings: number } | null>(null);

  // Module 1 IngredientRepository snapshot
  const [ingredients, setIngredients] = useState<IngredientRecord[]>([]);

  // PoshanVoice acceptance signals (read-only)
  const [signals, setSignals] = useState<FeedbackSignal[]>([]);
  const [signalsLoading, setSignalsLoading] = useState(false);
  const [signalsError, setSignalsError] = useState<string | null>(null);

  const { toast, show } = useToast();

  // Persist local development store
  useEffect(() => {
    saveWasteDemandStore(store);
  }, [store]);

  // Load Module 1 ingredients for inventory shortage projection
  useEffect(() => {
    let active = true;
    ingredientRepository
      .list()
      .then((rows) => {
        if (active) setIngredients(rows);
      })
      .catch(() => {
        if (active) setIngredients([]);
      });
    return () => {
      active = false;
    };
  }, []);

  // Load PoshanVoice published_meals + student_feedback read-only
  useEffect(() => {
    let active = true;
    const loadSignals = async () => {
      setSignalsLoading(true);
      setSignalsError(null);
      try {
        const [{ data: meals, error: mealErr }, { data: fb, error: fbErr }] = await Promise.all([
          supabase.from('published_meals').select('*').order('meal_date', { ascending: false }).limit(50),
          supabase.from('student_feedback').select('*').limit(500),
        ]);
        if (!active) return;
        if (mealErr || fbErr) {
          setSignalsError('Could not load PoshanVoice feedback signals right now.');
          setSignals([]);
        } else {
          const matched = matchPoshanVoiceSignals(
            (meals ?? []) as PublishedMeal[],
            (fb ?? []) as FeedbackRow[],
            dataSource === 'sample',
          );
          setSignals(matched);
        }
      } catch {
        if (active) {
          setSignalsError('Could not load PoshanVoice feedback signals right now.');
          setSignals([]);
        }
      } finally {
        if (active) setSignalsLoading(false);
      }
    };
    loadSignals();
    return () => {
      active = false;
    };
  }, [dataSource]);

  const scopedLogs = useMemo(
    () => store.logs.filter((l) => l.source === dataSource),
    [store.logs, dataSource],
  );
  const actualCount = useMemo(() => store.logs.filter((l) => l.source === 'actual').length, [store.logs]);
  const sampleCount = useMemo(() => store.logs.filter((l) => l.source === 'sample').length, [store.logs]);

  const filteredLogs = useMemo(
    () =>
      scopedLogs
        .filter((l) => (mealFilter === 'all' ? true : l.mealType === mealFilter))
        .filter((l) => (dateFrom ? l.date >= dateFrom : true))
        .filter((l) => (dateTo ? l.date <= dateTo : true))
        .sort((a, b) => b.date.localeCompare(a.date) || a.mealType.localeCompare(b.mealType)),
    [scopedLogs, mealFilter, dateFrom, dateTo],
  );

  const scopedPlans = useMemo(
    () =>
      store.plans
        .filter((p) => p.source === dataSource)
        .sort((a, b) => b.targetDate.localeCompare(a.targetDate)),
    [store.plans, dataSource],
  );

  const aggregates = useMemo(
    () => aggregateByPeriod(filteredLogs, granularity, dataSource),
    [filteredLogs, granularity, dataSource],
  );

  const accuracy = useMemo(
    () => computePlanAccuracy(scopedPlans, scopedLogs, dataSource),
    [scopedPlans, scopedLogs, dataSource],
  );

  // Summary metrics
  const summary = useMemo(() => {
    if (filteredLogs.length === 0) {
      return {
        avgConsumed: null as number | null,
        totalPrepared: 0,
        totalConsumed: 0,
        totalUnserved: 0,
        unservedRatePct: null as number | null,
        totalDiscardedKg: 0,
        avgWasteG: null as number | null,
        estDiscardedCost: null as number | null,
        costCount: 0,
      };
    }
    const totalPrepared = filteredLogs.reduce((s, l) => s + l.servingsPrepared, 0);
    const totalConsumed = filteredLogs.reduce((s, l) => s + l.servingsConsumed, 0);
    const totalUnserved = Math.max(0, totalPrepared - totalConsumed);
    const totalDiscardedKg = filteredLogs.reduce((s, l) => s + l.discardedFoodKg, 0);
    const costVals = filteredLogs
      .map((l) => computeLogMetrics(l).estimatedDiscardedCost)
      .filter((v): v is number => v !== null);

    return {
      avgConsumed: totalConsumed / filteredLogs.length,
      totalPrepared,
      totalConsumed,
      totalUnserved,
      unservedRatePct: totalPrepared > 0 ? (totalUnserved / totalPrepared) * 100 : 0,
      totalDiscardedKg,
      avgWasteG: totalPrepared > 0 ? (totalDiscardedKg * 1000) / totalPrepared : 0,
      estDiscardedCost: costVals.length > 0 ? costVals.reduce((a, b) => a + b, 0) : null,
      costCount: costVals.length,
    };
  }, [filteredLogs]);

  // Monthly snapshot preview (for Module 6)
  const snapshotMonth = useMemo(() => {
    if (filteredLogs.length > 0) return filteredLogs[0].date.slice(0, 7);
    return new Date().toISOString().slice(0, 7);
  }, [filteredLogs]);

  const monthlySnapshot = useMemo(
    () => computeMonthlyReportSnapshot(snapshotMonth, store.logs, store.plans, dataSource),
    [snapshotMonth, store.logs, store.plans, dataSource],
  );

  // Live Demand Forecast computation
  const forecast = useMemo(() => {
    const expNum = expectedAttendance.trim() === '' ? null : Number(expectedAttendance);
    return forecastDemand({
      logs: store.logs,
      source: dataSource,
      targetDate,
      mealType: forecastMealType,
      recipeId: forecastRecipeId,
      bufferPct,
      expectedAttendance: expNum !== null && Number.isFinite(expNum) ? expNum : null,
    });
  }, [store.logs, dataSource, targetDate, forecastMealType, forecastRecipeId, bufferPct, expectedAttendance]);

  // Keep approved servings input synced with recommendation unless user overrides
  const effectiveApprovedServings = useMemo(() => {
    if (approvedServingsInput.trim() !== '') {
      const n = Number(approvedServingsInput);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    }
    return forecast.recommendedServings;
  }, [approvedServingsInput, forecast.recommendedServings]);

  // Module 1 + Module 3 projected inventory for the active forecast plan
  const projectedRecipe = useMemo(() => {
    if (!effectiveApprovedServings || effectiveApprovedServings <= 0) return null;
    return projectInventoryForPlan(forecastRecipeId, effectiveApprovedServings, ingredients);
  }, [forecastRecipeId, effectiveApprovedServings, ingredients]);

  // Live preview of unserved portions inside the add/edit form
  const formPreview = useMemo(() => {
    const prep = Number(form.servingsPrepared);
    const cons = Number(form.servingsConsumed);
    const disc = Number(form.discardedFoodKg);
    const cost = form.estimatedCostPerServing.trim() === '' ? null : Number(form.estimatedCostPerServing);
    if (!Number.isFinite(prep) || prep < 0 || !Number.isFinite(cons) || cons < 0) return null;
    return computeLogMetrics({
      mealType: form.mealType,
      servingsPrepared: prep,
      servingsConsumed: Math.min(prep, cons),
      discardedFoodKg: Number.isFinite(disc) && disc >= 0 ? disc : 0,
      estimatedCostPerServing: cost !== null && Number.isFinite(cost) && cost >= 0 ? cost : null,
    });
  }, [form]);

  const loadSampleDemoData = () => {
    const samples = createSampleWasteDemandLogs();
    setStore((prev) => ({
      logs: [...prev.logs.filter((l) => l.source !== 'sample'), ...samples],
      plans: prev.plans,
    }));
    setDataSource('sample');
    show(`Loaded ${samples.length} sample/demo meal logs (separate from actual pilot data).`, 'info');
  };

  const clearSampleDemoData = () => {
    setStore((prev) => ({
      logs: prev.logs.filter((l) => l.source !== 'sample'),
      plans: prev.plans.filter((p) => p.source !== 'sample'),
    }));
    if (dataSource === 'sample') setDataSource('actual');
    show('Sample/demo records removed. Actual pilot records are untouched.');
  };

  const openNewForm = () => {
    setEditingId(null);
    setForm(makeEmptyForm(defaultRecipeId));
    setFormErrors([]);
    setShowForm(true);
  };

  const openEditForm = (row: WasteDemandLog) => {
    const isKnown = recipes.some((r) => r.id === row.recipeId);
    setEditingId(row.id);
    setForm({
      date: row.date,
      mealType: row.mealType,
      recipeId: isKnown ? row.recipeId : '__custom__',
      customRecipeName: isKnown ? '' : row.recipeName,
      servingsPrepared: String(row.servingsPrepared),
      servingsConsumed: String(row.servingsConsumed),
      discardedFoodKg: String(row.discardedFoodKg),
      estimatedCostPerServing: row.estimatedCostPerServing === null ? '' : String(row.estimatedCostPerServing),
      attendanceCount: row.attendanceCount === null ? '' : String(row.attendanceCount),
      eventNote: row.eventNote,
      notes: row.notes,
    });
    setFormErrors([]);
    setShowForm(true);
  };

  const saveLog = () => {
    const selectedRecipe = recipes.find((r) => r.id === form.recipeId);
    const recipeName = form.recipeId === '__custom__' ? form.customRecipeName.trim() : selectedRecipe?.dish.name ?? '';
    const recipeId = form.recipeId === '__custom__' ? recipeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : form.recipeId;

    const candidate: WasteDemandInput = {
      date: form.date.trim(),
      mealType: form.mealType,
      recipeId,
      recipeName,
      servingsPrepared: form.servingsPrepared.trim() === '' ? NaN : Number(form.servingsPrepared),
      servingsConsumed: form.servingsConsumed.trim() === '' ? NaN : Number(form.servingsConsumed),
      discardedFoodKg: form.discardedFoodKg.trim() === '' ? 0 : Number(form.discardedFoodKg),
      estimatedCostPerServing: form.estimatedCostPerServing.trim() === '' ? null : Number(form.estimatedCostPerServing),
      attendanceCount: form.attendanceCount.trim() === '' ? null : Number(form.attendanceCount),
      eventNote: form.eventNote.trim(),
      notes: form.notes.trim(),
      source: dataSource,
    };

    const validation = validateWasteDemandInput(candidate, store.logs, editingId ?? undefined);
    if (!validation.valid) {
      setFormErrors(validation.errors);
      return;
    }

    const now = new Date().toISOString();
    if (editingId) {
      setStore((prev) => ({
        ...prev,
        logs: prev.logs.map((row) =>
          row.id === editingId
            ? {
                ...row,
                date: candidate.date,
                mealType: candidate.mealType,
                recipeId: candidate.recipeId,
                recipeName: candidate.recipeName,
                servingsPrepared: Math.round(candidate.servingsPrepared),
                servingsConsumed: Math.round(candidate.servingsConsumed),
                discardedFoodKg: Number(candidate.discardedFoodKg.toFixed(3)),
                estimatedCostPerServing: candidate.estimatedCostPerServing ?? null,
                attendanceCount: candidate.attendanceCount !== null && candidate.attendanceCount !== undefined ? Math.round(candidate.attendanceCount) : null,
                eventNote: candidate.eventNote ?? '',
                notes: candidate.notes ?? '',
                updatedAt: now,
              }
            : row,
        ),
      }));
      show('Meal log updated.');
    } else {
      const created: WasteDemandLog = {
        id: `wd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        date: candidate.date,
        mealType: candidate.mealType,
        recipeId: candidate.recipeId,
        recipeName: candidate.recipeName,
        servingsPrepared: Math.round(candidate.servingsPrepared),
        servingsConsumed: Math.round(candidate.servingsConsumed),
        discardedFoodKg: Number(candidate.discardedFoodKg.toFixed(3)),
        estimatedCostPerServing: candidate.estimatedCostPerServing ?? null,
        attendanceCount: candidate.attendanceCount !== null && candidate.attendanceCount !== undefined ? Math.round(candidate.attendanceCount) : null,
        eventNote: candidate.eventNote ?? '',
        notes: candidate.notes ?? '',
        source: dataSource,
        createdAt: now,
        updatedAt: now,
      };
      setStore((prev) => ({ ...prev, logs: [created, ...prev.logs] }));
      show(`Meal log saved (${dataSource === 'sample' ? 'sample' : 'actual'}).`);
    }

    setShowForm(false);
    setEditingId(null);
    setFormErrors([]);
  };

  const deleteLog = (id: string) => {
    setStore((prev) => ({ ...prev, logs: prev.logs.filter((l) => l.id !== id) }));
    show('Meal log deleted.');
  };

  const handleExportCsv = () => {
    if (filteredLogs.length === 0) return;
    const csv = exportWasteDemandCsv(filteredLogs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `poshanplate-waste-demand-${dataSource}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    show(`Exported ${filteredLogs.length} ${dataSource} log(s).`);
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setImportIssues([]);
  };

  const runCsvImport = () => {
    const parsed = parseWasteDemandCsv(csvText, store.logs, dataSource);
    setImportIssues(parsed.issues);
    if (parsed.validRows.length === 0) {
      if (parsed.issues.length === 0) setImportIssues(['No valid rows found in CSV.']);
      return;
    }
    const now = new Date().toISOString();
    const added: WasteDemandLog[] = parsed.validRows.map((row, idx) => ({
      id: `wd-csv-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      date: row.date,
      mealType: row.mealType,
      recipeId: row.recipeId,
      recipeName: row.recipeName,
      servingsPrepared: Math.round(row.servingsPrepared),
      servingsConsumed: Math.round(row.servingsConsumed),
      discardedFoodKg: Number(row.discardedFoodKg.toFixed(3)),
      estimatedCostPerServing: row.estimatedCostPerServing ?? null,
      attendanceCount: row.attendanceCount !== null && row.attendanceCount !== undefined ? Math.round(row.attendanceCount) : null,
      eventNote: row.eventNote ?? '',
      notes: row.notes ?? '',
      source: dataSource,
      createdAt: now,
      updatedAt: now,
    }));
    setStore((prev) => ({ ...prev, logs: [...added, ...prev.logs] }));
    show(`Imported ${added.length} ${dataSource} row(s).`);
    if (parsed.issues.length === 0) {
      setShowImport(false);
      setCsvText('');
    }
  };

  const approveForecastPlan = () => {
    if (!effectiveApprovedServings || effectiveApprovedServings <= 0) {
      show('Enter a valid positive serving count before approving.', 'error');
      return;
    }
    const recipe = recipes.find((r) => r.id === forecastRecipeId);
    const recipeName = recipe?.dish.name ?? forecastRecipeId;
    const expNum = expectedAttendance.trim() === '' ? null : Number(expectedAttendance);

    const plan: ApprovedForecastPlan = {
      id: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      targetDate,
      mealType: forecastMealType,
      recipeId: forecastRecipeId,
      recipeName,
      predictedConsumption: forecast.predictedConsumption,
      recommendedServings: forecast.recommendedServings,
      approvedServings: effectiveApprovedServings,
      bufferPct: forecast.bufferPct,
      expectedAttendance: expNum !== null && Number.isFinite(expNum) && expNum > 0 ? Math.round(expNum) : null,
      historicalCount: forecast.historicalCount,
      confidence: forecast.confidence,
      source: dataSource,
      notes: planNotes.trim(),
      approvedAt: new Date().toISOString(),
      approvedBy: userEmail?.trim() || 'Canteen Manager',
    };

    // Replace existing plan for same (targetDate, mealType, recipeId, source)
    setStore((prev) => ({
      ...prev,
      plans: [
        plan,
        ...prev.plans.filter(
          (p) =>
            !(
              p.source === plan.source &&
              p.targetDate === plan.targetDate &&
              p.mealType === plan.mealType &&
              p.recipeId === plan.recipeId
            ),
        ),
      ],
    }));

    // Connect directly to Module 3 Smart Recipe Cards serving calculator
    applyApprovedServingsToRecipeCards(forecastRecipeId, effectiveApprovedServings);
    setLastSentRecipe({ name: recipeName, servings: effectiveApprovedServings });
    setPlanNotes('');
    show(`Approved ${effectiveApprovedServings} servings for ${recipeName} & sent to Recipe Cards.`);
  };

  const sendPlanToRecipes = (plan: ApprovedForecastPlan) => {
    applyApprovedServingsToRecipeCards(plan.recipeId, plan.approvedServings);
    setLastSentRecipe({ name: plan.recipeName, servings: plan.approvedServings });
    show(`Sent ${plan.approvedServings} servings for ${plan.recipeName} to Recipe Cards.`);
  };

  const deletePlan = (id: string) => {
    setStore((prev) => ({ ...prev, plans: prev.plans.filter((p) => p.id !== id) }));
    show('Forecast plan removed.');
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Storage & data separation bar */}
      <div className="pp-card p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <Database size={18} className="text-leaf-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-ink">
              {dataSource === 'actual' ? 'Actual Pilot Records (local dev storage)' : 'Sample / Demo Records (isolated preview)'}
            </p>
            <p className="pp-fine">
              Stored in browser localStorage pending reviewed Supabase migration. Actual and sample records are never mixed in metrics, forecasts, or reports.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            className={`pp-chip ${dataSource === 'actual' ? 'pp-chip-on' : ''}`}
            onClick={() => {
              setDataSource('actual');
              setApprovedServingsInput('');
            }}
          >
            Actual pilot ({actualCount})
          </button>
          <button
            type="button"
            className={`pp-chip ${dataSource === 'sample' ? 'pp-chip-on' : ''}`}
            onClick={() => {
              setDataSource('sample');
              setApprovedServingsInput('');
            }}
          >
            Sample / demo ({sampleCount})
          </button>
          {sampleCount === 0 ? (
            <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs" onClick={loadSampleDemoData}>
              Load sample data (demo only)
            </button>
          ) : (
            <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs" onClick={clearSampleDemoData}>
              Clear sample data
            </button>
          )}
        </div>
      </div>

      {dataSource === 'sample' && (
        <Banner tone="warn">
          <b>Viewing illustrative SAMPLE / DEMO logs.</b> These figures are synthetic examples for exploring forecasts and charts — they are strictly isolated from actual pilot records and cannot be used to claim waste reduction or savings.
        </Banner>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <MetricCard
          label="Records"
          value={filteredLogs.length}
          sub={dataSource === 'sample' ? 'sample/demo logs' : 'actual pilot logs'}
        />
        <MetricCard
          label="Avg consumed"
          value={summary.avgConsumed !== null ? Math.round(summary.avgConsumed) : '—'}
          sub="servings / meal"
        />
        <MetricCard
          label="Unserved rate"
          value={summary.unservedRatePct !== null ? `${summary.unservedRatePct.toFixed(1)}%` : '—'}
          sub={`${summary.totalUnserved} portions (not assumed wasted)`}
          tone={summary.unservedRatePct !== null && summary.unservedRatePct > 15 ? 'warn' : 'default'}
        />
        <MetricCard
          label="Actual waste"
          value={summary.avgWasteG !== null ? `${summary.avgWasteG.toFixed(0)} g` : '—'}
          sub={`${summary.totalDiscardedKg.toFixed(2)} kg weighed total`}
          tone={summary.avgWasteG !== null && summary.avgWasteG > 25 ? 'bad' : 'default'}
        />
        <MetricCard
          label="Est. discarded cost"
          value={summary.estDiscardedCost !== null ? fmtRupeesExact(summary.estDiscardedCost) : '—'}
          sub={summary.costCount > 0 ? 'ref. weight est. (not measured loss)' : 'add cost/serving'}
        />
        <MetricCard
          label="Forecast MAE"
          value={accuracy.mae !== null ? `${accuracy.mae.toFixed(1)}` : '—'}
          sub={accuracy.matchedCount > 0 ? `across ${accuracy.matchedCount} matched plan(s)` : 'awaiting actuals'}
          tone={accuracy.mae !== null && accuracy.mae <= 10 ? 'good' : 'default'}
        />
      </div>

      {/* Filters & Log Actions */}
      <div className="pp-card p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`pp-chip ${mealFilter === 'all' ? 'pp-chip-on' : ''}`} onClick={() => setMealFilter('all')}>
              All meals
            </button>
            {MEAL_TYPES.map((m) => (
              <button key={m} type="button" className={`pp-chip capitalize ${mealFilter === m ? 'pp-chip-on' : ''}`} onClick={() => setMealFilter(m)}>
                {m}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              aria-label="Filter from date"
              className="pp-input !min-h-[38px] !py-1 text-xs w-36"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
            <span className="text-xs text-ink-soft">to</span>
            <input
              type="date"
              aria-label="Filter to date"
              className="pp-input !min-h-[38px] !py-1 text-xs w-36"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
            {(dateFrom || dateTo) && (
              <button type="button" className="text-xs font-semibold text-leaf-700 hover:underline" onClick={() => { setDateFrom(''); setDateTo(''); }}>
                Clear dates
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 justify-between pt-2 border-t border-line/70">
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-ink-soft font-semibold mr-1">Trend view:</span>
            {(['daily', 'weekly', 'monthly'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`px-2.5 py-1 rounded-lg font-semibold capitalize transition ${granularity === g ? 'bg-leaf-600 text-white' : 'bg-sand text-ink-soft hover:text-ink'}`}
              >
                {g}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" className="pp-btn-ghost !min-h-[40px]" onClick={() => { setImportIssues([]); setShowImport(true); }}>
              <Upload size={15} /> Import CSV
            </button>
            <button type="button" className="pp-btn-ghost !min-h-[40px]" onClick={handleExportCsv} disabled={filteredLogs.length === 0}>
              <Download size={15} /> Export CSV
            </button>
            <button type="button" className="pp-btn !min-h-[40px]" onClick={openNewForm}>
              <Plus size={16} /> Log meal
            </button>
          </div>
        </div>
      </div>

      {/* Add / Edit Meal Log Form */}
      {showForm && (
        <div className="pp-card p-5 border-2 border-leaf-200">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="font-bold flex items-center gap-2">
              <ClipboardList size={18} className="text-leaf-600" />
              {editingId ? 'Edit daily meal log' : `Record daily meal log (${dataSource === 'sample' ? 'Sample / Demo' : 'Actual Pilot'})`}
            </h3>
            <button type="button" className="text-xs font-semibold text-ink-soft hover:text-ink" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>

          {formErrors.length > 0 && (
            <div className="mb-3 rounded-xl bg-clay-50 border border-clay-200 p-3 text-xs text-clay-500">
              <b className="block mb-1">Please fix the following:</b>
              <ul className="list-disc pl-4 space-y-0.5">
                {formErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label>
              <span className="pp-label">Date</span>
              <input className="pp-input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            </label>
            <label>
              <span className="pp-label">Meal type</span>
              <select className="pp-input capitalize" value={form.mealType} onChange={(e) => setForm({ ...form, mealType: e.target.value as TrackerMealType })}>
                {MEAL_TYPES.map((m) => (
                  <option key={m} value={m} className="capitalize">
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="sm:col-span-2">
              <span className="pp-label">Recipe / dish</span>
              <select className="pp-input" value={form.recipeId} onChange={(e) => setForm({ ...form, recipeId: e.target.value })}>
                {recipes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.dish.name}
                  </option>
                ))}
                <option value="__custom__">Other dish (enter name)</option>
              </select>
            </label>
            {form.recipeId === '__custom__' && (
              <label className="sm:col-span-2">
                <span className="pp-label">Custom dish name</span>
                <input className="pp-input" value={form.customRecipeName} onChange={(e) => setForm({ ...form, customRecipeName: e.target.value })} placeholder="e.g. Millet khichdi" />
              </label>
            )}
            <label>
              <span className="pp-label">Servings prepared</span>
              <input className="pp-input" type="number" min={0} step={1} value={form.servingsPrepared} onChange={(e) => setForm({ ...form, servingsPrepared: e.target.value })} placeholder="e.g. 120" />
            </label>
            <label>
              <span className="pp-label">Servings consumed</span>
              <input className="pp-input" type="number" min={0} step={1} value={form.servingsConsumed} onChange={(e) => setForm({ ...form, servingsConsumed: e.target.value })} placeholder="e.g. 108" />
            </label>
            <label>
              <span className="pp-label">Actual discarded food (kg)</span>
              <input className="pp-input" type="number" min={0} step={0.1} value={form.discardedFoodKg} onChange={(e) => setForm({ ...form, discardedFoodKg: e.target.value })} placeholder="Weighed waste only" />
            </label>
            <label>
              <span className="pp-label">Est. cost / serving (Rs, optional)</span>
              <input className="pp-input" type="number" min={0} step={0.5} value={form.estimatedCostPerServing} onChange={(e) => setForm({ ...form, estimatedCostPerServing: e.target.value })} placeholder="e.g. 45" />
            </label>
            <label>
              <span className="pp-label">Attendance (optional)</span>
              <input className="pp-input" type="number" min={0} step={1} value={form.attendanceCount} onChange={(e) => setForm({ ...form, attendanceCount: e.target.value })} placeholder="Headcount" />
            </label>
            <label>
              <span className="pp-label">Event / context (optional)</span>
              <input className="pp-input" value={form.eventNote} onChange={(e) => setForm({ ...form, eventNote: e.target.value })} placeholder="e.g. Exam day, holiday" />
            </label>
            <label className="sm:col-span-2">
              <span className="pp-label">Notes (optional)</span>
              <input className="pp-input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="e.g. Leftovers shared for staff dinner" />
            </label>
          </div>

          {formPreview && (
            <div className="mt-3 rounded-xl bg-cream border border-line px-3.5 py-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs">
              <span>
                <b>Unserved portions:</b> {formPreview.unservedPortions} ({formPreview.unservedRatePct.toFixed(1)}%) — kept separate from waste
              </span>
              <span>
                <b>Waste / serving:</b> {formPreview.wastePerServingG.toFixed(1)} g
              </span>
              {formPreview.estimatedDiscardedCost !== null && (
                <span>
                  <b>Est. discarded value:</b> {fmtRupeesExact(formPreview.estimatedDiscardedCost)} (ref. {formPreview.portionWeightAssumptionKg} kg/serving)
                </span>
              )}
            </div>
          )}

          <p className="pp-fine mt-2">
            Unserved portions are automatically calculated as prepared minus consumed. Enter only weighed food actually discarded in kg — leftovers that are reused or redistributed are not food waste.
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" className="pp-btn" onClick={saveLog}>
              {editingId ? 'Update meal log' : 'Save meal log'}
            </button>
            <button type="button" className="pp-btn-ghost" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Demand Forecasting & Approval Workbench */}
      <section className="pp-card p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <span className="pp-eyebrow flex items-center gap-1.5 text-leaf-700">
              <Sparkles size={13} /> Transparent Demand Forecasting
            </span>
            <h2 className="text-lg font-extrabold text-ink mt-0.5">Forecast & Approve Next Meal Servings</h2>
            <p className="pp-fine mt-0.5">
              Recency-weighted moving average + damped day-of-week factor + adjustable buffer. Approved servings flow directly to Smart Recipe Cards (#/bank).
            </p>
          </div>
          <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold border capitalize ${CONFIDENCE_STYLE[forecast.confidence]}`}>
            Confidence: {forecast.confidence}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label>
            <span className="pp-label">Target date</span>
            <input className="pp-input" type="date" value={targetDate} onChange={(e) => { setTargetDate(e.target.value); setApprovedServingsInput(''); }} />
          </label>
          <label>
            <span className="pp-label">Meal type</span>
            <select className="pp-input capitalize" value={forecastMealType} onChange={(e) => { setForecastMealType(e.target.value as TrackerMealType); setApprovedServingsInput(''); }}>
              {MEAL_TYPES.map((m) => (
                <option key={m} value={m} className="capitalize">
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="lg:col-span-2">
            <span className="pp-label">Recipe / dish</span>
            <select className="pp-input" value={forecastRecipeId} onChange={(e) => { setForecastRecipeId(e.target.value); setApprovedServingsInput(''); }}>
              {recipes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.dish.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="pp-label">Prep buffer: {bufferPct}%</span>
            <input
              type="range"
              min={0}
              max={30}
              step={1}
              value={bufferPct}
              onChange={(e) => { setBufferPct(Number(e.target.value)); setApprovedServingsInput(''); }}
              className="w-full accent-leaf-600 mt-3"
              aria-label="Preparation safety buffer percentage"
            />
            <span className="pp-fine">0% – 30%</span>
          </label>
        </div>

        {/* Forecast readout */}
        <div className={`rounded-2xl border p-4 ${forecast.status === 'insufficient_data' ? 'bg-turm-50/70 border-turm-200' : 'bg-cream border-leaf-200'}`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex flex-col gap-1 max-w-xl">
              {forecast.status === 'insufficient_data' ? (
                <div className="flex items-center gap-2 text-turm-700 font-extrabold text-base">
                  <AlertTriangle size={18} />
                  <span>Insufficient historical data</span>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-leaf-700 font-extrabold text-base">
                  <TrendingUp size={18} />
                  <span>Recommended: {forecast.recommendedServings} servings</span>
                </div>
              )}
              <p className="text-xs text-ink-soft">
                Historical records used: <b className="text-ink">{forecast.historicalCount}</b> ({forecast.scope === 'none' ? `need ≥ ${MIN_FORECAST_RECORDS}` : forecast.scope === 'dish_specific' ? 'dish-specific' : 'meal-type fallback'})
                {forecast.predictedConsumption !== null && (
                  <>
                    {' '}· Predicted consumption: <b className="text-ink">{forecast.predictedConsumption}</b>
                  </>
                )}
                {forecast.backtestMae !== null && (
                  <>
                    {' '}· Rolling backtest MAE: <b className="text-ink">{forecast.backtestMae}</b>
                  </>
                )}
              </p>
              <ul className="mt-1.5 list-disc pl-4 space-y-0.5 text-xs text-ink-soft">
                {forecast.assumptions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-2.5 min-w-[230px]">
              {forecast.status === 'insufficient_data' && (
                <label>
                  <span className="pp-label">Expected attendance estimate</span>
                  <input
                    className="pp-input"
                    type="number"
                    min={1}
                    step={1}
                    value={expectedAttendance}
                    onChange={(e) => { setExpectedAttendance(e.target.value); setApprovedServingsInput(''); }}
                    placeholder="e.g. 120"
                  />
                </label>
              )}
              <label>
                <span className="pp-label">Approved servings (manager override)</span>
                <input
                  className="pp-input font-bold"
                  type="number"
                  min={1}
                  step={1}
                  value={approvedServingsInput !== '' ? approvedServingsInput : forecast.recommendedServings ?? ''}
                  onChange={(e) => setApprovedServingsInput(e.target.value)}
                  placeholder="Enter serving count"
                />
              </label>
              <input
                className="pp-input text-xs"
                value={planNotes}
                onChange={(e) => setPlanNotes(e.target.value)}
                placeholder="Optional approval note"
              />
              <button type="button" className="pp-btn justify-center" onClick={approveForecastPlan} disabled={!effectiveApprovedServings}>
                <CheckCircle2 size={16} /> Approve & Send to Recipe Cards
              </button>
              {lastSentRecipe && (
                <a
                  href="#/bank"
                  className="inline-flex items-center justify-center gap-1.5 text-xs font-bold text-leaf-700 hover:underline"
                >
                  Sent {lastSentRecipe.servings} srv ({lastSentRecipe.name}) — Open in Recipe Cards <ArrowRight size={13} />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Module 1 Inventory Projection */}
        {projectedRecipe && (
          <div className="rounded-xl border border-line bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <h3 className="text-sm font-bold text-ink">
                Projected Ingredient Availability ({effectiveApprovedServings} servings · {projectedRecipe.recipe.dish.name})
              </h3>
              <span className="text-xs font-semibold text-ink-soft">
                {projectedRecipe.shortageCount > 0 || projectedRecipe.outOfStockCount > 0 ? (
                  <span className="text-clay-500 font-bold">
                    {projectedRecipe.shortageCount + projectedRecipe.outOfStockCount} shortage(s) flagged
                  </span>
                ) : projectedRecipe.linkedIngredientCount > 0 ? (
                  <span className="text-leaf-700 font-bold">Stock sufficient for linked ingredients</span>
                ) : (
                  'No linked inventory records'
                )}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="text-left text-ink-soft border-b border-line">
                    <th className="py-1.5 pr-3">Ingredient</th>
                    <th className="py-1.5 pr-3 text-right">Needed (kg)</th>
                    <th className="py-1.5 pr-3 text-right">In stock (kg)</th>
                    <th className="py-1.5 pr-3 text-right">Shortage (kg)</th>
                    <th className="py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {projectedRecipe.lines.map((line) => (
                    <tr key={line.normalizedName} className="border-b border-line/50">
                      <td className="py-1.5 pr-3 font-medium text-ink">{line.displayName}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{line.requiredQtyKg.toFixed(2)}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{line.stockKg !== null ? line.stockKg.toFixed(2) : '—'}</td>
                      <td className={`py-1.5 pr-3 text-right tabular-nums font-semibold ${line.shortageKg && line.shortageKg > 0 ? 'text-clay-500' : 'text-ink-soft'}`}>
                        {line.shortageKg !== null && line.shortageKg > 0 ? line.shortageKg.toFixed(2) : '0.00'}
                      </td>
                      <td className="py-1.5">
                        {line.stockStatus === 'out_of_stock' ? (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-clay-50 text-clay-500">Out of stock</span>
                        ) : line.stockStatus === 'low' ? (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-turm-50 text-turm-700">Shortage</span>
                        ) : line.stockStatus === 'sufficient' ? (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-leaf-50 text-leaf-700">Sufficient</span>
                        ) : (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sand text-ink-soft">Unlinked</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="pp-fine mt-2">
              Pulled from Module 1 Ingredient Inventory without deducting stock automatically.
            </p>
          </div>
        )}

        {/* Approved Plans list */}
        {scopedPlans.length > 0 && (
          <div className="pt-2 border-t border-line/70">
            <h3 className="text-sm font-bold text-ink mb-2">Approved Forecast Plans ({scopedPlans.length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="text-left text-ink-soft border-b border-line">
                    <th className="py-1.5 pr-3">Target date</th>
                    <th className="py-1.5 pr-3">Meal</th>
                    <th className="py-1.5 pr-3">Dish</th>
                    <th className="py-1.5 pr-3 text-right">Predicted</th>
                    <th className="py-1.5 pr-3 text-right">Approved</th>
                    <th className="py-1.5 pr-3">Buffer</th>
                    <th className="py-1.5 pr-3">Confidence</th>
                    <th className="py-1.5 pr-3">Approved by</th>
                    <th className="py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {scopedPlans.map((plan) => (
                    <tr key={plan.id} className="border-b border-line/50">
                      <td className="py-1.5 pr-3 whitespace-nowrap">{plan.targetDate}</td>
                      <td className="py-1.5 pr-3 capitalize">{plan.mealType}</td>
                      <td className="py-1.5 pr-3 font-medium text-ink">{plan.recipeName}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{plan.predictedConsumption !== null ? plan.predictedConsumption.toFixed(1) : '—'}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums font-bold text-leaf-700">{plan.approvedServings}</td>
                      <td className="py-1.5 pr-3 tabular-nums">+{plan.bufferPct}%</td>
                      <td className="py-1.5 pr-3 capitalize">{plan.confidence}</td>
                      <td className="py-1.5 pr-3 truncate max-w-[140px]" title={plan.approvedBy}>{plan.approvedBy}</td>
                      <td className="py-1.5 whitespace-nowrap flex items-center gap-1 justify-end">
                        <button
                          type="button"
                          className="px-2 py-1 rounded-lg text-[11px] font-bold bg-leaf-50 text-leaf-700 hover:bg-leaf-100"
                          onClick={() => sendPlanToRecipes(plan)}
                          title="Apply servings to Smart Recipe Cards"
                        >
                          Send
                        </button>
                        <button
                          type="button"
                          className="p-1 rounded-lg text-clay-500 hover:bg-clay-50"
                          onClick={() => deletePlan(plan.id)}
                          aria-label="Delete approved plan"
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 5 Interactive Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="pp-card p-5">
          <h3 className="font-bold text-ink mb-3">Prepared vs Consumed ({granularity})</h3>
          <PreparedVsConsumedChart data={aggregates} />
        </div>
        <div className="pp-card p-5">
          <h3 className="font-bold text-ink mb-3">Actual Discarded Food Weight (kg · {granularity})</h3>
          <DiscardedWasteChart data={aggregates} />
        </div>
        <div className="pp-card p-5">
          <h3 className="font-bold text-ink mb-3">Demand Forecast vs Actual Consumption</h3>
          <ForecastVsActualChart comparisons={accuracy.comparisons} mae={accuracy.mae} />
        </div>
        <div className="pp-card p-5">
          <h3 className="font-bold text-ink mb-3">Waste per Serving (g prepared)</h3>
          <WastePerServingChart logs={filteredLogs} />
        </div>
        <div className="pp-card p-5">
          <h3 className="font-bold text-ink mb-3">Meal Popularity (avg consumed servings)</h3>
          <MealPopularityChart logs={filteredLogs} />
        </div>

        {/* PoshanVoice acceptance planning signal */}
        <div className="pp-card p-5 flex flex-col gap-3">
          <div>
            <h3 className="font-bold text-ink">PoshanVoice Acceptance Signal</h3>
            <p className="pp-fine mt-0.5">
              Qualitative planning signal only ({dataSource === 'sample' ? 'includes demo meals' : 'excludes demo meals'}). Ratings never apply an automatic numeric demand multiplier.
            </p>
          </div>
          {signalsLoading ? (
            <p className="text-xs text-ink-soft py-4">Loading feedback signals…</p>
          ) : signalsError ? (
            <p className="text-xs text-clay-500 py-4">{signalsError}</p>
          ) : signals.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line bg-cream/60 px-4 py-6 text-center text-xs text-ink-soft">
              No matching {dataSource === 'sample' ? '' : 'non-demo '}PoshanVoice feedback records found yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="text-left text-ink-soft border-b border-line">
                    <th className="py-1.5 pr-2">Meal</th>
                    <th className="py-1.5 pr-2 text-right">Taste</th>
                    <th className="py-1.5 pr-2 text-right">Choose again</th>
                    <th className="py-1.5 text-right">n</th>
                  </tr>
                </thead>
                <tbody>
                  {signals.slice(0, 6).map((s) => (
                    <tr key={s.mealId} className="border-b border-line/50">
                      <td className="py-1.5 pr-2">
                        <span className="font-medium text-ink">{s.title}</span>
                        <span className="block text-[10px] text-ink-soft capitalize">
                          {s.mealDate} · {s.mealType} {s.isDemo ? '· demo' : ''}
                        </span>
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{s.avgTaste.toFixed(1)}/5</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums font-semibold text-leaf-700">{s.wouldChooseAgainPct.toFixed(0)}%</td>
                      <td className="py-1.5 text-right tabular-nums text-ink-soft">{s.responseCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Daily Meal Log Table */}
      <section className="pp-card p-5 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="font-bold text-ink">
            Daily Meal Logs ({filteredLogs.length})
          </h3>
          <span className="pp-fine">
            Reference portion weights for cost estimates: breakfast {DEFAULT_PORTION_WEIGHT_KG.breakfast} kg, lunch/dinner {DEFAULT_PORTION_WEIGHT_KG.lunch} kg.
          </span>
        </div>

        {filteredLogs.length === 0 ? (
          <EmptyState
            icon={<Calendar size={34} />}
            title={dataSource === 'actual' ? 'No actual meal logs recorded yet' : 'No sample logs loaded'}
            body={
              dataSource === 'actual'
                ? 'Log your first daily meal or import a CSV to begin tracking unserved portions, actual discarded food, and demand forecasts. You can also load isolated sample data to preview the charts.'
                : 'Click "Load sample data (demo only)" above to preview illustrative charts and forecasts.'
            }
          />
        ) : (
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-xs text-ink-soft border-b border-line">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Meal</th>
                <th className="py-2 pr-3">Dish</th>
                <th className="py-2 pr-3 text-right">Prep</th>
                <th className="py-2 pr-3 text-right">Consumed</th>
                <th className="py-2 pr-3 text-right">Unserved</th>
                <th className="py-2 pr-3 text-right">Discarded (kg)</th>
                <th className="py-2 pr-3 text-right">Waste g/srv</th>
                <th className="py-2 pr-3 text-right">Est. waste Rs</th>
                <th className="py-2 pr-3">Source</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {filteredLogs.map((row) => {
                const m = computeLogMetrics(row);
                return (
                  <tr key={row.id} className="border-b border-line/60">
                    <td className="py-2 pr-3 whitespace-nowrap tabular-nums text-xs">{row.date}</td>
                    <td className="py-2 pr-3 capitalize text-xs">{row.mealType}</td>
                    <td className="py-2 pr-3">
                      <span className="font-medium text-ink text-xs">{row.recipeName}</span>
                      {(row.eventNote || row.notes) && (
                        <span className="block pp-fine max-w-[200px] truncate" title={[row.eventNote, row.notes].filter(Boolean).join(' · ')}>
                          {[row.eventNote, row.notes].filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-xs">{row.servingsPrepared}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-xs font-semibold">{row.servingsConsumed}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-xs">
                      {m.unservedPortions} <span className="text-ink-soft">({m.unservedRatePct.toFixed(0)}%)</span>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-xs text-clay-500 font-semibold">{row.discardedFoodKg.toFixed(2)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-xs">{m.wastePerServingG.toFixed(1)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-xs">
                      {m.estimatedDiscardedCost !== null ? fmtRupeesExact(m.estimatedDiscardedCost) : '—'}
                    </td>
                    <td className="py-2 pr-3">
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${row.source === 'sample' ? 'bg-turm-100 text-turm-700' : 'bg-leaf-100 text-leaf-700'}`}>
                        {row.source === 'sample' ? 'Sample' : 'Actual'}
                      </span>
                    </td>
                    <td className="py-2 whitespace-nowrap flex items-center gap-1 justify-end">
                      <button type="button" className="p-1.5 rounded-lg text-ink-soft hover:bg-sand" onClick={() => openEditForm(row)} aria-label="Edit meal log">
                        <Pencil size={14} />
                      </button>
                      <button type="button" className="p-1.5 rounded-lg text-clay-500 hover:bg-clay-50" onClick={() => deleteLog(row.id)} aria-label="Delete meal log">
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {/* Module 6 Monthly Snapshot Preview */}
      <section className="pp-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="pp-eyebrow text-leaf-700">Prepared for Module 6: Monthly Impact Report</span>
            <h3 className="font-bold text-ink">Monthly Aggregation Snapshot ({monthlySnapshot.monthKey})</h3>
          </div>
          <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-sand text-ink-soft capitalize">
            {monthlySnapshot.source} source
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 text-xs">
          <div className="rounded-xl bg-cream border border-line p-3">
            <span className="text-ink-soft block">Logged meals</span>
            <b className="text-base text-ink tabular-nums">{monthlySnapshot.recordCount}</b>
          </div>
          <div className="rounded-xl bg-cream border border-line p-3">
            <span className="text-ink-soft block">Unserved rate</span>
            <b className="text-base text-ink tabular-nums">{monthlySnapshot.unservedRatePct.toFixed(1)}%</b>
          </div>
          <div className="rounded-xl bg-cream border border-line p-3">
            <span className="text-ink-soft block">Actual discarded food</span>
            <b className="text-base text-ink tabular-nums">{monthlySnapshot.discardedFoodKg.toFixed(2)} kg</b>
          </div>
          <div className="rounded-xl bg-cream border border-line p-3">
            <span className="text-ink-soft block">Forecast MAE</span>
            <b className="text-base text-ink tabular-nums">{monthlySnapshot.forecastMae !== null ? monthlySnapshot.forecastMae.toFixed(1) : '—'}</b>
          </div>
        </div>
        <p className="pp-fine mt-3">
          <b>Verification status:</b> {monthlySnapshot.claimNote}
        </p>
      </section>

      {/* CSV Import Modal */}
      {showImport && (
        <Modal title={`Import Meal Logs CSV (${dataSource})`} onClose={() => setShowImport(false)}>
          <div className="flex flex-col gap-3">
            <p className="pp-fine">
              Required headers: <code>date,meal_type,recipe_name,servings_prepared,servings_consumed,discarded_food_kg</code>. Optional: <code>estimated_cost_per_serving,attendance_count,event_note,notes</code>. Duplicate date + meal type + dish rows are skipped.
            </p>
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => handleImportFile(e.target.files?.[0] ?? null)}
              />
              <button type="button" className="pp-btn-ghost" onClick={() => fileRef.current?.click()}>
                <FileSpreadsheet size={16} /> Choose CSV file
              </button>
            </div>
            <textarea
              className="pp-input min-h-[160px] font-mono text-xs"
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={'date,meal_type,recipe_name,servings_prepared,servings_consumed,discarded_food_kg,estimated_cost_per_serving\n2026-12-30,lunch,Rice + sambar meals,120,110,1.8,48'}
            />
            {importIssues.length > 0 && (
              <div className="rounded-xl bg-turm-50 border border-turm-200 p-3 text-xs text-ink">
                <b className="block mb-1">Import notes / skipped rows:</b>
                <ul className="list-disc pl-4 space-y-0.5 max-h-32 overflow-y-auto">
                  {importIssues.map((iss, i) => (
                    <li key={`${i}-${iss}`}>{iss}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <button type="button" className="pp-btn-ghost" onClick={() => setShowImport(false)}>
                Close
              </button>
              <button type="button" className="pp-btn" onClick={runCsvImport} disabled={!csvText.trim()}>
                Import valid rows
              </button>
            </div>
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}
