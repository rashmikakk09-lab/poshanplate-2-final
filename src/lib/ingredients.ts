import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, isLiveMode, formatSupabaseError } from '@/lib/supabase';

/*
 * Ingredient Prices & Inventory domain model, calculations, validation,
 * CSV parser, and swappable repository interface.
 *
 * Design notes:
 * - Canteen actual purchase prices ALWAYS take priority over AGMARKNET
 *   wholesale reference prices.
 * - Nutritional values are NOT fabricated here (nutritionStatus defaults to
 *   'pending_verification').
 * - Allergen-free claims are NOT invented (unknown items use 'Pending verification'
 *   or 'Unknown').
 * - Persists via Supabase ingredient_inventory table when live mode is active,
 *   or LocalIngredientRepository when running in local demo mode.
 */

export type PriceDataSource = 'sample' | 'manual' | 'cached' | 'live';
export type PriceBasis = 'purchase' | 'wholesale_ref' | 'retail_ref';
export type IngredientFilter = 'all' | 'alert' | 'sample';
export type IngredientCategory =
  | 'grain'
  | 'pulse'
  | 'vegetable'
  | 'oil'
  | 'nut_seed'
  | 'dairy'
  | 'spice'
  | 'other';

export interface IngredientRecord {
  id: string;
  name: string;
  normalizedName: string;
  category: IngredientCategory;
  unit: 'kg';
  /** Actual price paid by the canteen (Rs/kg). Prioritized over marketRefPricePerKg and retailRefPricePerKg. */
  purchasePricePerKg: number | null;
  /** Optional official wholesale reference price (Rs/kg). Prioritized over retailRefPricePerKg. */
  marketRefPricePerKg: number | null;
  /** Date of the wholesale reference quote, if available. */
  marketRefDate: string | null;
  /** Optional official retail reference price (Rs/kg). Used when purchase & wholesale are absent. */
  retailRefPricePerKg?: number | null;
  /** Date of the retail reference quote, if available. */
  retailRefDate?: string | null;
  /** Previous effective price (Rs/kg) used to calculate % change. */
  previousPricePerKg: number | null;
  stockKg: number;
  weeklyRequiredKg: number;
  /** Known allergen note, or 'Pending verification' / 'Unknown'. Never fabricate allergen-free claims. */
  allergenInfo: string;
  dataSource: PriceDataSource;
  /** Always 'pending_verification' until linked to audited lab/IFCT data. */
  nutritionStatus: 'pending_verification' | 'verified';
  lastUpdated: string;
  notes: string;
}

export interface IngredientInput {
  name: string;
  category?: IngredientCategory;
  purchasePricePerKg: number | null;
  marketRefPricePerKg?: number | null;
  marketRefDate?: string | null;
  retailRefPricePerKg?: number | null;
  retailRefDate?: string | null;
  previousPricePerKg?: number | null;
  stockKg: number;
  weeklyRequiredKg: number;
  allergenInfo?: string;
  dataSource?: PriceDataSource;
  notes?: string;
}

export interface PriceUpdateInput {
  purchasePricePerKg: number | null;
  marketRefPricePerKg?: number | null;
  marketRefDate?: string | null;
  retailRefPricePerKg?: number | null;
  retailRefDate?: string | null;
  dataSource?: Exclude<PriceDataSource, 'live'>;
  notes?: string;
}

export interface StockUpdateInput {
  stockKg: number;
  weeklyRequiredKg: number;
  notes?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface CsvRowIssue {
  row: number;
  name: string;
  reason: string;
}

export interface CsvParseResult {
  validRows: IngredientInput[];
  issues: CsvRowIssue[];
}

export interface ImportResult {
  added: IngredientRecord[];
  skippedDuplicates: { rowName: string; existingName: string }[];
  failed: { rowName: string; reason: string }[];
}

export interface IngredientSummary {
  total: number;
  bySource: Record<PriceDataSource, number>;
  priceSpikes: IngredientRecord[];
  lowStock: IngredientRecord[];
  alertCount: number;
  totalShortageKg: number;
}

export interface EffectivePrice {
  pricePerKg: number | null;
  basis: PriceBasis | null;
}

/** Minimum % increase vs previous effective price to trigger a price-spike flag. */
export const PRICE_SPIKE_THRESHOLD_PCT = 15;

export const CATEGORY_LABELS: Record<IngredientCategory, string> = {
  grain: 'Grain / Millet',
  pulse: 'Pulse / Legume',
  vegetable: 'Vegetable',
  oil: 'Oil / Fat',
  nut_seed: 'Nut / Seed',
  dairy: 'Dairy',
  spice: 'Spice / Condiment',
  other: 'Other',
};

export const DATA_SOURCE_LABELS: Record<PriceDataSource, string> = {
  live: 'Live',
  cached: 'Cached',
  manual: 'Manually entered',
  sample: 'Sample data',
};

export const STORAGE_KEY_INGREDIENTS = 'poshanplate2.ingredients.v1';

export function normalizeIngredientName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function makeId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `ing-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Resolves the effective Rs/kg price.
 * Priority order:
 * 1. Canteen actual purchase price (purchasePricePerKg)
 * 2. Official wholesale reference price (marketRefPricePerKg)
 * 3. Official retail reference price (retailRefPricePerKg)
 */
export function getEffectivePrice(item: {
  purchasePricePerKg: number | null;
  marketRefPricePerKg?: number | null;
  retailRefPricePerKg?: number | null;
}): EffectivePrice {
  if (item.purchasePricePerKg !== null && item.purchasePricePerKg !== undefined && Number.isFinite(item.purchasePricePerKg)) {
    return { pricePerKg: item.purchasePricePerKg, basis: 'purchase' };
  }
  if (item.marketRefPricePerKg !== null && item.marketRefPricePerKg !== undefined && Number.isFinite(item.marketRefPricePerKg)) {
    return { pricePerKg: item.marketRefPricePerKg, basis: 'wholesale_ref' };
  }
  if (item.retailRefPricePerKg !== null && item.retailRefPricePerKg !== undefined && Number.isFinite(item.retailRefPricePerKg)) {
    return { pricePerKg: item.retailRefPricePerKg, basis: 'retail_ref' };
  }
  return { pricePerKg: null, basis: null };
}

/**
 * Dynamic % change from previous price to effective current price.
 * Returns null if either price is missing or previous price is zero.
 */
export function getPriceChangePct(item: {
  purchasePricePerKg: number | null;
  marketRefPricePerKg?: number | null;
  retailRefPricePerKg?: number | null;
  previousPricePerKg: number | null;
}): number | null {
  const { pricePerKg } = getEffectivePrice(item);
  const prev = item.previousPricePerKg;
  if (pricePerKg === null || prev === null || !Number.isFinite(prev) || prev <= 0) {
    return null;
  }
  return ((pricePerKg - prev) / prev) * 100;
}

export function isPriceSpike(item: IngredientRecord, thresholdPct = PRICE_SPIKE_THRESHOLD_PCT): boolean {
  const pct = getPriceChangePct(item);
  return pct !== null && pct >= thresholdPct;
}

export function getStockShortageKg(item: Pick<IngredientRecord, 'stockKg' | 'weeklyRequiredKg'>): number {
  return Math.max(0, round2(item.weeklyRequiredKg - item.stockKg));
}

export function isLowStock(item: Pick<IngredientRecord, 'stockKg' | 'weeklyRequiredKg'>): boolean {
  return item.stockKg < item.weeklyRequiredKg;
}

export function isAlertIngredient(item: IngredientRecord): boolean {
  return isPriceSpike(item) || isLowStock(item);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeInventorySummary(items: IngredientRecord[]): IngredientSummary {
  const bySource: Record<PriceDataSource, number> = { live: 0, cached: 0, manual: 0, sample: 0 };
  const priceSpikes: IngredientRecord[] = [];
  const lowStock: IngredientRecord[] = [];
  let alertCount = 0;
  let totalShortageKg = 0;

  for (const item of items) {
    bySource[item.dataSource] += 1;
    const spike = isPriceSpike(item);
    const low = isLowStock(item);
    if (spike) priceSpikes.push(item);
    if (low) {
      lowStock.push(item);
      totalShortageKg += getStockShortageKg(item);
    }
    if (spike || low) alertCount += 1;
  }

  return {
    total: items.length,
    bySource,
    priceSpikes,
    lowStock,
    alertCount,
    totalShortageKg: round2(totalShortageKg),
  };
}

export function filterIngredients(
  items: IngredientRecord[],
  filter: IngredientFilter,
  query = '',
): IngredientRecord[] {
  const q = normalizeIngredientName(query);
  return items.filter((item) => {
    if (filter === 'alert' && !isAlertIngredient(item)) return false;
    if (filter === 'sample' && item.dataSource !== 'sample') return false;
    if (q) {
      const hay = `${item.name} ${item.allergenInfo} ${CATEGORY_LABELS[item.category]} ${item.notes}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function validateIngredientInput(input: IngredientInput): ValidationResult {
  const errors: string[] = [];
  const cleanName = input.name.trim();
  if (!cleanName) {
    errors.push('Ingredient name is required.');
  } else if (cleanName.length > 80) {
    errors.push('Ingredient name must be 80 characters or fewer.');
  }

  const hasPurchase = input.purchasePricePerKg !== null && input.purchasePricePerKg !== undefined;
  const hasMarket = input.marketRefPricePerKg !== null && input.marketRefPricePerKg !== undefined;
  const hasRetail = input.retailRefPricePerKg !== null && input.retailRefPricePerKg !== undefined;

  if (!hasPurchase && !hasMarket && !hasRetail) {
    errors.push('Enter either the canteen purchase price or a wholesale/retail reference price (Rs/kg).');
  }
  if (hasPurchase) {
    if (!Number.isFinite(input.purchasePricePerKg) || input.purchasePricePerKg! < 0) {
      errors.push('Canteen purchase price cannot be negative or invalid.');
    }
  }
  if (hasMarket) {
    if (!Number.isFinite(input.marketRefPricePerKg) || input.marketRefPricePerKg! < 0) {
      errors.push('AGMARKNET wholesale reference price cannot be negative or invalid.');
    }
  }
  if (hasRetail) {
    if (!Number.isFinite(input.retailRefPricePerKg) || input.retailRefPricePerKg! < 0) {
      errors.push('Retail reference price cannot be negative or invalid.');
    }
  }
  if (input.previousPricePerKg !== null && input.previousPricePerKg !== undefined) {
    if (!Number.isFinite(input.previousPricePerKg) || input.previousPricePerKg < 0) {
      errors.push('Previous price cannot be negative or invalid.');
    }
  }
  if (!Number.isFinite(input.stockKg) || input.stockKg < 0) {
    errors.push('Stock quantity (kg) cannot be negative or invalid.');
  }
  if (!Number.isFinite(input.weeklyRequiredKg) || input.weeklyRequiredKg < 0) {
    errors.push('Weekly required quantity (kg) cannot be negative or invalid.');
  }
  if (input.allergenInfo && input.allergenInfo.trim().length > 120) {
    errors.push('Allergen information must be 120 characters or fewer.');
  }
  if (input.notes && input.notes.trim().length > 300) {
    errors.push('Notes must be 300 characters or fewer.');
  }

  return { valid: errors.length === 0, errors };
}

function normalizeCategory(raw: string | undefined): IngredientCategory {
  const v = (raw ?? '').trim().toLowerCase();
  if (v.includes('grain') || v.includes('millet') || v.includes('rice') || v.includes('flour')) return 'grain';
  if (v.includes('pulse') || v.includes('dal') || v.includes('legume') || v.includes('bean')) return 'pulse';
  if (v.includes('veg')) return 'vegetable';
  if (v.includes('oil') || v.includes('fat')) return 'oil';
  if (v.includes('nut') || v.includes('seed') || v.includes('peanut')) return 'nut_seed';
  if (v.includes('dairy') || v.includes('milk')) return 'dairy';
  if (v.includes('spice') || v.includes('condiment')) return 'spice';
  return 'other';
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function parseOptionalNumber(raw: string | undefined): number | null | 'invalid' {
  if (raw === undefined || raw.trim() === '') return null;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return 'invalid';
  return n;
}

/**
 * Parses CSV text into validated IngredientInput rows.
 * Supports headers such as:
 *   ingredient_name (or name), price_per_kg (or purchase_price_per_kg),
 *   market_ref_price_per_kg, previous_price_per_kg, stock_kg,
 *   weekly_required_kg (or required_kg), allergen_info (or allergen),
 *   category, data_source, notes.
 * Note: 'live' cannot be assigned via manual CSV import.
 */
export function parseIngredientCsv(csvText: string): CsvParseResult {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { validRows: [], issues: [{ row: 1, name: '', reason: 'CSV file is empty.' }] };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h));

  const nameIdx = col('ingredient_name', 'name', 'ingredient');
  const priceIdx = col('purchase_price_per_kg', 'price_per_kg', 'price', 'canteen_price_per_kg');
  const marketIdx = col('market_ref_price_per_kg', 'agmarknet_price_per_kg', 'wholesale_price_per_kg');
  const prevIdx = col('previous_price_per_kg', 'prev_price_per_kg', 'previous_price');
  const stockIdx = col('stock_kg', 'available_kg', 'stock');
  const reqIdx = col('weekly_required_kg', 'required_kg', 'req_kg');
  const allergenIdx = col('allergen_info', 'allergen', 'allergens');
  const catIdx = col('category');
  const sourceIdx = col('data_source', 'source');
  const notesIdx = col('notes', 'note');

  if (nameIdx === -1) {
    return {
      validRows: [],
      issues: [{ row: 1, name: '', reason: 'Missing required header column: ingredient_name (or name).' }],
    };
  }
  if (priceIdx === -1 && marketIdx === -1) {
    return {
      validRows: [],
      issues: [{ row: 1, name: '', reason: 'Missing required price column: price_per_kg (or purchase_price_per_kg / market_ref_price_per_kg).' }],
    };
  }

  const validRows: IngredientInput[] = [];
  const issues: CsvRowIssue[] = [];
  const seenInCsv = new Set<string>();

  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    const rowNum = i + 1;
    const name = (cells[nameIdx] ?? '').trim();
    if (!name) {
      issues.push({ row: rowNum, name: '', reason: 'Empty ingredient name.' });
      continue;
    }

    const norm = normalizeIngredientName(name);
    if (seenInCsv.has(norm)) {
      issues.push({ row: rowNum, name, reason: 'Duplicate ingredient inside CSV file (skipped).' });
      continue;
    }

    const purchaseRaw = priceIdx >= 0 ? parseOptionalNumber(cells[priceIdx]) : null;
    const marketRaw = marketIdx >= 0 ? parseOptionalNumber(cells[marketIdx]) : null;
    const prevRaw = prevIdx >= 0 ? parseOptionalNumber(cells[prevIdx]) : null;
    const stockRaw = stockIdx >= 0 ? parseOptionalNumber(cells[stockIdx]) : 0;
    const reqRaw = reqIdx >= 0 ? parseOptionalNumber(cells[reqIdx]) : 0;

    if (purchaseRaw === 'invalid' || marketRaw === 'invalid' || prevRaw === 'invalid' || stockRaw === 'invalid' || reqRaw === 'invalid') {
      issues.push({ row: rowNum, name, reason: 'One or more numeric columns contain a non-numeric value.' });
      continue;
    }

    const rawSource = sourceIdx >= 0 ? (cells[sourceIdx] ?? '').trim().toLowerCase() : '';
    const dataSource: PriceDataSource =
      rawSource === 'sample' || rawSource === 'cached' ? rawSource : 'manual';

    const allergenRaw = allergenIdx >= 0 ? (cells[allergenIdx] ?? '').trim() : '';
    const input: IngredientInput = {
      name,
      category: catIdx >= 0 ? normalizeCategory(cells[catIdx]) : 'other',
      purchasePricePerKg: purchaseRaw,
      marketRefPricePerKg: marketRaw,
      marketRefDate: marketRaw !== null ? todayIso() : null,
      previousPricePerKg: prevRaw,
      stockKg: stockRaw ?? 0,
      weeklyRequiredKg: reqRaw ?? 0,
      allergenInfo: allergenRaw || 'Pending verification',
      dataSource,
      notes: notesIdx >= 0 ? (cells[notesIdx] ?? '').trim() : '',
    };

    const check = validateIngredientInput(input);
    if (!check.valid) {
      issues.push({ row: rowNum, name, reason: check.errors.join(' ') });
      continue;
    }

    seenInCsv.add(norm);
    validRows.push(input);
  }

  return { validRows, issues };
}

/**
 * Reusable selector exposing normalized ingredient price, stock, and allergen
 * status for the upcoming Smart Ingredient Substitution Engine.
 */
export interface SubstitutionIngredientContext {
  id: string;
  name: string;
  normalizedName: string;
  category: IngredientCategory;
  effectivePricePerKg: number | null;
  priceBasis: PriceBasis | null;
  purchasePricePerKg: number | null;
  marketRefPricePerKg: number | null;
  retailRefPricePerKg?: number | null;
  priceChangePct: number | null;
  isPriceSpike: boolean;
  stockKg: number;
  weeklyRequiredKg: number;
  shortageKg: number;
  isLowStock: boolean;
  allergenInfo: string;
  dataSource: PriceDataSource;
  nutritionStatus: 'pending_verification' | 'verified';
}

export function buildSubstitutionContext(items: IngredientRecord[]): SubstitutionIngredientContext[] {
  return items.map((item) => {
    const eff = getEffectivePrice(item);
    return {
      id: item.id,
      name: item.name,
      normalizedName: item.normalizedName,
      category: item.category,
      effectivePricePerKg: eff.pricePerKg,
      priceBasis: eff.basis,
      purchasePricePerKg: item.purchasePricePerKg,
      marketRefPricePerKg: item.marketRefPricePerKg,
      retailRefPricePerKg: item.retailRefPricePerKg ?? null,
      priceChangePct: getPriceChangePct(item),
      isPriceSpike: isPriceSpike(item),
      stockKg: item.stockKg,
      weeklyRequiredKg: item.weeklyRequiredKg,
      shortageKg: getStockShortageKg(item),
      isLowStock: isLowStock(item),
      allergenInfo: item.allergenInfo,
      dataSource: item.dataSource,
      nutritionStatus: item.nutritionStatus,
    };
  });
}

/**
 * Illustrative sample seed derived from the Stitch reference UI.
 * Honesty note: all seeded rows are explicitly marked 'sample', carry NO
 * fabricated nutrition figures, and avoid unverified allergen-free claims.
 */
export function createSampleIngredients(): IngredientRecord[] {
  const sampleDate = '2026-12-30';
  const raw: Array<Omit<IngredientRecord, 'id' | 'normalizedName' | 'unit' | 'nutritionStatus' | 'lastUpdated'>> = [
    {
      name: 'Toor dal',
      category: 'pulse',
      purchasePricePerKg: 168,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 135,
      stockKg: 6,
      weeklyRequiredKg: 18,
      allergenInfo: 'Pending verification',
      dataSource: 'sample',
      notes: 'Illustrative sample — verify with canteen purchase ledger.',
    },
    {
      name: 'Tomato (Hybrid)',
      category: 'vegetable',
      purchasePricePerKg: 84,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 60,
      stockKg: 26,
      weeklyRequiredKg: 25,
      allergenInfo: 'Pending verification',
      dataSource: 'sample',
      notes: 'Illustrative sample — price spike example.',
    },
    {
      name: 'Groundnut (Peanuts)',
      category: 'nut_seed',
      purchasePricePerKg: 124,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 120,
      stockKg: 3,
      weeklyRequiredKg: 8,
      allergenInfo: 'Peanuts',
      dataSource: 'sample',
      notes: 'Illustrative sample — verify supplier price and batch.',
    },
    {
      name: 'Ragi flour (Finger millet)',
      category: 'grain',
      purchasePricePerKg: 45,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 48,
      stockKg: 65,
      weeklyRequiredKg: 40,
      allergenInfo: 'Pending verification',
      dataSource: 'sample',
      notes: 'Illustrative sample.',
    },
    {
      name: 'Horse gram (Hurali)',
      category: 'pulse',
      purchasePricePerKg: 92,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 98,
      stockKg: 34,
      weeklyRequiredKg: 12,
      allergenInfo: 'Pending verification',
      dataSource: 'sample',
      notes: 'Illustrative sample.',
    },
    {
      name: 'Whole green moong',
      category: 'pulse',
      purchasePricePerKg: 116,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 116,
      stockKg: 28,
      weeklyRequiredKg: 15,
      allergenInfo: 'Pending verification',
      dataSource: 'sample',
      notes: 'Illustrative sample.',
    },
    {
      name: 'Sona masoori rice',
      category: 'grain',
      purchasePricePerKg: 54,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 54,
      stockKg: 140,
      weeklyRequiredKg: 90,
      allergenInfo: 'Pending verification',
      dataSource: 'sample',
      notes: 'Illustrative sample.',
    },
    {
      name: 'Cooking oil (Refined sunflower)',
      category: 'oil',
      purchasePricePerKg: 138,
      marketRefPricePerKg: null,
      marketRefDate: null,
      previousPricePerKg: 135,
      stockKg: 24,
      weeklyRequiredKg: 14,
      allergenInfo: 'Unknown',
      dataSource: 'sample',
      notes: 'Illustrative sample.',
    },
  ];

  return raw.map((r, i) => ({
    ...r,
    id: `sample-ing-${i + 1}`,
    normalizedName: normalizeIngredientName(r.name),
    unit: 'kg',
    nutritionStatus: 'pending_verification',
    lastUpdated: sampleDate,
  }));
}

/**
 * Storage abstraction so local development persistence can later be swapped
 * for a Supabase repository without rewriting UI components.
 */
export interface IngredientRepository {
  readonly mode: 'local-dev' | 'supabase';
  list(): Promise<IngredientRecord[]>;
  create(input: IngredientInput): Promise<IngredientRecord>;
  updatePrice(id: string, input: PriceUpdateInput): Promise<IngredientRecord>;
  updateStock(id: string, input: StockUpdateInput): Promise<IngredientRecord>;
  importMany(rows: IngredientInput[]): Promise<ImportResult>;
  remove(id: string): Promise<void>;
  resetSampleData(): Promise<IngredientRecord[]>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function createLocalIngredientRepository(storage: StorageLike | null = getDefaultStorage()): IngredientRepository {
  let memory: IngredientRecord[] | null = null;

  const read = (): IngredientRecord[] => {
    if (storage) {
      try {
        const raw = storage.getItem(STORAGE_KEY_INGREDIENTS);
        if (raw) {
          const parsed = JSON.parse(raw) as IngredientRecord[];
          if (Array.isArray(parsed)) return parsed;
        }
      } catch {
        /* fall through to seed */
      }
      const seeded = createSampleIngredients();
      write(seeded);
      return seeded;
    }
    if (!memory) memory = createSampleIngredients();
    return [...memory];
  };

  const write = (items: IngredientRecord[]) => {
    memory = [...items];
    if (storage) {
      try {
        storage.setItem(STORAGE_KEY_INGREDIENTS, JSON.stringify(items));
      } catch {
        /* quota or private mode: keep in memory */
      }
    }
  };

  const buildRecord = (input: IngredientInput, existingNorms: Set<string>): IngredientRecord => {
    const check = validateIngredientInput(input);
    if (!check.valid) throw new Error(check.errors.join(' '));
    const norm = normalizeIngredientName(input.name);
    if (existingNorms.has(norm)) {
      throw new Error(`An ingredient named "${input.name.trim()}" already exists.`);
    }
    const cleanPurchase =
      input.purchasePricePerKg !== null && input.purchasePricePerKg !== undefined
        ? round2(input.purchasePricePerKg)
        : null;
    const cleanMarket =
      input.marketRefPricePerKg !== null && input.marketRefPricePerKg !== undefined
        ? round2(input.marketRefPricePerKg)
        : null;
    const cleanRetail =
      input.retailRefPricePerKg !== null && input.retailRefPricePerKg !== undefined
        ? round2(input.retailRefPricePerKg)
        : null;
    const cleanPrev =
      input.previousPricePerKg !== null && input.previousPricePerKg !== undefined
        ? round2(input.previousPricePerKg)
        : null;

    // Never allow client-entered rows to masquerade as live API prices.
    const safeSource: PriceDataSource =
      input.dataSource === 'sample' || input.dataSource === 'cached' ? input.dataSource : 'manual';

    return {
      id: makeId(),
      name: input.name.trim(),
      normalizedName: norm,
      category: input.category ?? 'other',
      unit: 'kg',
      purchasePricePerKg: cleanPurchase,
      marketRefPricePerKg: cleanMarket,
      marketRefDate: cleanMarket !== null ? (input.marketRefDate ?? todayIso()) : null,
      retailRefPricePerKg: cleanRetail,
      retailRefDate: cleanRetail !== null ? (input.retailRefDate ?? todayIso()) : null,
      previousPricePerKg: cleanPrev,
      stockKg: round2(input.stockKg),
      weeklyRequiredKg: round2(input.weeklyRequiredKg),
      allergenInfo: input.allergenInfo?.trim() || 'Pending verification',
      dataSource: safeSource,
      nutritionStatus: 'pending_verification',
      lastUpdated: todayIso(),
      notes: input.notes?.trim() ?? '',
    };
  };

  return {
    mode: 'local-dev',

    async list() {
      return read();
    },

    async create(input) {
      const items = read();
      const existingNorms = new Set(items.map((x) => x.normalizedName));
      const record = buildRecord(input, existingNorms);
      write([record, ...items]);
      return record;
    },

    async updatePrice(id, input) {
      const hasPurchase = input.purchasePricePerKg !== null && input.purchasePricePerKg !== undefined;
      const hasMarket = input.marketRefPricePerKg !== null && input.marketRefPricePerKg !== undefined;
      const hasRetailInput = input.retailRefPricePerKg !== undefined;
      const hasRetail = input.retailRefPricePerKg !== null && input.retailRefPricePerKg !== undefined;
      if (!hasPurchase && !hasMarket && !hasRetail) {
        throw new Error('Enter at least one price (canteen purchase price or wholesale/retail reference price).');
      }
      if (hasPurchase && (!Number.isFinite(input.purchasePricePerKg!) || input.purchasePricePerKg! < 0)) {
        throw new Error('Canteen purchase price cannot be negative or invalid.');
      }
      if (hasMarket && (!Number.isFinite(input.marketRefPricePerKg!) || input.marketRefPricePerKg! < 0)) {
        throw new Error('AGMARKNET wholesale reference price cannot be negative or invalid.');
      }
      if (hasRetail && (!Number.isFinite(input.retailRefPricePerKg!) || input.retailRefPricePerKg! < 0)) {
        throw new Error('Retail reference price cannot be negative or invalid.');
      }

      const items = read();
      const idx = items.findIndex((x) => x.id === id);
      if (idx === -1) throw new Error('Ingredient record not found.');
      const current = items[idx];
      const prevEff = getEffectivePrice(current).pricePerKg;
      const nextSource = input.dataSource ?? 'manual';
      // Never use sample prices as historical evidence for % price-change calculations
      const nextPrevious =
        current.dataSource === 'sample' && nextSource !== 'sample' ? null : prevEff;

      const nextRetailPrice = hasRetailInput
        ? (hasRetail ? round2(input.retailRefPricePerKg!) : null)
        : (current.retailRefPricePerKg ?? null);
      const nextRetailDate = hasRetailInput
        ? (hasRetail ? (input.retailRefDate ?? todayIso()) : null)
        : (current.retailRefDate ?? null);

      const updated: IngredientRecord = {
        ...current,
        previousPricePerKg: nextPrevious,
        purchasePricePerKg: hasPurchase ? round2(input.purchasePricePerKg!) : null,
        marketRefPricePerKg: hasMarket ? round2(input.marketRefPricePerKg!) : null,
        marketRefDate: hasMarket ? (input.marketRefDate ?? todayIso()) : null,
        retailRefPricePerKg: nextRetailPrice,
        retailRefDate: nextRetailDate,
        dataSource: nextSource,
        lastUpdated: todayIso(),
        notes: input.notes !== undefined ? input.notes.trim() : current.notes,
      };
      const next = [...items];
      next[idx] = updated;
      write(next);
      return updated;
    },

    async updateStock(id, input) {
      if (!Number.isFinite(input.stockKg) || input.stockKg < 0) {
        throw new Error('Stock quantity (kg) cannot be negative or invalid.');
      }
      if (!Number.isFinite(input.weeklyRequiredKg) || input.weeklyRequiredKg < 0) {
        throw new Error('Weekly required quantity (kg) cannot be negative or invalid.');
      }

      const items = read();
      const idx = items.findIndex((x) => x.id === id);
      if (idx === -1) throw new Error('Ingredient record not found.');
      const current = items[idx];
      const updated: IngredientRecord = {
        ...current,
        stockKg: round2(input.stockKg),
        weeklyRequiredKg: round2(input.weeklyRequiredKg),
        lastUpdated: todayIso(),
        notes: input.notes !== undefined ? input.notes.trim() : current.notes,
      };
      const next = [...items];
      next[idx] = updated;
      write(next);
      return updated;
    },

    async importMany(rows) {
      const items = read();
      const byNorm = new Map(items.map((x) => [x.normalizedName, x.name]));
      const added: IngredientRecord[] = [];
      const skippedDuplicates: { rowName: string; existingName: string }[] = [];
      const failed: { rowName: string; reason: string }[] = [];

      for (const row of rows) {
        const norm = normalizeIngredientName(row.name);
        if (byNorm.has(norm)) {
          skippedDuplicates.push({ rowName: row.name.trim(), existingName: byNorm.get(norm)! });
          continue;
        }
        try {
          const rec = buildRecord(row, new Set(byNorm.keys()));
          added.push(rec);
          byNorm.set(rec.normalizedName, rec.name);
        } catch (err) {
          failed.push({ rowName: row.name.trim(), reason: err instanceof Error ? err.message : 'Invalid row.' });
        }
      }

      if (added.length > 0) {
        write([...added, ...items]);
      }
      return { added, skippedDuplicates, failed };
    },

    async remove(id) {
      const items = read();
      write(items.filter((x) => x.id !== id));
    },

    async resetSampleData() {
      const seeded = createSampleIngredients();
      write(seeded);
      return seeded;
    },
  };
}

export function createSupabaseIngredientRepository(client: SupabaseClient = supabase): IngredientRepository {
  const mapRowToRecord = (row: Record<string, unknown>): IngredientRecord => ({
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    normalizedName: String(row.normalized_name ?? normalizeIngredientName(String(row.name ?? ''))),
    category: (row.category as IngredientCategory) ?? 'other',
    unit: 'kg',
    purchasePricePerKg: row.purchase_price_per_kg !== null && row.purchase_price_per_kg !== undefined ? Number(row.purchase_price_per_kg) : null,
    marketRefPricePerKg: row.market_ref_price_per_kg !== null && row.market_ref_price_per_kg !== undefined ? Number(row.market_ref_price_per_kg) : null,
    marketRefDate: row.market_ref_date ? String(row.market_ref_date) : null,
    retailRefPricePerKg: row.retail_ref_price_per_kg !== null && row.retail_ref_price_per_kg !== undefined ? Number(row.retail_ref_price_per_kg) : null,
    retailRefDate: row.retail_ref_date ? String(row.retail_ref_date) : null,
    previousPricePerKg: row.previous_price_per_kg !== null && row.previous_price_per_kg !== undefined ? Number(row.previous_price_per_kg) : null,
    stockKg: Number(row.stock_kg ?? 0),
    weeklyRequiredKg: Number(row.weekly_required_kg ?? 0),
    allergenInfo: String(row.allergen_info ?? 'Pending verification'),
    dataSource: (row.data_source as PriceDataSource) ?? 'manual',
    nutritionStatus: (row.nutrition_status as 'pending_verification' | 'verified') ?? 'pending_verification',
    lastUpdated: row.updated_at ? String(row.updated_at).slice(0, 10) : todayIso(),
    notes: String(row.notes ?? ''),
  });

  return {
    mode: 'supabase',

    async list() {
      const { data, error } = await client.from('ingredient_inventory').select('*').order('name', { ascending: true });
      if (error) {
        throw new Error(formatSupabaseError(error, 'Could not load ingredient inventory from live database.'));
      }
      return (data || []).map(mapRowToRecord);
    },

    async create(input) {
      if (input.dataSource === "sample") throw new Error("Demo records cannot enter the live inventory.");
      const check = validateIngredientInput(input);
      if (!check.valid) throw new Error(check.errors.join(' '));
      const norm = normalizeIngredientName(input.name);

      const payload = {
        name: input.name.trim(),
        normalized_name: norm,
        category: input.category ?? 'other',
        unit: 'kg',
        purchase_price_per_kg: input.purchasePricePerKg !== null && input.purchasePricePerKg !== undefined ? round2(input.purchasePricePerKg) : null,
        market_ref_price_per_kg: input.marketRefPricePerKg !== null && input.marketRefPricePerKg !== undefined ? round2(input.marketRefPricePerKg) : null,
        market_ref_date: input.marketRefPricePerKg != null ? (input.marketRefDate ?? todayIso()) : null,
        retail_ref_price_per_kg: input.retailRefPricePerKg !== null && input.retailRefPricePerKg !== undefined ? round2(input.retailRefPricePerKg) : null,
        retail_ref_date: input.retailRefPricePerKg != null ? (input.retailRefDate ?? todayIso()) : null,
        previous_price_per_kg: input.previousPricePerKg !== null && input.previousPricePerKg !== undefined ? round2(input.previousPricePerKg) : null,
        stock_kg: round2(input.stockKg),
        weekly_required_kg: round2(input.weeklyRequiredKg),
        allergen_info: input.allergenInfo?.trim() || 'Pending verification',
        data_source: input.dataSource === 'cached' ? 'cached' : 'manual',
        nutrition_status: 'pending_verification',
        notes: input.notes?.trim() ?? '',
      };

      const { data, error } = await client.from('ingredient_inventory').insert(payload).select('*').single();
      if (error) {
        throw new Error(formatSupabaseError(error, 'Could not create ingredient in live database.'));
      }
      return mapRowToRecord(data);
    },

    async updatePrice(id, input) {
      if (input.dataSource === "sample") throw new Error("Demo records cannot enter the live inventory.");
      const hasPurchase = input.purchasePricePerKg !== null && input.purchasePricePerKg !== undefined;
      const hasMarket = input.marketRefPricePerKg !== null && input.marketRefPricePerKg !== undefined;
      const hasRetailInput = input.retailRefPricePerKg !== undefined;
      const hasRetail = input.retailRefPricePerKg !== null && input.retailRefPricePerKg !== undefined;
      if (!hasPurchase && !hasMarket && !hasRetail) {
        throw new Error('Enter at least one price (canteen purchase price or wholesale/retail reference price).');
      }

      const { data: cur, error: fetchErr } = await client.from('ingredient_inventory').select('*').eq('id', id).single();
      if (fetchErr || !cur) {
        throw new Error(formatSupabaseError(fetchErr, 'Ingredient record not found in live database.'));
      }

      const prevEff = getEffectivePrice({
        purchasePricePerKg: cur.purchase_price_per_kg,
        marketRefPricePerKg: cur.market_ref_price_per_kg,
        retailRefPricePerKg: cur.retail_ref_price_per_kg,
      }).pricePerKg;

      const nextSource = input.dataSource ?? 'manual';
      const nextPrevious = cur.data_source === 'sample' ? null : prevEff;

      const nextRetailPrice = hasRetailInput ? (hasRetail ? round2(input.retailRefPricePerKg!) : null) : (cur.retail_ref_price_per_kg ?? null);
      const nextRetailDate = hasRetailInput ? (hasRetail ? (input.retailRefDate ?? todayIso()) : null) : (cur.retail_ref_date ?? null);

      const patch = {
        previous_price_per_kg: nextPrevious,
        purchase_price_per_kg: hasPurchase ? round2(input.purchasePricePerKg!) : null,
        market_ref_price_per_kg: hasMarket ? round2(input.marketRefPricePerKg!) : null,
        market_ref_date: hasMarket ? (input.marketRefDate ?? todayIso()) : null,
        retail_ref_price_per_kg: nextRetailPrice,
        retail_ref_date: nextRetailDate,
        data_source: nextSource,
        notes: input.notes !== undefined ? input.notes.trim() : cur.notes,
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await client.from('ingredient_inventory').update(patch).eq('id', id).select('*').single();
      if (error) {
        throw new Error(formatSupabaseError(error, 'Could not update ingredient price in live database.'));
      }
      return mapRowToRecord(data);
    },

    async updateStock(id, input) {
      if (!Number.isFinite(input.stockKg) || input.stockKg < 0) {
        throw new Error('Stock quantity (kg) cannot be negative or invalid.');
      }
      if (!Number.isFinite(input.weeklyRequiredKg) || input.weeklyRequiredKg < 0) {
        throw new Error('Weekly required quantity (kg) cannot be negative or invalid.');
      }

      const patch = {
        stock_kg: round2(input.stockKg),
        weekly_required_kg: round2(input.weeklyRequiredKg),
        notes: input.notes !== undefined ? input.notes.trim() : undefined,
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await client.from('ingredient_inventory').update(patch).eq('id', id).select('*').single();
      if (error) {
        throw new Error(formatSupabaseError(error, 'Could not update ingredient stock in live database.'));
      }
      return mapRowToRecord(data);
    },

    async importMany(rows) {
      const added: IngredientRecord[] = [];
      const skippedDuplicates: { rowName: string; existingName: string }[] = [];
      const failed: { rowName: string; reason: string }[] = [];

      const existing = await this.list();
      const byNorm = new Map(existing.map((x) => [x.normalizedName, x.name]));

      for (const row of rows) {
        const norm = normalizeIngredientName(row.name);
        if (byNorm.has(norm)) {
          skippedDuplicates.push({ rowName: row.name.trim(), existingName: byNorm.get(norm)! });
          continue;
        }
        try {
          const rec = await this.create(row);
          added.push(rec);
          byNorm.set(rec.normalizedName, rec.name);
        } catch (err) {
          failed.push({ rowName: row.name.trim(), reason: err instanceof Error ? err.message : 'Invalid row.' });
        }
      }

      return { added, skippedDuplicates, failed };
    },

    async remove(id) {
      const { error } = await client.from('ingredient_inventory').delete().eq('id', id);
      if (error) {
        throw new Error(formatSupabaseError(error, 'Could not remove ingredient from live database.'));
      }
    },

    async resetSampleData() {
      throw new Error('Sample data reset is not permitted in live database mode. Live inventory is managed directly.');
    },
  };
}

/** Shared default repository instance (Supabase when live mode is configured, local dev otherwise). */
export const ingredientRepository: IngredientRepository = isLiveMode
  ? createSupabaseIngredientRepository(supabase)
  : createLocalIngredientRepository();

