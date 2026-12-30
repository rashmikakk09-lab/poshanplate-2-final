import { useSharedMarketPrices } from '@/lib/useSharedMarketPrices';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Eye,
  RotateCcw,
  SearchX,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  DEMO_SCENARIOS,
  buildSimulatedInventory,
  createDemoApproval,
  createDemoRecipes,
  evaluateDemoSubstitutions,
  loadDemoApprovals,
  saveDemoApprovals,
  type DemoApprovedWeeklySubstitution,
  type DemoScenario,
  type DemoSimulationOverrides,
} from '@/lib/substitutionsDemo';
import {
  DATA_SOURCE_LABELS,
  getEffectivePrice,
  ingredientRepository,
  type IngredientRecord,
  type PriceDataSource,
} from '@/lib/ingredients';
import {
  PROFILES,
  WEIGHTS,
  avgOf,
  fmt1,
  menuScore,
  scoreFull,
  shareOfTarget,
  type Dish,
  type Profile,
  type WeightSet,
} from '@/lib/scoring';
import {
  ROLE_TAG_LABELS,
  createWeeklyApproval,
  evaluateSubstitutions,
  getAlertIngredients,
  getCurrentWeekPeriod,
  loadSubstitutionStore,
  mergeAuthorisedDatasetNutrition,
  normalizeAllergenList,
  reevaluateApprovals,
  saveSubstitutionStore,
  type AllergenStatus,
  type ApprovedWeeklySubstitution,
  type DietaryTag,
  type EvaluatedCandidate,
  type SubstitutionMetadataStore,
  type SubstitutionRecipe,
} from '@/lib/substitutions';
import { computeNutritionDatasetSummary, loadNutritionDatasetStore } from '@/lib/nutritionDataset';
import {
  applyMarketRefToIngredients,
  computeMarketPriceSummary,
  getMarketReferencesForIngredient,
} from '@/lib/marketPrices';
import { recalculateMenuDishCosts } from '@/lib/nutritionCostService';
import { fmtRupeesExact } from '@/lib/smartRecipes';
import {
  Banner,
  Modal,
  NutrientBar,
  ScoreDial,
  ScoreDialDark,
  Spinner,
  Toast,
  useToast,
} from '@/components/ui';

interface Props {
  menu: Dish[];
  profile: Profile;
  setProfile: (p: Profile) => void;
  weights: WeightSet;
  setWeights: (w: WeightSet) => void;
  userEmail: string;
}

const SOURCE_BADGE: Record<PriceDataSource, string> = {
  live: 'bg-leaf-100 text-leaf-700',
  cached: 'bg-sand text-ink-soft',
  manual: 'bg-blue-50 text-blue-800',
  sample: 'bg-turm-100 text-turm-700',
};

function fmtNum(n: number, decimals = 1): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(decimals);
}

/**
 * Round 3 Module 2: Nutrition-First Smart Ingredient Substitution Engine.
 * Reference UI: public/assets/aistudio/swaps_smart_substitution_engine_59932e4d.html
 *
 * Strictly enforces all 5 mandatory rules before recommending or approving a swap:
 *   1. Strictly higher Poshan Score v3
 *   2. Strictly lower total recipe cost
 *   3. Sufficient ingredient stock
 *   4. Recipe compatibility, dietary restrictions & verified allergens
 *   5. Verified nutritional comparison data
 */
export function SwapsEngine({ menu, profile, setProfile, weights, setWeights, userEmail }: Props) {
  const [ingredients, setIngredients] = useState<IngredientRecord[] | null>(null);
  const [store, setStore] = useState<SubstitutionMetadataStore>(() => loadSubstitutionStore());
  const nutritionStore = useMemo(() => loadNutritionDatasetStore(), []);
  const nutritionSummary = useMemo(() => computeNutritionDatasetSummary(nutritionStore), [nutritionStore]);
  const { store: marketStore, error: marketError } = useSharedMarketPrices();
  const marketSummary = useMemo(() => computeMarketPriceSummary(marketStore), [marketStore]);
  const operationalIngredients = useMemo(
    () => (ingredients ? applyMarketRefToIngredients(ingredients, marketStore).updatedIngredients : null),
    [ingredients, marketStore],
  );
  const effectiveMetadata = useMemo(
    () => mergeAuthorisedDatasetNutrition(store, nutritionStore, 'raw'),
    [store, nutritionStore],
  );
  const [selectedIng, setSelectedIng] = useState<string>('');
  const [selectedRecipeId, setSelectedRecipeId] = useState<string>('');
  const [servings, setServings] = useState<number>(200);
  const [pickedAlt, setPickedAlt] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null);
  const { toast, show } = useToast();

  // Mode selection: 'demo' vs 'verified'
  const [engineMode, setEngineMode] = useState<'demo' | 'verified'>('demo');

  // Demonstration Mode state (strictly isolated from operational storage & reports)
  const [activeScenarioId, setActiveScenarioId] = useState<string>(DEMO_SCENARIOS[0].id);
  const activeScenario = useMemo(
    () => DEMO_SCENARIOS.find((s) => s.id === activeScenarioId) ?? DEMO_SCENARIOS[0],
    [activeScenarioId],
  );
  const [simOverrides, setSimOverrides] = useState<Record<string, DemoSimulationOverrides>>(
    () => ({ ...DEMO_SCENARIOS[0].overrides }),
  );
  const [demoTargetIng, setDemoTargetIng] = useState<string>(DEMO_SCENARIOS[0].targetIngredientNormalizedName);
  const [demoRecipeId, setDemoRecipeId] = useState<string>(DEMO_SCENARIOS[0].recipeId);
  const [demoServings, setDemoServings] = useState<number>(DEMO_SCENARIOS[0].defaultServings);
  const [demoPickedAlt, setDemoPickedAlt] = useState<string | null>(null);
  const [demoShowPreview, setDemoShowPreview] = useState(false);
  const [demoShowAudit, setDemoShowAudit] = useState(false);
  const [demoApprovals, setDemoApprovals] = useState<DemoApprovedWeeklySubstitution[]>(() => loadDemoApprovals());

  const demoRecipes = useMemo(() => createDemoRecipes(), []);
  const activeDemoRecipe = useMemo(
    () => demoRecipes.find((r) => r.id === demoRecipeId) ?? demoRecipes[0],
    [demoRecipes, demoRecipeId],
  );

  const simulatedInventory = useMemo(
    () => buildSimulatedInventory(ingredients ?? undefined, simOverrides),
    [ingredients, simOverrides],
  );

  const demoEvaluation = useMemo(() => {
    if (!activeDemoRecipe || !demoTargetIng) return null;
    return evaluateDemoSubstitutions({
      simulatedIngredients: simulatedInventory,
      originalNormalizedName: demoTargetIng,
      recipe: activeDemoRecipe,
      profile,
      weights,
      servingsScaled: demoServings,
    });
  }, [simulatedInventory, demoTargetIng, activeDemoRecipe, profile, weights, demoServings]);

  const activeDemoCandidate: EvaluatedCandidate | null = useMemo(() => {
    if (!demoEvaluation || demoEvaluation.eligibleCandidates.length === 0) return null;
    if (demoPickedAlt) {
      const found = demoEvaluation.eligibleCandidates.find(
        (c) => c.ingredient.normalizedName === demoPickedAlt,
      );
      if (found) return found;
    }
    return demoEvaluation.recommended;
  }, [demoEvaluation, demoPickedAlt]);

  const handleSelectScenario = (sc: DemoScenario) => {
    setActiveScenarioId(sc.id);
    setSimOverrides({ ...sc.overrides });
    setDemoTargetIng(sc.targetIngredientNormalizedName);
    setDemoRecipeId(sc.recipeId);
    setDemoServings(sc.defaultServings);
    setDemoPickedAlt(null);
    setDemoShowPreview(false);
    setBanner({
      tone: 'info',
      text: `Loaded ${sc.title}. ${sc.learningPoint}`,
    });
  };

  const updateSimOverride = (ingNorm: string, patch: Partial<DemoSimulationOverrides>) => {
    setSimOverrides((prev) => ({
      ...prev,
      [ingNorm]: {
        ...prev[ingNorm],
        ...patch,
      },
    }));
  };

  const resetSimOverrides = () => {
    setSimOverrides({ ...activeScenario.overrides });
    show('Simulation reset to scenario baseline.');
  };

  const handleApproveDemo = () => {
    if (!demoEvaluation || !activeDemoCandidate) {
      setBanner({
        tone: 'error',
        text: 'Demonstration approval blocked: candidate does not satisfy all demonstration conditions.',
      });
      return;
    }
    try {
      const record = createDemoApproval(demoEvaluation, activeDemoCandidate, userEmail);
      const next = [
        record,
        ...demoApprovals.filter(
          (a) =>
            !(
              a.status === 'active' &&
              a.recipeId === record.recipeId &&
              a.originalNormalizedName === record.originalNormalizedName
            ),
        ),
      ];
      setDemoApprovals(next);
      saveDemoApprovals(next);
      setDemoShowPreview(false);
      setBanner({
        tone: 'info',
        text: `[Demonstration Mode Approval] Active for ${record.validFrom} to ${record.validUntil}: ${record.replacementName} replaces ${record.originalName} in ${record.dishName}. Real inventory, recipes, and pilot reports were NOT modified.`,
      });
      show('Demonstration substitution approved.');
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Demonstration approval blocked.',
      });
    }
  };

  const handleUndoDemo = (approvalId: string) => {
    const next = demoApprovals.map((a) => (a.id === approvalId ? { ...a, status: 'undone' as const } : a));
    setDemoApprovals(next);
    saveDemoApprovals(next);
    setBanner({
      tone: 'warn',
      text: 'Demonstration substitution undone.',
    });
    show('Demonstration substitution undone.');
  };

  // Load current inventory snapshot from Module 1's shared IngredientRepository
  useEffect(() => {
    let alive = true;
    ingredientRepository
      .list()
      .then((list) => {
        if (!alive) return;
        setIngredients(list);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setIngredients([]);
        setBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Could not load ingredient inventory.',
        });
      });
    return () => {
      alive = false;
    };
  }, []);

  const persistStore = (next: SubstitutionMetadataStore) => {
    setStore(next);
    saveSubstitutionStore(next);
  };

  // Detect expensive & low-stock ingredients automatically (Verified Operations Mode only)
  const alertItems = useMemo(
    () => (operationalIngredients ? getAlertIngredients(operationalIngredients) : []),
    [operationalIngredients],
  );

  // All selectable ingredients (alerted first, then any mapped recipe ingredient)
  const triggerOptions = useMemo(() => {
    if (!operationalIngredients) return [];
    const alertNorms = new Set(alertItems.map((a) => a.normalizedName));
    const recipeNorms = new Set(store.recipes.flatMap((r) => r.lines.map((l) => l.normalizedName)));
    const ordered: { normalizedName: string; label: string; isAlert: boolean }[] = [];

    for (const a of alertItems) {
      const tags: string[] = [];
      if (a.isPriceSpike && a.priceChangePct !== null) tags.push(`Price +${Math.round(a.priceChangePct)}%`);
      if (a.isLowStock) tags.push('Low stock');
      ordered.push({
        normalizedName: a.normalizedName,
        label: `${a.name} (${tags.join(' · ')})`,
        isAlert: true,
      });
    }
    for (const ing of operationalIngredients) {
      if (alertNorms.has(ing.normalizedName)) continue;
      if (recipeNorms.has(ing.normalizedName)) {
        ordered.push({
          normalizedName: ing.normalizedName,
          label: `${ing.name} (In recipe — manual review)`,
          isAlert: false,
        });
      }
    }
    return ordered;
  }, [operationalIngredients, alertItems, store.recipes]);

  // Auto-select first alerted ingredient
  useEffect(() => {
    if (triggerOptions.length === 0) return;
    if (!selectedIng || !triggerOptions.some((o) => o.normalizedName === selectedIng)) {
      setSelectedIng(triggerOptions[0].normalizedName);
    }
  }, [triggerOptions, selectedIng]);

  // Recipes containing the selected ingredient
  const matchingRecipes = useMemo(
    () => store.recipes.filter((r) => r.lines.some((l) => l.normalizedName === selectedIng)),
    [store.recipes, selectedIng],
  );

  // Auto-select first matching recipe
  useEffect(() => {
    if (matchingRecipes.length === 0) {
      setSelectedRecipeId('');
      return;
    }
    if (!matchingRecipes.some((r) => r.id === selectedRecipeId)) {
      const first = matchingRecipes[0];
      setSelectedRecipeId(first.id);
      setServings(first.defaultServingsPerDay);
    }
  }, [matchingRecipes, selectedRecipeId]);

  const activeRecipe: SubstitutionRecipe | null = useMemo(
    () => matchingRecipes.find((r) => r.id === selectedRecipeId) ?? null,
    [matchingRecipes, selectedRecipeId],
  );

  // Run nutrition-first evaluation (Verified Operations Mode with purchase > wholesale > retail)
  const evaluation = useMemo(() => {
    if (!operationalIngredients || !activeRecipe || !selectedIng) return null;
    return evaluateSubstitutions({
      ingredients: operationalIngredients,
      originalNormalizedName: selectedIng,
      recipe: activeRecipe,
      metadata: effectiveMetadata,
      profile,
      weights,
      servingsScaled: servings,
      marketStore,
    });
  }, [operationalIngredients, activeRecipe, selectedIng, effectiveMetadata, profile, weights, servings, marketStore]);

  // Picked candidate (must be eligible to be recommended)
  const activeCandidate: EvaluatedCandidate | null = useMemo(() => {
    if (!evaluation || evaluation.eligibleCandidates.length === 0) return null;
    if (pickedAlt) {
      const found = evaluation.eligibleCandidates.find((c) => c.ingredient.normalizedName === pickedAlt);
      if (found) return found;
    }
    return evaluation.recommended;
  }, [evaluation, pickedAlt]);

  // Re-evaluate all weekly approvals against current inventory/market refs/metadata
  const liveApprovals = useMemo(() => {
    if (!operationalIngredients) return store.approvals;
    return reevaluateApprovals(
      store.approvals,
      operationalIngredients,
      effectiveMetadata,
      profile,
      weights,
      new Date(),
      marketStore,
    );
  }, [store.approvals, effectiveMetadata, operationalIngredients, profile, weights, marketStore]);

  const activeWeekApprovals = useMemo(
    () => liveApprovals.filter((a) => a.status !== 'undone'),
    [liveApprovals],
  );

  const currentScore = useMemo(() => menuScore(menu, profile, weights), [menu, profile, weights]);
  const weekPeriod = useMemo(() => getCurrentWeekPeriod(), []);

  const recalculatedMenu = useMemo(
    () => recalculateMenuDishCosts(menu, operationalIngredients ?? [], marketStore),
    [menu, operationalIngredients, marketStore],
  );
  const recalculatedCostById = useMemo(
    () => new Map(recalculatedMenu.map((s) => [s.dish.id, s])),
    [recalculatedMenu],
  );
  const avgAdjustedPlateCost = useMemo(
    () => avgOf(recalculatedMenu.map((s) => s.dish), 'cost'),
    [recalculatedMenu],
  );

  // Dish alert counts for preserved menu grid
  const dishAlertCounts = useMemo(() => {
    const map = new Map<string, number>();
    const alertNorms = new Set(alertItems.map((a) => a.normalizedName));
    for (const recipe of store.recipes) {
      const hits = recipe.lines.filter((l) => alertNorms.has(l.normalizedName)).length;
      if (hits > 0) map.set(recipe.dishId, (map.get(recipe.dishId) ?? 0) + hits);
    }
    return map;
  }, [alertItems, store.recipes]);

  const handleApprove = () => {
    if (!evaluation || !activeCandidate) {
      setBanner({
        tone: 'error',
        text: 'Approval blocked: no alternative currently satisfies all 5 mandatory nutrition-first conditions.',
      });
      return;
    }
    try {
      const record = createWeeklyApproval(evaluation, activeCandidate, userEmail);
      const next: SubstitutionMetadataStore = {
        ...store,
        approvals: [
          record,
          ...store.approvals.filter(
            (a) =>
              !(
                a.status === 'active' &&
                a.recipeId === record.recipeId &&
                a.originalNormalizedName === record.originalNormalizedName
              ),
          ),
        ],
      };
      persistStore(next);
      setShowPreview(false);
      setBanner({
        tone: 'info',
        text: `Approved for week ${record.validFrom} to ${record.validUntil}: ${record.replacementName} replaces ${record.originalName} in ${record.dishName}. Original recipe and inventory stock were NOT modified.`,
      });
      show('Weekly substitution approved.');
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Approval blocked.',
      });
    }
  };

  const handleUndo = (approval: ApprovedWeeklySubstitution) => {
    const next: SubstitutionMetadataStore = {
      ...store,
      approvals: store.approvals.map((a) => (a.id === approval.id ? { ...a, status: 'undone' } : a)),
    };
    persistStore(next);
    setBanner({
      tone: 'warn',
      text: `Undid weekly substitution for ${approval.originalName} in ${approval.dishName}. Keeping the original ingredient.`,
    });
    show('Substitution undone.');
  };

  const handleReject = () => {
    if (!evaluation) return;
    setShowPreview(false);
    setBanner({
      tone: 'warn',
      text: `Kept original ingredient (${evaluation.originalIngredient.name}). No changes made to recipes or inventory.`,
    });
  };

  if (ingredients === null) {
    return <Spinner label="Loading inventory for substitution analysis…" />;
  }

  const origPriceInfo = (() => {
    const rec = (operationalIngredients ?? ingredients).find((i) => i.normalizedName === selectedIng);
    return rec ? getEffectivePrice(rec) : { pricePerKg: null, basis: null };
  })();

  return (
    <div className="flex flex-col gap-5">
      {marketError && <Banner tone="warn">Shared prices unavailable: {marketError}. Showing dated bundled references only.</Banner>}
      {/* Honesty / storage mode notice */}
      <Banner tone="warn">
        <b className="inline-flex items-center gap-1.5">
          <Database size={14} className="text-turm-700" /> Nutrition-first · Local dev storage.
        </b>{' '}
        Verified nutrition profiles, compatibility tags, and weekly approvals are stored in this browser (<code>localStorage</code>) and linked live to Module 1&apos;s ingredient inventory. Market refs: {marketSummary.wholesaleRecordCount} wholesale · {marketSummary.retailRecordCount} retail · {marketSummary.byStatus.live} live · {marketSummary.reportingDatesCount} reporting dates (canteen purchase prices always take priority; dated govt snapshots are never labelled Live). Original recipes and stock counts are never automatically modified.
      </Banner>

      {/* Menu Score Hero */}
      <section className="pp-hero-forest rounded-3xl p-5 sm:p-6 text-white">
        <div className="flex items-center gap-4 flex-wrap">
          <ScoreDialDark value={currentScore} size={92} />
          <div>
            <span className="text-[11px] uppercase tracking-[0.07em] font-bold text-turm-200/95">
              Menu Poshan Score · {menu.length} dishes · Week {weekPeriod.label}
            </span>
            <p className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight pp-tabular">
              {fmt1(currentScore)}<span className="text-base font-medium opacity-75"> / 100</span>
            </p>
            <p className="text-[13px] opacity-90 mt-0.5 pp-tabular">
              Avg plate {fmtRupeesExact(avgAdjustedPlateCost)} · {alertItems.length} ingredient alert{alertItems.length === 1 ? '' : 's'} detected in inventory
            </p>
          </div>
        </div>
        <div className="mt-3">
          <NutrientBar onDark label="Protein, avg share of target" pct={shareOfTarget(menu, 'protein', profile)} unit="g" amount={avgOf(menu, 'protein')} />
          <NutrientBar onDark label="Iron" pct={shareOfTarget(menu, 'iron', profile)} unit="mg" amount={avgOf(menu, 'iron')} />
          <NutrientBar onDark label="Fibre" pct={shareOfTarget(menu, 'fibre', profile)} unit="g" amount={avgOf(menu, 'fibre')} />
        </div>
      </section>

      {/* Existing Profile & Priority controls */}
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="pp-card p-4">
          <span className="pp-label flex items-center gap-1.5"><SlidersHorizontal size={13} /> Who eats here</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(PROFILES) as Profile[]).map((k) => (
              <button key={k} type="button" className={`pp-chip !min-h-[40px] text-xs ${profile === k ? 'pp-chip-on' : ''}`} aria-pressed={profile === k} onClick={() => setProfile(k)}>
                {PROFILES[k].label}
              </button>
            ))}
          </div>
        </div>
        <div className="pp-card p-4">
          <span className="pp-label flex items-center gap-1.5"><SlidersHorizontal size={13} /> What matters most</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(WEIGHTS) as WeightSet[]).map((k) => (
              <button key={k} type="button" className={`pp-chip !min-h-[40px] text-xs ${weights === k ? 'pp-chip-on' : ''}`} aria-pressed={weights === k} onClick={() => setWeights(k)}>
                {WEIGHTS[k].label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Mode Switcher: Demonstration Mode vs Verified Operations Mode */}
      <div className="pp-card p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-gradient-to-r from-white via-white to-sand/40">
        <div>
          <div className="flex items-center gap-2">
            <span className="pp-eyebrow text-ink">Substitution Engine Mode</span>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider ${
                engineMode === 'demo'
                  ? 'bg-turm-100 text-turm-700 border border-turm-300'
                  : 'bg-leaf-100 text-leaf-700 border border-leaf-300'
              }`}
            >
              {engineMode === 'demo' ? 'Demonstration Mode (Modelled)' : 'Verified Operations'}
            </span>
          </div>
          <p className="pp-fine mt-0.5">
            {engineMode === 'demo'
              ? 'Interactive simulation with modelled nutrition, editable prices, shortage tests, and isolated demo approvals.'
              : 'Institutional operations mode: enforces all 5 mandatory gates, verified ICMR-NIN dataset records, and canteen actual purchase rates.'}
          </p>
        </div>
        <div className="inline-flex rounded-xl p-1 bg-sand/60 border border-line shrink-0">
          <button
            type="button"
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition ${
              engineMode === 'demo'
                ? 'bg-leaf-600 text-white shadow-sm'
                : 'text-ink-soft hover:text-ink hover:bg-white/60'
            }`}
            onClick={() => {
              setEngineMode('demo');
              setBanner({
                tone: 'info',
                text: 'Demonstration Mode active. Uses modelled nutrition and simulated inventory. Real inventory, official recipes, and pilot reports are strictly untouched.',
              });
            }}
          >
            <Sparkles size={14} /> Demonstration Mode
          </button>
          <button
            type="button"
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition ${
              engineMode === 'verified'
                ? 'bg-leaf-600 text-white shadow-sm'
                : 'text-ink-soft hover:text-ink hover:bg-white/60'
            }`}
            onClick={() => {
              setEngineMode('verified');
              setBanner({
                tone: 'info',
                text: 'Verified Operations Mode active. Enforcing all 5 mandatory institutional gates, verified nutrition dataset, and canteen purchase prices.',
              });
            }}
          >
            <ShieldCheck size={14} /> Verified Operations
          </button>
        </div>
      </div>

      {engineMode === 'demo' ? (
        /* =========================================================================
         * DEMONSTRATION MODE WORKSPACE
         * ========================================================================= */
        <>
          <section aria-labelledby="demo-alt-heading" className="pp-card p-4 sm:p-5 flex flex-col gap-4">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 id="demo-alt-heading" className="text-xl font-extrabold tracking-tight text-ink flex items-center gap-2">
                    <Sparkles size={20} className="text-turm-500" /> Smart Alternatives (Demonstration Mode)
                  </h2>
                  <span className="px-2.5 py-0.5 rounded-full bg-turm-100 text-turm-700 text-[11px] font-bold">
                    Modelled Nutrition &amp; Simulation Sandbox
                  </span>
                </div>
                <p className="pp-fine mt-1 max-w-2xl">
                  Simulate ingredient price spikes, inventory shortages, allergen constraints, and culinary compatibility with modelled nutrition estimates. Real canteen records and official reports are never changed.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  className="pp-btn-ghost !min-h-[38px] !px-3 text-xs"
                  onClick={resetSimOverrides}
                  title="Reset all prices and stock to scenario baseline"
                >
                  <RotateCcw size={13} /> Reset simulation
                </button>
              </div>
            </div>

            {/* Test Scenarios Selector */}
            <div className="flex flex-col gap-2 bg-[#fdfaf3] border border-turm-200/80 rounded-xl p-3.5">
              <span className="pp-eyebrow text-turm-700 flex items-center gap-1.5">
                <Sparkles size={13} /> Pre-configured Demonstration Scenarios
              </span>
              <div className="flex flex-wrap gap-2 pt-1">
                {DEMO_SCENARIOS.map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => handleSelectScenario(sc)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                      activeScenarioId === sc.id
                        ? 'bg-leaf-600 text-white border-leaf-600 shadow-sm'
                        : 'bg-white text-ink-soft border-line hover:border-leaf-300'
                    }`}
                  >
                    {sc.shortLabel}
                  </button>
                ))}
              </div>

              {/* Active Scenario Card */}
              <div className="mt-2 pt-2.5 border-t border-line/70 flex flex-col gap-1 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <b className="text-ink font-display text-sm">{activeScenario.title}</b>
                  <span className="px-2 py-0.5 rounded-full bg-turm-100 text-turm-700 text-[10px] font-bold">
                    {activeScenario.badge}
                  </span>
                </div>
                <p className="text-ink-soft leading-relaxed">{activeScenario.description}</p>
                <p className="text-leaf-700 font-semibold mt-0.5">
                  <b>Learning Point:</b> {activeScenario.learningPoint}
                </p>
              </div>
            </div>

            {/* Manager Interactive Simulation Controls */}
            <div className="rounded-xl border border-line bg-[#faf6ea] p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="pp-eyebrow text-ink flex items-center gap-1.5">
                  <SlidersHorizontal size={13} /> Manager Simulation Controls (Dynamic Overrides)
                </span>
                <span className="text-[11px] font-semibold text-ink-soft">
                  Move sliders to test price surge and shortage thresholds
                </span>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 pt-1">
                {/* Target Ingredient Price */}
                <div className="bg-white p-3 rounded-xl border border-line flex flex-col gap-1.5">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-bold text-clay-600">Original Price (₹/kg)</span>
                    <span className="font-extrabold tabular-nums text-clay-700">
                      ₹{simOverrides[demoTargetIng]?.pricePerKg ?? 168}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={280}
                    step={5}
                    value={simOverrides[demoTargetIng]?.pricePerKg ?? 168}
                    onChange={(e) => updateSimOverride(demoTargetIng, { pricePerKg: Number(e.target.value) })}
                    className="w-full accent-clay-500 cursor-pointer"
                    aria-label="Target ingredient price slider"
                  />
                  <span className="text-[10px] text-ink-soft">Simulate Toor Dal price spike</span>
                </div>

                {/* Target Ingredient Stock */}
                <div className="bg-white p-3 rounded-xl border border-line flex flex-col gap-1.5">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-bold text-clay-600">Original Stock (kg)</span>
                    <span className="font-extrabold tabular-nums text-clay-700">
                      {simOverrides[demoTargetIng]?.stockKg ?? 10} kg
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={simOverrides[demoTargetIng]?.stockKg ?? 10}
                    onChange={(e) => updateSimOverride(demoTargetIng, { stockKg: Number(e.target.value) })}
                    className="w-full accent-clay-500 cursor-pointer"
                    aria-label="Target ingredient stock slider"
                  />
                  <span className="text-[10px] text-ink-soft">Simulate low stock / shortage</span>
                </div>

                {/* Candidate Alternative Price */}
                {activeDemoCandidate && (
                  <div className="bg-white p-3 rounded-xl border border-line flex flex-col gap-1.5">
                    <div className="flex justify-between items-center text-xs">
                      <span className="font-bold text-leaf-700">Alt Price (₹/kg)</span>
                      <span className="font-extrabold tabular-nums text-leaf-700">
                        ₹{simOverrides[activeDemoCandidate.ingredient.normalizedName]?.pricePerKg ?? (activeDemoCandidate.ingredient.effectivePricePerKg ?? 95)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={40}
                      max={220}
                      step={5}
                      value={simOverrides[activeDemoCandidate.ingredient.normalizedName]?.pricePerKg ?? (activeDemoCandidate.ingredient.effectivePricePerKg ?? 95)}
                      onChange={(e) =>
                        updateSimOverride(activeDemoCandidate.ingredient.normalizedName, {
                          pricePerKg: Number(e.target.value),
                        })
                      }
                      className="w-full accent-leaf-600 cursor-pointer"
                      aria-label="Candidate price slider"
                    />
                    <span className="text-[10px] text-ink-soft">Test what happens if candidate price rises</span>
                  </div>
                )}

                {/* Candidate Alternative Stock */}
                {activeDemoCandidate && (
                  <div className="bg-white p-3 rounded-xl border border-line flex flex-col gap-1.5">
                    <div className="flex justify-between items-center text-xs">
                      <span className="font-bold text-leaf-700">Alt Stock (kg)</span>
                      <span className="font-extrabold tabular-nums text-leaf-700">
                        {simOverrides[activeDemoCandidate.ingredient.normalizedName]?.stockKg ?? activeDemoCandidate.ingredient.stockKg} kg
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={150}
                      step={5}
                      value={simOverrides[activeDemoCandidate.ingredient.normalizedName]?.stockKg ?? activeDemoCandidate.ingredient.stockKg}
                      onChange={(e) =>
                        updateSimOverride(activeDemoCandidate.ingredient.normalizedName, {
                          stockKg: Number(e.target.value),
                        })
                      }
                      className="w-full accent-leaf-600 cursor-pointer"
                      aria-label="Candidate stock slider"
                    />
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-ink-soft">Stock threshold test</span>
                      <button
                        type="button"
                        className="text-clay-500 font-bold underline"
                        onClick={() =>
                          updateSimOverride(activeDemoCandidate.ingredient.normalizedName, {
                            stockKg: 0,
                            isUnavailable: true,
                          })
                        }
                      >
                        Set to 0 kg
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Trigger & Scaling Controls */}
            <div className="grid gap-3 md:grid-cols-3 bg-[#faf6ea] border border-line rounded-xl p-3">
              <label>
                <span className="pp-label">Alert / target ingredient</span>
                <select
                  className="pp-input !min-h-[40px] text-sm"
                  value={demoTargetIng}
                  onChange={(e) => {
                    setDemoTargetIng(e.target.value);
                    setDemoPickedAlt(null);
                    setDemoShowPreview(false);
                  }}
                >
                  <option value="toor dal">Toor dal (simulated alert)</option>
                  <option value="sona masoori rice">Sona masoori rice</option>
                  <option value="tomato (hybrid)">Tomato (hybrid)</option>
                  <option value="cooking oil (refined sunflower)">Cooking oil (refined sunflower)</option>
                </select>
              </label>
              <label>
                <span className="pp-label">Recipe context</span>
                <select
                  className="pp-input !min-h-[40px] text-sm"
                  value={demoRecipeId}
                  onChange={(e) => {
                    const next = demoRecipes.find((r) => r.id === e.target.value);
                    setDemoRecipeId(e.target.value);
                    if (next) setDemoServings(next.defaultServingsPerDay);
                    setDemoPickedAlt(null);
                    setDemoShowPreview(false);
                  }}
                >
                  {demoRecipes.map((r) => (
                    <option key={r.id} value={r.id}>{r.dishName}</option>
                  ))}
                </select>
              </label>
              <div>
                <span className="pp-label">Batch servings to scale</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    className="pp-input !min-h-[40px] !w-24 text-sm tabular-nums"
                    min={1}
                    max={5000}
                    value={demoServings}
                    onChange={(e) => setDemoServings(Math.max(1, Math.round(Number(e.target.value) || 1)))}
                    aria-label="Batch servings"
                  />
                  <div className="flex gap-1 flex-wrap">
                    {[100, 200, 300, 500].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition ${
                          demoServings === n
                            ? 'bg-leaf-600 text-white border-leaf-600'
                            : 'bg-white text-ink-soft border-line hover:border-leaf-300'
                        }`}
                        onClick={() => setDemoServings(n)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Status / Action Feedback Banner */}
            {banner && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-[13px] flex items-start justify-between gap-3 ${
                  banner.tone === 'error'
                    ? 'bg-clay-50 border-clay-200 text-clay-500'
                    : banner.tone === 'warn'
                      ? 'bg-turm-50 border-turm-300 text-turm-700'
                      : 'bg-leaf-50 border-leaf-200 text-leaf-700'
                }`}
                role="status"
              >
                <span>{banner.text}</span>
                <button type="button" className="text-xs font-bold underline shrink-0" onClick={() => setBanner(null)}>Dismiss</button>
              </div>
            )}

            {/* Demonstration Evaluation Presentation */}
            {!demoEvaluation ? (
              <div className="rounded-xl border border-line bg-[#faf6ea] p-6 text-center flex flex-col items-center gap-2">
                <SearchX size={34} className="text-ink-soft/70" />
                <h3 className="font-bold text-ink">No suitable substitution found.</h3>
                <p className="pp-fine max-w-md">No recipe composition currently links to this ingredient in demonstration mode.</p>
              </div>
            ) : !activeDemoCandidate ? (
              /* No Eligible Alternative Found */
              <div className="flex flex-col gap-3">
                <div className="rounded-xl border border-line bg-[#faf6ea] p-6 text-center flex flex-col items-center gap-2">
                  <SearchX size={36} className="text-clay-400" />
                  <h3 className="text-lg font-extrabold text-ink">No suitable substitution found.</h3>
                  <p className="pp-fine max-w-xl">
                    None of the {demoEvaluation.candidates.length} candidate alternatives for{' '}
                    <b className="text-ink">{demoEvaluation.originalIngredient.name}</b> in <b className="text-ink">{demoEvaluation.recipe.dishName}</b>{' '}
                    currently satisfies all conditions (strictly higher modelled Poshan Score v3, strictly lower recipe cost, sufficient stock, and allergen/culinary compatibility).
                  </p>
                  <div className="flex flex-wrap justify-center gap-2 mt-2">
                    <button
                      type="button"
                      className="pp-btn-ghost !min-h-[40px] !px-4 text-xs"
                      onClick={() => setDemoShowAudit(!demoShowAudit)}
                    >
                      {demoShowAudit ? 'Hide' : 'Show'} candidate rejection reasons ({demoEvaluation.candidates.length})
                    </button>
                    <button
                      type="button"
                      className="pp-btn !min-h-[40px] !px-4 text-xs"
                      onClick={resetSimOverrides}
                    >
                      <RotateCcw size={14} /> Reset scenario overrides
                    </button>
                  </div>
                  <p className="pp-fine mt-1">
                    Trigger: {demoEvaluation.triggerReasons.join(' · ')} · Validity window: {demoEvaluation.weekPeriod.label}
                  </p>
                </div>

                {demoShowAudit && <CandidateAuditTable candidates={demoEvaluation.candidates} />}
              </div>
            ) : (
              /* Eligible Recommended Alternative */
              <div className="flex flex-col gap-4">
                {demoEvaluation.eligibleCandidates.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="pp-label !mb-0">Ranked eligible alternatives:</span>
                    {demoEvaluation.eligibleCandidates.map((c, idx) => (
                      <button
                        key={c.ingredient.normalizedName}
                        type="button"
                        className={`pp-chip !min-h-[38px] text-xs ${
                          activeDemoCandidate.ingredient.normalizedName === c.ingredient.normalizedName ? 'pp-chip-on' : ''
                        }`}
                        onClick={() => {
                          setDemoPickedAlt(c.ingredient.normalizedName);
                          setDemoShowPreview(false);
                        }}
                      >
                        #{idx + 1} {c.ingredient.name} (+{fmt1(c.scoreDelta ?? 0)} pts · -{fmtNum(c.costSavingsPct ?? 0, 0)}%)
                      </button>
                    ))}
                  </div>
                )}

                {/* 5 Gate Status Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <GateBadge ok={activeDemoCandidate.checks.higherPoshanScore} label="Higher Score v3" />
                  <GateBadge ok={activeDemoCandidate.checks.strictlyLowerCost} label="Lower Cost" />
                  <GateBadge ok={activeDemoCandidate.checks.sufficientStock} label="Stock Ready" />
                  <GateBadge ok={activeDemoCandidate.checks.compatibleAndAllergenSafe} label="Compatible & Safe" />
                  <GateBadge ok={activeDemoCandidate.checks.verifiedNutrition} label="Modelled Data OK" />
                </div>

                {/* Side-by-Side Comparison */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
                  {/* Original Ingredient Card */}
                  <article className="bg-clay-50/60 border border-clay-200 rounded-2xl p-4 flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="pp-eyebrow !text-clay-500">Original ingredient</span>
                        <h3 className="font-bold text-base text-ink mt-0.5">{demoEvaluation.originalIngredient.name}</h3>
                        <p className="text-xs font-semibold text-clay-500 mt-0.5">
                          Rs {fmtNum(demoEvaluation.originalIngredient.effectivePricePerKg ?? 0)}/kg · {demoEvaluation.triggerReasons.join(' · ')}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 bg-clay-100 text-clay-700">
                        Simulated Inventory
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 bg-white rounded-xl p-3 border border-line text-center">
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Batch Qty</span>
                        <span className="text-sm font-extrabold tabular-nums">{fmtNum(activeDemoCandidate.originalQtyKg)} kg</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Recipe Cost</span>
                        <span className="text-sm font-extrabold text-clay-500 tabular-nums">{fmtRupeesExact(activeDemoCandidate.originalRecipeCostTotal ?? 0)}</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Score v3</span>
                        <span className="text-sm font-extrabold tabular-nums">{fmt1(activeDemoCandidate.originalPoshanScore ?? 0)}</span>
                      </div>
                    </div>

                    {activeDemoCandidate.nutritionComparison && (
                      <div className="flex flex-col gap-1 text-xs text-ink">
                        <div className="flex justify-between"><span>Protein (per 100g)</span><span className="font-bold tabular-nums">{fmt1(activeDemoCandidate.nutritionComparison.origProteinPer100g)} g</span></div>
                        <div className="flex justify-between"><span>Iron (per 100g)</span><span className="font-bold tabular-nums">{fmt1(activeDemoCandidate.nutritionComparison.origIronPer100g)} mg</span></div>
                        <div className="flex justify-between"><span>Fibre (per 100g)</span><span className="font-bold tabular-nums">{fmt1(activeDemoCandidate.nutritionComparison.origFibrePer100g)} g</span></div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 mt-auto pt-1">
                      <span className="px-2 py-0.5 rounded-full bg-white border border-line text-[11px] font-bold text-ink-soft">
                        Dish: {demoEvaluation.recipe.dishName}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-white border border-line text-[11px] font-bold text-ink-soft">
                        Stock: {fmtNum(demoEvaluation.originalIngredient.stockKg)} kg
                      </span>
                    </div>
                  </article>

                  {/* Recommended Alternative Card */}
                  <article className="bg-leaf-50/70 border border-leaf-300 rounded-2xl p-4 flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="pp-eyebrow !text-leaf-700">Recommended alternative</span>
                        <h3 className="font-bold text-base text-ink mt-0.5">{activeDemoCandidate.ingredient.name}</h3>
                        <p className="text-xs font-semibold text-leaf-700 mt-0.5">
                          {fmtRupeesExact(activeDemoCandidate.ingredient.effectivePricePerKg ?? 0)}/kg · In stock: {fmtNum(activeDemoCandidate.ingredient.stockKg)} kg
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold shrink-0 tabular-nums">
                        Save {fmtNum(activeDemoCandidate.costSavingsPct ?? 0, 1)}%
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 bg-white rounded-xl p-3 border border-leaf-200 text-center">
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Batch Qty</span>
                        <span className="text-sm font-extrabold tabular-nums">{fmtNum(activeDemoCandidate.replacementQtyKg)} kg</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Recipe Cost</span>
                        <span className="text-sm font-extrabold text-leaf-600 tabular-nums">{fmtRupeesExact(activeDemoCandidate.replacementRecipeCostTotal ?? 0)}</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Score v3</span>
                        <span className="text-sm font-extrabold text-leaf-600 tabular-nums">
                          {fmt1(activeDemoCandidate.alternativePoshanScore ?? 0)} (+{fmt1(activeDemoCandidate.scoreDelta ?? 0)})
                        </span>
                      </div>
                    </div>

                    {activeDemoCandidate.nutritionComparison && (
                      <div className="flex flex-col gap-1 text-xs text-ink">
                        <div className="flex justify-between">
                          <span>Protein (per 100g)</span>
                          <span className="font-bold tabular-nums text-leaf-700">
                            {fmt1(activeDemoCandidate.nutritionComparison.altProteinPer100g)} g ({activeDemoCandidate.nutritionComparison.proteinDeltaPer100g >= 0 ? '+' : ''}{fmt1(activeDemoCandidate.nutritionComparison.proteinDeltaPer100g)} g)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Iron (per 100g)</span>
                          <span className="font-bold tabular-nums text-leaf-700">
                            {fmt1(activeDemoCandidate.nutritionComparison.altIronPer100g)} mg ({activeDemoCandidate.nutritionComparison.ironDeltaPer100g >= 0 ? '+' : ''}{fmt1(activeDemoCandidate.nutritionComparison.ironDeltaPer100g)} mg)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Fibre (per 100g)</span>
                          <span className="font-bold tabular-nums text-leaf-700">
                            {fmt1(activeDemoCandidate.nutritionComparison.altFibrePer100g)} g ({activeDemoCandidate.nutritionComparison.fibreDeltaPer100g >= 0 ? '+' : ''}{fmt1(activeDemoCandidate.nutritionComparison.fibreDeltaPer100g)} g)
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 mt-auto pt-1">
                      <span className="px-2 py-0.5 rounded-full bg-turm-100 text-turm-700 text-[11px] font-bold">
                        Modelled demo estimate (isolated)
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold">
                        {ROLE_TAG_LABELS[demoEvaluation.targetLine.roleTag] ?? demoEvaluation.targetLine.roleTag}
                      </span>
                    </div>
                  </article>
                </div>

                {/* Reason & Validity Metadata */}
                <div className="rounded-xl bg-[#faf6ea] border border-line px-4 py-3 text-xs flex flex-col gap-1">
                  <p><b>Reason for recommendation:</b> {activeDemoCandidate.recommendationReason}</p>
                  <p className="text-ink-soft">
                    <b>Estimated weekly savings:</b> {fmtRupeesExact(activeDemoCandidate.estimatedWeeklySavings ?? 0)}/week (across {demoEvaluation.servingsPerWeek.toLocaleString('en-IN')} servings) ·{' '}
                    <b>Valid for:</b> {activeDemoCandidate.validityPeriod.label} ·{' '}
                    {(activeDemoCandidate.scoreDelta ?? 0) < 3
                      ? 'Note: Dish-level gain is below the 3.0-point whole-menu optimiser guideline.'
                      : 'Meets the 3.0-point improvement benchmark.'}
                  </p>
                </div>

                {/* Modelled Nutritional Comparison Chart */}
                {activeDemoCandidate.nutritionComparison && (
                  <VerifiedComparisonChart comp={activeDemoCandidate.nutritionComparison} />
                )}

                {/* Draft Preview Panel */}
                {demoShowPreview && (
                  <div className="rounded-xl border border-leaf-300 bg-leaf-50/50 p-3.5 flex flex-wrap items-center justify-between gap-3 text-sm">
                    <div className="flex flex-wrap gap-4">
                      <span>
                        <b>Dish Score v3:</b>{' '}
                        <span className="tabular-nums">
                          {fmt1(activeDemoCandidate.originalPoshanScore ?? 0)} → <b className="text-leaf-700">{fmt1(activeDemoCandidate.alternativePoshanScore ?? 0)} (+{fmt1(activeDemoCandidate.scoreDelta ?? 0)})</b>
                        </span>
                      </span>
                      <span>
                        <b>Plate cost:</b>{' '}
                        <span className="tabular-nums">
                          {fmtRupeesExact(activeDemoCandidate.originalCostPerServing ?? 0)} → <b className="text-leaf-700">{fmtRupeesExact(activeDemoCandidate.replacementCostPerServing ?? 0)}</b>
                        </span>
                      </span>
                      <span>
                        <b>Batch savings:</b>{' '}
                        <b className="text-leaf-700 tabular-nums">{fmtRupeesExact(activeDemoCandidate.costSavingsTotal ?? 0)} ({fmtNum(activeDemoCandidate.costSavingsPct ?? 0, 1)}%)</b>
                      </span>
                    </div>
                    <span className="pp-fine">Demonstration draft preview — real recipes unchanged</span>
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    className="pp-btn"
                    disabled={activeDemoCandidate.approvalBlocked}
                    onClick={handleApproveDemo}
                  >
                    <CheckCircle2 size={16} /> Approve in Demonstration Mode
                  </button>
                  <button
                    type="button"
                    className="pp-btn-ghost"
                    onClick={() => setDemoShowPreview(!demoShowPreview)}
                  >
                    <Eye size={16} /> {demoShowPreview ? 'Hide preview' : 'Preview impact'}
                  </button>
                  <button
                    type="button"
                    className="pp-btn-ghost !min-h-[40px] !px-3 text-xs ml-auto"
                    onClick={() => setDemoShowAudit(!demoShowAudit)}
                  >
                    {demoShowAudit ? 'Hide audit' : 'Audit all candidates'}
                  </button>
                </div>

                {demoShowAudit && <CandidateAuditTable candidates={demoEvaluation.candidates} />}
              </div>
            )}
          </section>

          {/* Demonstration Mode Approvals Section */}
          <section className="pp-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
              <div>
                <h2 className="text-lg font-extrabold tracking-tight flex items-center gap-2">
                  <Sparkles size={16} className="text-turm-500" /> Demonstration Approved Substitutions
                </h2>
                <p className="pp-fine">
                  Approvals made in Demonstration Mode are strictly isolated to browser demo storage and do NOT change real inventory, official recipes, or monthly impact reports.
                </p>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-sand text-ink-soft">
                {demoApprovals.filter((a) => a.status === 'active').length} active demo approvals
              </span>
            </div>

            {demoApprovals.filter((a) => a.status === 'active').length === 0 ? (
              <p className="pp-fine bg-[#faf6ea] rounded-xl px-4 py-3">
                No active demonstration substitutions. Click &quot;Approve in Demonstration Mode&quot; above to simulate an approved swap and test undo.
              </p>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {demoApprovals
                  .filter((a) => a.status === 'active')
                  .map((a) => (
                    <li
                      key={a.id}
                      className="rounded-xl border border-turm-300 bg-turm-50/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <b className="text-sm text-ink">{a.dishName}</b>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-turm-100 text-turm-700 border border-turm-300">
                            DEMO APPROVAL — Modelled
                          </span>
                        </div>
                        <p className="text-xs text-ink mt-1">
                          <span className="line-through text-ink-soft">{a.originalName}</span> → <b className="text-leaf-700">{a.replacementName}</b>
                          {' · '}Score {fmt1(a.originalPoshanScoreSnapshot)} → {fmt1(a.alternativePoshanScoreSnapshot)} (+{fmt1(a.scoreDeltaSnapshot)})
                          {' · '}Est. weekly savings {fmtRupeesExact(a.estimatedWeeklySavingsSnapshot)} ({fmtNum(a.costSavingsPctSnapshot, 1)}%)
                        </p>
                        <p className="pp-fine mt-0.5">
                          Valid {a.validFrom} to {a.validUntil} · Approved in demo mode by {a.approvedByEmail}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="pp-btn-ghost !min-h-[38px] !px-3 text-xs shrink-0"
                        onClick={() => handleUndoDemo(a.id)}
                      >
                        <RotateCcw size={14} /> Undo demo approval
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        </>
      ) : (
        /* =========================================================================
         * VERIFIED OPERATIONS MODE WORKSPACE (5 Strict Gates & Live Data)
         * ========================================================================= */
        <>
          <section aria-labelledby="smart-alt-heading" className="pp-card p-4 sm:p-5 flex flex-col gap-4">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 id="smart-alt-heading" className="text-xl font-extrabold tracking-tight text-ink flex items-center gap-2">
                    <ShieldCheck size={20} className="text-leaf-600" /> Smart Alternatives (Verified Operations)
                  </h2>
                  <span className="px-2.5 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold">
                    Institutional Verification Mode
                  </span>
                </div>
                <p className="pp-fine mt-1 max-w-2xl">
                  Evaluates expensive and low-stock ingredients for the current week. An alternative is recommended <b>only</b> when Poshan Score v3 is strictly higher, recipe cost is strictly lower, stock is sufficient, compatibility &amp; allergen rules pass, and verified nutrition data is present.
                </p>
                <p className="pp-fine mt-1 text-leaf-700 font-medium">
                  Nutrition dataset: {nutritionSummary.authorisedAndVerified} authorised &amp; verified · {nutritionSummary.pendingPermission} pending permission (allergen &amp; compatibility verification remain strictly separate).
                </p>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  className="pp-btn-ghost !min-h-[40px] !px-3 text-xs"
                  onClick={() => setVerifyOpen(true)}
                >
                  <Settings2 size={14} /> Verified data &amp; rules
                </button>
              </div>
            </div>

            {/* Trigger & Scaling Controls */}
            <div className="grid gap-3 md:grid-cols-3 bg-[#faf6ea] border border-line rounded-xl p-3">
              <label>
                <span className="pp-label">Alert / target ingredient</span>
                <select
                  className="pp-input !min-h-[40px] text-sm"
                  value={selectedIng}
                  onChange={(e) => {
                    setSelectedIng(e.target.value);
                    setPickedAlt(null);
                    setShowPreview(false);
                    setBanner(null);
                  }}
                >
                  {triggerOptions.length === 0 && <option value="">No tracked recipe ingredients</option>}
                  {triggerOptions.map((o) => (
                    <option key={o.normalizedName} value={o.normalizedName}>{o.label}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className="pp-label">Recipe context</span>
                <select
                  className="pp-input !min-h-[40px] text-sm"
                  value={selectedRecipeId}
                  disabled={matchingRecipes.length === 0}
                  onChange={(e) => {
                    const next = matchingRecipes.find((r) => r.id === e.target.value);
                    setSelectedRecipeId(e.target.value);
                    if (next) setServings(next.defaultServingsPerDay);
                    setPickedAlt(null);
                    setShowPreview(false);
                  }}
                >
                  {matchingRecipes.length === 0 && <option value="">No recipe mapping for this ingredient</option>}
                  {matchingRecipes.map((r) => (
                    <option key={r.id} value={r.id}>{r.dishName}</option>
                  ))}
                </select>
              </label>
              <div>
                <span className="pp-label">Batch servings to scale</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    className="pp-input !min-h-[40px] !w-24 text-sm tabular-nums"
                    min={1}
                    max={5000}
                    value={servings}
                    onChange={(e) => setServings(Math.max(1, Math.round(Number(e.target.value) || 1)))}
                    aria-label="Batch servings"
                  />
                  <div className="flex gap-1 flex-wrap">
                    {[100, 200, 300, 500].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition ${
                          servings === n ? 'bg-leaf-600 text-white border-leaf-600' : 'bg-white text-ink-soft border-line hover:border-leaf-300'
                        }`}
                        onClick={() => setServings(n)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Status / Action Feedback Banner */}
            {banner && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-[13px] flex items-start justify-between gap-3 ${
                  banner.tone === 'error'
                    ? 'bg-clay-50 border-clay-200 text-clay-500'
                    : banner.tone === 'warn'
                      ? 'bg-turm-50 border-turm-300 text-turm-700'
                      : 'bg-leaf-50 border-leaf-200 text-leaf-700'
                }`}
                role="status"
              >
                <span>{banner.text}</span>
                <button type="button" className="text-xs font-bold underline shrink-0" onClick={() => setBanner(null)}>Dismiss</button>
              </div>
            )}

            {/* Unmapped Ingredient State */}
            {!evaluation ? (
              <div className="rounded-xl border border-line bg-[#faf6ea] p-6 text-center flex flex-col items-center gap-2">
                <SearchX size={34} className="text-ink-soft/70" />
                <h3 className="font-bold text-ink">No suitable substitution found.</h3>
                <p className="pp-fine max-w-md">
                  No recipe composition currently links to this ingredient. Map the ingredient to a recipe or review another alert item above.
                </p>
              </div>
            ) : !activeCandidate ? (
              /* NO SUITABLE SUBSTITUTION FOUND (Nutrition-first honesty gate) */
              <div className="flex flex-col gap-3">
                <div className="rounded-xl border border-line bg-[#faf6ea] p-6 text-center flex flex-col items-center gap-2">
                  <SearchX size={36} className="text-clay-400" />
                  <h3 className="text-lg font-extrabold text-ink">No suitable substitution found.</h3>
                  <p className="pp-fine max-w-xl">
                    None of the {evaluation.candidates.length} tracked alternative{evaluation.candidates.length === 1 ? '' : 's'} for{' '}
                    <b className="text-ink">{evaluation.originalIngredient.name}</b> in <b className="text-ink">{evaluation.recipe.dishName}</b>{' '}
                    currently satisfies all 5 mandatory nutrition-first conditions (higher Poshan Score v3, strictly lower recipe cost, sufficient stock, compatibility/allergen safety, and verified nutrition data).
                  </p>
                  <div className="flex flex-wrap justify-center gap-2 mt-2">
                    <button
                      type="button"
                      className="pp-btn !min-h-[40px] !px-4 text-xs"
                      onClick={() => setVerifyOpen(true)}
                    >
                      <Settings2 size={14} /> Enter verified nutrition &amp; allergen data
                    </button>
                    <button
                      type="button"
                      className="pp-btn-ghost !min-h-[40px] !px-4 text-xs"
                      onClick={() => setShowAudit(!showAudit)}
                    >
                      {showAudit ? 'Hide' : 'Show'} candidate blocking reasons ({evaluation.candidates.length})
                    </button>
                  </div>
                  <p className="pp-fine mt-1">
                    Trigger: {evaluation.triggerReasons.join(' · ')} · Validity window: {evaluation.weekPeriod.label}
                  </p>
                </div>

                {showAudit && <CandidateAuditTable candidates={evaluation.candidates} />}
              </div>
            ) : (
              /* ELIGIBLE RECOMMENDED SUBSTITUTION */
              <div className="flex flex-col gap-4">
                {/* Ranked Alternative Selector */}
                {evaluation.eligibleCandidates.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="pp-label !mb-0">Ranked eligible alternatives:</span>
                    {evaluation.eligibleCandidates.map((c, idx) => (
                      <button
                        key={c.ingredient.normalizedName}
                        type="button"
                        className={`pp-chip !min-h-[38px] text-xs ${
                          activeCandidate.ingredient.normalizedName === c.ingredient.normalizedName ? 'pp-chip-on' : ''
                        }`}
                        onClick={() => {
                          setPickedAlt(c.ingredient.normalizedName);
                          setShowPreview(false);
                        }}
                      >
                        #{idx + 1} {c.ingredient.name} (+{fmt1(c.scoreDelta ?? 0)} pts · -{fmtNum(c.costSavingsPct ?? 0, 0)}%)
                      </button>
                    ))}
                  </div>
                )}

                {/* 5 Mandatory Gate Status Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <GateBadge ok={activeCandidate.checks.higherPoshanScore} label="Higher Score v3" />
                  <GateBadge ok={activeCandidate.checks.strictlyLowerCost} label="Lower Cost" />
                  <GateBadge ok={activeCandidate.checks.sufficientStock} label="Stock Ready" />
                  <GateBadge ok={activeCandidate.checks.compatibleAndAllergenSafe} label="Compatible & Safe" />
                  <GateBadge ok={activeCandidate.checks.verifiedNutrition} label="Verified Data" />
                </div>

                {/* Side-by-Side Comparison */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
                  {/* Original Ingredient Card */}
                  <article className="bg-clay-50/60 border border-clay-200 rounded-2xl p-4 flex flex-col gap-3">
                    {(() => {
                      const origRefs = getMarketReferencesForIngredient(evaluation.originalIngredient.name, marketStore);
                      const origRef = origRefs.wholesale ?? origRefs.retail ?? null;
                      return (
                        <>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="pp-eyebrow !text-clay-500">Original ingredient</span>
                              <h3 className="font-bold text-base text-ink mt-0.5">{evaluation.originalIngredient.name}</h3>
                              <p className="text-xs font-semibold text-clay-500 mt-0.5">
                                {origPriceInfo.pricePerKg !== null ? `${fmtRupeesExact(origPriceInfo.pricePerKg)}/kg` : 'No price'}
                                {' · '}
                                {origPriceInfo.basis === 'purchase'
                                  ? 'Canteen purchase'
                                  : origPriceInfo.basis === 'wholesale_ref'
                                    ? 'Govt wholesale ref'
                                    : origPriceInfo.basis === 'retail_ref'
                                      ? 'Govt retail ref'
                                      : ''}
                                {' · '}
                                {evaluation.triggerReasons.join(' · ')}
                              </p>
                              {origRef && (
                                <p className="text-[11px] text-ink-soft mt-0.5">
                                  Govt {origRef.classification} ref: {fmtRupeesExact(origRef.pricePerKg)}/kg ({origRef.originalPrice}/{origRef.originalUnit} · {origRef.priceDate} · {origRef.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS' : origRef.sourceName})
                                </p>
                              )}
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${SOURCE_BADGE[evaluation.originalIngredient.dataSource]}`}>
                              {evaluation.originalIngredient.dataSource === 'cached' && origRef?.source === 'doca_pms'
                                ? 'Dated Govt Ref'
                                : DATA_SOURCE_LABELS[evaluation.originalIngredient.dataSource]}
                            </span>
                          </div>
                        </>
                      );
                    })()}

                    <div className="grid grid-cols-3 gap-2 bg-white rounded-xl p-3 border border-line text-center">
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Batch Qty</span>
                        <span className="text-sm font-extrabold tabular-nums">{fmtNum(activeCandidate.originalQtyKg)} kg</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Recipe Cost</span>
                        <span className="text-sm font-extrabold text-clay-500 tabular-nums">{fmtRupeesExact(activeCandidate.originalRecipeCostTotal ?? 0)}</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Score v3</span>
                        <span className="text-sm font-extrabold tabular-nums">{fmt1(activeCandidate.originalPoshanScore ?? 0)}</span>
                      </div>
                    </div>

                    {activeCandidate.nutritionComparison && (
                      <div className="flex flex-col gap-1 text-xs text-ink">
                        <div className="flex justify-between"><span>Protein (per 100g)</span><span className="font-bold tabular-nums">{fmt1(activeCandidate.nutritionComparison.origProteinPer100g)} g</span></div>
                        <div className="flex justify-between"><span>Iron (per 100g)</span><span className="font-bold tabular-nums">{fmt1(activeCandidate.nutritionComparison.origIronPer100g)} mg</span></div>
                        <div className="flex justify-between"><span>Fibre (per 100g)</span><span className="font-bold tabular-nums">{fmt1(activeCandidate.nutritionComparison.origFibrePer100g)} g</span></div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 mt-auto pt-1">
                      <span className="px-2 py-0.5 rounded-full bg-white border border-line text-[11px] font-bold text-ink-soft">
                        Dish: {evaluation.recipe.dishName}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-white border border-line text-[11px] font-bold text-ink-soft">
                        Stock: {fmtNum(evaluation.originalIngredient.stockKg)} kg
                      </span>
                    </div>
                  </article>

                  {/* Recommended Alternative Card */}
                  <article className="bg-leaf-50/70 border border-leaf-300 rounded-2xl p-4 flex flex-col gap-3">
                    {(() => {
                      const altRefs = getMarketReferencesForIngredient(activeCandidate.ingredient.name, marketStore);
                      const altRef = altRefs.wholesale ?? altRefs.retail ?? null;
                      return (
                        <>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="pp-eyebrow !text-leaf-700">Recommended alternative</span>
                              <h3 className="font-bold text-base text-ink mt-0.5">{activeCandidate.ingredient.name}</h3>
                              <p className="text-xs font-semibold text-leaf-700 mt-0.5">
                                {fmtRupeesExact(activeCandidate.ingredient.effectivePricePerKg ?? 0)}/kg ({activeCandidate.ingredient.priceBasis === 'purchase' ? 'Canteen purchase' : activeCandidate.ingredient.priceBasis === 'wholesale_ref' ? 'Govt wholesale ref' : activeCandidate.ingredient.priceBasis === 'retail_ref' ? 'Govt retail ref' : 'Inventory rate'}) · In stock: {fmtNum(activeCandidate.ingredient.stockKg)} kg
                              </p>
                              {altRef && (
                                <p className="text-[11px] text-ink-soft mt-0.5">
                                  Govt {altRef.classification} ref: {fmtRupeesExact(altRef.pricePerKg)}/kg ({altRef.originalPrice}/{altRef.originalUnit} · {altRef.priceDate} · {altRef.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS' : altRef.sourceName})
                                </p>
                              )}
                            </div>
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold shrink-0 tabular-nums">
                              Save {fmtNum(activeCandidate.costSavingsPct ?? 0, 1)}%
                            </span>
                          </div>
                        </>
                      );
                    })()}

                    <div className="grid grid-cols-3 gap-2 bg-white rounded-xl p-3 border border-leaf-200 text-center">
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Batch Qty</span>
                        <span className="text-sm font-extrabold tabular-nums">{fmtNum(activeCandidate.replacementQtyKg)} kg</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Recipe Cost</span>
                        <span className="text-sm font-extrabold text-leaf-600 tabular-nums">{fmtRupeesExact(activeCandidate.replacementRecipeCostTotal ?? 0)}</span>
                      </div>
                      <div>
                        <span className="block text-[11px] font-bold text-ink-soft">Score v3</span>
                        <span className="text-sm font-extrabold text-leaf-600 tabular-nums">
                          {fmt1(activeCandidate.alternativePoshanScore ?? 0)} (+{fmt1(activeCandidate.scoreDelta ?? 0)})
                        </span>
                      </div>
                    </div>

                    {activeCandidate.nutritionComparison && (
                      <div className="flex flex-col gap-1 text-xs text-ink">
                        <div className="flex justify-between">
                          <span>Protein (per 100g)</span>
                          <span className="font-bold tabular-nums text-leaf-700">
                            {fmt1(activeCandidate.nutritionComparison.altProteinPer100g)} g ({activeCandidate.nutritionComparison.proteinDeltaPer100g >= 0 ? '+' : ''}{fmt1(activeCandidate.nutritionComparison.proteinDeltaPer100g)} g)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Iron (per 100g)</span>
                          <span className="font-bold tabular-nums text-leaf-700">
                            {fmt1(activeCandidate.nutritionComparison.altIronPer100g)} mg ({activeCandidate.nutritionComparison.ironDeltaPer100g >= 0 ? '+' : ''}{fmt1(activeCandidate.nutritionComparison.ironDeltaPer100g)} mg)
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Fibre (per 100g)</span>
                          <span className="font-bold tabular-nums text-leaf-700">
                            {fmt1(activeCandidate.nutritionComparison.altFibrePer100g)} g ({activeCandidate.nutritionComparison.fibreDeltaPer100g >= 0 ? '+' : ''}{fmt1(activeCandidate.nutritionComparison.fibreDeltaPer100g)} g)
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 mt-auto pt-1">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${SOURCE_BADGE[activeCandidate.ingredient.dataSource]}`}>
                        Price: {DATA_SOURCE_LABELS[activeCandidate.ingredient.dataSource]}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold">
                        Verified nutrition
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold">
                        {ROLE_TAG_LABELS[evaluation.targetLine.roleTag] ?? evaluation.targetLine.roleTag}
                      </span>
                    </div>
                  </article>
                </div>

                {/* Reason & Validity Metadata */}
                <div className="rounded-xl bg-[#faf6ea] border border-line px-4 py-3 text-xs flex flex-col gap-1">
                  <p><b>Reason for recommendation:</b> {activeCandidate.recommendationReason}</p>
                  <p className="text-ink-soft">
                    <b>Estimated weekly savings:</b> {fmtRupeesExact(activeCandidate.estimatedWeeklySavings ?? 0)}/week (across {evaluation.servingsPerWeek.toLocaleString('en-IN')} servings) ·{' '}
                    <b>Valid for:</b> {activeCandidate.validityPeriod.label} ·{' '}
                    {(activeCandidate.scoreDelta ?? 0) < 3
                      ? 'Note: Dish-level gain is below the 3.0-point whole-menu optimiser guideline.'
                      : 'Meets the 3.0-point improvement benchmark.'}
                  </p>
                </div>

                {/* Verified Nutritional Comparison Chart (Inline SVG) */}
                {activeCandidate.nutritionComparison && (
                  <VerifiedComparisonChart comp={activeCandidate.nutritionComparison} />
                )}

                {/* Draft Preview Panel */}
                {showPreview && (
                  <div className="rounded-xl border border-leaf-300 bg-leaf-50/50 p-3.5 flex flex-wrap items-center justify-between gap-3 text-sm">
                    <div className="flex flex-wrap gap-4">
                      <span>
                        <b>Dish Score v3:</b>{' '}
                        <span className="tabular-nums">
                          {fmt1(activeCandidate.originalPoshanScore ?? 0)} → <b className="text-leaf-700">{fmt1(activeCandidate.alternativePoshanScore ?? 0)} (+{fmt1(activeCandidate.scoreDelta ?? 0)})</b>
                        </span>
                      </span>
                      <span>
                        <b>Plate cost:</b>{' '}
                        <span className="tabular-nums">
                          {fmtRupeesExact(activeCandidate.originalCostPerServing ?? 0)} → <b className="text-leaf-700">{fmtRupeesExact(activeCandidate.replacementCostPerServing ?? 0)}</b>
                        </span>
                      </span>
                      <span>
                        <b>Batch savings:</b>{' '}
                        <b className="text-leaf-700 tabular-nums">{fmtRupeesExact(activeCandidate.costSavingsTotal ?? 0)} ({fmtNum(activeCandidate.costSavingsPct ?? 0, 1)}%)</b>
                      </span>
                    </div>
                    <span className="pp-fine">Draft preview — original recipe unchanged</span>
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    className="pp-btn"
                    disabled={activeCandidate.approvalBlocked}
                    onClick={handleApprove}
                  >
                    <CheckCircle2 size={16} /> Approve for this week
                  </button>
                  <button
                    type="button"
                    className="pp-btn-ghost"
                    onClick={() => setShowPreview(!showPreview)}
                  >
                    <Eye size={16} /> {showPreview ? 'Hide preview' : 'Preview impact'}
                  </button>
                  <button
                    type="button"
                    className="pp-btn-danger"
                    onClick={handleReject}
                  >
                    <XCircle size={16} /> Keep original
                  </button>
                  <button
                    type="button"
                    className="pp-btn-ghost !min-h-[40px] !px-3 text-xs ml-auto"
                    onClick={() => setShowAudit(!showAudit)}
                  >
                    {showAudit ? 'Hide audit' : 'Audit all candidates'}
                  </button>
                </div>

                {showAudit && <CandidateAuditTable candidates={evaluation.candidates} />}
              </div>
            )}
          </section>

          {/* Active Weekly Approvals */}
          <section className="pp-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
              <div>
                <h2 className="text-lg font-extrabold tracking-tight">Approved Weekly Substitutions</h2>
                <p className="pp-fine">Temporary approvals for the current week only. Automatically re-evaluated when prices, stock, or verified data change. Stock is never deducted automatically.</p>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-sand text-ink-soft">
                {activeWeekApprovals.length} active
              </span>
            </div>

            {activeWeekApprovals.length === 0 ? (
              <p className="pp-fine bg-[#faf6ea] rounded-xl px-4 py-3">
                No active weekly substitutions yet. Approved swaps will appear here with their validity window and undo button.
              </p>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {activeWeekApprovals.map((a) => (
                  <li
                    key={a.id}
                    className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      a.status === 'needs_reevaluation'
                        ? 'border-clay-300 bg-clay-50/60'
                        : 'border-leaf-200 bg-leaf-50/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <b className="text-sm text-ink">{a.dishName}</b>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            a.status === 'needs_reevaluation'
                              ? 'bg-clay-100 text-clay-500'
                              : 'bg-leaf-100 text-leaf-700'
                          }`}
                        >
                          {a.status === 'needs_reevaluation' ? 'Re-evaluation required' : 'Valid this week'}
                        </span>
                      </div>
                      <p className="text-xs text-ink mt-1">
                        <span className="line-through text-ink-soft">{a.originalName}</span> → <b className="text-leaf-700">{a.replacementName}</b>
                        {' · '}Score {fmt1(a.originalPoshanScoreSnapshot)} → {fmt1(a.alternativePoshanScoreSnapshot)} (+{fmt1(a.scoreDeltaSnapshot)})
                        {' · '}Est. weekly savings {fmtRupeesExact(a.estimatedWeeklySavingsSnapshot)} ({fmtNum(a.costSavingsPctSnapshot, 1)}%)
                      </p>
                      <p className="pp-fine mt-0.5">
                        Valid {a.validFrom} to {a.validUntil} · Approved by {a.approvedByEmail}
                      </p>
                      {a.reevaluationIssues.length > 0 && (
                        <p className="text-xs font-semibold text-clay-500 mt-1 flex items-start gap-1">
                          <ShieldAlert size={13} className="mt-0.5 shrink-0" />
                          <span>{a.reevaluationIssues.join(' ')}</span>
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      className="pp-btn-ghost !min-h-[38px] !px-3 text-xs shrink-0"
                      onClick={() => handleUndo(a)}
                    >
                      <RotateCcw size={14} /> Undo
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {/* Preserved Menu Dishes Overview */}
      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-extrabold tracking-tight">Dishes on your menu (preserved)</h2>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {menu.map((dish, idx) => {
            const s = scoreFull(dish, profile, weights);
            const alerts = dishAlertCounts.get(dish.id) ?? 0;
            const costSum = recalculatedCostById.get(dish.id);
            const displayCost = costSum?.dish.cost ?? dish.cost;
            const basisBadge =
              costSum?.costStatus === 'market_recalculated'
                ? 'Market / Canteen Ref'
                : costSum?.costStatus === 'partial_reference'
                  ? 'Partial Market Ref'
                  : 'Modelled';
            return (
              <article key={dish.id + idx} className={`pp-card p-4 ${alerts > 0 ? 'border-leaf-500' : ''}`}>
                <div className="flex items-center gap-3">
                  <ScoreDial value={s.score} size={64} />
                  <div className="min-w-0">
                    <span className="pp-eyebrow">{dish.role === 'tiffin' ? 'Tiffin' : 'Meal'} · {idx + 1}</span>
                    <h3 className="font-bold leading-snug">{dish.name}</h3>
                    <p className="pp-fine tabular-nums">Range {fmt1(s.low)}–{fmt1(s.high)} · {fmtRupeesExact(displayCost)}/plate</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 mt-3">
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${costSum?.costStatus === 'market_recalculated' ? 'bg-leaf-100 text-leaf-700' : 'bg-turm-100 text-turm-700'}`}>
                    {basisBadge}
                  </span>
                  {alerts > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-clay-100 text-clay-500 text-[11px] font-bold">
                      {alerts} ingredient alert{alerts === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {verifyOpen && (
        <VerificationModal
          ingredients={ingredients}
          store={store}
          selectedRecipe={activeRecipe}
          onClose={() => setVerifyOpen(false)}
          onSave={(next) => {
            persistStore(next);
            setVerifyOpen(false);
            show('Verified nutrition & compatibility settings saved locally.');
          }}
        />
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

function GateBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <div
      className={`rounded-xl border px-2.5 py-2 text-[11px] font-bold flex items-center gap-1.5 ${
        ok ? 'bg-leaf-50 border-leaf-200 text-leaf-700' : 'bg-clay-50 border-clay-200 text-clay-500'
      }`}
    >
      {ok ? <CheckCircle2 size={14} className="shrink-0" /> : <AlertTriangle size={14} className="shrink-0" />}
      <span className="truncate">{label}</span>
    </div>
  );
}

function CandidateAuditTable({ candidates }: { candidates: EvaluatedCandidate[] }) {
  return (
    <div className="rounded-xl border border-line bg-white overflow-x-auto">
      <table className="w-full text-left border-collapse text-xs min-w-[680px]">
        <thead>
          <tr className="border-b border-line bg-[#faf6ea] text-ink-soft">
            <th className="py-2.5 px-3 font-bold">Alternative</th>
            <th className="py-2.5 px-3 font-bold text-right">Price/kg</th>
            <th className="py-2.5 px-3 font-bold text-right">Stock</th>
            <th className="py-2.5 px-3 font-bold">Status</th>
            <th className="py-2.5 px-3 font-bold">Reason / Blocking Conditions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {candidates.map((c) => (
            <tr key={c.ingredient.normalizedName}>
              <td className="py-2.5 px-3 font-bold text-ink">{c.ingredient.name}</td>
              <td className="py-2.5 px-3 text-right tabular-nums">
                {c.ingredient.effectivePricePerKg !== null ? `Rs ${fmtNum(c.ingredient.effectivePricePerKg)}` : '—'}
              </td>
              <td className="py-2.5 px-3 text-right tabular-nums">{fmtNum(c.ingredient.stockKg)} kg</td>
              <td className="py-2.5 px-3">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${c.eligible ? 'bg-leaf-100 text-leaf-700' : 'bg-clay-100 text-clay-500'}`}>
                  {c.eligible ? 'Eligible' : 'Blocked'}
                </span>
              </td>
              <td className="py-2.5 px-3 text-ink-soft">
                {c.eligible ? c.recommendationReason : c.blockingReasons.join(' ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VerifiedComparisonChart({ comp }: { comp: NonNullable<EvaluatedCandidate['nutritionComparison']> }) {
  const rows = [
    { label: 'Protein', orig: comp.origProteinPer100g, alt: comp.altProteinPer100g, unit: 'g' },
    { label: 'Iron', orig: comp.origIronPer100g, alt: comp.altIronPer100g, unit: 'mg' },
    { label: 'Fibre', orig: comp.origFibrePer100g, alt: comp.altFibrePer100g, unit: 'g' },
  ];
  return (
    <div className="rounded-xl border border-line bg-[#faf6ea] p-4 flex flex-col gap-2">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <span className="pp-eyebrow">Verified Nutritional Comparison (per 100g)</span>
        <div className="flex items-center gap-4 text-[11px] font-bold">
          <span className="inline-flex items-center gap-1.5 text-ink-soft"><span className="w-2.5 h-2.5 rounded-sm bg-[#c9bfa4] inline-block" /> Original</span>
          <span className="inline-flex items-center gap-1.5 text-leaf-700"><span className="w-2.5 h-2.5 rounded-sm bg-leaf-600 inline-block" /> Alternative</span>
        </div>
      </div>
      <div className="flex flex-col gap-2.5 mt-1">
        {rows.map((r) => {
          const maxV = Math.max(r.orig, r.alt, 1);
          return (
            <div key={r.label} className="grid grid-cols-[64px_1fr_118px] items-center gap-2 text-xs">
              <span className="font-bold text-ink-soft">{r.label}</span>
              <div className="flex flex-col gap-1">
                <div className="h-2 rounded-full bg-[#e6dfce] overflow-hidden">
                  <div className="h-full rounded-full bg-[#c9bfa4]" style={{ width: `${(r.orig / maxV) * 100}%` }} />
                </div>
                <div className="h-2 rounded-full bg-[#e6dfce] overflow-hidden">
                  <div className="h-full rounded-full bg-leaf-600" style={{ width: `${(r.alt / maxV) * 100}%` }} />
                </div>
              </div>
              <span className="text-right font-bold tabular-nums text-leaf-700">
                {fmt1(r.alt)} vs {fmt1(r.orig)} {r.unit}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function VerificationModal({
  ingredients,
  store,
  selectedRecipe,
  onClose,
  onSave,
}: {
  ingredients: IngredientRecord[];
  store: SubstitutionMetadataStore;
  selectedRecipe: SubstitutionRecipe | null;
  onClose: () => void;
  onSave: (next: SubstitutionMetadataStore) => void;
}) {
  const [ingNorm, setIngNorm] = useState(ingredients[0]?.normalizedName ?? '');
  const existingNutr = store.nutrition[ingNorm];
  const existingCompat = store.compatibility[ingNorm];

  const [protein, setProtein] = useState(existingNutr?.proteinPer100g?.toString() ?? '');
  const [iron, setIron] = useState(existingNutr?.ironPer100g?.toString() ?? '');
  const [fibre, setFibre] = useState(existingNutr?.fibrePer100g?.toString() ?? '');
  const [complement, setComplement] = useState(existingNutr?.complement ?? false);
  const [sourceRef, setSourceRef] = useState(existingNutr?.sourceRef ?? '');
  const [markVerified, setMarkVerified] = useState(existingNutr?.status === 'verified');

  const [roles, setRoles] = useState<string[]>(existingCompat?.compatibleRoles ?? []);
  const [dietaryTags, setDietaryTags] = useState<DietaryTag[]>(existingCompat?.dietaryTags ?? ['veg']);
  const [allergenStatus, setAllergenStatus] = useState<AllergenStatus>(existingCompat?.allergenStatus ?? 'pending_verification');
  const [allergensText, setAllergensText] = useState((existingCompat?.allergens ?? []).join(', '));

  // Optional recipe base-dish nutrition fields
  const [baseProt, setBaseProt] = useState(selectedRecipe?.otherNutritionPerServing?.protein.toString() ?? '');
  const [baseIron, setBaseIron] = useState(selectedRecipe?.otherNutritionPerServing?.iron.toString() ?? '');
  const [baseFibre, setBaseFibre] = useState(selectedRecipe?.otherNutritionPerServing?.fibre.toString() ?? '');
  const [baseSource, setBaseSource] = useState(selectedRecipe?.otherNutritionPerServing?.sourceRef ?? '');
  const [baseVerified, setBaseVerified] = useState(selectedRecipe?.otherNutritionPerServing?.status === 'verified');

  const [error, setError] = useState<string | null>(null);

  const pickIngredient = (norm: string) => {
    setIngNorm(norm);
    const n = store.nutrition[norm];
    const c = store.compatibility[norm];
    setProtein(n?.proteinPer100g?.toString() ?? '');
    setIron(n?.ironPer100g?.toString() ?? '');
    setFibre(n?.fibrePer100g?.toString() ?? '');
    setComplement(n?.complement ?? false);
    setSourceRef(n?.sourceRef ?? '');
    setMarkVerified(n?.status === 'verified');
    setRoles(c?.compatibleRoles ?? []);
    setDietaryTags(c?.dietaryTags ?? ['veg']);
    setAllergenStatus(c?.allergenStatus ?? 'pending_verification');
    setAllergensText((c?.allergens ?? []).join(', '));
    setError(null);
  };

  const toggleRole = (role: string) =>
    setRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));

  const toggleDiet = (tag: DietaryTag) =>
    setDietaryTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const pNum = protein.trim() === '' ? null : Number(protein);
    const iNum = iron.trim() === '' ? null : Number(iron);
    const fNum = fibre.trim() === '' ? null : Number(fibre);

    if (markVerified) {
      if (
        pNum === null || !Number.isFinite(pNum) || pNum < 0 ||
        iNum === null || !Number.isFinite(iNum) || iNum < 0 ||
        fNum === null || !Number.isFinite(fNum) || fNum < 0
      ) {
        setError('Enter valid non-negative Protein, Iron, and Fibre values before marking verified.');
        return;
      }
      if (!sourceRef.trim()) {
        setError('A source citation (e.g. lab sheet ID or IFCT-2017 reference) is required to mark nutrition as verified.');
        return;
      }
    }

    const nextRecipes = [...store.recipes];
    if (selectedRecipe && baseVerified) {
      const bp = Number(baseProt);
      const bi = Number(baseIron);
      const bf = Number(baseFibre);
      if (!Number.isFinite(bp) || bp < 0 || !Number.isFinite(bi) || bi < 0 || !Number.isFinite(bf) || bf < 0) {
        setError('Base-dish nutrition values must be valid non-negative numbers.');
        return;
      }
      if (!baseSource.trim()) {
        setError('A source citation is required to mark base-dish nutrition as verified.');
        return;
      }
      const rIdx = nextRecipes.findIndex((r) => r.id === selectedRecipe.id);
      if (rIdx >= 0) {
        nextRecipes[rIdx] = {
          ...nextRecipes[rIdx],
          otherNutritionPerServing: {
            protein: bp,
            iron: bi,
            fibre: bf,
            complement: selectedRecipe.otherNutritionPerServing?.complement ?? false,
            sourceRef: baseSource.trim(),
            status: 'verified',
            verifiedAt: new Date().toISOString().slice(0, 10),
          },
        };
      }
    }

    const next: SubstitutionMetadataStore = {
      ...store,
      nutrition: {
        ...store.nutrition,
        [ingNorm]: {
          normalizedName: ingNorm,
          proteinPer100g: pNum,
          ironPer100g: iNum,
          fibrePer100g: fNum,
          complement,
          status: markVerified ? 'verified' : 'unverified',
          sourceRef: sourceRef.trim(),
          verifiedAt: markVerified ? new Date().toISOString().slice(0, 10) : null,
        },
      },
      compatibility: {
        ...store.compatibility,
        [ingNorm]: {
          normalizedName: ingNorm,
          compatibleRoles: roles,
          dietaryTags,
          allergenStatus,
          allergens: allergenStatus === 'verified' ? normalizeAllergenList(allergensText) : [],
        },
      },
      recipes: nextRecipes,
    };
    onSave(next);
  };

  return (
    <Modal title="Verified nutrition, allergens & compatibility" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        <p className="pp-fine">
          Recommendations stay blocked until both original and alternative ingredients plus the base recipe have <b>verified</b> data with a source citation. Values are saved locally only.
        </p>

        <label>
          <span className="pp-label">Ingredient</span>
          <select className="pp-input" value={ingNorm} onChange={(e) => pickIngredient(e.target.value)}>
            {ingredients.map((i) => (
              <option key={i.normalizedName} value={i.normalizedName}>{i.name}</option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-3 gap-2">
          <label>
            <span className="pp-label">Protein g/100g</span>
            <input className="pp-input" type="number" step="0.1" min={0} value={protein} onChange={(e) => setProtein(e.target.value)} />
          </label>
          <label>
            <span className="pp-label">Iron mg/100g</span>
            <input className="pp-input" type="number" step="0.1" min={0} value={iron} onChange={(e) => setIron(e.target.value)} />
          </label>
          <label>
            <span className="pp-label">Fibre g/100g</span>
            <input className="pp-input" type="number" step="0.1" min={0} value={fibre} onChange={(e) => setFibre(e.target.value)} />
          </label>
        </div>

        <label>
          <span className="pp-label">Nutrition source citation (required if verified)</span>
          <input className="pp-input" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} placeholder="e.g. IFCT-2017 table ref or Lab Report #12" />
        </label>

        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={complement} onChange={(e) => setComplement(e.target.checked)} />
            Legume/pulse/milk/egg (complementary protein)
          </label>
          <label className="flex items-center gap-1.5 font-bold text-leaf-700">
            <input type="checkbox" checked={markVerified} onChange={(e) => setMarkVerified(e.target.checked)} />
            Mark ingredient nutrition verified
          </label>
        </div>

        <div className="border-t border-line pt-3">
          <span className="pp-label">Compatible culinary roles</span>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(ROLE_TAG_LABELS).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${roles.includes(k) ? 'bg-leaf-600 text-white border-leaf-600' : 'bg-white text-ink-soft border-line'}`}
                onClick={() => toggleRole(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="pp-label">Dietary tags</span>
          <div className="flex flex-wrap gap-1.5">
            {(['veg', 'vegan', 'egg', 'non_veg'] as DietaryTag[]).map((tag) => (
              <button
                key={tag}
                type="button"
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border capitalize ${dietaryTags.includes(tag) ? 'bg-leaf-600 text-white border-leaf-600' : 'bg-white text-ink-soft border-line'}`}
                onClick={() => toggleDiet(tag)}
              >
                {tag.replace('_', '-')}
              </button>
            ))}
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-2">
          <label>
            <span className="pp-label">Allergen verification status</span>
            <select className="pp-input" value={allergenStatus} onChange={(e) => setAllergenStatus(e.target.value as AllergenStatus)}>
              <option value="pending_verification">Pending verification</option>
              <option value="unknown">Unknown</option>
              <option value="verified">Verified declaration</option>
            </select>
          </label>
          {allergenStatus === 'verified' && (
            <label>
              <span className="pp-label">Declared allergens (comma-separated)</span>
              <input className="pp-input" value={allergensText} onChange={(e) => setAllergensText(e.target.value)} placeholder="Leave blank if verified none" />
            </label>
          )}
        </div>

        {selectedRecipe && (
          <div className="border-t border-line pt-3 flex flex-col gap-2">
            <span className="pp-label">Base-dish nutrition for {selectedRecipe.dishName} (excluding substituted line)</span>
            <div className="grid grid-cols-3 gap-2">
              <input className="pp-input" type="number" step="0.1" min={0} placeholder="Protein g" value={baseProt} onChange={(e) => setBaseProt(e.target.value)} />
              <input className="pp-input" type="number" step="0.1" min={0} placeholder="Iron mg" value={baseIron} onChange={(e) => setBaseIron(e.target.value)} />
              <input className="pp-input" type="number" step="0.1" min={0} placeholder="Fibre g" value={baseFibre} onChange={(e) => setBaseFibre(e.target.value)} />
            </div>
            <input className="pp-input" placeholder="Base-dish source citation" value={baseSource} onChange={(e) => setBaseSource(e.target.value)} />
            <label className="flex items-center gap-1.5 text-xs font-bold text-leaf-700">
              <input type="checkbox" checked={baseVerified} onChange={(e) => setBaseVerified(e.target.checked)} />
              Mark base-dish nutrition verified
            </label>
          </div>
        )}

        {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">{error}</p>}

        <div className="flex gap-2 mt-1">
          <button type="submit" className="pp-btn">Save verified settings</button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
