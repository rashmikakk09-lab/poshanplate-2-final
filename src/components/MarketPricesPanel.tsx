import { isLiveMode } from '@/lib/supabase';
import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Link2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  AGMARKNET_RESOURCE_ID,
  AGMARKNET_RESOURCE_URL,
  BENGALURU_MARKETS,
  COMMODITY_FORM_LABELS,
  DAILY_SCHEDULING_STATUS_NOTE,
  DOCA_GEOGRAPHIC_COVERAGE,
  DOCA_PMS_SOURCE_NAME,
  DOCA_PMS_SOURCE_URL,
  DOCA_SNAPSHOT_DATE,
  EGG_PRICE_PENDING_NOTE,
  EGG_REGIONS,
  EGG_UNIT_OPTIONS,
  KARNATAKA_DISTRICTS,
  MARKET_STATUS_LABELS,
  NECC_ADVISORY_CLARIFICATION,
  NECC_REFERENCE_URL,
  appendHistoryEntries,
  buildBlankAgmarknetCsvTemplate,
  buildBlankEggCsvTemplate,
  computeMarketPriceSummary,
  computeRecordPriceChangeMetrics,
  createEggPriceRecord,
  evaluateRecordFreshness,
  getComparableCommodityTrends,
  getComparableSpikeAlerts,
  getEggTrendSeries,
  getLatestEggReference,
  getUnmatchedIngredientsList,
  mergeMarketRecords,
  parseAgmarknetCsv,
  parseEggCsv,
  saveMarketPriceStore,
  importDocaRecordsToSupabase,
  loadMarketPriceStoreFromSupabase,
  validateCommodityMapping,
  type AgmarknetCsvParseResult,
  type CommodityForm,
  type CommodityIngredientMapping,
  type ComparableCommodityTrend,
  type EggCsvParseResult,
  type EggPriceRecord,
  type EggPriceUnit,
  type MarketPriceStatus,
  type MarketPriceStore,
} from '@/lib/marketPrices';
import { CANONICAL_BANK_SPECS, CANONICAL_MENU_SPECS } from '@/lib/nutritionCostService';
import { DOCA_REPORTING_DATES } from '@/lib/docaEssentialCommoditiesData';
import { PRICE_SPIKE_THRESHOLD_PCT, type IngredientRecord } from '@/lib/ingredients';
import { Banner, EmptyState, Modal, Toast, useToast } from '@/components/ui';

const STATUS_BADGE: Record<MarketPriceStatus, string> = {
  live: 'bg-leaf-100 text-leaf-700',
  cached: 'bg-sand text-ink-soft',
  manual: 'bg-blue-50 text-blue-800',
  sample: 'bg-turm-100 text-turm-700',
  stale: 'bg-clay-100 text-clay-500',
  unavailable: 'bg-sand text-ink-mute',
};

const FORM_OPTIONS = Object.keys(COMMODITY_FORM_LABELS) as CommodityForm[];

function formatRs(n: number | null, digits = 2): string {
  if (n === null || !Number.isFinite(n)) return '—';
  return `₹${n.toFixed(digits)}`;
}

function formatPct(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
}

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export interface MarketPricesPanelProps {
  store: MarketPriceStore;
  ingredients: IngredientRecord[];
  refreshing: boolean;
  onStoreChange: (next: MarketPriceStore) => void;
  onRefresh: () => void;
  onApplyWholesaleRefs: (nextStore: MarketPriceStore) => void;
  onEditIngredientPurchase?: (normalizedName: string, displayName: string) => void;
}

/**
 * Phase 9: Official AGMARKNET / DoCA PMS Mandi & NECC Advisory Egg Price Panel.
 * Rendered inside the admin-protected Ingredients page.
 */
export function MarketPricesPanel({
  store,
  ingredients,
  refreshing,
  onStoreChange,
  onRefresh,
  onApplyWholesaleRefs,
  onEditIngredientPurchase,
}: MarketPricesPanelProps) {
  const [importOpen, setImportOpen] = useState(false);
  const [eggModalOpen, setEggModalOpen] = useState(false);
  const [eggImportOpen, setEggImportOpen] = useState(false);
  const [mappingModalOpen, setMappingModalOpen] = useState(false);
  const [confirmDeleteEgg, setConfirmDeleteEgg] = useState<EggPriceRecord | null>(null);
  const [recordFilter, setRecordFilter] = useState<'all' | 'wholesale' | 'retail' | 'doca' | 'live' | 'stale' | 'spike'>('all');

  const { toast, show } = useToast();

  const summary = useMemo(() => computeMarketPriceSummary(store), [store]);
  const trends = useMemo(() => getComparableCommodityTrends(store), [store]);
  const eggTrend = useMemo(() => getEggTrendSeries(store), [store]);
  const comparableSpikes = useMemo(() => getComparableSpikeAlerts(store), [store]);
  const latestEggRef = useMemo(() => getLatestEggReference(store), [store]);

  const canonicalAdditionalIngredients = useMemo(() => {
    const map = new Map<string, string>();
    for (const spec of [...Object.values(CANONICAL_BANK_SPECS), ...Object.values(CANONICAL_MENU_SPECS)]) {
      for (const line of spec.lines) {
        if (!map.has(line.normalizedName)) {
          map.set(line.normalizedName, line.displayName);
        }
      }
    }
    return Array.from(map.entries()).map(([normalizedName, displayName]) => ({
      normalizedName,
      displayName,
    }));
  }, []);

  const unmatchedIngredients = useMemo(
    () => getUnmatchedIngredientsList(ingredients, store, canonicalAdditionalIngredients),
    [ingredients, store, canonicalAdditionalIngredients],
  );

  const classificationCounts = useMemo(() => {
    let wholesale = 0;
    let retail = 0;
    for (const r of store.records) {
      if (r.priceClassification === 'retail') retail += 1;
      else wholesale += 1;
    }
    return { wholesale, retail };
  }, [store.records]);

  const evaluatedRecords = useMemo(
    () =>
      store.records
        .map((r) => {
          const fresh = evaluateRecordFreshness(r, new Date(), store.config.staleAfterHours);
          const metrics = computeRecordPriceChangeMetrics(store.history, fresh);
          return { record: fresh, metrics };
        })
        .filter(({ record, metrics }) => {
          if (recordFilter === 'wholesale') return record.priceClassification !== 'retail';
          if (recordFilter === 'retail') return record.priceClassification === 'retail';
          if (recordFilter === 'doca') return record.source === 'doca_pms';
          if (recordFilter === 'live') return record.dataStatus === 'live';
          if (recordFilter === 'stale') return record.dataStatus === 'stale';
          if (recordFilter === 'spike') {
            return metrics.isDailySpike || metrics.isWeeklySpike || metrics.isPeriodSpike;
          }
          return true;
        })
        .sort((a, b) => (a.record.priceDate < b.record.priceDate ? 1 : -1)),
    [store.records, store.history, store.config.staleAfterHours, recordFilter],
  );

  const [saving, setSaving] = useState(false);
  const commitStore = async (next: MarketPriceStore) => {
    if (saving) return false;
    setSaving(true);
    try {
      await saveMarketPriceStore(next, undefined, store);
      onStoreChange(isLiveMode ? { ...(await loadMarketPriceStoreFromSupabase()), config: next.config } : next);
      return true;
    } catch (err) {
      show(err instanceof Error ? err.message : 'Market price save failed.', 'error');
      return false;
    } finally { setSaving(false); }
  };
  const syncDoca = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await importDocaRecordsToSupabase();
      onStoreChange({ ...(await loadMarketPriceStoreFromSupabase()), config: store.config });
      show(result.message);
    } catch (err) {
      show(err instanceof Error ? err.message : 'DoCA synchronization failed.', 'error');
    } finally { setSaving(false); }
  };

  const updateConfig = (patch: Partial<MarketPriceStore['config']>) => {
    commitStore({ ...store, config: { ...store.config, ...patch } });
  };

  const toggleMappingVerified = (id: string) => {
    const nextMappings = store.mappings.map((m) => {
      if (m.id !== id) return m;
      if (!m.verified) {
        const check = validateCommodityMapping(m);
        if (!check.valid) {
          show(check.errors[0], 'error');
          return m;
        }
      }
      return { ...m, verified: !m.verified };
    });
    commitStore({ ...store, mappings: nextMappings });
  };

  const sortedEggs = useMemo(
    () => [...store.eggRecords].sort((a, b) => (a.priceDate < b.priceDate ? 1 : -1)),
    [store.eggRecords],
  );

  return (
    <div className="flex flex-col gap-4">
      {isLiveMode && <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-sm text-ink-soft">{store.lastRefreshMessage}</span>
        <button className="pp-btn" disabled={saving} onClick={() => void syncDoca()}>{saving ? "Saving…" : "Sync dated government prices"}</button>
      </div>}
      {/* Honesty, source & security banners */}
      <Banner tone="info">
        <b>Dated Government Price Reference loaded ({DOCA_REPORTING_DATES[0]} to {DOCA_SNAPSHOT_DATE}).</b>{' '}
        Source:{' '}
        <a
          href={DOCA_PMS_SOURCE_URL}
          target="_blank"
          rel="noreferrer"
          className="underline text-leaf-700"
        >
          {DOCA_PMS_SOURCE_NAME}
        </a>
        . Converted accurately from original units (100 Kg, 100 Ltr, 1 Kg, 1 Ltr, 50/100/250 gm, 1 Dozen). Dated government snapshots are explicitly distinguished from <b>Live API</b> data, <b>Canteen purchase</b> rates, and <b>Demonstration/Sample</b> data. {DAILY_SCHEDULING_STATUS_NOTE}{' '}
        <a
          href="/assets/aistudio/PoshanPlate_India_Essential_Commodity_Prices_197fdaac.pdf"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-semibold underline text-leaf-700 ml-1 hover:text-leaf-800"
        >
          <ExternalLink size={12} /> View Official Price Reference PDF (2024–2026)
        </a>
      </Banner>

      <Banner>
        <b>Price priority &amp; commodity safety.</b> Canteen actual purchase prices ALWAYS take priority over wholesale references, followed by retail references. Whole pulses vs processed dal, milled flours vs whole grains, and generic commodities vs specific varieties (e.g. generic <i>Rice</i> vs <i>Sona Masoori</i>) are kept strictly separate.
      </Banner>

      {/* Summary metric strip */}
      <section className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Reference Records ({DOCA_REPORTING_DATES.length} dates)</span>
          <p className="text-2xl font-extrabold tracking-tight text-ink mt-1 tabular-nums">
            {summary.totalRecords + summary.eggRecordCount}
          </p>
          <p className="pp-fine mt-0.5">
            {classificationCounts.wholesale} Wholesale · {classificationCounts.retail} Retail · {summary.eggRecordCount} Egg · {summary.byStatus.live} Live API
          </p>
        </div>
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Comparable Spikes (≥{PRICE_SPIKE_THRESHOLD_PCT}%)</span>
          <p className="text-2xl font-extrabold tracking-tight text-clay-500 mt-1 tabular-nums">
            {comparableSpikes.length}
          </p>
          <p className="pp-fine mt-0.5">
            Matched strictly by commodity, original unit &amp; wholesale/retail class
          </p>
        </div>
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Verified Mappings / Unmatched</span>
          <p className="text-2xl font-extrabold tracking-tight text-ink mt-1 tabular-nums">
            {summary.verifiedMappingCount}/{summary.mappingCount}
          </p>
          <p className="pp-fine mt-0.5">
            {unmatchedIngredients.length} unmatched item{unmatchedIngredients.length === 1 ? '' : 's'} require manual purchase price
          </p>
        </div>
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Egg Rate (Govt Ref vs Purchase)</span>
          <p className="text-2xl font-extrabold tracking-tight text-turm-700 mt-1 tabular-nums">
            {latestEggRef
              ? `${formatRs(latestEggRef.pricePerEgg, 2)} / egg`
              : summary.latestEggAdvisoryPerEgg !== null
                ? `${formatRs(summary.latestEggAdvisoryPerEgg, 2)} / egg`
                : 'Pending'}
          </p>
          <p className="pp-fine mt-0.5">
            {latestEggRef
              ? `${latestEggRef.priceBasis === 'purchase' ? 'Canteen purchase' : 'Retail ref (1 Dozen)'} · ${latestEggRef.priceDate}`
              : 'Pending source price & unit verification'}
          </p>
        </div>
      </section>

      {/* Market selector & actions */}
      <section className="pp-card p-4 flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-ink">
              AGMARKNET Mandi Configuration
            </h2>
            <p className="pp-fine mt-0.5">
              Defaults to Karnataka with Bengaluru-area markets selectable.{' '}
              <a
                href={AGMARKNET_RESOURCE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline inline-flex items-center gap-1 text-leaf-700"
              >
                Official dataset <ExternalLink size={11} />
              </a>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="pp-btn !min-h-[40px] !px-3.5 text-xs"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />{' '}
              {refreshing ? 'Refreshing…' : 'Refresh Market Prices'}
            </button>
            <button
              type="button"
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-white text-ink border-[1.5px] border-line font-semibold text-xs hover:bg-sand transition"
              onClick={() => setImportOpen(true)}
            >
              <Upload size={14} /> Import Official CSV
            </button>
            <button
              type="button"
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-white text-ink border-[1.5px] border-line font-semibold text-xs hover:bg-sand transition"
              onClick={() =>
                downloadTextFile(
                  'agmarknet_market_prices_template.csv',
                  buildBlankAgmarknetCsvTemplate(),
                )
              }
            >
              <Download size={14} /> Blank CSV Template
            </button>
            <button
              type="button"
              className="pp-btn-ghost !min-h-[40px] !px-3.5 text-xs"
              disabled={store.records.length === 0}
              onClick={() => onApplyWholesaleRefs(store)}
            >
              <ShieldCheck size={14} /> Sync Wholesale Refs
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">State</span>
            <input
              type="text"
              className="pp-input !min-h-[40px] text-xs"
              value={store.config.state}
              onChange={(e) => updateConfig({ state: e.target.value })}
              placeholder="Karnataka"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">District</span>
            <select
              className="pp-input !min-h-[40px] text-xs"
              value={store.config.district}
              onChange={(e) => updateConfig({ district: e.target.value })}
            >
              <option value="">All districts</option>
              {KARNATAKA_DISTRICTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Market (Bengaluru presets)</span>
            <input
              type="text"
              list="bengaluru-markets-list"
              className="pp-input !min-h-[40px] text-xs"
              value={store.config.market}
              onChange={(e) => updateConfig({ market: e.target.value })}
              placeholder="All / Yeshwanthpur"
            />
            <datalist id="bengaluru-markets-list">
              {BENGALURU_MARKETS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Commodity</span>
            <input
              type="text"
              className="pp-input !min-h-[40px] text-xs"
              value={store.config.commodity}
              onChange={(e) => updateConfig({ commodity: e.target.value })}
              placeholder="e.g. Tomato, Arhar Dal"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Variety</span>
            <input
              type="text"
              className="pp-input !min-h-[40px] text-xs"
              value={store.config.variety}
              onChange={(e) => updateConfig({ variety: e.target.value })}
              placeholder="e.g. Hybrid, Sona Masoori"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 pt-1 border-t border-line">
          <label className="flex flex-col gap-1 lg:col-span-2">
            <span className="pp-eyebrow">Server-Side Proxy Endpoint (non-secret URL only)</span>
            <input
              type="url"
              className="pp-input !min-h-[38px] text-xs"
              value={store.config.proxyEndpoint}
              onChange={(e) => updateConfig({ proxyEndpoint: e.target.value.trim() })}
              placeholder="https://<project-ref>.supabase.co/functions/v1/refresh-market-prices or /api/market-prices"
            />
          </label>
          <div className="flex flex-col justify-end gap-1">
            <span className="pp-eyebrow">Last Refresh Status</span>
            <div className="flex items-center gap-2 text-xs min-h-[38px]">
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full font-semibold ${STATUS_BADGE[store.lastRefreshStatus]}`}
              >
                {MARKET_STATUS_LABELS[store.lastRefreshStatus]}
              </span>
              <span className="pp-fine truncate" title={store.lastRefreshMessage ?? ''}>
                {store.lastRefreshAttemptAt
                  ? `Tried ${store.lastRefreshAttemptAt.slice(0, 16).replace('T', ' ')}`
                  : 'Not attempted yet'}
              </span>
            </div>
          </div>
        </div>
        {store.lastRefreshMessage && (
          <p className="pp-fine text-ink-soft bg-sand/60 rounded-lg px-3 py-2">
            {store.lastRefreshMessage}
          </p>
        )}
      </section>

      {/* Interactive 6-Date Historical Price Trend Chart */}
      <HistoricalPriceTrendSection trends={trends} eggTrend={eggTrend} comparableSpikes={comparableSpikes} />

      {/* Mandi price records table */}
      <section className="pp-card overflow-hidden">
        <div className="p-4 border-b border-line flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-ink">
              Official Reference &amp; Mandi Prices (Normalized to ₹/kg or ₹/L)
            </h2>
            <p className="pp-fine">
              Shows retail vs wholesale badges, original measurement unit, reporting date, source distinction, and comparable % change.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(['all', 'wholesale', 'retail', 'doca', 'live', 'stale', 'spike'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`pp-chip !min-h-[32px] !px-2.5 text-xs ${recordFilter === f ? 'pp-chip-on' : ''}`}
                onClick={() => setRecordFilter(f)}
              >
                {f === 'all'
                  ? 'All'
                  : f === 'wholesale'
                    ? `Wholesale (${classificationCounts.wholesale})`
                    : f === 'retail'
                      ? `Retail (${classificationCounts.retail})`
                      : f === 'doca'
                        ? 'Dated Govt (DoCA)'
                        : f === 'live'
                          ? `Live API (${summary.byStatus.live})`
                          : f === 'stale'
                            ? 'Stale'
                            : `Spikes ≥${PRICE_SPIKE_THRESHOLD_PCT}%`}
              </button>
            ))}
          </div>
        </div>

        {evaluatedRecords.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Clock size={28} />}
              title="No matching market price records"
              body="Switch filter chips or import an official CSV from data.gov.in. No sample prices are fabricated here."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-sand/60 border-b border-line text-[11px] uppercase tracking-wider text-ink-mute">
                  <th className="py-2.5 px-3 font-bold">Commodity / Class</th>
                  <th className="py-2.5 px-3 font-bold">Market &amp; Source</th>
                  <th className="py-2.5 px-3 font-bold">Date</th>
                  <th className="py-2.5 px-3 font-bold text-right">Original Rate &amp; Unit</th>
                  <th className="py-2.5 px-3 font-bold text-right">Normalized Rate</th>
                  <th className="py-2.5 px-3 font-bold text-right">Period / Span Change</th>
                  <th className="py-2.5 px-3 font-bold">Status &amp; Distinction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {evaluatedRecords.map(({ record, metrics }) => {
                  const isRetail = record.priceClassification === 'retail';
                  const spike = metrics.isDailySpike || metrics.isWeeklySpike || metrics.isPeriodSpike;
                  const unitLabel = record.originalUnit.toLowerCase().includes('ltr') ? 'L' : 'kg';
                  return (
                    <tr key={record.id} className="hover:bg-sand/30">
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-ink">{record.commodity}</span>
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                              isRetail
                                ? 'bg-blue-50 text-blue-800 border border-blue-200'
                                : 'bg-turm-100 text-turm-700 border border-turm-200'
                            }`}
                          >
                            {isRetail ? 'Retail' : 'Wholesale'}
                          </span>
                        </div>
                        <div className="text-[11px] text-ink-mute mt-0.5">
                          {COMMODITY_FORM_LABELS[record.commodityForm]}
                          {record.grade ? ` · ${record.grade}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-ink-soft">
                        <div className="font-medium text-ink">{record.market}</div>
                        <div className="text-[11px] text-ink-mute">
                          {record.sourceName ?? (record.source === 'doca_pms' ? DOCA_PMS_SOURCE_NAME : 'AGMARKNET')}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 tabular-nums text-ink-soft whitespace-nowrap">{record.priceDate}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-ink-soft whitespace-nowrap">
                        <div>
                          {record.originalMinPrice !== null || record.originalMaxPrice !== null ? (
                            <>
                              {record.originalMinPrice ?? '—'} / <b className="text-ink">{record.originalModalPrice}</b> / {record.originalMaxPrice ?? '—'}
                            </>
                          ) : (
                            <b className="text-ink">₹{record.originalModalPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
                          )}
                        </div>
                        <div className="text-[11px] text-ink-mute">per {record.originalUnit}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-bold text-ink whitespace-nowrap">
                        {formatRs(record.normalizedModalPerKg, 2)}/{unitLabel}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                        {metrics.dailyChangePct !== null || metrics.weeklyChangePct !== null ? (
                          <>
                            <div className={metrics.isDailySpike ? 'text-clay-500 font-bold' : 'text-ink-soft'}>
                              D: {formatPct(metrics.dailyChangePct)}
                            </div>
                            <div className={metrics.isWeeklySpike ? 'text-clay-500 font-bold' : 'text-ink-mute'}>
                              W: {formatPct(metrics.weeklyChangePct)}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className={metrics.isPeriodSpike ? 'text-clay-500 font-bold' : 'text-ink-soft'}>
                              Prev: {formatPct(metrics.periodChangePct)}
                            </div>
                            <div className="text-[10px] text-ink-mute">
                              {metrics.spanStartDate ? `vs ${metrics.spanStartDate.slice(0, 7)}: ${formatPct(metrics.spanChangePct)}` : 'First point'}
                            </div>
                          </>
                        )}
                        {spike && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-clay-500">
                            <AlertTriangle size={10} /> Spike ≥{PRICE_SPIKE_THRESHOLD_PCT}%
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {record.source === 'doca_pms' ? (
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full font-semibold bg-blue-50 text-blue-800 w-fit text-[10px]">
                              Dated Govt Ref (DoCA PMS)
                            </span>
                            <span className="text-[10px] text-ink-mute">
                              {record.geographicCoverage ?? DOCA_GEOGRAPHIC_COVERAGE} · Not live API
                            </span>
                          </div>
                        ) : (
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full font-semibold text-[10px] ${STATUS_BADGE[record.dataStatus]}`}
                          >
                            {record.dataStatus === 'live'
                              ? 'Live API (AGMARKNET)'
                              : MARKET_STATUS_LABELS[record.dataStatus]}
                          </span>
                        )}
                        {record.errorReason && (
                          <div className="text-[10px] text-clay-500 mt-0.5 max-w-[180px]">
                            {record.errorReason}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Separate Egg Price Reference (NECC Advisory) */}
      <section className="pp-card overflow-hidden">
        <div className="p-4 border-b border-line flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-ink">
              Egg Price Reference — NECC Advisory
            </h2>
            <p className="pp-fine mt-0.5">
              {NECC_ADVISORY_CLARIFICATION}{' '}
              <a
                href={NECC_REFERENCE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline inline-flex items-center gap-1 text-leaf-700"
              >
                NECC portal <ExternalLink size={11} />
              </a>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="pp-btn !min-h-[38px] !px-3 text-xs"
              onClick={() => setEggModalOpen(true)}
            >
              <Plus size={14} /> Add Egg Price
            </button>
            <button
              type="button"
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-white text-ink border-[1.5px] border-line font-semibold text-xs hover:bg-sand transition"
              onClick={() => setEggImportOpen(true)}
            >
              <Upload size={14} /> Import Egg CSV
            </button>
            <button
              type="button"
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-white text-ink border-[1.5px] border-line font-semibold text-xs hover:bg-sand transition"
              onClick={() =>
                downloadTextFile('egg_price_advisory_template.csv', buildBlankEggCsvTemplate())
              }
            >
              <Download size={14} /> Egg CSV Template
            </button>
          </div>
        </div>

        {sortedEggs.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<AlertTriangle size={28} />}
              title="Egg prices pending verification"
              body={EGG_PRICE_PENDING_NOTE}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-sand/60 border-b border-line text-[11px] uppercase tracking-wider text-ink-mute">
                  <th className="py-2.5 px-3 font-bold">Region</th>
                  <th className="py-2.5 px-3 font-bold">Date</th>
                  <th className="py-2.5 px-3 font-bold text-right">NECC Advisory (Source Unit)</th>
                  <th className="py-2.5 px-3 font-bold text-right">Advisory / Egg</th>
                  <th className="py-2.5 px-3 font-bold text-right">Actual Purchase / Egg</th>
                  <th className="py-2.5 px-3 font-bold">Status</th>
                  <th className="py-2.5 px-3 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sortedEggs.map((egg) => (
                  <tr key={egg.id} className="hover:bg-sand/30">
                    <td className="py-2.5 px-3 font-semibold text-ink">
                      {egg.region}
                      {egg.notes && (
                        <div className="text-[11px] font-normal text-ink-mute">{egg.notes}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 tabular-nums text-ink-soft">{egg.priceDate}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-ink-soft">
                      ₹{egg.rawAdvisoryPrice.toFixed(2)}{' '}
                      <span className="text-[11px] text-ink-mute">({egg.sourceUnit.replace('_', ' ')})</span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-turm-700">
                      {formatRs(egg.normalizedPricePerEgg, 2)}
                      <div className="text-[10px] font-normal text-ink-mute">Advisory ref</div>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-bold text-leaf-700">
                      {egg.actualPurchasePricePerEgg !== null
                        ? formatRs(egg.actualPurchasePricePerEgg, 2)
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full font-semibold ${STATUS_BADGE[egg.dataStatus]}`}
                      >
                        {MARKET_STATUS_LABELS[egg.dataStatus]}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        className="p-1.5 rounded-lg text-ink-mute hover:text-clay-500 hover:bg-clay-50"
                        aria-label={`Delete egg price record for ${egg.region}`}
                        onClick={() => setConfirmDeleteEgg(egg)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Commodity-to-ingredient mapping registry */}
      <section className="pp-card overflow-hidden">
        <div className="p-4 border-b border-line flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-ink">
              Verified Commodity → Ingredient Mappings
            </h2>
            <p className="pp-fine">
              Whole pulses, split dal, whole grains, and flours are validated strictly so mismatched commodities are blocked.
            </p>
          </div>
          <button
            type="button"
            className="pp-btn-ghost !min-h-[38px] !px-3 text-xs"
            onClick={() => setMappingModalOpen(true)}
          >
            <Link2 size={14} /> Add Mapping
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-sand/60 border-b border-line text-[11px] uppercase tracking-wider text-ink-mute">
                <th className="py-2.5 px-3 font-bold">Ingredient (Form)</th>
                <th className="py-2.5 px-3 font-bold">AGMARKNET Commodity (Form)</th>
                <th className="py-2.5 px-3 font-bold">Blocked Commodities</th>
                <th className="py-2.5 px-3 font-bold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {store.mappings.map((m) => (
                <tr key={m.id} className="hover:bg-sand/30">
                  <td className="py-2.5 px-3">
                    <div className="font-semibold text-ink">{m.ingredientDisplayName}</div>
                    <div className="text-[11px] text-ink-mute">
                      {COMMODITY_FORM_LABELS[m.ingredientForm]}
                    </div>
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-medium text-ink">
                      {m.commodityName}
                      {m.variety ? ` (${m.variety})` : ''}
                    </div>
                    <div className="text-[11px] text-ink-mute">
                      {COMMODITY_FORM_LABELS[m.commodityForm]}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-[11px] text-clay-500">
                    {m.blockedCommodities.length > 0 ? m.blockedCommodities.join(', ') : '—'}
                    {m.notes && <div className="text-ink-mute mt-0.5">{m.notes}</div>}
                  </td>
                  <td className="py-2.5 px-3">
                    <button
                      type="button"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition ${
                        m.verified
                          ? 'bg-leaf-100 text-leaf-700 border-leaf-200'
                          : 'bg-turm-50 text-turm-700 border-turm-200'
                      }`}
                      onClick={() => toggleMappingVerified(m.id)}
                    >
                      {m.verified ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                      {m.verified ? 'Verified' : 'Needs review'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Unmatched Ingredients — Explicit Manual Canteen Purchase Price Entry */}
      <section className="pp-card overflow-hidden">
        <div className="p-4 border-b border-line flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-ink">
              Unmatched Ingredients — Manual Canteen Purchase Price Required
            </h2>
            <p className="pp-fine">
              These ingredients are intentionally NOT auto-mapped to DoCA/AGMARKNET commodities (e.g. whole pulses vs split dal, milled flour vs whole grain, hybrid tomato vs generic tomato). Enter actual canteen purchase prices manually instead.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-turm-100 text-turm-700 shrink-0">
            {unmatchedIngredients.length} unmatched
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-sand/60 border-b border-line text-[11px] uppercase tracking-wider text-ink-mute">
                <th className="py-2.5 px-3 font-bold">Ingredient</th>
                <th className="py-2.5 px-3 font-bold">Why Auto-Mapping Is Blocked</th>
                <th className="py-2.5 px-3 font-bold text-right">Canteen Purchase Price</th>
                <th className="py-2.5 px-3 font-bold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {unmatchedIngredients.map((u) => (
                <tr key={u.normalizedName} className="hover:bg-sand/30">
                  <td className="py-2.5 px-3 font-semibold text-ink">
                    {u.displayName}
                    {!u.inInventory && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-sand text-ink-mute">
                        Recipe-only
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-ink-soft">{u.reason}</td>
                  <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                    {u.purchasePricePerKg !== null ? (
                      <span className="font-bold text-leaf-700">
                        {formatRs(u.purchasePricePerKg, 2)}/kg
                        <span className="block text-[10px] font-normal text-ink-mute">
                          {u.dataSource === 'sample' ? 'Sample baseline' : 'Canteen purchase'}
                        </span>
                      </span>
                    ) : (
                      <span className="text-clay-500 font-semibold">Not entered</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                    {onEditIngredientPurchase ? (
                      <button
                        type="button"
                        className="pp-btn-ghost !min-h-[32px] !px-2.5 text-[11px]"
                        onClick={() => onEditIngredientPurchase(u.normalizedName, u.displayName)}
                      >
                        {u.inInventory ? 'Edit Purchase Price' : 'Add & Enter Price'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-ink-mute">Use Inventory tab</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modals */}
      <ImportAgmarknetCsvModal
        open={importOpen}
        existing={store.records}
        onClose={() => setImportOpen(false)}
        onImport={async (records) => {
          const merged = mergeMarketRecords(store.records, records);
          const history = appendHistoryEntries(store.history, records);
          const next: MarketPriceStore = {
            ...store,
            records: merged,
            history,
            lastRefreshStatus: 'cached',
            lastRefreshMessage: `Imported ${records.length} official CSV mandi record${records.length === 1 ? '' : 's'} (stored as cached).`,
          };
          if (!(await commitStore(next))) return;
          setImportOpen(false);
          show(`Imported ${records.length} mandi price records (cached).`);
        }}
      />

      <AddEggPriceModal
        open={eggModalOpen}
        onClose={() => setEggModalOpen(false)}
        onSave={async (rec) => {
          if (!(await commitStore({ ...store, eggRecords: [rec, ...store.eggRecords] }))) return;
          setEggModalOpen(false);
          show(`Saved advisory egg price for ${rec.region} (₹${rec.normalizedPricePerEgg.toFixed(2)}/egg).`);
        }}
      />

      <ImportEggCsvModal
        open={eggImportOpen}
        existing={store.eggRecords}
        onClose={() => setEggImportOpen(false)}
        onImport={async (records) => {
          if (!(await commitStore({ ...store, eggRecords: [...records, ...store.eggRecords] }))) return;
          setEggImportOpen(false);
          show(`Imported ${records.length} egg advisory record${records.length === 1 ? '' : 's'}.`);
        }}
      />

      <AddMappingModal
        open={mappingModalOpen}
        ingredients={ingredients}
        onClose={() => setMappingModalOpen(false)}
        onSave={async (mapping) => {
          if (!(await commitStore({ ...store, mappings: [mapping, ...store.mappings] }))) return;
          setMappingModalOpen(false);
          show(`Saved mapping for ${mapping.ingredientDisplayName}.`);
        }}
      />

      {confirmDeleteEgg !== null && (
        <Modal
          title="Delete egg price record?"
          onClose={() => setConfirmDeleteEgg(null)}
        >
          <p className="text-sm text-ink-soft">
            Remove the advisory egg record for <b>{confirmDeleteEgg.region}</b> on{' '}
            <b>{confirmDeleteEgg.priceDate}</b>?
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <button type="button" className="pp-btn-ghost text-xs" onClick={() => setConfirmDeleteEgg(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="pp-btn !bg-clay-500 hover:!bg-clay-600 text-xs"
              onClick={async () => {
                if (!(await commitStore({
                  ...store,
                  eggRecords: store.eggRecords.filter((e) => e.id !== confirmDeleteEgg.id),
                }))) return;
                setConfirmDeleteEgg(null);
                show('Deleted egg price record.');
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

/* --- Sub-modals --- */

function ImportAgmarknetCsvModal({
  open,
  existing,
  onClose,
  onImport,
}: {
  open: boolean;
  existing: MarketPriceStore['records'];
  onClose: () => void;
  onImport: (records: MarketPriceStore['records']) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<AgmarknetCsvParseResult | null>(null);

  const handleParse = (text: string) => {
    setRaw(text);
    if (!text.trim()) {
      setPreview(null);
      return;
    }
    setPreview(parseAgmarknetCsv(text, existing));
  };

  if (!open) return null;

  return (
    <Modal title="Import Official AGMARKNET CSV" onClose={onClose}>
      <div className="flex flex-col gap-3 text-xs">
        <p className="text-ink-soft">
          Upload a CSV downloaded from <code>data.gov.in</code> (resource{' '}
          <code>{AGMARKNET_RESOURCE_ID}</code>). Expected headers:{' '}
          <code>State, District, Market, Commodity, Variety, Grade, Arrival_Date, Min_Price, Max_Price, Modal_Price, Unit</code>.
          Imported rows are always marked <b>Cached</b> (never Live).
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="text-xs"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              file.text().then(handleParse).catch(() => {});
            }}
          />
          <button
            type="button"
            className="pp-btn-ghost !min-h-[32px] !px-2.5 text-xs"
            onClick={() => {
              setRaw('');
              setPreview(null);
              if (fileRef.current) fileRef.current.value = '';
            }}
          >
            <X size={13} /> Clear
          </button>
        </div>
        <textarea
          className="pp-input font-mono text-[11px] min-h-[120px]"
          placeholder="Or paste CSV content here…"
          value={raw}
          onChange={(e) => handleParse(e.target.value)}
        />
        {preview && (
          <div className="rounded-xl border border-line bg-sand/50 p-3 flex flex-col gap-1.5">
            <div className="font-bold text-ink">
              Preview: {preview.validRecords.length} valid · {preview.skippedDuplicates} duplicates skipped ·{' '}
              {preview.issues.length} issue{preview.issues.length === 1 ? '' : 's'}
            </div>
            {preview.issues.slice(0, 5).map((iss) => (
              <div key={`${iss.row}-${iss.reason}`} className="text-clay-500">
                Row {iss.row} ({iss.commodity || '—'}): {iss.reason}
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="pp-btn-ghost text-xs" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="pp-btn text-xs"
            disabled={!preview || preview.validRecords.length === 0}
            onClick={() => preview && onImport(preview.validRecords)}
          >
            Import {preview?.validRecords.length ?? 0} Records
          </button>
        </div>
      </div>
    </Modal>
  );
}

function AddEggPriceModal({
  open,
  onClose,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (rec: EggPriceRecord) => void;
}) {
  const [region, setRegion] = useState(EGG_REGIONS[0]);
  const [priceDate, setPriceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [sourceUnit, setSourceUnit] = useState<EggPriceUnit>('Rs/100_eggs');
  const [rawAdvisory, setRawAdvisory] = useState('');
  const [actualPerEgg, setActualPerEgg] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const unitFactor = EGG_UNIT_OPTIONS.find((u) => u.value === sourceUnit)?.eggsPerUnit ?? 100;
  const previewPerEgg =
    rawAdvisory.trim() && Number.isFinite(Number(rawAdvisory)) && Number(rawAdvisory) >= 0
      ? Number(rawAdvisory) / unitFactor
      : null;

  const submit = () => {
    try {
      const adv = Number(rawAdvisory);
      if (!rawAdvisory.trim() || !Number.isFinite(adv) || adv < 0) {
        throw new Error('Enter a valid non-negative advisory egg price.');
      }
      const actual = actualPerEgg.trim() === '' ? null : Number(actualPerEgg);
      const rec = createEggPriceRecord({
        region,
        priceDate,
        sourceUnit,
        rawAdvisoryPrice: adv,
        actualPurchasePricePerEgg: actual,
        sourceName: 'necc_manual',
        notes,
      });
      setError(null);
      setRawAdvisory('');
      setActualPerEgg('');
      setNotes('');
      onSave(rec);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save egg price record.');
    }
  };

  if (!open) return null;

  return (
    <Modal title="Add Egg Price Reference (NECC Advisory)" onClose={onClose}>
      <div className="flex flex-col gap-3 text-xs">
        <div className="rounded-lg bg-turm-50 border border-turm-200 px-3 py-2 text-turm-700">
          {NECC_ADVISORY_CLARIFICATION}
        </div>
        {error && <div className="text-clay-500 font-semibold">{error}</div>}
        <label className="flex flex-col gap-1">
          <span className="pp-eyebrow">Source Region</span>
          <input
            type="text"
            list="egg-regions-list"
            className="pp-input !min-h-[40px] text-xs"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
          />
          <datalist id="egg-regions-list">
            {EGG_REGIONS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Price Date</span>
            <input
              type="date"
              className="pp-input !min-h-[40px] text-xs"
              value={priceDate}
              onChange={(e) => setPriceDate(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Source Unit</span>
            <select
              className="pp-input !min-h-[40px] text-xs"
              value={sourceUnit}
              onChange={(e) => setSourceUnit(e.target.value as EggPriceUnit)}
            >
              {EGG_UNIT_OPTIONS.map((u) => (
                <option key={u.value} value={u.value}>
                  {u.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Advisory Rate (₹ in selected unit)</span>
            <input
              type="number"
              min="0"
              step="0.01"
              className="pp-input !min-h-[40px] text-xs"
              value={rawAdvisory}
              onChange={(e) => setRawAdvisory(e.target.value)}
              placeholder="e.g. 520"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Actual Canteen Price / Egg (optional)</span>
            <input
              type="number"
              min="0"
              step="0.01"
              className="pp-input !min-h-[40px] text-xs"
              value={actualPerEgg}
              onChange={(e) => setActualPerEgg(e.target.value)}
              placeholder="e.g. 5.50"
            />
          </label>
        </div>
        {previewPerEgg !== null && (
          <p className="text-leaf-700 font-semibold">
            Normalized advisory rate: ₹{previewPerEgg.toFixed(2)} / egg
          </p>
        )}
        <label className="flex flex-col gap-1">
          <span className="pp-eyebrow">Notes (optional)</span>
          <input
            type="text"
            className="pp-input !min-h-[38px] text-xs"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Source reference or vendor note"
          />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="pp-btn-ghost text-xs" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="pp-btn text-xs" onClick={submit}>
            Save Egg Record
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ImportEggCsvModal({
  open,
  existing,
  onClose,
  onImport,
}: {
  open: boolean;
  existing: EggPriceRecord[];
  onClose: () => void;
  onImport: (records: EggPriceRecord[]) => void;
}) {
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<EggCsvParseResult | null>(null);

  const handleParse = (text: string) => {
    setRaw(text);
    setPreview(text.trim() ? parseEggCsv(text, existing) : null);
  };

  if (!open) return null;

  return (
    <Modal title="Import Authorised Egg Advisory CSV" onClose={onClose}>
      <div className="flex flex-col gap-3 text-xs">
        <p className="text-ink-soft">
          Headers: <code>Region, Price_Date, Source_Unit, Advisory_Price, Actual_Purchase_Price_Per_Egg, Source_Name, Notes</code>.
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            file.text().then(handleParse).catch(() => {});
          }}
        />
        <textarea
          className="pp-input font-mono text-[11px] min-h-[110px]"
          placeholder="Or paste CSV rows here…"
          value={raw}
          onChange={(e) => handleParse(e.target.value)}
        />
        {preview && (
          <div className="rounded-xl border border-line bg-sand/50 p-3">
            <div className="font-bold text-ink">
              {preview.validRecords.length} valid · {preview.skippedDuplicates} duplicates ·{' '}
              {preview.issues.length} issue{preview.issues.length === 1 ? '' : 's'}
            </div>
            {preview.issues.slice(0, 5).map((iss) => (
              <div key={`${iss.row}-${iss.reason}`} className="text-clay-500 mt-1">
                Row {iss.row}: {iss.reason}
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="pp-btn-ghost text-xs" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="pp-btn text-xs"
            disabled={!preview || preview.validRecords.length === 0}
            onClick={() => preview && onImport(preview.validRecords)}
          >
            Import {preview?.validRecords.length ?? 0} Egg Records
          </button>
        </div>
      </div>
    </Modal>
  );
}

function AddMappingModal({
  open,
  ingredients,
  onClose,
  onSave,
}: {
  open: boolean;
  ingredients: IngredientRecord[];
  onClose: () => void;
  onSave: (mapping: CommodityIngredientMapping) => void;
}) {
  const [ingName, setIngName] = useState(ingredients[0]?.name ?? '');
  const [ingForm, setIngForm] = useState<CommodityForm>('processed_dal');
  const [commName, setCommName] = useState('');
  const [variety, setVariety] = useState('');
  const [commForm, setCommForm] = useState<CommodityForm>('processed_dal');
  const [blocked, setBlocked] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const blockedList = blocked
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const check = validateCommodityMapping({
      ingredientDisplayName: ingName,
      ingredientForm: ingForm,
      commodityName: commName,
      commodityForm: commForm,
      blockedCommodities: blockedList,
    });
    if (!check.valid) {
      setError(check.errors.join(' '));
      return;
    }
    setError(null);
    onSave({
      id: `map-${Date.now()}`,
      ingredientNormalizedName: ingName.trim().toLowerCase().replace(/\s+/g, ' '),
      ingredientDisplayName: ingName.trim(),
      ingredientForm: ingForm,
      commodityName: commName.trim(),
      variety: variety.trim(),
      commodityForm: commForm,
      verified: true,
      blockedCommodities: blockedList,
      notes: notes.trim(),
    });
    setCommName('');
    setVariety('');
    setBlocked('');
    setNotes('');
  };

  if (!open) return null;

  return (
    <Modal title="Add Commodity → Ingredient Mapping" onClose={onClose}>
      <div className="flex flex-col gap-3 text-xs">
        {error && <div className="rounded-lg bg-clay-50 border border-clay-200 px-3 py-2 text-clay-500 font-semibold">{error}</div>}
        <label className="flex flex-col gap-1">
          <span className="pp-eyebrow">Ingredient Name</span>
          <input
            type="text"
            list="mapping-ing-list"
            className="pp-input !min-h-[38px] text-xs"
            value={ingName}
            onChange={(e) => setIngName(e.target.value)}
          />
          <datalist id="mapping-ing-list">
            {ingredients.map((i) => (
              <option key={i.id} value={i.name} />
            ))}
          </datalist>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Ingredient Form</span>
            <select
              className="pp-input !min-h-[38px] text-xs"
              value={ingForm}
              onChange={(e) => setIngForm(e.target.value as CommodityForm)}
            >
              {FORM_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {COMMODITY_FORM_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Commodity Form</span>
            <select
              className="pp-input !min-h-[38px] text-xs"
              value={commForm}
              onChange={(e) => setCommForm(e.target.value as CommodityForm)}
            >
              {FORM_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {COMMODITY_FORM_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">AGMARKNET Commodity</span>
            <input
              type="text"
              className="pp-input !min-h-[38px] text-xs"
              value={commName}
              onChange={(e) => setCommName(e.target.value)}
              placeholder="e.g. Arhar Dal (Tur Dal)"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="pp-eyebrow">Variety (optional)</span>
            <input
              type="text"
              className="pp-input !min-h-[38px] text-xs"
              value={variety}
              onChange={(e) => setVariety(e.target.value)}
            />
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="pp-eyebrow">Blocked Commodities (comma-separated)</span>
          <input
            type="text"
            className="pp-input !min-h-[38px] text-xs"
            value={blocked}
            onChange={(e) => setBlocked(e.target.value)}
            placeholder="e.g. Arhar (Tur/Red Gram)(Whole)"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="pp-eyebrow">Notes</span>
          <input
            type="text"
            className="pp-input !min-h-[38px] text-xs"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="pp-btn-ghost text-xs" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="pp-btn text-xs" onClick={submit}>
            Save Verified Mapping
          </button>
        </div>
      </div>
    </Modal>
  );
}

function HistoricalPriceTrendSection({
  trends,
  eggTrend,
  comparableSpikes,
}: {
  trends: ComparableCommodityTrend[];
  eggTrend: ReturnType<typeof getEggTrendSeries>;
  comparableSpikes: ReturnType<typeof getComparableSpikeAlerts>;
}) {
  const [mode, setMode] = useState<'commodity' | 'egg'>('commodity');
  const multiDateCommodities = useMemo(() => {
    const names = new Set<string>();
    for (const t of trends) {
      if (t.points.length >= 2) names.add(t.commodity);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [trends]);

  const [selectedCommodity, setSelectedCommodity] = useState<string>(() => {
    if (multiDateCommodities.includes('Tomato')) return 'Tomato';
    if (multiDateCommodities.includes('Tur/Arhar Dal')) return 'Tur/Arhar Dal';
    return multiDateCommodities[0] ?? 'Tomato';
  });

  const activeCommodity = multiDateCommodities.includes(selectedCommodity)
    ? selectedCommodity
    : (multiDateCommodities[0] ?? '');

  const wholesaleSeries = useMemo(
    () =>
      trends.find(
        (t) =>
          t.commodity === activeCommodity &&
          t.priceClassification === 'wholesale' &&
          t.points.length >= 2,
      ) ?? null,
    [trends, activeCommodity],
  );
  const retailSeries = useMemo(
    () =>
      trends.find(
        (t) =>
          t.commodity === activeCommodity &&
          t.priceClassification === 'retail' &&
          t.points.length >= 2,
      ) ?? null,
    [trends, activeCommodity],
  );

  const [showWholesale, setShowWholesale] = useState(true);
  const [showRetail, setShowRetail] = useState(true);
  const [selectedIdx, setSelectedIdx] = useState<number>(5);

  const xDates = useMemo(() => {
    if (mode === 'egg') return eggTrend.map((e) => e.priceDate);
    const dates = new Set<string>();
    if (showWholesale && wholesaleSeries) wholesaleSeries.points.forEach((p) => dates.add(p.priceDate));
    if (showRetail && retailSeries) retailSeries.points.forEach((p) => dates.add(p.priceDate));
    if (dates.size === 0) {
      wholesaleSeries?.points.forEach((p) => dates.add(p.priceDate));
      retailSeries?.points.forEach((p) => dates.add(p.priceDate));
    }
    return Array.from(dates).sort((a, b) => a.localeCompare(b));
  }, [mode, eggTrend, showWholesale, showRetail, wholesaleSeries, retailSeries]);

  const clampedIdx = Math.max(0, Math.min(xDates.length - 1, selectedIdx));
  const selectedDate = xDates[clampedIdx] ?? null;

  const { yMin, yMax } = useMemo(() => {
    const vals: number[] = [];
    if (mode === 'egg') {
      eggTrend.forEach((e) => vals.push(e.normalizedPricePerEgg));
    } else {
      if (showWholesale && wholesaleSeries) wholesaleSeries.points.forEach((p) => vals.push(p.normalizedPerKg));
      if (showRetail && retailSeries) retailSeries.points.forEach((p) => vals.push(p.normalizedPerKg));
    }
    if (vals.length === 0) return { yMin: 0, yMax: 100 };
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = Math.max((hi - lo) * 0.18, lo * 0.08, 0.5);
    return { yMin: Math.max(0, lo - pad), yMax: hi + pad };
  }, [mode, eggTrend, showWholesale, showRetail, wholesaleSeries, retailSeries]);

  const chartW = 680;
  const chartH = 210;
  const padL = 56;
  const padR = 24;
  const padT = 18;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const xForIdx = (idx: number, count: number) =>
    count <= 1 ? padL + plotW / 2 : padL + (idx / (count - 1)) * plotW;
  const yForVal = (val: number) =>
    padT + plotH - ((val - yMin) / Math.max(yMax - yMin, 1e-6)) * plotH;

  const buildPath = (pts: { date: string; val: number }[]) =>
    pts
      .map((p) => {
        const idx = xDates.indexOf(p.date);
        if (idx === -1) return '';
        return `${xForIdx(idx, xDates.length).toFixed(1)},${yForVal(p.val).toFixed(1)}`;
      })
      .filter(Boolean);

  const wholesaleCoords =
    mode === 'commodity' && showWholesale && wholesaleSeries
      ? buildPath(wholesaleSeries.points.map((p) => ({ date: p.priceDate, val: p.normalizedPerKg })))
      : [];
  const retailCoords =
    mode === 'commodity' && showRetail && retailSeries
      ? buildPath(retailSeries.points.map((p) => ({ date: p.priceDate, val: p.normalizedPerKg })))
      : [];
  const eggCoords =
    mode === 'egg'
      ? buildPath(eggTrend.map((e) => ({ date: e.priceDate, val: e.normalizedPricePerEgg })))
      : [];

  const activeWhPoint =
    selectedDate && wholesaleSeries
      ? wholesaleSeries.points.find((p) => p.priceDate === selectedDate) ?? null
      : null;
  const activeRetPoint =
    selectedDate && retailSeries
      ? retailSeries.points.find((p) => p.priceDate === selectedDate) ?? null
      : null;
  const activeEggPoint =
    selectedDate && mode === 'egg'
      ? eggTrend.find((e) => e.priceDate === selectedDate) ?? null
      : null;

  return (
    <section className="pp-card p-4 flex flex-col gap-3">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-extrabold tracking-tight text-ink">
            Historical Price Trends (6 Reporting Dates: 2024–2026)
          </h2>
          <p className="pp-fine">
            Comparable series grouped strictly by commodity, original unit, and market classification (Wholesale vs Retail never mixed).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`pp-chip !min-h-[34px] text-xs ${mode === 'commodity' ? 'pp-chip-on' : ''}`}
            onClick={() => setMode('commodity')}
          >
            Food Commodities
          </button>
          <button
            type="button"
            className={`pp-chip !min-h-[34px] text-xs ${mode === 'egg' ? 'pp-chip-on' : ''}`}
            onClick={() => setMode('egg')}
          >
            Eggs (6 DoCA Dates)
          </button>
          {mode === 'commodity' && multiDateCommodities.length > 0 && (
            <select
              aria-label="Select commodity trend"
              className="pp-input !min-h-[34px] !w-auto text-xs"
              value={activeCommodity}
              onChange={(e) => {
                setSelectedCommodity(e.target.value);
                setSelectedIdx(5);
              }}
            >
              {multiDateCommodities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {mode === 'commodity' && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {wholesaleSeries && (
            <label className="inline-flex items-center gap-1.5 font-semibold text-leaf-700 cursor-pointer">
              <input
                type="checkbox"
                checked={showWholesale}
                onChange={(e) => setShowWholesale(e.target.checked)}
              />
              <span className="w-3 h-0.5 bg-leaf-600 inline-block" />
              Wholesale ({wholesaleSeries.originalUnit})
              {wholesaleSeries.spanChangePct !== null && (
                <span className="text-ink-mute font-normal">
                  [{formatPct(wholesaleSeries.spanChangePct)} overall]
                </span>
              )}
            </label>
          )}
          {retailSeries && (
            <label className="inline-flex items-center gap-1.5 font-semibold text-turm-700 cursor-pointer">
              <input
                type="checkbox"
                checked={showRetail}
                onChange={(e) => setShowRetail(e.target.checked)}
              />
              <span className="w-3 h-0.5 border-t-2 border-dashed border-turm-500 inline-block" />
              Retail ({retailSeries.originalUnit})
              {retailSeries.spanChangePct !== null && (
                <span className="text-ink-mute font-normal">
                  [{formatPct(retailSeries.spanChangePct)} overall]
                </span>
              )}
            </label>
          )}
          <span className="ml-auto text-[11px] text-ink-mute">
            Click any point below to inspect original unit &amp; period change
          </span>
        </div>
      )}

      {xDates.length > 0 && (
        <div className="bg-[#faf6ea] border border-line rounded-xl p-3">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full h-auto max-h-[240px]"
            role="img"
            aria-label={
              mode === 'egg'
                ? 'Egg reference historical price trend across 6 DoCA dates'
                : `Historical price trend for ${activeCommodity}`
            }
          >
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = padT + plotH * (1 - t);
              const val = yMin + (yMax - yMin) * t;
              return (
                <g key={t}>
                  <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#e6dfce" strokeWidth="1" />
                  <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#5b665e">
                    ₹{val >= 100 ? Math.round(val) : val.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {xDates.map((d, idx) => {
              const x = xForIdx(idx, xDates.length);
              return (
                <g key={d}>
                  {selectedDate === d && (
                    <line
                      x1={x}
                      y1={padT}
                      x2={x}
                      y2={padT + plotH}
                      stroke="#2f6b3f"
                      strokeOpacity="0.25"
                      strokeDasharray="3 3"
                    />
                  )}
                  <text x={x} y={chartH - 10} textAnchor="middle" fontSize="10" fill="#5b665e">
                    {d.slice(2)}
                  </text>
                </g>
              );
            })}

            {wholesaleCoords.length >= 2 && (
              <polyline
                fill="none"
                stroke="#2f6b3f"
                strokeWidth="2.5"
                points={wholesaleCoords.join(' ')}
              />
            )}
            {retailCoords.length >= 2 && (
              <polyline
                fill="none"
                stroke="#d98c16"
                strokeWidth="2.2"
                strokeDasharray="5 3"
                points={retailCoords.join(' ')}
              />
            )}
            {eggCoords.length >= 2 && (
              <polyline
                fill="none"
                stroke="#2f6b3f"
                strokeWidth="2.5"
                points={eggCoords.join(' ')}
              />
            )}

            {mode === 'commodity' &&
              showWholesale &&
              wholesaleSeries?.points.map((p) => {
                const idx = xDates.indexOf(p.priceDate);
                if (idx === -1) return null;
                const cx = xForIdx(idx, xDates.length);
                const cy = yForVal(p.normalizedPerKg);
                return (
                  <circle
                    key={`wh-${p.priceDate}`}
                    cx={cx}
                    cy={cy}
                    r={selectedDate === p.priceDate ? 6 : 4}
                    fill={p.isSpikeFromPrev ? '#c94a38' : '#2f6b3f'}
                    stroke="#fff"
                    strokeWidth="1.5"
                    className="cursor-pointer"
                    onClick={() => setSelectedIdx(idx)}
                  />
                );
              })}

            {mode === 'commodity' &&
              showRetail &&
              retailSeries?.points.map((p) => {
                const idx = xDates.indexOf(p.priceDate);
                if (idx === -1) return null;
                const cx = xForIdx(idx, xDates.length);
                const cy = yForVal(p.normalizedPerKg);
                return (
                  <circle
                    key={`ret-${p.priceDate}`}
                    cx={cx}
                    cy={cy}
                    r={selectedDate === p.priceDate ? 5.5 : 3.8}
                    fill={p.isSpikeFromPrev ? '#c94a38' : '#d98c16'}
                    stroke="#fff"
                    strokeWidth="1.5"
                    className="cursor-pointer"
                    onClick={() => setSelectedIdx(idx)}
                  />
                );
              })}

            {mode === 'egg' &&
              eggTrend.map((e) => {
                const idx = xDates.indexOf(e.priceDate);
                if (idx === -1) return null;
                const cx = xForIdx(idx, xDates.length);
                const cy = yForVal(e.normalizedPricePerEgg);
                return (
                  <circle
                    key={`egg-${e.priceDate}`}
                    cx={cx}
                    cy={cy}
                    r={selectedDate === e.priceDate ? 6 : 4}
                    fill={e.isSpikeFromPrev ? '#c94a38' : '#2f6b3f'}
                    stroke="#fff"
                    strokeWidth="1.5"
                    className="cursor-pointer"
                    onClick={() => setSelectedIdx(idx)}
                  />
                );
              })}
          </svg>

          {/* Inspected date readout */}
          <div className="mt-2 pt-2 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <b className="text-ink">Date {selectedDate ?? '—'}:</b>{' '}
              {mode === 'egg' && activeEggPoint ? (
                <span className="tabular-nums">
                  ₹{activeEggPoint.normalizedPricePerEgg.toFixed(2)}/egg{' '}
                  <span className="text-ink-mute">
                    (DoCA Retail Ref: ₹{activeEggPoint.rawAdvisoryPrice.toFixed(2)} / {activeEggPoint.sourceUnit.replace('_', ' ')}
                    {activeEggPoint.pctChangeFromPrev !== null ? ` · Prev: ${formatPct(activeEggPoint.pctChangeFromPrev)}` : ''})
                  </span>
                </span>
              ) : (
                <span className="tabular-nums space-x-3">
                  {activeWhPoint && (
                    <span>
                      <b className="text-leaf-700">Wholesale:</b> ₹{activeWhPoint.normalizedPerKg.toFixed(2)}/
                      {activeWhPoint.originalUnit.toLowerCase().includes('ltr') ? 'L' : 'kg'}{' '}
                      <span className="text-ink-mute">
                        (₹{activeWhPoint.originalPrice.toLocaleString('en-IN')} per {activeWhPoint.originalUnit}
                        {activeWhPoint.pctChangeFromPrev !== null ? `, ${formatPct(activeWhPoint.pctChangeFromPrev)} vs prev` : ''})
                      </span>
                    </span>
                  )}
                  {activeRetPoint && (
                    <span>
                      <b className="text-turm-700">Retail:</b> ₹{activeRetPoint.normalizedPerKg.toFixed(2)}/
                      {activeRetPoint.originalUnit.toLowerCase().includes('ltr') ? 'L' : 'kg'}{' '}
                      <span className="text-ink-mute">
                        (₹{activeRetPoint.originalPrice.toLocaleString('en-IN')} per {activeRetPoint.originalUnit}
                        {activeRetPoint.pctChangeFromPrev !== null ? `, ${formatPct(activeRetPoint.pctChangeFromPrev)} vs prev` : ''})
                      </span>
                    </span>
                  )}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold text-blue-800 bg-blue-50 px-2 py-0.5 rounded-full">
              Dated Govt Ref (DoCA PMS) · Red dots = ≥{PRICE_SPIKE_THRESHOLD_PCT}% spike
            </span>
          </div>
        </div>
      )}

      {comparableSpikes.length > 0 && (
        <div className="rounded-xl border border-clay-200 bg-clay-50/60 p-3">
          <div className="text-xs font-extrabold text-clay-500 flex items-center gap-1.5 mb-1.5">
            <AlertTriangle size={14} /> Comparable Historical Price Spikes (≥{PRICE_SPIKE_THRESHOLD_PCT}% within same commodity, unit &amp; class)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
            {comparableSpikes.slice(0, 6).map((s) => (
              <div key={s.id} className="bg-white border border-clay-200/80 rounded-lg px-2.5 py-1.5">
                <div className="flex items-center justify-between gap-1">
                  <b className="text-ink truncate">{s.commodity}</b>
                  <span className="font-extrabold text-clay-500 tabular-nums shrink-0">+{s.pctChange.toFixed(1)}%</span>
                </div>
                <div className="text-ink-mute tabular-nums mt-0.5">
                  {s.priceClassification === 'retail' ? 'Retail' : 'Wholesale'} ({s.originalUnit}) · {s.fromDate} → {s.toDate}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
