import { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Link2,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type { IngredientRecord } from '@/lib/ingredients';
import { MISSING_RECIPE_INGREDIENTS } from '@/lib/nutritionCostService';
import {
  FOOD_STATE_LABELS,
  NUTRITION_CATEGORIES,
  NUTRITION_CATEGORY_LABELS,
  SOURCE_PERMISSION_LABELS,
  VERIFICATION_STATUS_LABELS,
  buildBlankNutritionCsvTemplate,
  computeNutritionDatasetSummary,
  describeMappingCompatibility,
  filterNutritionRecords,
  formatPercentValue,
  isRecordAuthorisedForCalculation,
  nutritionDatasetRepository,
  parseNutritionCsv,
  type FoodPhysicalState,
  type NutritionCsvParseResult,
  type NutritionDatasetRecord,
  type NutritionDatasetStore,
  type NutritionFoodCategory,
  type NutritionRecordInput,
  type NutritionVerificationStatus,
  type SourcePermissionStatus,
} from '@/lib/nutritionDataset';
import { Banner, EmptyState, Modal, Toast, useToast } from '@/components/ui';

const PERM_BADGE: Record<SourcePermissionStatus, string> = {
  authorised: 'bg-leaf-100 text-leaf-700',
  internal_lab: 'bg-blue-50 text-blue-800',
  pending_permission: 'bg-turm-100 text-turm-700',
  restricted: 'bg-clay-100 text-clay-500',
};

const VER_BADGE: Record<NutritionVerificationStatus, string> = {
  verified: 'bg-leaf-100 text-leaf-700',
  pending_review: 'bg-sand text-ink-soft',
  rejected: 'bg-clay-100 text-clay-50',
};

function fmtNutrient(v: number | null, unit: string): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const s = Number.isInteger(v) ? String(v) : v.toFixed(1).replace(/\.0$/, '');
  return `${s} ${unit}`;
}

function parseNullableNumInput(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}

/**
 * Administrator-only Nutrition Dataset panel inside the existing Ingredients page.
 * Starts completely empty — zero embedded IFCT 2017 records until written permission is granted.
 */
export function NutritionDatasetPanel({ ingredients }: { ingredients: IngredientRecord[] }) {
  const [store, setStore] = useState<NutritionDatasetStore>(() => nutritionDatasetRepository.load());
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<NutritionFoodCategory | 'all'>('all');
  const [stateFilter, setStateFilter] = useState<FoodPhysicalState | 'all'>('all');
  const [permFilter, setPermFilter] = useState<SourcePermissionStatus | 'all'>('all');
  const [notice, setNotice] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<NutritionDatasetRecord | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<NutritionDatasetRecord | null>(null);
  const [mappingState, setMappingState] = useState<FoodPhysicalState>('raw');

  const { toast, show } = useToast();

  // Combined list of inventory ingredients + 5 missing recipe ingredients for mapping
  const allTrackableNames = useMemo(() => {
    const names = ingredients.map((i) => ({
      name: i.name,
      norm: i.normalizedName,
      inInventory: true,
    }));
    const seen = new Set(names.map((n) => n.norm));
    for (const m of MISSING_RECIPE_INGREDIENTS) {
      if (!seen.has(m.normalizedName)) {
        names.push({ name: m.displayName, norm: m.normalizedName, inInventory: false });
        seen.add(m.normalizedName);
      }
    }
    return names;
  }, [ingredients]);

  const summary = useMemo(
    () => computeNutritionDatasetSummary(store, allTrackableNames.map((t) => t.name)),
    [store, allTrackableNames],
  );

  const visibleRecords = useMemo(
    () =>
      filterNutritionRecords(store.records, {
        query,
        category: catFilter,
        state: stateFilter,
        permission: permFilter,
      }),
    [store.records, query, catFilter, stateFilter, permFilter],
  );

  const reload = () => {
    setStore(nutritionDatasetRepository.load());
  };

  const handleDownloadBlankTemplate = () => {
    const csv = buildBlankNutritionCsvTemplate();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'poshanplate-nutrition-dataset-template.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    show('Downloaded blank CSV template (headers only).');
  };

  const handleAutoMap = async () => {
    if (store.records.length === 0) {
      setNotice({
        tone: 'warn',
        text: 'Import or add authorised nutrition dataset records first before running automatic ingredient mapping.',
      });
      return;
    }
    const result = await nutritionDatasetRepository.applyAutoMappings(
      allTrackableNames.map((t) => t.name),
      mappingState,
    );
    reload();
    const parts: string[] = [`Mapped ${result.mapped.length} ingredient(s) automatically (${FOOD_STATE_LABELS[mappingState]})`];
    if (result.matchedPendingPermission.length > 0) {
      parts.push(`${result.matchedPendingPermission.length} matched record(s) skipped because permission is pending or restricted`);
    }
    if (result.unmatched.length > 0) {
      parts.push(`${result.unmatched.length} unmatched`);
    }
    setNotice({
      tone: result.mapped.length > 0 ? 'info' : 'warn',
      text: `${parts.join(' · ')}.`,
    });
    show(result.mapped.length > 0 ? `Auto-mapped ${result.mapped.length} ingredient(s).` : 'No new authorised matches found.');
  };

  const handleManualMap = async (ingredientName: string, recordId: string | null) => {
    const next = await nutritionDatasetRepository.setMapping(ingredientName, recordId, mappingState, 'manual');
    setStore(next);
    show(recordId ? `Mapped ${ingredientName}.` : `Cleared mapping for ${ingredientName}.`);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Licensing & Honesty Banners */}
      <Banner tone="warn">
        <b className="inline-flex items-center gap-1.5">
          <Database size={14} className="text-turm-700" /> ICMR-NIN IFCT 2017 permission pending · Zero records embedded.
        </b>{' '}
        The official IFCT 2017 PDF has been obtained for reference only. No nutritional records are pre-loaded in this app until written product-use permission is confirmed. Records remain stored temporarily in this browser (<code>localStorage</code>); a review-only Supabase draft migration is ready outside live migrations.
      </Banner>
      <Banner>
        <b>Strict verification separation.</b> Only records marked <i>Authorised</i> (or <i>Internal lab</i>) <b>and</b> <i>Verified</i> with a non-empty citation, valid edible portion, and complete core nutrients are used in verified calculations. <b>Nutrition verification</b>, <b>allergen verification</b>, and <b>culinary compatibility</b> remain completely separate. Missing nutrient values stay blank (<code>—</code>), never zero.
      </Banner>

      {/* Header & Action Bar */}
      <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-1">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight text-ink">Nutrition Dataset Repository</h2>
          <p className="pp-fine mt-0.5">
            Upload authorised food composition CSV files, inspect raw vs cooked records, verify permissions, and map canteen ingredients.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="pp-btn !min-h-[42px] !px-3.5 text-xs" onClick={() => setAddOpen(true)}>
            <Plus size={15} /> Add Record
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
            className="pp-btn-ghost !min-h-[42px] !px-3.5 text-xs"
            onClick={handleDownloadBlankTemplate}
          >
            <Download size={15} /> Blank Template
          </button>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl bg-turm-100 text-turm-700 border-[1.5px] border-turm-300 font-semibold text-xs hover:bg-turm-200/70 transition"
            onClick={handleAutoMap}
          >
            <Wand2 size={15} /> Auto-Map
          </button>
        </div>
      </section>

      {notice && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-[13px] flex items-start justify-between gap-3 ${
            notice.tone === 'error'
              ? 'bg-clay-50 border-clay-200 text-clay-500'
              : notice.tone === 'warn'
                ? 'bg-turm-50 border-turm-300 text-turm-700'
                : 'bg-leaf-50 border-leaf-200 text-leaf-700'
          }`}
          role="status"
        >
          <span>{notice.text}</span>
          <button type="button" className="text-xs font-bold underline shrink-0" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* Summary Metric Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Dataset Records</span>
          <p className="text-2xl font-extrabold text-ink mt-1 tabular-nums">{summary.totalRecords}</p>
          <p className="pp-fine mt-0.5">{summary.byState.raw} raw · {summary.byState.cooked} cooked</p>
        </div>
        <div className="rounded-2xl border border-leaf-200 bg-leaf-50/70 shadow-card p-4">
          <span className="pp-eyebrow !text-leaf-700">Authorised &amp; Verified</span>
          <p className="text-2xl font-extrabold text-leaf-700 mt-1 tabular-nums">{summary.authorisedAndVerified}</p>
          <p className="pp-fine !text-leaf-700 mt-0.5">Active for verified calculations</p>
        </div>
        <div className="rounded-2xl border border-turm-200 bg-turm-50/80 shadow-card p-4">
          <span className="pp-eyebrow !text-turm-700">Permission Pending</span>
          <p className="text-2xl font-extrabold text-turm-700 mt-1 tabular-nums">{summary.pendingPermission}</p>
          <p className="pp-fine !text-turm-700 mt-0.5">
            {summary.restricted > 0 ? `${summary.restricted} restricted · ` : ''}Blocked from verified scoring
          </p>
        </div>
        <div className="pp-card p-4">
          <span className="pp-eyebrow">Ingredient Mappings</span>
          <p className="text-2xl font-extrabold text-ink mt-1 tabular-nums">
            {summary.mappedIngredientCount}/{allTrackableNames.length}
          </p>
          <p className="pp-fine mt-0.5">{summary.authorisedMappedCount} authorised &amp; verified</p>
        </div>
      </section>

      {/* Filters & Search */}
      <section className="pp-card p-3.5 flex flex-wrap items-center gap-2.5">
        <label className="relative flex-1 min-w-[200px]">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft/60 pointer-events-none" />
          <input
            type="search"
            className="pp-input !min-h-[38px] !pl-9 text-sm"
            placeholder="Search code, name, alias, local name, citation…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search nutrition dataset"
          />
        </label>
        <select
          className="pp-input !min-h-[38px] !py-1 text-xs w-auto"
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value as NutritionFoodCategory | 'all')}
          aria-label="Filter by food category"
        >
          <option value="all">All categories</option>
          {NUTRITION_CATEGORIES.map((c) => (
            <option key={c} value={c}>{NUTRITION_CATEGORY_LABELS[c]}</option>
          ))}
        </select>
        <select
          className="pp-input !min-h-[38px] !py-1 text-xs w-auto"
          value={stateFilter}
          onChange={(e) => setStateFilter(e.target.value as FoodPhysicalState | 'all')}
          aria-label="Filter by raw or cooked state"
        >
          <option value="all">Raw &amp; Cooked</option>
          <option value="raw">Raw only</option>
          <option value="cooked">Cooked only</option>
        </select>
        <select
          className="pp-input !min-h-[38px] !py-1 text-xs w-auto"
          value={permFilter}
          onChange={(e) => setPermFilter(e.target.value as SourcePermissionStatus | 'all')}
          aria-label="Filter by source permission"
        >
          <option value="all">All permissions</option>
          {(Object.keys(SOURCE_PERMISSION_LABELS) as SourcePermissionStatus[]).map((p) => (
            <option key={p} value={p}>{SOURCE_PERMISSION_LABELS[p]}</option>
          ))}
        </select>
      </section>

      {/* Dataset Records Table */}
      {visibleRecords.length === 0 ? (
        <EmptyState
          icon={<Database size={36} />}
          title={store.records.length === 0 ? 'No nutrition records loaded yet' : 'No matching nutrition records'}
          body={
            store.records.length === 0
              ? 'Download the blank CSV template, populate authorised records (such as ICMR-NIN IFCT 2017 after product-use approval or internal lab results), and upload them via Import CSV.'
              : 'Try adjusting your search query or category/state/permission filters.'
          }
        />
      ) : (
        <section className="pp-card overflow-x-auto">
          <table className="w-full border-collapse text-left min-w-[960px]">
            <thead>
              <tr className="border-b border-line bg-[#faf6ea]">
                <th scope="col" className="py-3 px-4 text-xs font-bold text-ink-soft">Code &amp; Ingredient</th>
                <th scope="col" className="py-3 px-2.5 text-xs font-bold text-ink-soft">Category / State</th>
                <th scope="col" className="py-3 px-2.5 text-xs font-bold text-ink-soft text-right">Edible %</th>
                <th scope="col" className="py-3 px-2.5 text-xs font-bold text-ink-soft text-right">Protein</th>
                <th scope="col" className="py-3 px-2.5 text-xs font-bold text-ink-soft text-right">Iron</th>
                <th scope="col" className="py-3 px-2.5 text-xs font-bold text-ink-soft text-right">Fibre</th>
                <th scope="col" className="py-3 px-2.5 text-xs font-bold text-ink-soft text-right">Energy</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft">Source &amp; Status</th>
                <th scope="col" className="py-3 px-3 text-xs font-bold text-ink-soft text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {visibleRecords.map((rec) => {
                const authOk = isRecordAuthorisedForCalculation(rec);
                return (
                  <tr key={rec.id} className={authOk ? '' : 'bg-turm-50/30'}>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <code className="text-[11px] font-bold bg-sand px-1.5 py-0.5 rounded text-ink">{rec.foodCode}</code>
                        <span className="text-sm font-bold text-ink">{rec.name}</span>
                      </div>
                      {(rec.alternativeNames.length > 0 || rec.localNames.length > 0) && (
                        <p className="pp-fine mt-0.5">
                          {[...rec.alternativeNames, ...rec.localNames].join(' · ')}
                        </p>
                      )}
                      {rec.isComplementaryProtein && (
                        <span className="inline-block mt-1 text-[10px] font-bold text-leaf-700 bg-leaf-50 border border-leaf-200 px-1.5 py-0.5 rounded-full">
                          Complementary protein
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-2.5 whitespace-nowrap">
                      <div className="text-xs font-semibold text-ink">{NUTRITION_CATEGORY_LABELS[rec.category]}</div>
                      <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${rec.state === 'raw' ? 'bg-sand text-ink' : 'bg-blue-50 text-blue-800'}`}>
                        {FOOD_STATE_LABELS[rec.state]}
                      </span>
                    </td>
                    <td className="py-3 px-2.5 text-right tabular-nums text-xs font-semibold">
                      {formatPercentValue(rec.ediblePortionBasis)}
                      {rec.yieldFactorToCooked !== null && (
                        <span className="block text-[10px] text-ink-soft font-normal">
                          Yield {rec.yieldFactorToCooked}×
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-2.5 text-right tabular-nums text-xs font-semibold">{fmtNutrient(rec.proteinPer100g, 'g')}</td>
                    <td className="py-3 px-2.5 text-right tabular-nums text-xs font-semibold">{fmtNutrient(rec.ironPer100g, 'mg')}</td>
                    <td className="py-3 px-2.5 text-right tabular-nums text-xs font-semibold">{fmtNutrient(rec.fibrePer100g, 'g')}</td>
                    <td className="py-3 px-2.5 text-right tabular-nums text-xs font-semibold">{fmtNutrient(rec.energyKcalPer100g, 'kcal')}</td>
                    <td className="py-3 px-3">
                      <div className="flex flex-wrap gap-1">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${PERM_BADGE[rec.sourcePermission]}`}>
                          {SOURCE_PERMISSION_LABELS[rec.sourcePermission]}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${VER_BADGE[rec.verificationStatus]}`}>
                          {VERIFICATION_STATUS_LABELS[rec.verificationStatus]}
                        </span>
                      </div>
                      <p className="pp-fine mt-0.5 max-w-[200px] truncate" title={rec.sourceCitation}>
                        {rec.sourceCitation || 'No source citation'}
                      </p>
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          className="p-2 rounded-lg text-ink-soft hover:bg-sand hover:text-leaf-600 transition"
                          aria-label={`Edit ${rec.name}`}
                          onClick={() => setEditTarget(rec)}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="p-2 rounded-lg text-ink-soft hover:bg-clay-50 hover:text-clay-500 transition"
                          aria-label={`Remove ${rec.name}`}
                          onClick={() => setConfirmDelete(rec)}
                        >
                          <Trash2 size={14} />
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

      {/* Ingredient Mapping Section */}
      <section className="pp-card p-4 sm:p-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-ink flex items-center gap-1.5">
              <Link2 size={16} className="text-leaf-600" /> Ingredient Mapping
            </h3>
            <p className="pp-fine mt-0.5">
              Links pantry ingredients (and 5 recipe ingredients not yet in Inventory) to dataset records. Keep raw vs cooked state consistent.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="font-semibold text-ink-soft">Target state:</span>
            <button
              type="button"
              className={`pp-chip !min-h-[34px] text-xs ${mappingState === 'raw' ? 'pp-chip-on' : ''}`}
              onClick={() => setMappingState('raw')}
            >
              Raw
            </button>
            <button
              type="button"
              className={`pp-chip !min-h-[34px] text-xs ${mappingState === 'cooked' ? 'pp-chip-on' : ''}`}
              onClick={() => setMappingState('cooked')}
            >
              Cooked
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[680px]">
            <thead>
              <tr className="border-b border-line text-ink-soft bg-[#faf6ea]">
                <th className="py-2 px-3 font-bold">Ingredient</th>
                <th className="py-2 px-3 font-bold">Inventory Status</th>
                <th className="py-2 px-3 font-bold">Mapped Nutrition Record</th>
                <th className="py-2 px-3 font-bold">Calculation Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {allTrackableNames.map((item) => {
                const mapping = store.mappings[item.norm];
                const rec = mapping ? store.records.find((r) => r.id === mapping.nutritionRecordId) : undefined;
                const authOk = isRecordAuthorisedForCalculation(rec);
                const compat = rec ? describeMappingCompatibility(item.name, rec, mappingState) : null;
                return (
                  <tr key={item.norm}>
                    <td className="py-2 px-3 font-semibold text-ink">{item.name}</td>
                    <td className="py-2 px-3">
                      {item.inInventory ? (
                        <span className="px-2 py-0.5 rounded-full bg-leaf-50 text-leaf-700 font-bold text-[10px]">In inventory</span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-turm-100 text-turm-700 font-bold text-[10px]">Recipe only</span>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <select
                        className="pp-input !min-h-[34px] !py-1 text-xs max-w-xs"
                        value={mapping?.nutritionRecordId ?? ''}
                        aria-label={`Map nutrition record for ${item.name}`}
                        onChange={(e) => handleManualMap(item.name, e.target.value || null)}
                      >
                        <option value="">Unmapped</option>
                        {store.records.map((r) => (
                          <option key={r.id} value={r.id}>
                            [{r.foodCode}] {r.name} ({FOOD_STATE_LABELS[r.state]}) — {SOURCE_PERMISSION_LABELS[r.sourcePermission]}
                          </option>
                        ))}
                      </select>
                      {compat && !compat.compatible && (
                        <span className="block text-[10px] font-semibold text-clay-500 mt-0.5">
                          {compat.warnings[0]}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {!rec ? (
                        <span className="text-ink-soft">Unmapped</span>
                      ) : authOk ? (
                        <span className="inline-flex items-center gap-1 text-leaf-700 font-bold">
                          <CheckCircle2 size={13} /> Active ({mapping.mappedBy})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-turm-700 font-bold">
                          <ShieldAlert size={13} /> Blocked ({SOURCE_PERMISSION_LABELS[rec.sourcePermission]})
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modals */}
      {importOpen && (
        <NutritionCsvImportModal
          existingRecords={store.records}
          onClose={() => setImportOpen(false)}
          onImported={(msg, tone) => {
            reload();
            setImportOpen(false);
            setNotice({ tone, text: msg });
            show(tone === 'error' ? 'CSV import had issues.' : 'Nutrition CSV imported.', tone === 'error' ? 'error' : 'ok');
          }}
        />
      )}

      {(addOpen || editTarget) && (
        <NutritionRecordModal
          initial={editTarget}
          onClose={() => {
            setAddOpen(false);
            setEditTarget(null);
          }}
          onSaved={(rec, isEdit) => {
            reload();
            setAddOpen(false);
            setEditTarget(null);
            setNotice({ tone: 'info', text: `${isEdit ? 'Updated' : 'Added'} [${rec.foodCode}] ${rec.name} (${FOOD_STATE_LABELS[rec.state]}).` });
            show(`${isEdit ? 'Updated' : 'Added'} ${rec.name}.`);
          }}
        />
      )}

      {confirmDelete && (
        <Modal title="Remove nutrition record?" onClose={() => setConfirmDelete(null)}>
          <p className="text-sm">
            Remove <b>[{confirmDelete.foodCode}] {confirmDelete.name}</b> ({FOOD_STATE_LABELS[confirmDelete.state]}) and any ingredient mappings pointing to it?
          </p>
          <div className="flex gap-2 mt-4">
            <button
              type="button"
              className="pp-btn-danger"
              onClick={async () => {
                await nutritionDatasetRepository.removeRecord(confirmDelete.id);
                setConfirmDelete(null);
                reload();
                show('Nutrition record removed.');
              }}
            >
              <Trash2 size={14} /> Confirm remove
            </button>
            <button type="button" className="pp-btn-ghost" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

function NutritionCsvImportModal({
  existingRecords,
  onClose,
  onImported,
}: {
  existingRecords: NutritionDatasetRecord[];
  onClose: () => void;
  onImported: (message: string, tone: 'info' | 'warn' | 'error') => void;
}) {
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState<NutritionCsvParseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setCsvText(text);
      setPreview(parseNutritionCsv(text, existingRecords));
    };
    reader.readAsText(file);
  };

  const downloadBlank = () => {
    const blob = new Blob([buildBlankNutritionCsvTemplate()], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'poshanplate-nutrition-dataset-template.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const runPreview = () => {
    setPreview(parseNutritionCsv(csvText, existingRecords));
  };

  const confirmImport = async () => {
    const parsed = preview ?? parseNutritionCsv(csvText, existingRecords);
    if (parsed.validRows.length === 0) return;
    setBusy(true);
    const res = await nutritionDatasetRepository.importRecords(parsed.validRows);
    setBusy(false);

    const parts = [`Imported ${res.added.length} record${res.added.length === 1 ? '' : 's'}`];
    const totalDupes = parsed.duplicatesSkipped + res.skippedDuplicates.length;
    if (totalDupes > 0) parts.push(`${totalDupes} duplicate${totalDupes === 1 ? '' : 's'} skipped`);
    const validationIssues = parsed.issues.filter((i) => i.kind === 'validation').length + res.failed.length;
    if (validationIssues > 0) parts.push(`${validationIssues} validation issue${validationIssues === 1 ? '' : 's'}`);
    const tone = res.added.length === 0 ? 'error' : totalDupes > 0 || validationIssues > 0 ? 'warn' : 'info';
    onImported(`${parts.join(' · ')}.`, tone);
  };

  return (
    <Modal title="Import Nutrition Dataset CSV" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="pp-fine">
          Required columns: <code>food_code</code>, <code>ingredient_name</code>. Supported fields include <code>alternative_names</code> &amp; <code>local_names</code> (semicolon-separated), <code>category</code>, <code>state</code> (<code>raw</code>/<code>cooked</code>), <code>edible_portion_basis</code> (0–1 or %), <code>yield_factor_to_cooked</code>, <code>protein_per_100g</code>, <code>iron_per_100g</code>, <code>fibre_per_100g</code>, <code>energy_kcal_per_100g</code>, <code>source_citation</code>, <code>source_permission</code>, and <code>verification_status</code>. Leave missing nutrients blank (never enter 0 for unknown values).
        </p>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs px-3" onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Choose CSV file
          </button>
          <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs px-3" onClick={downloadBlank}>
            <Download size={14} /> Blank template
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
            placeholder={buildBlankNutritionCsvTemplate().trim()}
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
              <b className="text-ink">
                Preview: {preview.validRows.length} valid · {preview.duplicatesSkipped} duplicate{preview.duplicatesSkipped === 1 ? '' : 's'} · {preview.issues.filter((i) => i.kind === 'validation').length} error(s)
              </b>
              <button type="button" aria-label="Clear preview" onClick={() => setPreview(null)} className="text-ink-soft hover:text-ink">
                <X size={14} />
              </button>
            </div>
            {preview.validRows.length > 0 && (
              <div className="max-h-32 overflow-y-auto bg-white border border-line rounded-lg p-2 space-y-1">
                {preview.validRows.slice(0, 8).map((r) => (
                  <div key={`${r.foodCode}-${r.state}`} className="flex items-center justify-between gap-2 text-[11px]">
                    <span>
                      <b>[{r.foodCode}]</b> {r.name} ({FOOD_STATE_LABELS[r.state]}) · EP {formatPercentValue(r.ediblePortionBasis ?? null)}
                    </span>
                    <span className="text-ink-soft">{SOURCE_PERMISSION_LABELS[r.sourcePermission ?? 'pending_permission']}</span>
                  </div>
                ))}
                {preview.validRows.length > 8 && (
                  <p className="pp-fine">…and {preview.validRows.length - 8} more valid row(s).</p>
                )}
              </div>
            )}
            {preview.issues.length > 0 && (
              <ul className="space-y-1 text-clay-500 max-h-28 overflow-y-auto">
                {preview.issues.map((iss, i) => (
                  <li key={i}>
                    Row {iss.row}{iss.foodCode ? ` [${iss.foodCode}]` : ''}{iss.name ? ` (${iss.name})` : ''}: {iss.reason}
                  </li>
                ))}
              </ul>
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
            {busy ? 'Importing…' : preview ? `Import ${preview.validRows.length} valid row${preview.validRows.length === 1 ? '' : 's'}` : 'Validate & import'}
          </button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}

function NutritionRecordModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: NutritionDatasetRecord | null;
  onClose: () => void;
  onSaved: (record: NutritionDatasetRecord, isEdit: boolean) => void;
}) {
  const [foodCode, setFoodCode] = useState(initial?.foodCode ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [altNames, setAltNames] = useState(initial?.alternativeNames.join('; ') ?? '');
  const [localNames, setLocalNames] = useState(initial?.localNames.join('; ') ?? '');
  const [category, setCategory] = useState<NutritionFoodCategory>(initial?.category ?? 'pulse');
  const [state, setState] = useState<FoodPhysicalState>(initial?.state ?? 'raw');
  const [ediblePct, setEdiblePct] = useState(
    initial?.ediblePortionBasis !== null && initial?.ediblePortionBasis !== undefined
      ? String(Math.round(initial.ediblePortionBasis * 1000) / 10)
      : '',
  );
  const [yieldFactor, setYieldFactor] = useState(initial?.yieldFactorToCooked?.toString() ?? '');
  const [protein, setProtein] = useState(initial?.proteinPer100g?.toString() ?? '');
  const [iron, setIron] = useState(initial?.ironPer100g?.toString() ?? '');
  const [fibre, setFibre] = useState(initial?.fibrePer100g?.toString() ?? '');
  const [energy, setEnergy] = useState(initial?.energyKcalPer100g?.toString() ?? '');
  const [complement, setComplement] = useState(initial?.isComplementaryProtein ?? false);
  const [citation, setCitation] = useState(initial?.sourceCitation ?? '');
  const [permission, setPermission] = useState<SourcePermissionStatus>(initial?.sourcePermission ?? 'pending_permission');
  const [verification, setVerification] = useState<NutritionVerificationStatus>(initial?.verificationStatus ?? 'pending_review');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const epPctNum = parseNullableNumInput(ediblePct);
      const input: NutritionRecordInput = {
        foodCode,
        name,
        alternativeNames: altNames.split(/[;|]/).map((s) => s.trim()).filter(Boolean),
        localNames: localNames.split(/[;|]/).map((s) => s.trim()).filter(Boolean),
        category,
        state,
        ediblePortionBasis:
          epPctNum === null ? null : Number.isFinite(epPctNum) ? epPctNum / 100 : Number.NaN,
        yieldFactorToCooked: parseNullableNumInput(yieldFactor),
        proteinPer100g: parseNullableNumInput(protein),
        ironPer100g: parseNullableNumInput(iron),
        fibrePer100g: parseNullableNumInput(fibre),
        energyKcalPer100g: parseNullableNumInput(energy),
        isComplementaryProtein: complement,
        sourceCitation: citation,
        sourcePermission: permission,
        verificationStatus: verification,
        notes,
      };
      const saved = initial
        ? await nutritionDatasetRepository.updateRecord(initial.id, input)
        : await nutritionDatasetRepository.createRecord(input);
      onSaved(saved, Boolean(initial));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save nutrition record.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={initial ? `Edit ${initial.foodCode}` : 'Add Nutrition Dataset Record'} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className="pp-label">Food identification code *</span>
            <input className="pp-input" value={foodCode} onChange={(e) => setFoodCode(e.target.value)} placeholder="Authoritative code" required />
          </label>
          <label>
            <span className="pp-label">Ingredient name *</span>
            <input className="pp-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Canonical name" required />
          </label>
          <label>
            <span className="pp-label">Alternative names (; separated)</span>
            <input className="pp-input" value={altNames} onChange={(e) => setAltNames(e.target.value)} placeholder="Synonyms" />
          </label>
          <label>
            <span className="pp-label">Local names (; separated)</span>
            <input className="pp-input" value={localNames} onChange={(e) => setLocalNames(e.target.value)} placeholder="Kannada / Hindi names" />
          </label>
          <label>
            <span className="pp-label">Food category *</span>
            <select className="pp-input" value={category} onChange={(e) => setCategory(e.target.value as NutritionFoodCategory)}>
              {NUTRITION_CATEGORIES.map((c) => (
                <option key={c} value={c}>{NUTRITION_CATEGORY_LABELS[c]}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="pp-label">Raw or cooked state *</span>
            <select className="pp-input" value={state} onChange={(e) => setState(e.target.value as FoodPhysicalState)}>
              <option value="raw">Raw</option>
              <option value="cooked">Cooked</option>
            </select>
          </label>
          <label>
            <span className="pp-label">Edible portion (%)</span>
            <input className="pp-input" type="number" step="0.1" min={0.1} max={100} value={ediblePct} onChange={(e) => setEdiblePct(e.target.value)} placeholder="Leave blank if unknown" />
          </label>
          <label>
            <span className="pp-label">Yield factor to cooked (optional)</span>
            <input className="pp-input" type="number" step="0.01" min={0.1} max={20} value={yieldFactor} onChange={(e) => setYieldFactor(e.target.value)} placeholder="Only if documented" />
          </label>
          <label>
            <span className="pp-label">Protein (g / 100 g)</span>
            <input className="pp-input" type="number" step="0.01" min={0} max={100} value={protein} onChange={(e) => setProtein(e.target.value)} placeholder="Blank = missing" />
          </label>
          <label>
            <span className="pp-label">Iron (mg / 100 g)</span>
            <input className="pp-input" type="number" step="0.01" min={0} max={500} value={iron} onChange={(e) => setIron(e.target.value)} placeholder="Blank = missing" />
          </label>
          <label>
            <span className="pp-label">Fibre (g / 100 g)</span>
            <input className="pp-input" type="number" step="0.01" min={0} max={100} value={fibre} onChange={(e) => setFibre(e.target.value)} placeholder="Blank = missing" />
          </label>
          <label>
            <span className="pp-label">Energy (kcal / 100 g)</span>
            <input className="pp-input" type="number" step="0.1" min={0} max={1000} value={energy} onChange={(e) => setEnergy(e.target.value)} placeholder="Blank = missing" />
          </label>
          <label className="sm:col-span-2">
            <span className="pp-label">Source citation</span>
            <input className="pp-input" value={citation} onChange={(e) => setCitation(e.target.value)} placeholder="Required when marking Verified" />
          </label>
          <label>
            <span className="pp-label">Source usage permission</span>
            <select className="pp-input" value={permission} onChange={(e) => setPermission(e.target.value as SourcePermissionStatus)}>
              {(Object.keys(SOURCE_PERMISSION_LABELS) as SourcePermissionStatus[]).map((p) => (
                <option key={p} value={p}>{SOURCE_PERMISSION_LABELS[p]}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="pp-label">Verification status</span>
            <select className="pp-input" value={verification} onChange={(e) => setVerification(e.target.value as NutritionVerificationStatus)}>
              {(Object.keys(VERIFICATION_STATUS_LABELS) as NutritionVerificationStatus[]).map((v) => (
                <option key={v} value={v}>{VERIFICATION_STATUS_LABELS[v]}</option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-2 flex items-center gap-2 text-xs font-semibold text-ink">
            <input type="checkbox" checked={complement} onChange={(e) => setComplement(e.target.checked)} />
            Complementary protein source (pulse, legume, dairy, egg, meat or fish)
          </label>
          <label className="sm:col-span-2">
            <span className="pp-label">Notes (optional)</span>
            <input className="pp-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={400} />
          </label>
        </div>

        <p className="pp-fine">
          Records cannot be marked <b>Verified</b> while permission is pending or restricted. Leave unknown nutrient fields blank — never enter zero.
        </p>

        {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">{error}</p>}

        <div className="flex gap-2 mt-1">
          <button type="submit" className="pp-btn" disabled={busy}>
            {busy ? 'Saving…' : initial ? 'Save changes' : 'Add record'}
          </button>
          <button type="button" className="pp-btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
