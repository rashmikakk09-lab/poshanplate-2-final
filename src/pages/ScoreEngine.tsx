import { useSharedMarketPrices } from '@/lib/useSharedMarketPrices';
import { watchAdminAuthorization } from '@/lib/adminAuthorization';
import { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal, Plus, Trash2, Wand2, ArrowRight, Leaf, Mic } from 'lucide-react';
import {
  scoreFull, menuScore, avgOf, shareOfTarget, optimise, sensitivity,
  PROFILES, WEIGHTS, UNCERTAINTY, CONFIDENCE_LABEL, STARTING_MENU, ALL_RECIPES, REPORT_RECIPES,
  fmt1, formatWeightPct,
  type Dish, type Profile, type WeightSet,
} from '@/lib/scoring';
import { ingredientRepository, type IngredientRecord } from '@/lib/ingredients';
import {
  recalculateMenuDishCosts,
  recalculateMenuDishNutrition,
  type DishMarketCostSummary,
  type DishMarketNutritionSummary,
} from '@/lib/nutritionCostService';
import { fmtRupeesExact } from '@/lib/smartRecipes';
import { computeNutritionDatasetSummary, loadNutritionDatasetStore } from '@/lib/nutritionDataset';
import { computeMarketPriceSummary } from '@/lib/marketPrices';
import { ScoreDialDark, ScoreDial, NutrientBar, Banner, EmptyState } from '@/components/ui';
import { PoshanAssistant } from '@/components/PoshanAssistant';
import type { AssistantTabTarget } from '@/lib/voiceAssistant';

interface Props {
  menu: Dish[];
  setMenu: (m: Dish[]) => void;
  profile: Profile;
  setProfile: (p: Profile) => void;
  weights: WeightSet;
  setWeights: (w: WeightSet) => void;
  onNavigate?: (tab: AssistantTabTarget) => void;
}

export function ScoreEngine({ menu, setMenu, profile, setProfile, weights, setWeights, onNavigate }: Props) {
  const [maxSwaps, setMaxSwaps] = useState(3);
  const [useDrafts, setUseDrafts] = useState(false);
  const [extraCost, setExtraCost] = useState(0);
  const [showSensitivity, setShowSensitivity] = useState(false);
  const [adding, setAdding] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [overriddenDishIds, setOverriddenDishIds] = useState<Set<string>>(() => new Set());
  const [isAdmin, setIsAdmin] = useState(false);
  const [ingredients, setIngredients] = useState<IngredientRecord[]>([]);
  const [draft, setDraft] = useState({ name: '', role: 'meal' as Dish['role'], protein: 8, iron: 2, fibre: 3, cost: 40, complement: false });

  useEffect(() => watchAdminAuthorization(state => setIsAdmin(Boolean(state.session))), []);

  useEffect(() => {
    if (!isAdmin) {
      setIngredients([]);
      return;
    }
    let alive = true;
    ingredientRepository
      .list()
      .then((list) => {
        if (alive) setIngredients(list);
      })
      .catch(() => {
        if (alive) setIngredients([]);
      });
    return () => {
      alive = false;
    };
  }, [isAdmin]);

  const pool = useDrafts ? ALL_RECIPES : REPORT_RECIPES;
  const nutritionStore = useMemo(() => loadNutritionDatasetStore(), []);
  const nutritionSummary = useMemo(() => computeNutritionDatasetSummary(nutritionStore), [nutritionStore]);
  const { store: marketStore, error: marketError } = useSharedMarketPrices(isAdmin);
  const marketSummary = useMemo(() => computeMarketPriceSummary(marketStore), [marketStore]);

  const activeIngredients = useMemo(() => (isAdmin ? ingredients : []), [isAdmin, ingredients]);
  const activeNutritionStore = isAdmin ? nutritionStore : null;
  const menuCostSummaries = useMemo(
    () => recalculateMenuDishCosts(menu, activeIngredients, marketStore, overriddenDishIds),
    [menu, activeIngredients, marketStore, overriddenDishIds],
  );
  const costAdjustedMenu = useMemo(() => menuCostSummaries.map((s) => s.dish), [menuCostSummaries]);
  const menuNutritionSummaries = useMemo(
    () => recalculateMenuDishNutrition(costAdjustedMenu, activeNutritionStore, profile, weights),
    [costAdjustedMenu, activeNutritionStore, profile, weights],
  );
  const adjustedMenu = useMemo(
    () => menuNutritionSummaries.map((s, idx) => (overriddenDishIds.has(s.dish.id) ? costAdjustedMenu[idx] : s.dish)),
    [menuNutritionSummaries, costAdjustedMenu, overriddenDishIds],
  );
  const poolCostSummaries = useMemo(
    () => recalculateMenuDishCosts(pool, activeIngredients, marketStore),
    [pool, activeIngredients, marketStore],
  );
  const costAdjustedPool = useMemo(() => poolCostSummaries.map((s) => s.dish), [poolCostSummaries]);
  const poolNutritionSummaries = useMemo(
    () => recalculateMenuDishNutrition(costAdjustedPool, activeNutritionStore, profile, weights),
    [costAdjustedPool, activeNutritionStore, profile, weights],
  );
  const adjustedPool = useMemo(() => poolNutritionSummaries.map((s) => s.dish), [poolNutritionSummaries]);
  const avgPlateCost = useMemo(() => avgOf(adjustedMenu, 'cost'), [adjustedMenu]);

  const menuCostSummaryById = useMemo(
    () => new Map(menuCostSummaries.map((s) => [s.dish.id, s])),
    [menuCostSummaries],
  );
  const menuNutritionSummaryById = useMemo(
    () => new Map(menuNutritionSummaries.map((s) => [s.dish.id, s])),
    [menuNutritionSummaries],
  );
  const recalculatedDishCount = useMemo(
    () => menuCostSummaries.filter((s) => s.costStatus !== 'modelled_baseline').length,
    [menuCostSummaries],
  );
  const verifiedNutritionDishCount = useMemo(
    () => menuNutritionSummaries.filter((s) => s.nutritionStatus === 'verified').length,
    [menuNutritionSummaries],
  );

  const startScore = useMemo(() => menuScore(STARTING_MENU, profile, weights), [profile, weights]);
  const current = menuScore(adjustedMenu, profile, weights);
  const changed = menu.length !== STARTING_MENU.length || menu.some((d, i) => JSON.stringify(d) !== JSON.stringify(STARTING_MENU[i]));
  const optimised = useMemo(
    () => optimise(adjustedMenu, adjustedPool.filter((r) => !adjustedMenu.some((m) => m.id === r.id)), maxSwaps, extraCost, profile, weights),
    [adjustedMenu, adjustedPool, maxSwaps, extraCost, profile, weights],
  );
  const sens = useMemo(() => sensitivity(STARTING_MENU, adjustedMenu), [adjustedMenu]);

  return (
    <div className="flex flex-col gap-6">
      {marketError && <Banner tone="warn">Shared prices unavailable: {marketError}. Showing dated bundled references only.</Banner>}
      {/* Hero */}
      <section className="pp-hero-forest rounded-3xl p-6 text-white">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-4 flex-wrap">
            <ScoreDialDark value={current} />
            <div>
              <span className="text-[11px] uppercase tracking-[0.07em] font-bold text-turm-200/95">
                Menu Poshan Score · {menu.length} dishes · {recalculatedDishCount > 0 ? 'Market & canteen prices linked' : 'Modelled baseline prices'}
              </span>
              <p className="font-display text-4xl font-extrabold tracking-tight pp-tabular">
                {fmt1(current)}<span className="text-base font-medium opacity-75"> / 100</span>
              </p>
              <p className="text-[13px] opacity-90 mt-0.5 pp-tabular">
                {changed ? `Was ${fmt1(startScore)} on the starting menu. ` : 'Starting menu. '}
                Avg plate {fmtRupeesExact(avgPlateCost)} ({fmtRupeesExact(avgPlateCost * 100)} / 100 plates) · Value {fmt1((current / Math.max(1, avgPlateCost)) * 10)} pts per Rs 10
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setVoiceOpen(true)}
            className="inline-flex items-center gap-2.5 min-h-[46px] px-4 rounded-2xl bg-[#fcf9f2] text-leaf-800 font-bold text-sm shadow-[0_4px_14px_rgba(0,0,0,0.16)] border border-white/60 hover:bg-white hover:-translate-y-[1px] transition-[background-color,box-shadow,transform] duration-150 active:translate-y-0 active:scale-[0.98] shrink-0"
            aria-label="Open Poshan Assistant voice commands"
          >
            <span className="h-7 w-7 rounded-full bg-leaf-600 text-white grid place-items-center shadow-sm">
              <Mic size={15} />
            </span>
            <span>Voice Assistant</span>
          </button>
        </div>
        <div className="mt-3">
          <NutrientBar onDark label="Protein, avg share of target" pct={shareOfTarget(adjustedMenu, 'protein', profile)} unit="g" amount={avgOf(adjustedMenu, 'protein')} />
          <NutrientBar onDark label="Iron" pct={shareOfTarget(adjustedMenu, 'iron', profile)} unit="mg" amount={avgOf(adjustedMenu, 'iron')} />
          <NutrientBar onDark label="Fibre" pct={shareOfTarget(adjustedMenu, 'fibre', profile)} unit="g" amount={avgOf(adjustedMenu, 'fibre')} />
        </div>
      </section>

      {voiceOpen && (
        <PoshanAssistant
          onClose={() => setVoiceOpen(false)}
          menu={menu}
          setMenu={setMenu}
          profile={profile}
          weights={weights}
          onNavigate={onNavigate}
        />
      )}

      {/* Profile + weight controls */}
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="pp-card p-4">
          <span className="pp-label flex items-center gap-1.5"><SlidersHorizontal size={13} /> Who eats here</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(PROFILES) as Profile[]).map((k) => (
              <button key={k} type="button" className={`pp-chip ${profile === k ? 'pp-chip-on' : ''}`} aria-pressed={profile === k} onClick={() => setProfile(k)}>
                {PROFILES[k].label}
              </button>
            ))}
          </div>
          <p className="pp-fine mt-2">Per-meal targets: {PROFILES[profile].protein} g protein, {PROFILES[profile].iron} mg iron, {PROFILES[profile].fibre} g fibre.</p>
        </div>
        <div className="pp-card p-4">
          <span className="pp-label flex items-center gap-1.5"><SlidersHorizontal size={13} /> What matters most</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(WEIGHTS) as WeightSet[]).map((k) => (
              <button key={k} type="button" className={`pp-chip ${weights === k ? 'pp-chip-on' : ''}`} aria-pressed={weights === k} onClick={() => setWeights(k)}>
                {WEIGHTS[k].label}
              </button>
            ))}
          </div>
          <p className="pp-fine mt-2">
            Weights: protein {formatWeightPct(WEIGHTS[weights].w[0])}, iron {formatWeightPct(WEIGHTS[weights].w[1])}, fibre {formatWeightPct(WEIGHTS[weights].w[2])}. Score = 70% × weighted mean + 30% × weakest.
          </p>
        </div>
      </section>
      <p className="pp-fine -mt-3 px-1">
        Nutrition dataset: {nutritionSummary.authorisedAndVerified} authorised &amp; verified record{nutritionSummary.authorisedAndVerified === 1 ? '' : 's'} · {nutritionSummary.pendingPermission} pending permission ({verifiedNutritionDishCount}/{adjustedMenu.length} menu dish{adjustedMenu.length === 1 ? '' : 'es'} dynamically calculated) · Market prices: {marketSummary.totalRecords === 0 ? 'not configured yet' : `${marketSummary.wholesaleRecordCount} wholesale, ${marketSummary.retailRecordCount} retail across ${marketSummary.reportingDatesCount} dates (${marketSummary.byStatus.live} live, ${marketSummary.eggRecordCount} egg refs — dated govt snapshots never labelled Live)`}. Prices affect cost only, never Poshan Score v3.
      </p>

      {/* Dish cards */}
      <section>
        <h2 className="text-xl font-extrabold tracking-tight mb-3">Dishes on your menu</h2>
        {menu.length === 0 ? (
          <EmptyState icon={<Leaf size={36} />} title="No dishes on the menu" body="Add a dish below, or reset to the starting menu." />
        ) : (
          <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3 items-start">
            {adjustedMenu.map((d, i) => (
              <DishCard
                key={d.id + i}
                dish={d}
                costSummary={menuCostSummaryById.get(d.id)}
                nutritionSummary={overriddenDishIds.has(d.id) ? undefined : menuNutritionSummaryById.get(d.id)}
                idx={i + 1}
                profile={profile}
                weights={weights}
                options={adjustedPool.filter((r) => r.role === d.role && !adjustedMenu.some((m) => m.id === r.id))}
                onEdit={(nd) => {
                  setOverriddenDishIds((prev) => new Set(prev).add(nd.id));
                  setMenu(menu.map((x, j) => (j === i ? nd : x)));
                }}
                onSwap={(nd) => {
                  setOverriddenDishIds((prev) => {
                    const next = new Set(prev);
                    next.delete(d.id);
                    next.delete(nd.id);
                    return next;
                  });
                  setMenu(menu.map((x, j) => (j === i ? nd : x)));
                }}
                onRemove={menu.length > 1 ? () => setMenu(menu.filter((_, j) => j !== i)) : undefined}
              />
            ))}
          </div>
        )}

        {adding ? (
          <div className="pp-card p-4 mt-3">
            <h3 className="font-bold mb-3">Add a dish</h3>
            <div className="grid gap-3 sm:grid-cols-4">
              <label className="sm:col-span-4">
                <span className="pp-label">Name</span>
                <input className="pp-input" value={draft.name} placeholder="e.g. Lemon rice" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </label>
              <label className="sm:col-span-2">
                <span className="pp-label">Meal role</span>
                <select className="pp-input" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as Dish['role'] })}>
                  <option value="tiffin">Tiffin</option>
                  <option value="meal">Meal</option>
                </select>
              </label>
              <NumField label="Protein g" value={draft.protein} on={(v) => setDraft({ ...draft, protein: v })} />
              <NumField label="Iron mg" value={draft.iron} on={(v) => setDraft({ ...draft, iron: v })} />
              <NumField label="Fibre g" value={draft.fibre} on={(v) => setDraft({ ...draft, fibre: v })} />
              <NumField label="Cost Rs" value={draft.cost} step={1} on={(v) => setDraft({ ...draft, cost: Math.max(1, v) })} />
              <label className="sm:col-span-4 flex items-center gap-2 min-h-[44px] text-sm">
                <input type="checkbox" checked={draft.complement} onChange={(e) => setDraft({ ...draft, complement: e.target.checked })} />
                Has a legume, pulse, milk or egg
              </label>
            </div>
            <div className="flex gap-2 mt-3">
              <button
                type="button"
                className="pp-btn"
                disabled={!draft.name.trim()}
                onClick={() => {
                  setMenu([...menu, { id: 'c' + Date.now(), name: draft.name.trim(), role: draft.role, protein: draft.protein, iron: draft.iron, fibre: draft.fibre, cost: draft.cost, complement: draft.complement, tag: 'C', bank: false }]);
                  setAdding(false);
                  setDraft({ name: '', role: 'meal', protein: 8, iron: 2, fibre: 3, cost: 40, complement: false });
                }}
              >
                Add dish
              </button>
              <button type="button" className="pp-btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <button type="button" className="pp-btn-ghost w-full mt-3" onClick={() => setAdding(true)}>
            <Plus size={18} /> Add a dish to the menu
          </button>
        )}
      </section>

      {/* Optimiser */}
      <section className="pp-card p-5">
        <h2 className="text-xl font-extrabold tracking-tight flex items-center gap-2"><Wand2 size={20} className="text-leaf-600" /> Best swaps for the whole menu</h2>
        <p className="pp-fine mt-1">
          The optimiser tries every allowed combination: same meal role, each recipe used once, up to the swap limit and cost budget. Gains below 3 points are not recommended.
        </p>
        <div className="grid gap-4 sm:grid-cols-3 mt-4">
          <div>
            <span className="pp-label">Max dishes to change</span>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: Math.min(menu.length, 5) + 1 }, (_, n) => (
                <button key={n} type="button" className={`pp-chip ${maxSwaps === n ? 'pp-chip-on' : ''}`} onClick={() => setMaxSwaps(n)}>{n}</button>
              ))}
            </div>
          </div>
          <div>
            <span className="pp-label">Recipe bank used</span>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`pp-chip ${!useDrafts ? 'pp-chip-on' : ''}`} onClick={() => setUseDrafts(false)}>Report recipes (3)</button>
              <button type="button" className={`pp-chip ${useDrafts ? 'pp-chip-on' : ''}`} onClick={() => setUseDrafts(true)}>+ 5 draft recipes</button>
            </div>
          </div>
          <label>
            <span className="pp-label">Extra cost allowed per plate: Rs {extraCost}</span>
            <input type="range" min={0} max={5} step={1} value={extraCost} onChange={(e) => setExtraCost(+e.target.value)} className="w-full accent-leaf-600 min-h-[44px]" />
          </label>
        </div>

        <div className="mt-4 rounded-2xl bg-leaf-100 p-4">
          {optimised.changes.length === 0 ? (
            changed ? (
              <p className="text-sm bg-white rounded-xl border-l-4 border-leaf-600 px-3 py-2">
                <b>Plan applied.</b> No further swap improves the menu by at least 3.0 points with up to {maxSwaps} swap{maxSwaps === 1 ? '' : 's'} and Rs {extraCost} extra per plate.
              </p>
            ) : (
              <p className="text-sm">No swap improves the starting menu by at least 3.0 points under these limits. Raise the swap limit or the extra cost.</p>
            )
          ) : (
            <>
              <p className="text-[15px]">Menu score {fmt1(current)} <ArrowRight size={14} className="inline" /> <strong>{fmt1(optimised.score)}</strong> · avg plate {fmtRupeesExact(optimised.avgCost)} ({fmtRupeesExact(optimised.avgCost * 100)} / 100 plates)</p>
              <ul className="mt-3 flex flex-col gap-2">
                {optimised.changes.map(([from, to]) => (
                  <li key={from.id} className="bg-white rounded-xl px-3 py-2 text-sm">
                    <span className="line-through text-ink-soft">{from.name}</span> <b className="text-leaf-600">→ {to.name}</b>
                    <span className="block text-xs text-ink-soft">{fmt1(scoreFull(from, profile, weights).score)} → {fmt1(scoreFull(to, profile, weights).score)} · {fmtRupeesExact(from.cost)} → {fmtRupeesExact(to.cost)}/plate</span>
                  </li>
                ))}
              </ul>
              <div className="flex gap-2 mt-3">
                <button type="button" className="pp-btn" onClick={() => setMenu(optimised.menu)}>Apply this plan</button>
                <button
                  type="button"
                  className="pp-btn-ghost"
                  disabled={!changed}
                  onClick={() => {
                    setOverriddenDishIds(new Set());
                    setMenu([...STARTING_MENU]);
                  }}
                >
                  Reset menu
                </button>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Sensitivity analysis */}
      <section className="pp-card p-5">
        <h2 className="text-xl font-extrabold tracking-tight">18-scenario sensitivity analysis</h2>
        <p className="pp-fine mt-1">Three consumer profiles × two weight sets × three target scales (0.8, 1.0 and 1.2). Modelled, not measured.</p>
        <button type="button" className="pp-btn-ghost mt-3" onClick={() => setShowSensitivity(!showSensitivity)} aria-expanded={showSensitivity}>
          {showSensitivity ? 'Hide table' : 'Show table'}
        </button>
        {showSensitivity && (
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-xs text-ink-soft border-b border-line">
                  <th className="py-2 pr-3">Profile</th>
                  <th className="py-2 pr-3">Weights</th>
                  <th className="py-2 pr-3">Scale</th>
                  <th className="py-2 pr-3">Before</th>
                  <th className="py-2 pr-3">After</th>
                  <th className="py-2">Change</th>
                </tr>
              </thead>
              <tbody>
                {sens.map((r, i) => (
                  <tr key={i} className="border-b border-line/60">
                    <td className="py-1.5 pr-3">{PROFILES[r.profile].label}</td>
                    <td className="py-1.5 pr-3">{WEIGHTS[r.weights].label}</td>
                    <td className="py-1.5 pr-3">×{r.scale}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{fmt1(r.before)}</td>
                    <td className="py-1.5 pr-3 tabular-nums font-bold">{fmt1(r.after)}</td>
                    <td className={`py-1.5 tabular-nums font-semibold ${r.after - r.before >= 0 ? 'text-leaf-600' : 'text-clay-500'}`}>
                      {r.after - r.before >= 0 ? '+' : ''}{fmt1(r.after - r.before)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Climate awareness — illustrative only */}
      <Banner>
        <b className="flex items-center gap-1.5"><Leaf size={15} className="text-leaf-600" /> Climate note (illustrative only).</b>{' '}
        Millet-forward swaps such as ragi and jowar are generally associated with lower water and input requirements than rice in published literature, but PoshanPlate does not yet validate these indices. Treat any climate reading here as directional illustration, not measurement.
      </Banner>
    </div>
  );
}

function NumField({ label, value, on, step = 0.1 }: { label: string; value: number; on: (v: number) => void; step?: number }) {
  return (
    <label>
      <span className="pp-label">{label}</span>
      <input className="pp-input" type="number" inputMode="decimal" min={0} step={step} value={value} onChange={(e) => on(Math.max(0, parseFloat(e.target.value) || 0))} />
    </label>
  );
}

function DishCard({
  dish, costSummary, nutritionSummary, idx, profile, weights, options, onEdit, onSwap, onRemove,
}: {
  dish: Dish;
  costSummary?: DishMarketCostSummary;
  nutritionSummary?: DishMarketNutritionSummary;
  idx: number;
  profile: Profile;
  weights: WeightSet;
  options: Dish[];
  onEdit: (d: Dish) => void;
  onSwap: (d: Dish) => void;
  onRemove?: () => void;
}) {
  const [panel, setPanel] = useState<'' | 'swap' | 'edit'>('');
  const s = scoreFull(dish, profile, weights);
  const costBadge =
    costSummary?.costStatus === 'market_recalculated'
      ? { label: 'Market / Canteen Ref', cls: 'bg-leaf-100 text-leaf-700' }
      : costSummary?.costStatus === 'partial_reference'
        ? { label: 'Partial Market Ref', cls: 'bg-turm-100 text-turm-700' }
        : { label: 'Modelled baseline', cls: 'bg-sand text-ink-soft' };
  const nutrBadge =
    nutritionSummary?.nutritionStatus === 'verified'
      ? { label: `Calculated · Dataset (${nutritionSummary.nutritionCalc?.foodCodes.join(', ') ?? ''})`, cls: 'bg-leaf-100 text-leaf-700' }
      : nutritionSummary?.nutritionStatus === 'permission_pending'
        ? { label: 'Dataset permission pending', cls: 'bg-turm-100 text-turm-700' }
        : nutritionSummary?.nutritionStatus === 'partial'
          ? { label: 'Partial dataset · Modelled', cls: 'bg-turm-50 text-turm-700' }
          : { label: 'Modelled nutrition', cls: 'bg-sand text-ink-soft' };

  return (
    <article className="pp-card p-4">
      <div className="flex items-center gap-3 mb-2">
        <ScoreDial value={s.score} />
        <div className="min-w-0">
          <span className="pp-eyebrow">{dish.role === 'tiffin' ? 'Tiffin' : 'Meal'} · {idx}</span>
          <h3 className="font-bold leading-snug">{dish.name}</h3>
          <p className="pp-fine tabular-nums">Range {fmt1(s.low)}–{fmt1(s.high)} · {fmtRupeesExact(dish.cost)}/plate ({fmtRupeesExact(dish.cost * 100)} / 100) · {fmt1(s.value)} pts/Rs 10</p>
          <div className="flex flex-wrap gap-1 mt-1">
            <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full ${dish.tag === 'A' ? 'bg-leaf-100 text-leaf-600' : dish.tag === 'B' ? 'bg-blue-50 text-blue-800' : 'bg-turm-100 text-turm-700'}`}>
              {CONFIDENCE_LABEL[dish.tag]} data ±{UNCERTAINTY[dish.tag] * 100}%
            </span>
            <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full ${costBadge.cls}`}>
              {costBadge.label}
            </span>
            <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full ${nutrBadge.cls}`}>
              {nutrBadge.label}
            </span>
          </div>
        </div>
      </div>

      <NutrientBar label="Protein" pct={s.subs[0]} unit="g" amount={dish.protein} />
      <NutrientBar label="Iron" pct={s.subs[1]} unit="mg" amount={dish.iron} />
      <NutrientBar label="Fibre" pct={s.subs[2]} unit="g" amount={dish.fibre} />

      <p className="pp-fine">
        {!dish.complement && 'No legume, pulse, milk or egg: protein counted at 0.83. '}Sub-scores use min(amount ÷ target, 1) × 100.
      </p>

      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" className="pp-btn" aria-expanded={panel === 'swap'} onClick={() => setPanel(panel === 'swap' ? '' : 'swap')}>Suggest swaps</button>
        <button type="button" className="pp-btn-ghost" aria-expanded={panel === 'edit'} onClick={() => setPanel(panel === 'edit' ? '' : 'edit')}>Edit values</button>
        {onRemove && (
          <button type="button" className="pp-btn-danger" onClick={onRemove} aria-label={`Remove ${dish.name}`}>
            <Trash2 size={16} />
          </button>
        )}
      </div>

      {panel === 'swap' && (
        <div className="mt-3 rounded-xl bg-[#faf6ea] p-3">
          {options.length === 0 ? (
            <p className="pp-fine">No unused recipe-bank dish for this meal role.</p>
          ) : (
            options.map((alt) => {
              const altS = scoreFull(alt, profile, weights);
              const gain = altS.score - s.score;
              const cost = alt.cost - dish.cost;
              const confirmed = altS.low > s.high;
              const verdict = gain < 3 ? 'Not recommended' : confirmed ? 'Confirmed' : 'Likely, not confirmed';
              return (
                <div key={alt.id} className="flex justify-between gap-3 items-start py-2 border-b border-line last:border-0">
                  <div className="min-w-0">
                    <strong className="text-sm">{alt.name}</strong>
                    {alt.draft && <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-800">Draft</span>}
                    <p className="pp-fine">
                      {fmt1(s.score)} → {fmt1(altS.score)} ({gain >= 0 ? '+' : ''}{fmt1(gain)}) · Rs {cost === 0 ? '+0' : cost > 0 ? `+${cost}` : `-${-cost}`} · {verdict}
                    </p>
                    <p className="pp-fine">Worst-case gain {fmt1(altS.low - s.high)} (new Low minus old High).</p>
                  </div>
                  <button type="button" className="pp-btn !min-h-[40px] px-3 text-xs" onClick={() => { onSwap(alt); setPanel(''); }}>Use</button>
                </div>
              );
            })
          )}
        </div>
      )}

      {panel === 'edit' && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 rounded-xl bg-[#faf6ea] p-3">
          <NumField label="Protein g" value={dish.protein} on={(v) => onEdit({ ...dish, protein: v })} />
          <NumField label="Iron mg" value={dish.iron} on={(v) => onEdit({ ...dish, iron: v })} />
          <NumField label="Fibre g" value={dish.fibre} on={(v) => onEdit({ ...dish, fibre: v })} />
          <NumField label="Cost Rs" value={dish.cost} step={1} on={(v) => onEdit({ ...dish, cost: Math.max(1, v) })} />
          <label className="sm:col-span-2">
            <span className="pp-label">Data confidence</span>
            <select className="pp-input" value={dish.tag} onChange={(e) => onEdit({ ...dish, tag: e.target.value as Dish['tag'] })}>
              {(['A', 'B', 'C'] as const).map((t) => (
                <option key={t} value={t}>{CONFIDENCE_LABEL[t]} ±{UNCERTAINTY[t] * 100}%</option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-2 flex items-center gap-2 min-h-[44px] text-sm">
            <input type="checkbox" checked={dish.complement} onChange={(e) => onEdit({ ...dish, complement: e.target.checked })} />
            Has a legume, pulse, milk or egg
          </label>
        </div>
      )}
    </article>
  );
}
