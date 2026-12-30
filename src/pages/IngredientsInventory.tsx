import { useSharedMarketPrices } from '@/lib/useSharedMarketPrices';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Pencil,
  Package,
  Upload,
  RefreshCw,
  Trash2,
  Search,
  AlertTriangle,
  Database,
  Download,
  X,
  FlaskConical,
  TrendingUp,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  DATA_SOURCE_LABELS,
  PRICE_SPIKE_THRESHOLD_PCT,
  computeInventorySummary,
  filterIngredients,
  getEffectivePrice,
  getPriceChangePct,
  getStockShortageKg,
  ingredientRepository,
  isLowStock,
  isPriceSpike,
  parseIngredientCsv,
  type CsvParseResult,
  type IngredientCategory,
  type IngredientFilter,
  type IngredientRecord,
  type PriceDataSource,
} from '@/lib/ingredients';
import { Banner, EmptyState, Modal, Spinner, Toast, useToast } from '@/components/ui';
import { NutritionDatasetPanel } from '@/components/NutritionDatasetPanel';
import { MarketPricesPanel } from '@/components/MarketPricesPanel';
import {
  DOCA_OFFICIAL_REFERENCE_LABEL,
  DOCA_RETAIL_REFERENCE_LABEL,
  applyMarketRefToIngredients,
  getMarketReferencesForIngredient,
  getOfficialWholesaleReferenceForIngredient,
  refreshMarketPricesViaProxy,
  saveMarketPriceStore,
  type MarketPriceStore,
} from '@/lib/marketPrices';
import {
  loadSubstitutionStore,
  reevaluateApprovals,
  saveSubstitutionStore,
} from '@/lib/substitutions';
import { supabase, isLiveMode } from '@/lib/supabase';
import {
  computeNutritionDatasetSummary,
  formatPercentValue,
  isRecordAuthorisedForCalculation,
  nutritionDatasetRepository,
  resolveMappedNutritionRecord,
  type NutritionDatasetStore,
} from '@/lib/nutritionDataset';

const CATEGORIES = Object.keys(CATEGORY_LABELS) as IngredientCategory[];

const SOURCE_BADGE: Record<PriceDataSource, string> = {
  live: 'bg-leaf-100 text-leaf-700',
  cached: 'bg-sand text-ink-soft',
  manual: 'bg-blue-50 text-blue-800',
  sample: 'bg-turm-100 text-turm-700',
};

function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatPct(pct: number): string {
  const rounded = Math.round(pct);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function formatPrice(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/**
 * Round 3 Module 1: Ingredient Prices & Inventory Management.
 * Reference UI: public/assets/aistudio/ingredients_prices_inventory_ff16d48c.html
 * Storage: local development repository (swappable to Supabase after migration review).
 */
export function IngredientsInventory() {
  const [view, setView] = useState<'inventory' | 'market' | 'nutrition'>('inventory');
  const [items, setItems] = useState<IngredientRecord[] | null>(null);
  const { store: marketStore, setStore: setMarketStore, error: marketError, loading: marketLoading } = useSharedMarketPrices();
  const [nutritionStore, setNutritionStore] = useState<NutritionDatasetStore>(() => nutritionDatasetRepository.load());
  const [refreshingMarket, setRefreshingMarket] = useState(false);
  const [filter, setFilter] = useState<IngredientFilter>('all');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [prefillAddName, setPrefillAddName] = useState('');
  const [editPriceFor, setEditPriceFor] = useState<string | null>(null);
  const [updateStockFor, setUpdateStockFor] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<IngredientRecord | null>(null);

  const { toast, show } = useToast();

  useEffect(() => {
    let alive = true;
    ingredientRepository
      .list()
      .then((list) => {
        if (!alive) return;
        setItems(list);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setItems([]);
        setNotice({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Could not load ingredient records from local storage.',
        });
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (view === 'inventory') {
      setNutritionStore(nutritionDatasetRepository.load());
    }
  }, [view]);

  const summary = useMemo(() => computeInventorySummary(items ?? []), [items]);
  const nutritionSummary = useMemo(() => computeNutritionDatasetSummary(nutritionStore), [nutritionStore]);
  const visible = useMemo(() => filterIngredients(items ?? [], filter, query), [items, filter, query]);

  const reload = async () => {
    const list = await ingredientRepository.list();
    setItems(list);
  };

  const applyWholesaleRefsAndReevaluate = async (nextMarketStore: MarketPriceStore) => {
    const currentItems = await ingredientRepository.list();
    const { updatedIngredients, syncedCount, preservedPurchaseCount } = applyMarketRefToIngredients(
      currentItems,
      nextMarketStore,
    );
    if (syncedCount > 0) {
      for (const updated of updatedIngredients) {
        const orig = currentItems.find((x) => x.id === updated.id);
        if (!orig) continue;
        if (
          orig.marketRefPricePerKg !== updated.marketRefPricePerKg ||
          orig.marketRefDate !== updated.marketRefDate ||
          orig.retailRefPricePerKg !== updated.retailRefPricePerKg ||
          orig.retailRefDate !== updated.retailRefDate
        ) {
          await ingredientRepository.updatePrice(updated.id, {
            // NEVER overwrite actual canteen purchase price
            purchasePricePerKg: orig.purchasePricePerKg,
            marketRefPricePerKg: updated.marketRefPricePerKg,
            marketRefDate: updated.marketRefDate ?? undefined,
            retailRefPricePerKg: updated.retailRefPricePerKg ?? null,
            retailRefDate: updated.retailRefDate ?? null,
            dataSource:
              orig.purchasePricePerKg === null
                ? 'cached'
                : orig.dataSource === 'live'
                  ? 'cached'
                  : orig.dataSource,
          });
        }
      }
      const reloaded = await ingredientRepository.list();
      setItems(reloaded);

      // Re-evaluate active weekly substitution approvals against updated market refs
      const subStore = loadSubstitutionStore();
      if (subStore.approvals.length > 0) {
        const nextApprovals = reevaluateApprovals(
          subStore.approvals,
          reloaded,
          subStore,
          'mixed',
          'equal',
          new Date(),
          nextMarketStore,
        );
        saveSubstitutionStore({ ...subStore, approvals: nextApprovals });
      }
      show(
        `Synced ${syncedCount} market ref${syncedCount === 1 ? '' : 's'} (${preservedPurchaseCount} canteen purchase price${preservedPurchaseCount === 1 ? '' : 's'} preserved).`,
      );
      setNotice({
        tone: 'info',
        text: `Synced ${syncedCount} verified wholesale/retail reference price${syncedCount === 1 ? '' : 's'}. ${preservedPurchaseCount} canteen actual purchase price${preservedPurchaseCount === 1 ? '' : 's'} remained untouched, and active substitution approvals were re-evaluated.`,
      });
    } else {
      setNotice({
        tone: 'warn',
        text: 'No matching verified commodity mappings had mandi price records to sync. Verify mappings in the Market & Egg Prices tab.',
      });
    }
  };

  const handleRefreshMarketPrices = async () => {
    setRefreshingMarket(true);
    try {
      let authToken: string | null = null;
      try {
        const sessionRes = await supabase.auth.getSession();
        const maybeSession = sessionRes.data.session as { access_token?: string } | null;
        if (maybeSession?.access_token) authToken = maybeSession.access_token;
      } catch {
        authToken = null;
      }
      const result = await refreshMarketPricesViaProxy(marketStore, { authToken });
      await saveMarketPriceStore(result.store, undefined, marketStore);
      setMarketStore(result.store);

      if (result.status === 'live') {
        await applyWholesaleRefsAndReevaluate(result.store);
      } else {
        setNotice({
          tone: result.status === 'stale' ? 'warn' : 'warn',
          text: `${result.message}${result.preservedStaleCount > 0 ? ` Retained ${result.preservedStaleCount} previous cached record(s) marked Stale.` : ''} Actual canteen purchase prices were not modified.`,
        });
      }
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Market price refresh failed." });
    } finally {
      setRefreshingMarket(false);
    }
  };

  const handleEditIngredientPurchase = (normalizedName: string, displayName: string) => {
    const existing = (items ?? []).find((x) => x.normalizedName === normalizedName);
    setView('inventory');
    if (existing) {
      setEditPriceFor(existing.id);
      return;
    }
    setPrefillAddName(displayName);
    setAddOpen(true);
  };

  if (items === null) {
    return <Spinner label="Loading ingredient inventory…" />;
  }

  const spikePreview = summary.priceSpikes
    .slice(0, 3)
    .map((x) => `${x.name} (${formatPct(getPriceChangePct(x) ?? 0)})`)
    .join(', ');
  const lowPreview = summary.lowStock
    .slice(0, 3)
    .map((x) => `${x.name} (${formatNum(x.stockKg)}/${formatNum(x.weeklyRequiredKg)} kg)`)
    .join(', ');

  return (
    <div className="flex flex-col gap-4">
      {/* Section View Switcher (admin-protected inside App.tsx) */}
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Ingredients workspace views">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'inventory'}
          className={`pp-chip !min-h-[40px] text-xs inline-flex items-center gap-1.5 ${view === 'inventory' ? 'pp-chip-on' : ''}`}
          onClick={() => setView('inventory')}
        >
          <Package size={14} /> Prices &amp; Inventory
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'market'}
          className={`pp-chip !min-h-[40px] text-xs inline-flex items-center gap-1.5 ${view === 'market' ? 'pp-chip-on' : ''}`}
          onClick={() => setView('market')}
        >
          <TrendingUp size={14} /> Market &amp; Egg Prices
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'nutrition'}
          className={`pp-chip !min-h-[40px] text-xs inline-flex items-center gap-1.5 ${view === 'nutrition' ? 'pp-chip-on' : ''}`}
          onClick={() => setView('nutrition')}
        >
          <FlaskConical size={14} /> Nutrition Dataset
        </button>
      </div>

      {view === 'nutrition' ? (
        <NutritionDatasetPanel ingredients={items} />
      ) : view === 'market' ? (
        marketLoading ? <Spinner /> : marketError ? <Banner tone="warn">Shared market prices could not load: {marketError}. Reload before editing.</Banner> : <MarketPricesPanel
          store={marketStore}
          ingredients={items}
          refreshing={refreshingMarket}
          onStoreChange={setMarketStore}
          onRefresh={handleRefreshMarketPrices}
          onApplyWholesaleRefs={async next => { try { await applyWholesaleRefsAndReevaluate(next); } catch (err) { setNotice({ tone: "error", text: err instanceof Error ? err.message : "Price synchronization failed." }); } }}
          onEditIngredientPurchase={handleEditIngredientPurchase}
        />
      ) : (
        <>
      {/* Data transparency & storage mode banners */}
      <Banner tone="warn">
        <b className="inline-flex items-center gap-1.5">
          <Database size={14} className="text-turm-700" /> {isLiveMode ? "Shared Supabase inventory" : "Local development storage active."}
        </b>{' '}
        {isLiveMode ? "Ingredient edits are saved to the live database. Nutrition and substitution approval data remain browser-local." : "Ingredient records are stored in this browser and are not shared across devices."}
      </Banner>
      <Banner>
        <b>Data transparency.</b> Canteen actual purchase prices always take priority over government wholesale and retail references. Dated DoCA PMS market snapshots are labelled <b>Dated Govt Ref</b> (never <i>Live</i>), sample records are clearly isolated, and unmatched items remain open for manual canteen price entry.
      </Banner>

      {/* Title & Action Bar */}
      <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-1">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-ink">Ingredient Prices &amp; Inventory</h1>
          <p className="pp-fine mt-0.5">Track canteen purchase rates, wholesale reference prices, stock against weekly demand, and price spikes.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="pp-btn !min-h-[42px] !px-3.5 text-xs" onClick={() => setAddOpen(true)}>
            <Plus size={16} /> Add Ingredient
          </button>
          <button
            type="button"
            className="pp-btn-ghost !min-h-[42px] !px-3.5 text-xs"
            disabled={items.length === 0}
            onClick={() => setEditPriceFor(items[0]?.id ?? null)}
          >
            <Pencil size={15} /> Edit Price
          </button>
          <button
            type="button"
            className="pp-btn-ghost !min-h-[42px] !px-3.5 text-xs"
            disabled={items.length === 0}
            onClick={() => setUpdateStockFor(items[0]?.id ?? null)}
          >
            <Package size={15} /> Update Stock
          </button>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl bg-white text-ink border-[1.5px] border-line font-semibold text-xs hover:bg-sand transition"
            onClick={() => setImportOpen(true)}
          >
            <Upload size={15} /> Import CSV
          </button>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl bg-turm-100 text-turm-700 border-[1.5px] border-turm-300 font-semibold text-xs hover:bg-turm-200/70 transition disabled:opacity-60"
            disabled={refreshingMarket}
            onClick={handleRefreshMarketPrices}
          >
            <RefreshCw size={15} className={refreshingMarket ? 'animate-spin' : ''} />{' '}
            {refreshingMarket ? 'Refreshing…' : 'Refresh Market Prices'}
          </button>
        </div>
      </section>

      {/* Inline feedback banner */}
      {notice && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed flex items-start justify-between gap-3 ${
            notice.tone === 'error'
              ? 'bg-clay-50 border-clay-200 text-clay-500'
              : notice.tone === 'warn'
                ? 'bg-turm-50 border-turm-300 text-turm-700'
                : 'bg-leaf-50 border-leaf-200 text-leaf-700'
          }`}
          role="status"
        >
          <span>{notice.text}</span>
          <button type="button" className="font-bold text-xs underline shrink-0" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* Summary Metric Strip */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Tracked Ingredients</span>
          <p className="text-2xl font-extrabold tracking-tight text-ink mt-1 tabular-nums">{summary.total} items</p>
          <p className="pp-fine mt-0.5">
            {summary.bySource.live} Live · {summary.bySource.cached} Cached · {summary.bySource.manual} Manual · {summary.bySource.sample} Sample
          </p>
        </div>
        <div className="rounded-2xl border border-clay-200 bg-clay-50/70 shadow-card p-4">
          <span className="pp-eyebrow !text-clay-500">Expensive / Price Spikes</span>
          <p className="text-2xl font-extrabold tracking-tight text-clay-500 mt-1 tabular-nums">{summary.priceSpikes.length} flagged</p>
          <p className="pp-fine !text-clay-500 mt-0.5">
            {summary.priceSpikes.length > 0
              ? spikePreview
              : `No increases of ${PRICE_SPIKE_THRESHOLD_PCT}% or more vs previous price`}
          </p>
        </div>
        <div className="rounded-2xl border border-turm-200 bg-turm-50/80 shadow-card p-4">
          <span className="pp-eyebrow !text-turm-700">Low Stock Alerts</span>
          <p className="text-2xl font-extrabold tracking-tight text-turm-700 mt-1 tabular-nums">
            {summary.lowStock.length} below weekly req.
          </p>
          <p className="pp-fine !text-turm-700 mt-0.5">
            {summary.lowStock.length > 0
              ? `${lowPreview} · Total shortage ${formatNum(summary.totalShortageKg)} kg`
              : 'All tracked ingredients meet weekly demand'}
          </p>
        </div>
      </section>

      {/* Filter Chips & Search */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`pp-chip !min-h-[40px] text-xs ${filter === 'all' ? 'pp-chip-on' : ''}`}
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            All ({summary.total})
          </button>
          <button
            type="button"
            className={`pp-chip !min-h-[40px] text-xs ${filter === 'alert' ? 'pp-chip-on' : ''}`}
            aria-pressed={filter === 'alert'}
            onClick={() => setFilter('alert')}
          >
            Expensive &amp; Low Stock ({summary.alertCount})
          </button>
          <button
            type="button"
            className={`pp-chip !min-h-[40px] text-xs ${filter === 'sample' ? 'pp-chip-on' : ''}`}
            aria-pressed={filter === 'sample'}
            onClick={() => setFilter('sample')}
          >
            Sample Data ({summary.bySource.sample})
          </button>
        </div>
        <label className="relative w-full sm:w-64">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft/60 pointer-events-none" />
          <input
            type="search"
            className="pp-input !min-h-[40px] !pl-9 text-sm"
            placeholder="Search ingredient or allergen…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search ingredients"
          />
        </label>
      </div>

      {/* Inventory Table */}
      {visible.length === 0 ? (
        <EmptyState
          icon={<Package size={36} />}
          title={items.length === 0 ? 'No ingredients tracked yet' : 'No matching ingredients'}
          body={
            items.length === 0
              ? 'Add an ingredient manually or import a CSV to start tracking canteen prices and weekly stock.'
              : 'Try switching filter chips or clearing the search box.'
          }
        />
      ) : (
        <section className="pp-card overflow-x-auto">
          <table className="w-full border-collapse text-left min-w-[900px]">
            <thead>
              <tr className="border-b border-line bg-[#faf6ea]">
                <th scope="col" className="py-3 px-4 text-xs font-bold text-ink-soft">Ingredient</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft text-right">Current Price</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft text-right">Prev. &amp; Change</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft text-right">Stock / Req.</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft">Availability</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft">Data Source &amp; Updated</th>
                <th scope="col" className="py-3 px-4 text-xs font-bold text-ink-soft text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visible.map((item) => {
                const eff = getEffectivePrice(item);
                const pct = getPriceChangePct(item);
                const spike = isPriceSpike(item);
                const low = isLowStock(item);
                const shortage = getStockShortageKg(item);
                const refs = getMarketReferencesForIngredient(item.name, marketStore);
                const matchedRef = refs.wholesale ?? refs.retail ?? null;
                const wholesaleRef = refs.wholesale ?? getOfficialWholesaleReferenceForIngredient(item.name, marketStore);
                const rowTone = spike && low
                  ? 'bg-clay-50/50'
                  : spike
                    ? 'bg-clay-50/30'
                    : low
                      ? 'bg-turm-50/50'
                      : '';
                const hasKnownAllergen =
                  item.allergenInfo &&
                  !['pending verification', 'unknown'].includes(item.allergenInfo.trim().toLowerCase());
                const mappedNutrition = resolveMappedNutritionRecord(item.name, nutritionStore);
                const nutritionAuthorised = isRecordAuthorisedForCalculation(mappedNutrition);

                return (
                  <tr key={item.id} className={rowTone}>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold text-ink">{item.name}</span>
                        {!matchedRef && (
                          <span className="inline-block px-2 py-0.5 rounded-full bg-sand text-ink-soft text-[10px] font-bold">
                            No verified govt match
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-xs text-ink-soft">
                        <span>{CATEGORY_LABELS[item.category]}</span>
                        <span>·</span>
                        <span className={hasKnownAllergen ? 'font-semibold text-turm-700' : ''}>
                          Allergen: {item.allergenInfo || 'Pending verification'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px]">
                        {!mappedNutrition ? (
                          <span className="text-ink-soft">Nutrition: Missing / Unmapped</span>
                        ) : nutritionAuthorised ? (
                          <span className="text-leaf-700 font-semibold">
                            [{mappedNutrition.foodCode}] Verified ({mappedNutrition.state}, EP {formatPercentValue(mappedNutrition.ediblePortionBasis)}) · {mappedNutrition.proteinPer100g}g P · {mappedNutrition.ironPer100g}mg Fe · {mappedNutrition.fibrePer100g}g Fib /100g
                          </span>
                        ) : (
                          <span className="text-turm-700 font-semibold">
                            [{mappedNutrition.foodCode}] {mappedNutrition.sourcePermission === 'pending_permission' ? 'Permission pending' : 'Unverified nutrition'}
                          </span>
                        )}
                      </div>
                      {(spike || low) && (
                        <p className={`text-xs font-semibold mt-0.5 ${spike ? 'text-clay-500' : 'text-turm-700'}`}>
                          {spike && low
                            ? `High price + short by ${formatNum(shortage)} kg`
                            : spike
                              ? `Price spike alert (≥ +${PRICE_SPIKE_THRESHOLD_PCT}%)`
                              : `Short by ${formatNum(shortage)} kg — reorder soon`}
                        </p>
                      )}
                      {item.notes && (
                        <p className="pp-fine mt-0.5 max-w-xs truncate" title={item.notes}>{item.notes}</p>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums">
                      <div className="text-sm font-bold text-ink whitespace-nowrap">
                        {eff.pricePerKg !== null ? `Rs ${formatPrice(eff.pricePerKg)}/kg` : '—'}
                      </div>
                      <div className="flex flex-wrap justify-end items-center gap-1 mt-0.5">
                        {eff.basis === 'purchase' && (
                          <span className="px-1.5 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[10px] font-bold">
                            Canteen purchase
                          </span>
                        )}
                        {eff.basis === 'wholesale_ref' && (
                          <>
                            <span className="px-1.5 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[10px] font-bold">
                              Wholesale
                            </span>
                            <span className="text-[10px] text-ink-soft font-semibold">
                              {wholesaleRef?.source === 'doca_pms' ? DOCA_OFFICIAL_REFERENCE_LABEL : 'Govt ref'}
                            </span>
                          </>
                        )}
                        {eff.basis === 'retail_ref' && (
                          <>
                            <span className="px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-800 text-[10px] font-bold">
                              Retail
                            </span>
                            <span className="text-[10px] text-ink-soft font-semibold">
                              {refs.retail?.source === 'doca_pms' ? DOCA_RETAIL_REFERENCE_LABEL : 'Govt ref'}
                            </span>
                          </>
                        )}
                        {eff.basis === null && (
                          <span className="text-[11px] text-clay-500 font-semibold">Manual price needed</span>
                        )}
                      </div>
                      {eff.basis === 'purchase' && (matchedRef || item.marketRefPricePerKg !== null || (item.retailRefPricePerKg ?? null) !== null) && (() => {
                        const secRef = refs.wholesale ?? refs.retail ?? null;
                        const secondaryPrice = secRef?.pricePerKg ?? item.marketRefPricePerKg ?? item.retailRefPricePerKg ?? null;
                        const cls = secRef?.classification ?? (item.marketRefPricePerKg !== null ? 'wholesale' : 'retail');
                        if (secondaryPrice === null) return null;
                        return (
                          <div className="text-[11px] text-ink-soft mt-0.5 flex flex-wrap justify-end items-center gap-1">
                            <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-bold uppercase ${cls === 'wholesale' ? 'bg-leaf-50 text-leaf-700' : 'bg-blue-50 text-blue-800'}`}>
                              {cls}
                            </span>
                            <span>
                              Govt Ref: Rs {formatPrice(secondaryPrice)}/kg
                              {secRef ? ` (${secRef.originalPrice}/${secRef.originalUnit} · ${secRef.priceDate} · ${secRef.source === 'doca_pms' ? 'Dated DoCA' : 'Live'})` : ''}
                            </span>
                          </div>
                        );
                      })()}
                      {eff.basis !== 'purchase' && matchedRef && (
                        <div className="text-[10px] text-ink-soft mt-0.5">
                          {matchedRef.originalPrice}/{matchedRef.originalUnit} · {matchedRef.priceDate} · {matchedRef.source === 'doca_pms' ? 'DoCA PMS' : matchedRef.sourceName}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                      {item.previousPricePerKg !== null ? (
                        <div className={`text-xs font-bold ${spike ? 'text-clay-500' : pct !== null && pct < 0 ? 'text-leaf-600' : 'text-ink-soft'}`}>
                          Rs {formatPrice(item.previousPricePerKg)}
                          {pct !== null && ` (${formatPct(pct)})`}
                        </div>
                      ) : (
                        <span className="text-xs text-ink-soft">—</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                      <div className={`text-sm ${low ? 'font-extrabold text-clay-500' : 'font-semibold text-ink'}`}>
                        {formatNum(item.stockKg)} / {formatNum(item.weeklyRequiredKg)} kg
                      </div>
                      {low && (
                        <div className="text-[11px] font-semibold text-clay-500">
                          -{formatNum(shortage)} kg short
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {low ? (
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${spike ? 'bg-clay-100 text-clay-500' : 'bg-turm-100 text-turm-700'}`}>
                          <span className={`w-2 h-2 rounded-full ${spike ? 'bg-clay-400' : 'bg-turm-400'}`} aria-hidden="true" />
                          Low Stock
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-leaf-100 text-leaf-700 text-[11px] font-bold">
                          <span className="w-2 h-2 rounded-full bg-leaf-500" aria-hidden="true" />
                          In Stock
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold ${SOURCE_BADGE[item.dataSource]}`}>
                        {item.dataSource === 'cached' && matchedRef?.source === 'doca_pms'
                          ? 'Dated Govt Ref'
                          : DATA_SOURCE_LABELS[item.dataSource]}
                      </span>
                      <span className="block pp-fine mt-0.5">
                        {item.dataSource === 'sample'
                          ? 'Demo / Illustrative'
                          : matchedRef?.source === 'doca_pms' && eff.basis !== 'purchase'
                            ? `${matchedRef.priceDate} (DoCA PMS)`
                            : formatDate(item.lastUpdated)}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          className="p-2 rounded-lg text-ink-soft hover:bg-sand hover:text-leaf-600 transition"
                          title={`Edit price for ${item.name}`}
                          aria-label={`Edit price for ${item.name}`}
                          onClick={() => setEditPriceFor(item.id)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          type="button"
                          className="p-2 rounded-lg text-ink-soft hover:bg-sand hover:text-leaf-600 transition"
                          title={`Update stock for ${item.name}`}
                          aria-label={`Update stock for ${item.name}`}
                          onClick={() => setUpdateStockFor(item.id)}
                        >
                          <Package size={15} />
                        </button>
                        <button
                          type="button"
                          className="p-2 rounded-lg text-ink-soft hover:bg-clay-50 hover:text-clay-500 transition"
                          title={`Remove ${item.name}`}
                          aria-label={`Remove ${item.name}`}
                          onClick={() => setConfirmDelete(item)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      <p className="pp-fine flex items-start gap-1.5">
        <AlertTriangle size={14} className="mt-0.5 text-turm-600 shrink-0" />
        Nutrition dataset status: {nutritionSummary.authorisedAndVerified} authorised &amp; verified record{nutritionSummary.authorisedAndVerified === 1 ? '' : 's'}, {nutritionSummary.pendingPermission} permission pending, {nutritionSummary.mappedIngredientCount} ingredient mapping{nutritionSummary.mappedIngredientCount === 1 ? '' : 's'}. Manage records in the Nutrition Dataset tab.
      </p>

      {/* Modals */}
      {addOpen && (
        <AddIngredientModal
          initialName={prefillAddName}
          onClose={() => {
            setAddOpen(false);
            setPrefillAddName('');
          }}
          onSaved={async (created) => {
            await reload();
            setAddOpen(false);
            setPrefillAddName('');
            setNotice({ tone: 'info', text: `Added "${created.name}" (${DATA_SOURCE_LABELS[created.dataSource]}).` });
            show(`Added ${created.name}.`);
          }}
        />
      )}

      {editPriceFor && items.length > 0 && (
        <EditPriceModal
          items={items}
          initialId={editPriceFor}
          marketStore={marketStore}
          onClose={() => setEditPriceFor(null)}
          onSaved={async (updated) => {
            await reload();
            setEditPriceFor(null);
            setNotice({ tone: 'info', text: `Updated price for "${updated.name}" (${DATA_SOURCE_LABELS[updated.dataSource]}).` });
            show(`Price updated for ${updated.name}.`);
          }}
        />
      )}

      {updateStockFor && items.length > 0 && (
        <UpdateStockModal
          items={items}
          initialId={updateStockFor}
          onClose={() => setUpdateStockFor(null)}
          onSaved={async (updated) => {
            await reload();
            setUpdateStockFor(null);
            setNotice({ tone: 'info', text: `Updated stock for "${updated.name}" to ${formatNum(updated.stockKg)} / ${formatNum(updated.weeklyRequiredKg)} kg.` });
            show(`Stock updated for ${updated.name}.`);
          }}
        />
      )}

      {importOpen && (
        <CsvImportModal
          onClose={() => setImportOpen(false)}
          onImported={async (msg, tone) => {
            await reload();
            setImportOpen(false);
            setNotice({ tone, text: msg });
            show(tone === 'error' ? 'CSV import had issues.' : 'CSV import complete.', tone === 'error' ? 'error' : 'ok');
          }}
        />
      )}

      {confirmDelete && (
        <Modal title="Remove ingredient?" onClose={() => setConfirmDelete(null)}>
          <p className="text-sm">
            Remove <b>{confirmDelete.name}</b> from local ingredient inventory? This cannot be undone in this browser.
          </p>
          <div className="flex gap-2 mt-4">
            <button
              type="button"
              className="pp-btn-danger"
              onClick={async () => {
                const name = confirmDelete.name;
                await ingredientRepository.remove(confirmDelete.id);
                setConfirmDelete(null);
                await reload();
                show(`Removed ${name}.`);
              }}
            >
              <Trash2 size={15} /> Confirm remove
            </button>
            <button type="button" className="pp-btn-ghost" onClick={() => setConfirmDelete(null)}>Cancel</button>
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
        </>
      )}
    </div>
  );
}

function parseNumInput(raw: string): number | null {
  if (raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : Number.NaN;
}

function AddIngredientModal({
  initialName = '',
  onClose,
  onSaved,
}: {
  initialName?: string;
  onClose: () => void;
  onSaved: (record: IngredientRecord) => void;
}) {
  const [name, setName] = useState(initialName);
  const [category, setCategory] = useState<IngredientCategory>('pulse');
  const [purchasePrice, setPurchasePrice] = useState('');
  const [marketRefPrice, setMarketRefPrice] = useState('');
  const [previousPrice, setPreviousPrice] = useState('');
  const [stockKg, setStockKg] = useState('0');
  const [weeklyRequiredKg, setWeeklyRequiredKg] = useState('0');
  const [allergenInfo, setAllergenInfo] = useState('Pending verification');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const record = await ingredientRepository.create({
        name,
        category,
        purchasePricePerKg: parseNumInput(purchasePrice),
        marketRefPricePerKg: parseNumInput(marketRefPrice),
        previousPricePerKg: parseNumInput(previousPrice),
        stockKg: parseNumInput(stockKg) ?? Number.NaN,
        weeklyRequiredKg: parseNumInput(weeklyRequiredKg) ?? Number.NaN,
        allergenInfo,
        dataSource: 'manual',
        notes,
      });
      onSaved(record);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add ingredient.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add ingredient" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2">
            <span className="pp-label">Ingredient name *</span>
            <input className="pp-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Chana dal" required />
          </label>
          <label className="sm:col-span-2">
            <span className="pp-label">Category</span>
            <select className="pp-input" value={category} onChange={(e) => setCategory(e.target.value as IngredientCategory)}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </label>
          <label>
            <span className="pp-label">Canteen purchase price (Rs/kg)</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value)} placeholder="Prioritized price" />
          </label>
          <label>
            <span className="pp-label">AGMARKNET ref. price (Rs/kg)</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={marketRefPrice} onChange={(e) => setMarketRefPrice(e.target.value)} placeholder="Optional wholesale ref." />
          </label>
          <label>
            <span className="pp-label">Previous price (Rs/kg, optional)</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={previousPrice} onChange={(e) => setPreviousPrice(e.target.value)} placeholder="For % change" />
          </label>
          <label>
            <span className="pp-label">Allergen info</span>
            <input className="pp-input" value={allergenInfo} onChange={(e) => setAllergenInfo(e.target.value)} maxLength={120} placeholder="Pending verification" />
          </label>
          <label>
            <span className="pp-label">Current stock (kg) *</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={stockKg} onChange={(e) => setStockKg(e.target.value)} required />
          </label>
          <label>
            <span className="pp-label">Weekly required (kg) *</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={weeklyRequiredKg} onChange={(e) => setWeeklyRequiredKg(e.target.value)} required />
          </label>
          <label className="sm:col-span-2">
            <span className="pp-label">Notes (optional)</span>
            <input className="pp-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Supplier note or purchase date" />
          </label>
        </div>
        <p className="pp-fine">Saved as <b>Manually entered</b>. Do not mark an ingredient allergen-free unless verified from the product label or supplier specification.</p>
        {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">{error}</p>}
        <div className="flex gap-2 mt-1">
          <button type="submit" className="pp-btn" disabled={busy}>{busy ? 'Saving…' : 'Save ingredient'}</button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

function EditPriceModal({
  items,
  initialId,
  marketStore,
  onClose,
  onSaved,
}: {
  items: IngredientRecord[];
  initialId: string;
  marketStore: MarketPriceStore;
  onClose: () => void;
  onSaved: (record: IngredientRecord) => void;
}) {
  const [selectedId, setSelectedId] = useState(initialId);
  const current = items.find((i) => i.id === selectedId) ?? items[0];
  const matchedRefs = getMarketReferencesForIngredient(current.name, marketStore);
  const activeGovtRef = matchedRefs.wholesale ?? matchedRefs.retail;
  const [purchasePrice, setPurchasePrice] = useState(current.purchasePricePerKg?.toString() ?? '');
  const [marketRefPrice, setMarketRefPrice] = useState(current.marketRefPricePerKg?.toString() ?? '');
  const [source, setSource] = useState<'manual' | 'cached'>(
    current.dataSource === 'cached' ? 'cached' : 'manual',
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pickIngredient = (id: string) => {
    setSelectedId(id);
    const next = items.find((i) => i.id === id);
    if (next) {
      setPurchasePrice(next.purchasePricePerKg?.toString() ?? '');
      setMarketRefPrice(next.marketRefPricePerKg?.toString() ?? '');
      setSource(next.dataSource === 'cached' ? 'cached' : 'manual');
      setError(null);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const updated = await ingredientRepository.updatePrice(current.id, {
        purchasePricePerKg: parseNumInput(purchasePrice),
        marketRefPricePerKg: parseNumInput(marketRefPrice),
        dataSource: source,
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update price.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Edit ingredient price" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label>
          <span className="pp-label">Ingredient</span>
          <select className="pp-input" value={current.id} onChange={(e) => pickIngredient(e.target.value)}>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        <div className="rounded-xl border border-line bg-[#faf6ea] px-3 py-2 text-xs text-ink-soft">
          {activeGovtRef ? (
            <>
              Matched Govt Ref (<b>{activeGovtRef.classification}</b>): <b>Rs {formatPrice(activeGovtRef.pricePerKg)}/kg</b> ({activeGovtRef.originalPrice}/{activeGovtRef.originalUnit} · {activeGovtRef.priceDate} · {activeGovtRef.source === 'doca_pms' ? 'Dated DoCA PMS' : 'Live API'}). Canteen purchase price always takes priority.
            </>
          ) : (
            <>
              <b>No verified government commodity match</b> (strict mapping — e.g. flour, hybrid vegetables, or unprocessed pulses are not auto-equated). Enter actual canteen bill / purchase rate below.
            </>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className="pp-label">Canteen purchase price (Rs/kg)</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value)} placeholder="Prioritized canteen bill rate" />
          </label>
          <label>
            <span className="pp-label">Official govt / wholesale ref. (Rs/kg)</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={marketRefPrice} onChange={(e) => setMarketRefPrice(e.target.value)} placeholder="Optional govt ref." />
          </label>
        </div>
        <label>
          <span className="pp-label">Price data source label</span>
          <select className="pp-input" value={source} onChange={(e) => setSource(e.target.value as 'manual' | 'cached')}>
            <option value="manual">Manually entered (canteen bill / quote)</option>
            <option value="cached">Cached (previously saved govt / wholesale reference)</option>
          </select>
        </label>
        <p className="pp-fine">
          The current effective price will move to <b>Previous price</b> so % price change updates automatically. Manual edits cannot be labelled <i>Live</i>.
        </p>
        {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">{error}</p>}
        <div className="flex gap-2 mt-1">
          <button type="submit" className="pp-btn" disabled={busy}>{busy ? 'Updating…' : 'Save price'}</button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

function UpdateStockModal({
  items,
  initialId,
  onClose,
  onSaved,
}: {
  items: IngredientRecord[];
  initialId: string;
  onClose: () => void;
  onSaved: (record: IngredientRecord) => void;
}) {
  const [selectedId, setSelectedId] = useState(initialId);
  const current = items.find((i) => i.id === selectedId) ?? items[0];
  const [stockKg, setStockKg] = useState(String(current.stockKg));
  const [weeklyRequiredKg, setWeeklyRequiredKg] = useState(String(current.weeklyRequiredKg));
  const [notes, setNotes] = useState(current.notes);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pickIngredient = (id: string) => {
    setSelectedId(id);
    const next = items.find((i) => i.id === id);
    if (next) {
      setStockKg(String(next.stockKg));
      setWeeklyRequiredKg(String(next.weeklyRequiredKg));
      setNotes(next.notes);
      setError(null);
    }
  };

  const previewStock = parseNumInput(stockKg) ?? 0;
  const previewReq = parseNumInput(weeklyRequiredKg) ?? 0;
  const previewShortage = Number.isFinite(previewStock) && Number.isFinite(previewReq)
    ? Math.max(0, previewReq - previewStock)
    : 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const updated = await ingredientRepository.updateStock(current.id, {
        stockKg: parseNumInput(stockKg) ?? Number.NaN,
        weeklyRequiredKg: parseNumInput(weeklyRequiredKg) ?? Number.NaN,
        notes,
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update stock.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Update ingredient stock" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label>
          <span className="pp-label">Ingredient</span>
          <select className="pp-input" value={current.id} onChange={(e) => pickIngredient(e.target.value)}>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className="pp-label">Current stock (kg) *</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={stockKg} onChange={(e) => setStockKg(e.target.value)} required />
          </label>
          <label>
            <span className="pp-label">Weekly required (kg) *</span>
            <input className="pp-input" type="number" step="0.01" min={0} value={weeklyRequiredKg} onChange={(e) => setWeeklyRequiredKg(e.target.value)} required />
          </label>
        </div>
        <p className={`text-xs font-semibold rounded-xl px-3 py-2 ${previewShortage > 0 ? 'bg-turm-50 text-turm-700 border border-turm-200' : 'bg-leaf-50 text-leaf-700 border border-leaf-200'}`}>
          {previewShortage > 0
            ? `Calculated shortage: ${formatNum(previewShortage)} kg below weekly requirement.`
            : 'Stock meets or exceeds weekly requirement.'}
        </p>
        <label>
          <span className="pp-label">Notes (optional)</span>
          <input className="pp-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Delivery batch or count note" />
        </label>
        {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">{error}</p>}
        <div className="flex gap-2 mt-1">
          <button type="submit" className="pp-btn" disabled={busy}>{busy ? 'Updating…' : 'Save stock'}</button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

const SAMPLE_CSV_TEMPLATE = [
  'ingredient_name,category,purchase_price_per_kg,market_ref_price_per_kg,previous_price_per_kg,stock_kg,weekly_required_kg,allergen_info,notes',
  'Chana dal,pulse,96,90,92,20,25,Pending verification,Example canteen purchase row',
  'Jowar flour,grain,52,,50,30,20,Pending verification,Example grain row',
].join('\n');

function CsvImportModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (message: string, tone: 'info' | 'warn' | 'error') => void;
}) {
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState<CsvParseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setCsvText(text);
      setPreview(parseIngredientCsv(text));
    };
    reader.readAsText(file);
  };

  const downloadTemplate = () => {
    const blob = new Blob([SAMPLE_CSV_TEMPLATE], { type: 'text/csv' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'poshanplate-ingredients-template.csv';
    link.click();
  };

  const runPreview = () => {
    setPreview(parseIngredientCsv(csvText));
  };

  const confirmImport = async () => {
    const parsed = preview ?? parseIngredientCsv(csvText);
    if (parsed.validRows.length === 0) return;
    setBusy(true);
    const result = await ingredientRepository.importMany(parsed.validRows);
    setBusy(false);

    const parts: string[] = [`Imported ${result.added.length} ingredient${result.added.length === 1 ? '' : 's'}`];
    if (result.skippedDuplicates.length > 0) parts.push(`skipped ${result.skippedDuplicates.length} duplicate${result.skippedDuplicates.length === 1 ? '' : 's'}`);
    if (parsed.issues.length > 0) parts.push(`${parsed.issues.length} row issue${parsed.issues.length === 1 ? '' : 's'} ignored`);
    if (result.failed.length > 0) parts.push(`${result.failed.length} failed`);

    const tone = result.added.length === 0 ? 'error' : (result.skippedDuplicates.length > 0 || parsed.issues.length > 0) ? 'warn' : 'info';
    onImported(`${parts.join(' · ')}.`, tone);
  };

  return (
    <Modal title="Import ingredients from CSV" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="pp-fine">
          Required columns: <code>ingredient_name</code> and <code>price_per_kg</code> (or <code>purchase_price_per_kg</code> / <code>market_ref_price_per_kg</code>). Optional: <code>category</code>, <code>previous_price_per_kg</code>, <code>stock_kg</code>, <code>weekly_required_kg</code>, <code>allergen_info</code>, <code>notes</code>. Duplicates and negative values are rejected. Imported rows cannot be tagged <i>Live</i>.
        </p>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs px-3" onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Choose CSV file
          </button>
          <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs px-3" onClick={downloadTemplate}>
            <Download size={14} /> Download template
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
          />
        </div>

        <label>
          <span className="pp-label">Or paste CSV rows</span>
          <textarea
            className="pp-input font-mono text-xs"
            rows={5}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setPreview(null);
            }}
            placeholder={SAMPLE_CSV_TEMPLATE}
          />
        </label>

        {!preview && csvText.trim().length > 0 && (
          <button type="button" className="pp-btn-ghost self-start !min-h-[38px] text-xs" onClick={runPreview}>
            Validate &amp; preview rows
          </button>
        )}

        {preview && (
          <div className="rounded-xl border border-line bg-[#faf6ea] p-3 text-xs flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <b className="text-ink">Validation preview: {preview.validRows.length} valid · {preview.issues.length} issue{preview.issues.length === 1 ? '' : 's'}</b>
              <button type="button" aria-label="Clear preview" onClick={() => setPreview(null)} className="text-ink-soft hover:text-ink">
                <X size={14} />
              </button>
            </div>
            {preview.issues.length > 0 && (
              <ul className="space-y-1 text-clay-500 max-h-28 overflow-y-auto">
                {preview.issues.map((iss, i) => (
                  <li key={i}>Row {iss.row}{iss.name ? ` (${iss.name})` : ''}: {iss.reason}</li>
                ))}
              </ul>
            )}
            {preview.validRows.length > 0 && (
              <p className="pp-fine">Ready to import: {preview.validRows.map((r) => r.name).slice(0, 6).join(', ')}{preview.validRows.length > 6 ? '…' : ''}.</p>
            )}
          </div>
        )}

        <div className="flex gap-2 mt-1">
          <button
            type="button"
            className="pp-btn"
            disabled={busy || !csvText.trim() || (preview !== null && preview.validRows.length === 0)}
            onClick={confirmImport}
          >
            {busy ? 'Importing…' : preview ? `Import ${preview.validRows.length} row${preview.validRows.length === 1 ? '' : 's'}` : 'Validate & import'}
          </button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}
