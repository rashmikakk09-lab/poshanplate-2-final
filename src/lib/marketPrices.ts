import type { SupabaseClient } from '@supabase/supabase-js';
/*
 * Phase 9: Centralized Market & Egg Price Integration.
 *
 * Official data sources (configured for server-side access only):
 * - AGMARKNET / data.gov.in resource: 9ef84268-d588-465a-a308-a864a43d0070
 *   https://data.gov.in/resource/current-daily-price-various-commodities-various-markets-mandi
 * - NECC egg price reference (advisory only — no public JSON API connected):
 *   https://e2necc.com/home/eggprice
 *
 * Honesty & security rules:
 * - Zero fabricated live market prices or egg prices are embedded here.
 * - No data.gov.in API key is ever stored in frontend code or VITE_* env vars.
 * - Actual canteen purchase prices (purchasePricePerKg) are NEVER overwritten
 *   by wholesale mandi or NECC advisory reference prices.
 * - Whole pulses and processed dal (and whole grains vs flours) are strictly
 *   distinguished and must never be silently treated as identical commodities.
 * - Persists locally via browser localStorage for development; designed to swap
 *   to Supabase tables once the reviewed draft migration is approved.
 */

import {
  PRICE_SPIKE_THRESHOLD_PCT,
  normalizeIngredientName,
  round2,
  type IngredientRecord,
  type PriceDataSource,
} from '@/lib/ingredients';
import { supabase, isLiveMode, formatSupabaseError } from '@/lib/supabase';
import {
  reevaluateApprovals,
  type ApprovedWeeklySubstitution,
  type SubstitutionMetadataStore,
} from '@/lib/substitutions';
import type { Profile, WeightSet } from '@/lib/scoring';
import {
  DOCA_REPORTING_DATES,
  DOCA_TOTAL_OBSERVATION_COUNT,
  docaToEggPriceRecords,
  docaToMarketPriceRecords,
} from '@/lib/docaEssentialCommoditiesData';

export const AGMARKNET_RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';
export const AGMARKNET_RESOURCE_URL =
  'https://data.gov.in/resource/current-daily-price-various-commodities-various-markets-mandi';
export const DOCA_PMS_SOURCE_NAME = 'Department of Consumer Affairs, Price Monitoring System';
export const DOCA_PMS_SOURCE_URL = 'https://fcainfoweb.nic.in/Default.aspx';
export const DOCA_SNAPSHOT_DATE = '2026-12-29';
export const DOCA_GEOGRAPHIC_COVERAGE = 'All India average';
export const DOCA_PRICE_TYPE = 'Wholesale reference';
export const DOCA_OFFICIAL_REFERENCE_LABEL =
  'Official imported wholesale reference — All India average';
export const DOCA_RETAIL_REFERENCE_LABEL =
  'Official imported retail reference — All India average';
export const EGG_PRICE_PENDING_NOTE =
  'Egg prices are pending until the correct source price and unit are verified. No egg prices have been fabricated.';
export const NECC_REFERENCE_URL = 'https://e2necc.com/home/eggprice';
export const NECC_ADVISORY_CLARIFICATION =
  'NECC and DoCA retail egg rates are dated/advisory reference prices only, not mandatory canteen purchase prices. No live public NECC JSON API is connected.';
export const DAILY_SCHEDULING_STATUS_NOTE =
  'API credentials are optional. Automatic daily refresh is NOT active yet; dated DoCA snapshots and CSV imports work without any API key.';

export const STORAGE_KEY_MARKET_PRICES = 'poshanplate2.marketPrices.v1';

export type MarketPriceStatus =
  | 'live'
  | 'cached'
  | 'manual'
  | 'sample'
  | 'stale'
  | 'unavailable';

export type CommodityForm =
  | 'whole_pulse'
  | 'processed_dal'
  | 'whole_grain'
  | 'flour'
  | 'vegetable'
  | 'nut_seed'
  | 'oil'
  | 'egg'
  | 'dairy'
  | 'spice'
  | 'other';

export type WeightPriceUnit =
  | 'Rs/Quintal'
  | 'Rs/100kg'
  | 'Rs/50kg'
  | 'Rs/kg'
  | 'Rs/Ton'
  | '100 Kg'
  | '100 Ltr'
  | '1 Kg'
  | '1 kg'
  | '1 Ltr'
  | '1 Dozen'
  | '100 gm'
  | '250 gm'
  | '50 gm';

export type EggPriceUnit =
  | 'Rs/100_eggs'
  | 'Rs/tray_30'
  | 'Rs/dozen'
  | 'Rs/egg';

export const MARKET_STATUS_LABELS: Record<MarketPriceStatus, string> = {
  live: 'Live',
  cached: 'Cached',
  manual: 'Manual',
  sample: 'Sample',
  stale: 'Stale',
  unavailable: 'Unavailable',
};

export const COMMODITY_FORM_LABELS: Record<CommodityForm, string> = {
  whole_pulse: 'Whole pulse',
  processed_dal: 'Processed / split dal',
  whole_grain: 'Whole grain / millet',
  flour: 'Milled flour',
  vegetable: 'Vegetable',
  nut_seed: 'Nut / seed',
  oil: 'Edible oil',
  egg: 'Egg',
  dairy: 'Dairy / milk',
  spice: 'Spice / condiment',
  other: 'Other',
};

export const WEIGHT_UNIT_OPTIONS: { value: WeightPriceUnit; label: string; factorToKg: number }[] = [
  { value: 'Rs/Quintal', label: 'Rs / Quintal (100 kg)', factorToKg: 100 },
  { value: 'Rs/100kg', label: 'Rs / 100 kg bag', factorToKg: 100 },
  { value: 'Rs/50kg', label: 'Rs / 50 kg bag', factorToKg: 50 },
  { value: 'Rs/kg', label: 'Rs / kg', factorToKg: 1 },
  { value: 'Rs/Ton', label: 'Rs / Metric Ton (1000 kg)', factorToKg: 1000 },
  { value: '100 Kg', label: '100 Kg (Wholesale)', factorToKg: 100 },
  { value: '100 Ltr', label: '100 Ltr (Wholesale Milk)', factorToKg: 100 },
  { value: '1 Kg', label: '1 Kg (Retail)', factorToKg: 1 },
  { value: '1 Ltr', label: '1 Ltr (Retail Milk)', factorToKg: 1 },
  { value: '1 Dozen', label: '1 Dozen (12 Eggs)', factorToKg: 12 },
  { value: '100 gm', label: '100 gm', factorToKg: 0.1 },
  { value: '250 gm', label: '250 gm', factorToKg: 0.25 },
  { value: '50 gm', label: '50 gm', factorToKg: 0.05 },
];

export const EGG_UNIT_OPTIONS: { value: EggPriceUnit; label: string; eggsPerUnit: number }[] = [
  { value: 'Rs/100_eggs', label: 'Rs / 100 eggs (NECC standard)', eggsPerUnit: 100 },
  { value: 'Rs/tray_30', label: 'Rs / tray (30 eggs)', eggsPerUnit: 30 },
  { value: 'Rs/dozen', label: 'Rs / dozen (12 eggs)', eggsPerUnit: 12 },
  { value: 'Rs/egg', label: 'Rs / single egg', eggsPerUnit: 1 },
];

export const KARNATAKA_DISTRICTS: string[] = [
  'Bangalore',
  'Bangalore Rural',
  'Mysore',
  'Mandya',
  'Tumkur',
  'Hassan',
  'Ramanagara',
  'Kolar',
  'Chikkaballapur',
  'Belgaum',
  'Dharwad',
  'Kalaburagi',
  'Mangalore',
  'Shivamogga',
];

export const BENGALURU_MARKETS: string[] = [
  'Yeshwanthpur',
  'KR Market',
  'Binny Mill (F&V)',
  'Doddaballapur',
  'Hoskote',
  'Channapatna',
  'Ramanagara',
  'Kanakapura',
];

export const EGG_REGIONS: string[] = [
  'Bengaluru (Karnataka)',
  'Mysuru (Karnataka)',
  'Hubballi / Dharwad (Karnataka)',
  'Mangaluru (Karnataka)',
  'Namakkal (Tamil Nadu)',
  'Hyderabad (Telangana)',
  'Pune (Maharashtra)',
  'National average (NECC)',
];

export interface MarketConfig {
  state: string;
  district: string;
  market: string;
  commodity: string;
  variety: string;
  staleAfterHours: number;
  /** Public non-secret server-side proxy endpoint URL (never contains an API key). */
  proxyEndpoint: string;
  /** Informational flag — actual scheduling requires server-side pg_cron setup. */
  autoRefreshConfigured: boolean;
}

export interface MarketPriceRecord {
  id: string;
  source: 'agmarknet' | 'manual' | 'csv_import' | 'doca_pms';
  sourceResourceId: string;
  /** Human-readable official source authority, e.g. Department of Consumer Affairs, PMS. */
  sourceName?: string;
  /** Reference URL of the official source portal. */
  sourceUrl?: string;
  /** Geographic scope of the price, e.g. 'All India average'. */
  geographicCoverage?: string;
  /** Price type description, e.g. 'Wholesale reference' or 'Retail reference'. */
  priceType?: string;
  /** Price classification distinguishing wholesale mandi vs retail prices. */
  priceClassification?: 'wholesale' | 'retail';
  /** Explicit display label enforced for official imported snapshots. */
  referenceLabel?: string;
  state: string;
  district: string;
  market: string;
  commodity: string;
  variety: string;
  grade: string;
  commodityForm: CommodityForm;
  /** Arrival / quote date (YYYY-MM-DD). */
  priceDate: string;
  originalUnit: WeightPriceUnit;
  originalMinPrice: number | null;
  originalModalPrice: number;
  originalMaxPrice: number | null;
  normalizedMinPerKg: number | null;
  normalizedModalPerKg: number;
  normalizedMaxPerKg: number | null;
  fetchedAt: string;
  dataStatus: MarketPriceStatus;
  errorReason: string | null;
}

export interface MarketPriceHistoryEntry {
  id: string;
  recordKey: string;
  commodity: string;
  variety: string;
  market: string;
  priceDate: string;
  normalizedModalPerKg: number;
  priceClassification?: 'wholesale' | 'retail';
  originalUnit?: WeightPriceUnit;
  source: MarketPriceRecord['source'];
  recordedAt: string;
}

export interface EggPriceRecord {
  id: string;
  region: string;
  priceDate: string;
  sourceUnit: EggPriceUnit;
  /** Advisory raw reference rate in sourceUnit (e.g. Rs per 100 eggs). */
  rawAdvisoryPrice: number;
  /** Advisory normalized price per single egg (Rs/egg). */
  normalizedPricePerEgg: number;
  /** Optional actual canteen purchase price per egg (Rs/egg). Never overwritten by NECC. */
  actualPurchasePricePerEgg: number | null;
  sourceName: 'necc_manual' | 'necc_csv' | 'vendor_invoice' | 'doca_pms';
  sourceClarification: string;
  dataStatus: MarketPriceStatus;
  fetchedAt: string;
  notes: string;
}

export interface CommodityIngredientMapping {
  id: string;
  ingredientNormalizedName: string;
  ingredientDisplayName: string;
  ingredientForm: CommodityForm;
  commodityName: string;
  /** Optional verified exact synonym names across official sources (e.g. 'Tur/Arhar Dal'). */
  commodityAliases?: string[];
  variety: string;
  commodityForm: CommodityForm;
  /** Explicit human verification flag — required before automatic reference linking. */
  verified: boolean;
  /** Explicit list of commodities that must NOT be mapped to this ingredient. */
  blockedCommodities: string[];
  notes: string;
}

export interface MarketPriceStore {
  config: MarketConfig;
  records: MarketPriceRecord[];
  history: MarketPriceHistoryEntry[];
  eggRecords: EggPriceRecord[];
  mappings: CommodityIngredientMapping[];
  lastRefreshAttemptAt: string | null;
  lastRefreshStatus: MarketPriceStatus;
  lastRefreshMessage: string | null;
}

export interface NormalizedWeightPrice {
  pricePerKg: number;
  factorToKg: number;
  unit: WeightPriceUnit;
}

export interface NormalizedEggPrice {
  pricePerEgg: number;
  eggsPerUnit: number;
  unit: EggPriceUnit;
}

export interface PriceChangeMetrics {
  dailyChangePct: number | null;
  weeklyChangePct: number | null;
  previousDayPrice: number | null;
  previousWeekPrice: number | null;
  isDailySpike: boolean;
  isWeeklySpike: boolean;
  /** Immediately preceding comparable snapshot (>= 1 day prior, any gap across reporting dates). */
  previousPeriodPrice: number | null;
  previousPeriodDate: string | null;
  periodChangePct: number | null;
  isPeriodSpike: boolean;
  /** Earliest comparable snapshot across available history (2024–2026 DoCA span). */
  spanStartDate: string | null;
  spanStartPrice: number | null;
  spanChangePct: number | null;
  isSpanSpike: boolean;
  thresholdPct: number;
}

export interface AgmarknetCsvIssue {
  row: number;
  commodity: string;
  reason: string;
}

export interface AgmarknetCsvParseResult {
  validRecords: MarketPriceRecord[];
  issues: AgmarknetCsvIssue[];
  skippedDuplicates: number;
}

export interface EggCsvParseResult {
  validRecords: EggPriceRecord[];
  issues: { row: number; region: string; reason: string }[];
  skippedDuplicates: number;
}

export interface MarketRefreshResult {
  status: MarketPriceStatus;
  refreshedCount: number;
  preservedStaleCount: number;
  store: MarketPriceStore;
  message: string;
  errorReason: string | null;
}

export interface MarketPriceSummary {
  totalRecords: number;
  wholesaleRecordCount: number;
  retailRecordCount: number;
  reportingDatesCount: number;
  earliestPriceDate: string | null;
  eggRecordCount: number;
  mappingCount: number;
  verifiedMappingCount: number;
  byStatus: Record<MarketPriceStatus, number>;
  staleCount: number;
  spikeCount: number;
  latestDate: string | null;
  latestEggAdvisoryPerEgg: number | null;
  latestEggRegion: string | null;
  latestEggDate: string | null;
  latestEggSource: string | null;
  lastRefreshStatus: MarketPriceStatus;
  lastRefreshMessage: string | null;
  proxyConfigured: boolean;
}

function makeId(prefix: string): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function normalizeCommodityKey(commodity: string, variety: string, market: string): string {
  return [commodity, variety, market]
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
    .join('::');
}

export function normalizeComparableKey(
  commodity: string,
  variety: string,
  market: string,
  priceClassification?: 'wholesale' | 'retail',
  originalUnit?: string,
): string {
  return [
    commodity,
    variety,
    market,
    priceClassification ?? 'wholesale',
    originalUnit ?? '',
  ]
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
    .join('::');
}

export function buildDefaultMarketConfig(): MarketConfig {
  const envProxy =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_MARKET_PRICE_PROXY_URL === 'string'
      ? import.meta.env.VITE_MARKET_PRICE_PROXY_URL.trim()
      : '';

  return {
    state: 'Karnataka',
    district: 'Bangalore',
    market: '',
    commodity: '',
    variety: '',
    staleAfterHours: 36,
    proxyEndpoint: envProxy,
    autoRefreshConfigured: false,
  };
}

/**
 * Official Government of India wholesale reference snapshot (single date only).
 * Source: Department of Consumer Affairs, Price Monitoring System
 * URL: https://fcainfoweb.nic.in/Default.aspx
 * Date: 2026-12-29 | Coverage: All India average | Unit: INR per quintal
 *
 * Zero historical prices are invented. Egg prices remain pending verification.
 */
export const DOCA_PMS_2026_12_29_SNAPSHOT: ReadonlyArray<{
  commodity: string;
  pricePerQuintal: number;
  commodityForm: CommodityForm;
}> = [
  { commodity: 'Tur/Arhar Dal', pricePerQuintal: 12817.51, commodityForm: 'processed_dal' },
  { commodity: 'Moong Dal', pricePerQuintal: 10625.49, commodityForm: 'processed_dal' },
  { commodity: 'Urad Dal', pricePerQuintal: 11858.77, commodityForm: 'processed_dal' },
  { commodity: 'Masoor Dal', pricePerQuintal: 8209.63, commodityForm: 'processed_dal' },
  { commodity: 'Gram Dal', pricePerQuintal: 8894.77, commodityForm: 'processed_dal' },
  { commodity: 'Rice', pricePerQuintal: 4349.46, commodityForm: 'whole_grain' },
  { commodity: 'Atta (Wheat)', pricePerQuintal: 3397.59, commodityForm: 'flour' },
  { commodity: 'Tomato', pricePerQuintal: 2514.32, commodityForm: 'vegetable' },
  { commodity: 'Onion', pricePerQuintal: 3507.19, commodityForm: 'vegetable' },
  { commodity: 'Potato', pricePerQuintal: 1675.89, commodityForm: 'vegetable' },
  { commodity: 'Sunflower Oil (Packed)', pricePerQuintal: 18200.5, commodityForm: 'oil' },
];

export function createDocaPms20261229Records(): MarketPriceRecord[] {
  return DOCA_PMS_2026_12_29_SNAPSHOT.map((row, idx) => {
    const normalized = normalizeWeightPriceToKg(row.pricePerQuintal, 'Rs/Quintal').pricePerKg;
    return {
      id: `doca-pms-2026-12-29-${idx + 1}`,
      source: 'doca_pms',
      sourceResourceId: `doca-pms-${DOCA_SNAPSHOT_DATE}`,
      sourceName: DOCA_PMS_SOURCE_NAME,
      sourceUrl: DOCA_PMS_SOURCE_URL,
      geographicCoverage: DOCA_GEOGRAPHIC_COVERAGE,
      priceType: DOCA_PRICE_TYPE,
      referenceLabel: DOCA_OFFICIAL_REFERENCE_LABEL,
      state: 'All India',
      district: '',
      market: DOCA_GEOGRAPHIC_COVERAGE,
      commodity: row.commodity,
      variety: '',
      grade: '',
      commodityForm: row.commodityForm,
      priceDate: DOCA_SNAPSHOT_DATE,
      originalUnit: 'Rs/Quintal',
      originalMinPrice: null,
      originalModalPrice: row.pricePerQuintal,
      originalMaxPrice: null,
      normalizedMinPerKg: null,
      normalizedModalPerKg: normalized,
      normalizedMaxPerKg: null,
      fetchedAt: `${DOCA_SNAPSHOT_DATE}T00:00:00.000Z`,
      // Always 'cached' — never 'live' API data, never 'sample' data
      dataStatus: 'cached',
      errorReason: null,
    };
  });
}

/**
 * Default commodity-to-ingredient mapping registry.
 * Explicitly separates whole pulses from processed/split dal, whole grains
 * from milled flours, and generic commodities from specific varieties.
 */
export function createDefaultCommodityMappings(): CommodityIngredientMapping[] {
  return [
    {
      id: 'map-toor-dal',
      ingredientNormalizedName: 'toor dal',
      ingredientDisplayName: 'Toor dal',
      ingredientForm: 'processed_dal',
      commodityName: 'Arhar Dal (Tur Dal)',
      commodityAliases: ['Tur/Arhar Dal'],
      variety: '',
      commodityForm: 'processed_dal',
      verified: true,
      blockedCommodities: ['Arhar (Tur/Red Gram)(Whole)', 'Tur', 'Red Gram'],
      notes: 'Split/processed dal only. Matches DoCA "Tur/Arhar Dal" and AGMARKNET "Arhar Dal (Tur Dal)". Do NOT map raw whole Arhar/Tur pulse prices.',
    },
    {
      id: 'map-whole-moong',
      ingredientNormalizedName: 'whole green moong',
      ingredientDisplayName: 'Whole green moong',
      ingredientForm: 'whole_pulse',
      commodityName: 'Green Gram (Moong)(Whole)',
      variety: '',
      commodityForm: 'whole_pulse',
      verified: true,
      blockedCommodities: ['Green Gram Dal (Moong Dal)', 'Moong Dal'],
      notes: 'Whole green gram only. Do NOT map processed/split Moong Dal prices here.',
    },
    {
      id: 'map-horse-gram',
      ingredientNormalizedName: 'horse gram (hurali)',
      ingredientDisplayName: 'Horse gram (hurali)',
      ingredientForm: 'whole_pulse',
      commodityName: 'Kulthi (Horse Gram)',
      variety: '',
      commodityForm: 'whole_pulse',
      verified: true,
      blockedCommodities: ['Kulthi Dal', 'Horse Gram Flour'],
      notes: 'Whole dry horse gram (kulthi/hurali) grain.',
    },
    {
      id: 'map-atta',
      ingredientNormalizedName: 'whole wheat flour (atta)',
      ingredientDisplayName: 'Whole wheat flour (Atta)',
      ingredientForm: 'flour',
      commodityName: 'Atta (Wheat)',
      variety: '',
      commodityForm: 'flour',
      verified: true,
      blockedCommodities: ['Wheat', 'Wheat Grain'],
      notes: 'Matches official milled wheat flour (Atta). Do NOT map raw whole wheat grain prices here.',
    },
    {
      id: 'map-ragi-flour',
      ingredientNormalizedName: 'ragi flour (finger millet)',
      ingredientDisplayName: 'Ragi flour (finger millet)',
      ingredientForm: 'flour',
      commodityName: 'Ragi Flour',
      variety: '',
      commodityForm: 'flour',
      verified: false,
      blockedCommodities: ['Ragi (Finger Millet)', 'Ragi', 'Ragi (whole)'],
      notes: 'Milled flour differs from raw whole ragi grain (milling loss & processing cost). Verify flour quote before linking.',
    },
    {
      id: 'map-jowar-flour',
      ingredientNormalizedName: 'jowar flour (sorghum)',
      ingredientDisplayName: 'Jowar flour (sorghum)',
      ingredientForm: 'flour',
      commodityName: 'Jowar Flour',
      variety: '',
      commodityForm: 'flour',
      verified: false,
      blockedCommodities: ['Jowar (whole)', 'Jowar'],
      notes: 'Milled jowar flour differs from whole jowar grain. Verify flour quote before linking.',
    },
    {
      id: 'map-tomato',
      ingredientNormalizedName: 'tomato (hybrid)',
      ingredientDisplayName: 'Tomato (hybrid)',
      ingredientForm: 'vegetable',
      commodityName: 'Tomato',
      variety: 'Hybrid',
      commodityForm: 'vegetable',
      verified: true,
      blockedCommodities: [],
      notes: 'Requires Hybrid variety match. Generic All India "Tomato" is NOT mapped automatically.',
    },
    {
      id: 'map-groundnut',
      ingredientNormalizedName: 'groundnut (peanuts)',
      ingredientDisplayName: 'Groundnut (peanuts)',
      ingredientForm: 'nut_seed',
      commodityName: 'Groundnut',
      variety: '',
      commodityForm: 'nut_seed',
      verified: true,
      blockedCommodities: ['Groundnut Oil', 'Groundnut Oil (Packed)', 'Groundnut (Split)'],
      notes: 'Whole groundnut kernels; Do NOT map Groundnut Oil. Verify shell-on vs shelled before linking.',
    },
    {
      id: 'map-rice',
      ingredientNormalizedName: 'sona masoori rice',
      ingredientDisplayName: 'Sona Masoori rice',
      ingredientForm: 'whole_grain',
      commodityName: 'Rice',
      variety: 'Sona Masoori',
      commodityForm: 'whole_grain',
      verified: true,
      blockedCommodities: ['Paddy (Dhan)', 'Rice Flour', 'Broken Rice'],
      notes: 'Requires Sona Masoori variety match. Generic All India "Rice" or "Broken Rice" is NOT mapped automatically to this variety.',
    },
    {
      id: 'map-sunflower-oil',
      ingredientNormalizedName: 'cooking oil (refined sunflower)',
      ingredientDisplayName: 'Cooking oil (refined sunflower)',
      ingredientForm: 'oil',
      commodityName: 'Sunflower Oil',
      commodityAliases: ['Sunflower Oil (Packed)'],
      variety: 'Refined',
      commodityForm: 'oil',
      verified: false,
      blockedCommodities: ['Sunflower', 'Sunflower Seed'],
      notes: 'Needs review: verify Rs/kg vs Rs/L density (1 L sunflower oil ≈ 0.92 kg) and packed retail vs bulk rate before linking.',
    },
    {
      id: 'map-chickpeas',
      ingredientNormalizedName: 'chickpeas (kabuli/kala chana)',
      ingredientDisplayName: 'Chickpeas (Kabuli/Kala Chana)',
      ingredientForm: 'whole_pulse',
      commodityName: 'Bengal Gram(Whole)',
      variety: '',
      commodityForm: 'whole_pulse',
      verified: true,
      blockedCommodities: ['Gram Dal', 'Gram Dal(Bharat Dal Adjusted)', 'Besan'],
      notes: 'Whole chickpeas/chana only. Do NOT map split Gram Dal or Besan.',
    },
    {
      id: 'map-gram-dal',
      ingredientNormalizedName: 'gram dal',
      ingredientDisplayName: 'Gram dal',
      ingredientForm: 'processed_dal',
      commodityName: 'Gram Dal',
      variety: '',
      commodityForm: 'processed_dal',
      verified: true,
      blockedCommodities: ['Bengal Gram(Whole)', 'Gram', 'Gram Dal(Bharat Dal Adjusted)', 'Chickpeas', 'Besan'],
      notes: 'Standard processed Gram Dal (excludes subsidized Bharat Dal adjusted row and whole chana).',
    },
    {
      id: 'map-moong-dal',
      ingredientNormalizedName: 'moong dal',
      ingredientDisplayName: 'Moong dal',
      ingredientForm: 'processed_dal',
      commodityName: 'Moong Dal',
      variety: '',
      commodityForm: 'processed_dal',
      verified: true,
      blockedCommodities: ['Green Gram (Moong)(Whole)', 'Whole green moong'],
      notes: 'Processed/split Moong Dal only. Never equates to whole green moong.',
    },
    {
      id: 'map-urad-dal',
      ingredientNormalizedName: 'urad dal',
      ingredientDisplayName: 'Urad dal',
      ingredientForm: 'processed_dal',
      commodityName: 'Urad Dal',
      variety: '',
      commodityForm: 'processed_dal',
      verified: true,
      blockedCommodities: ['Black Gram (Urd Beans)(Whole)'],
      notes: 'Processed/split Urad Dal only.',
    },
    {
      id: 'map-masoor-dal',
      ingredientNormalizedName: 'masoor dal',
      ingredientDisplayName: 'Masoor dal',
      ingredientForm: 'processed_dal',
      commodityName: 'Masoor Dal',
      variety: '',
      commodityForm: 'processed_dal',
      verified: true,
      blockedCommodities: ['Lentil (Masur)(Whole)'],
      notes: 'Processed/split Masoor Dal only.',
    },
    {
      id: 'map-potato',
      ingredientNormalizedName: 'potato',
      ingredientDisplayName: 'Potato',
      ingredientForm: 'vegetable',
      commodityName: 'Potato',
      variety: '',
      commodityForm: 'vegetable',
      verified: true,
      blockedCommodities: [],
      notes: 'Official DoCA Potato wholesale/retail reference.',
    },
    {
      id: 'map-onion',
      ingredientNormalizedName: 'onion',
      ingredientDisplayName: 'Onion',
      ingredientForm: 'vegetable',
      commodityName: 'Onion',
      variety: '',
      commodityForm: 'vegetable',
      verified: true,
      blockedCommodities: [],
      notes: 'Official DoCA Onion wholesale/retail reference.',
    },
    {
      id: 'map-milk',
      ingredientNormalizedName: 'milk',
      ingredientDisplayName: 'Milk',
      ingredientForm: 'dairy',
      commodityName: 'Milk (₹/100 ltr)',
      commodityAliases: ['Milk (₹/ltr)'],
      variety: '',
      commodityForm: 'dairy',
      verified: true,
      blockedCommodities: ['Desi Ghee', 'Butter (Pasteurised)'],
      notes: 'Normalized to Rs per litre (100 Ltr wholesale prioritized over 1 Ltr retail).',
    },
    {
      id: 'map-turmeric-powder',
      ingredientNormalizedName: 'turmeric (powder)',
      ingredientDisplayName: 'Turmeric (powder)',
      ingredientForm: 'spice',
      commodityName: 'Turmeric (powder)',
      variety: '',
      commodityForm: 'spice',
      verified: true,
      blockedCommodities: ['Turmeric (whole)'],
      notes: 'Normalized from DoCA 50 gm retail pack (×20 for Rs/kg).',
    },
    {
      id: 'map-coriander-whole',
      ingredientNormalizedName: 'coriander (whole)',
      ingredientDisplayName: 'Coriander (whole)',
      ingredientForm: 'spice',
      commodityName: 'Coriander (whole)',
      variety: '',
      commodityForm: 'spice',
      verified: true,
      blockedCommodities: [],
      notes: 'Normalized from DoCA 250 gm retail pack (×4 for Rs/kg).',
    },
    {
      id: 'map-cummin-whole',
      ingredientNormalizedName: 'cummin seed (whole)',
      ingredientDisplayName: 'Cummin seed (whole)',
      ingredientForm: 'spice',
      commodityName: 'Cummin Seed (whole)',
      variety: '',
      commodityForm: 'spice',
      verified: true,
      blockedCommodities: [],
      notes: 'Normalized from DoCA 100 gm retail pack (×10 for Rs/kg).',
    },
    {
      id: 'map-red-chillies-whole',
      ingredientNormalizedName: 'red chillies (whole)',
      ingredientDisplayName: 'Red chillies (whole)',
      ingredientForm: 'spice',
      commodityName: 'Red Chillies (whole)',
      variety: '',
      commodityForm: 'spice',
      verified: true,
      blockedCommodities: [],
      notes: 'Normalized from DoCA 100 gm retail pack (×10 for Rs/kg).',
    },
    {
      id: 'map-black-pepper-whole',
      ingredientNormalizedName: 'black pepper (whole)',
      ingredientDisplayName: 'Black pepper (whole)',
      ingredientForm: 'spice',
      commodityName: 'Black Pepper (whole)',
      variety: '',
      commodityForm: 'spice',
      verified: true,
      blockedCommodities: [],
      notes: 'Normalized from DoCA 100 gm retail pack (×10 for Rs/kg).',
    },
    {
      id: 'map-ragi-whole',
      ingredientNormalizedName: 'ragi (whole grain)',
      ingredientDisplayName: 'Ragi (whole grain)',
      ingredientForm: 'whole_grain',
      commodityName: 'Ragi (whole)',
      variety: '',
      commodityForm: 'whole_grain',
      verified: true,
      blockedCommodities: ['Ragi Flour'],
      notes: 'Whole finger millet grain only. Never equates to milled Ragi flour.',
    },
    {
      id: 'map-jowar-whole',
      ingredientNormalizedName: 'jowar (whole grain)',
      ingredientDisplayName: 'Jowar (whole grain)',
      ingredientForm: 'whole_grain',
      commodityName: 'Jowar (whole)',
      variety: '',
      commodityForm: 'whole_grain',
      verified: true,
      blockedCommodities: ['Jowar Flour'],
      notes: 'Whole sorghum grain only. Never equates to milled Jowar flour.',
    },
  ];
}

export function createInitialMarketPriceStore(): MarketPriceStore {
  const config = buildDefaultMarketConfig();
  const docaRecords = docaToMarketPriceRecords();
  const docaEggRecords = docaToEggPriceRecords();
  return {
    config,
    records: docaRecords,
    history: appendHistoryEntries([], docaRecords),
    eggRecords: docaEggRecords,
    mappings: createDefaultCommodityMappings(),
    lastRefreshAttemptAt: null,
    lastRefreshStatus: 'cached',
    lastRefreshMessage: config.proxyEndpoint
      ? `Loaded ${DOCA_TOTAL_OBSERVATION_COUNT} official DoCA observations across ${DOCA_REPORTING_DATES.length} dates (${docaRecords.length} commodity + ${docaEggRecords.length} egg records, ${DOCA_GEOGRAPHIC_COVERAGE}). Optional server-side AGMARKNET proxy configured.`
      : `Loaded ${DOCA_TOTAL_OBSERVATION_COUNT} official DoCA observations across ${DOCA_REPORTING_DATES.length} dates (${docaRecords.length} commodity + ${docaEggRecords.length} egg records, ${DOCA_GEOGRAPHIC_COVERAGE}). API credentials are optional; import CSV anytime for updates.`,
  };
}

/* --- Strict commodity form compatibility checks --- */

export function inferCommodityForm(commodityName: string): CommodityForm {
  const lower = commodityName.trim().toLowerCase();
  if (/\begg/.test(lower)) return 'egg';
  if (/\boil\b/.test(lower)) return 'oil';
  if (/\b(milk|ghee|butter|curd|paneer)\b/.test(lower)) return 'dairy';
  if (/\bflour\b|\bmaida\b|\batta\b|\bbesan\b|\brava\b|\bsooji\b/.test(lower)) return 'flour';
  if (/\b(turmeric|pepper|coriander|cummin|cumin|chillies|chilli|chili|salt|cardamom|clove)\b/.test(lower)) {
    return 'spice';
  }
  if (/\bdal\b|\bdhal\b|\bsplit\b|\bwashed\b/.test(lower)) return 'processed_dal';
  if (/\b(whole|kulthi|horse gram|arhar|tur|red gram|moong|urad|chana|gram|lentil)\b/.test(lower)) {
    return 'whole_pulse';
  }
  if (/\b(groundnut|peanut|sesame|gingelly|almond|seed)\b/.test(lower)) return 'nut_seed';
  if (/\b(rice|ragi|millet|wheat|jowar|bajra|maize|barley|oats|paddy)\b/.test(lower)) {
    return 'whole_grain';
  }
  if (/\b(tomato|onion|potato|carrot|spinach|cabbage|beans|brinjal|drumstick|gourd|okra|beetroot)\b/.test(lower)) {
    return 'vegetable';
  }
  return 'other';
}

export function isCommodityFormCompatible(
  ingredientForm: CommodityForm,
  commodityForm: CommodityForm,
): { compatible: boolean; reason: string | null } {
  if (
    (ingredientForm === 'whole_pulse' && commodityForm === 'processed_dal') ||
    (ingredientForm === 'processed_dal' && commodityForm === 'whole_pulse')
  ) {
    return {
      compatible: false,
      reason: 'Whole pulses and processed/split dal cannot be treated as identical commodities.',
    };
  }
  if (
    (ingredientForm === 'whole_grain' && commodityForm === 'flour') ||
    (ingredientForm === 'flour' && commodityForm === 'whole_grain')
  ) {
    return {
      compatible: false,
      reason: 'Whole grains/millets and milled flour differ in processing cost and yield and cannot be equated directly.',
    };
  }
  if (ingredientForm === 'oil' && commodityForm !== 'oil') {
    return {
      compatible: false,
      reason: 'Edible oil cannot be mapped to raw seeds or non-oil commodities.',
    };
  }
  if (ingredientForm === 'egg' && commodityForm !== 'egg') {
    return {
      compatible: false,
      reason: 'Egg records must stay separate from weight-based mandi commodities.',
    };
  }
  if (ingredientForm !== 'egg' && commodityForm === 'egg') {
    return {
      compatible: false,
      reason: 'Egg commodities cannot be mapped to non-egg ingredients.',
    };
  }
  return { compatible: true, reason: null };
}

export function validateCommodityMapping(
  mapping: Pick<
    CommodityIngredientMapping,
    'ingredientDisplayName' | 'ingredientForm' | 'commodityName' | 'commodityForm' | 'blockedCommodities'
  >,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!mapping.ingredientDisplayName.trim()) errors.push('Ingredient name is required.');
  if (!mapping.commodityName.trim()) errors.push('Market commodity name is required.');

  const compat = isCommodityFormCompatible(mapping.ingredientForm, mapping.commodityForm);
  if (!compat.compatible && compat.reason) {
    errors.push(compat.reason);
  }

  const inferred = inferCommodityForm(mapping.commodityName);
  if (inferred !== 'other' && inferred !== mapping.commodityForm) {
    const inferredCompat = isCommodityFormCompatible(mapping.ingredientForm, inferred);
    if (!inferredCompat.compatible && inferredCompat.reason) {
      errors.push(`Commodity "${mapping.commodityName}" appears to be ${COMMODITY_FORM_LABELS[inferred]}. ${inferredCompat.reason}`);
    }
  }

  const commNorm = normalizeIngredientName(mapping.commodityName);
  if (
    mapping.blockedCommodities.some((b) => normalizeIngredientName(b) === commNorm)
  ) {
    errors.push(`Commodity "${mapping.commodityName}" is explicitly blocked for "${mapping.ingredientDisplayName}".`);
  }

  return { valid: errors.length === 0, errors };
}

/* --- Price-unit normalization --- */

export function parseWeightUnit(rawUnit: string | undefined | null): WeightPriceUnit | null {
  if (!rawUnit || !rawUnit.trim()) return 'Rs/Quintal';
  const cleaned = rawUnit.trim().toLowerCase().replace(/\s+/g, '');
  if (cleaned.includes('quintal') || cleaned === 'rs/q' || cleaned === 'qtl' || cleaned === 'rs/qtl') {
    return 'Rs/Quintal';
  }
  if (cleaned === '100kg' || cleaned === 'rs/100kg' || cleaned.includes('100_kg')) return 'Rs/100kg';
  if (cleaned === '100ltr' || cleaned.includes('100ltr') || cleaned.includes('100_ltr')) return '100 Ltr';
  if (cleaned === '1kg') return '1 Kg';
  if (cleaned === '1ltr' || cleaned === '1l') return '1 Ltr';
  if (cleaned === '1dozen' || cleaned === 'dozen') return '1 Dozen';
  if (cleaned === '100gm' || cleaned === '100g') return '100 gm';
  if (cleaned === '250gm' || cleaned === '250g') return '250 gm';
  if (cleaned === '50gm' || cleaned === '50g') return '50 gm';
  if (cleaned.includes('50kg') || cleaned.includes('50_kg')) return 'Rs/50kg';
  if (cleaned.includes('ton') || cleaned.includes('tonne') || cleaned.includes('1000kg') || cleaned === 'rs/mt') {
    return 'Rs/Ton';
  }
  if (cleaned === 'rs/kg' || cleaned === 'inr/kg' || cleaned === 'perkg' || cleaned === 'kg') {
    return 'Rs/kg';
  }
  return null;
}

export function normalizeWeightPriceToKg(
  price: number,
  unit: WeightPriceUnit,
): NormalizedWeightPrice {
  if (!Number.isFinite(price) || price < 0) {
    throw new Error('Market price must be a non-negative finite number.');
  }
  const lower = unit.trim().toLowerCase();
  const spec =
    WEIGHT_UNIT_OPTIONS.find((u) => u.value === unit) ??
    WEIGHT_UNIT_OPTIONS.find((u) => u.value.toLowerCase() === lower);
  if (!spec) {
    throw new Error(`Unsupported weight price unit: ${unit}`);
  }
  return {
    pricePerKg: round4(price / spec.factorToKg),
    factorToKg: spec.factorToKg,
    unit,
  };
}

export function parseEggUnit(rawUnit: string | undefined | null): EggPriceUnit | null {
  if (!rawUnit || !rawUnit.trim()) return 'Rs/100_eggs';
  const cleaned = rawUnit.trim().toLowerCase().replace(/\s+/g, '');
  if (cleaned.includes('100')) return 'Rs/100_eggs';
  if (cleaned.includes('tray') || cleaned.includes('30')) return 'Rs/tray_30';
  if (cleaned.includes('dozen') || cleaned.includes('12')) return 'Rs/dozen';
  if (cleaned === 'rs/egg' || cleaned === 'peregg' || cleaned === 'egg' || cleaned === 'rs/1') {
    return 'Rs/egg';
  }
  return null;
}

export function normalizeEggPricePerEgg(
  price: number,
  unit: EggPriceUnit,
): NormalizedEggPrice {
  if (!Number.isFinite(price) || price < 0) {
    throw new Error('Egg price must be a non-negative finite number.');
  }
  const spec = EGG_UNIT_OPTIONS.find((u) => u.value === unit);
  if (!spec) {
    throw new Error(`Unsupported egg price unit: ${unit}`);
  }
  return {
    pricePerEgg: round4(price / spec.eggsPerUnit),
    eggsPerUnit: spec.eggsPerUnit,
    unit,
  };
}

export function parseArrivalDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const dt = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(dt.getTime()) ? null : s;
  }
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dt = new Date(`${iso}T00:00:00Z`);
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getUTCFullYear() !== year ||
      dt.getUTCMonth() + 1 !== month ||
      dt.getUTCDate() !== day
    ) {
      return null;
    }
    return iso;
  }
  return null;
}

/* --- Price history, daily & weekly % changes, and 15% spike detection --- */

export function computePriceChangeMetrics(
  history: MarketPriceHistoryEntry[],
  recordKey: string,
  currentPricePerKg: number,
  asOfDate: string,
  thresholdPct: number = PRICE_SPIKE_THRESHOLD_PCT,
  comparableFilter?: {
    priceClassification?: 'wholesale' | 'retail';
    originalUnit?: WeightPriceUnit;
  },
): PriceChangeMetrics {
  const empty: PriceChangeMetrics = {
    dailyChangePct: null,
    weeklyChangePct: null,
    previousDayPrice: null,
    previousWeekPrice: null,
    isDailySpike: false,
    isWeeklySpike: false,
    previousPeriodPrice: null,
    previousPeriodDate: null,
    periodChangePct: null,
    isPeriodSpike: false,
    spanStartDate: null,
    spanStartPrice: null,
    spanChangePct: null,
    isSpanSpike: false,
    thresholdPct,
  };
  const asOfMs = Date.parse(`${asOfDate}T00:00:00Z`);
  if (!Number.isFinite(currentPricePerKg) || Number.isNaN(asOfMs)) {
    return empty;
  }

  const prior = history
    .filter((h) => {
      if (h.recordKey !== recordKey || !(h.normalizedModalPerKg > 0) || !(h.priceDate < asOfDate)) {
        return false;
      }
      if (
        comparableFilter?.priceClassification &&
        h.priceClassification &&
        h.priceClassification !== comparableFilter.priceClassification
      ) {
        return false;
      }
      if (
        comparableFilter?.originalUnit &&
        h.originalUnit &&
        h.originalUnit !== comparableFilter.originalUnit
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (a.priceDate < b.priceDate ? 1 : -1));

  // Previous day: most recent prior entry within 1–3 days before asOfDate (handles mandi holidays)
  const dayEntry = prior.find((h) => {
    const diffDays = (asOfMs - Date.parse(`${h.priceDate}T00:00:00Z`)) / 86400000;
    return diffDays >= 1 && diffDays <= 3;
  });

  // Previous week: closest entry at least 5 days prior (prefer 6–9 days, else up to 14 days)
  const weekEntry =
    prior.find((h) => {
      const diffDays = (asOfMs - Date.parse(`${h.priceDate}T00:00:00Z`)) / 86400000;
      return diffDays >= 5 && diffDays <= 9;
    }) ??
    prior.find((h) => {
      const diffDays = (asOfMs - Date.parse(`${h.priceDate}T00:00:00Z`)) / 86400000;
      return diffDays >= 5 && diffDays <= 14;
    });

  const periodEntry = prior[0] ?? null;
  const earliestEntry = prior[prior.length - 1] ?? null;

  const dailyChangePct = dayEntry
    ? round2(((currentPricePerKg - dayEntry.normalizedModalPerKg) / dayEntry.normalizedModalPerKg) * 100)
    : null;
  const weeklyChangePct = weekEntry
    ? round2(((currentPricePerKg - weekEntry.normalizedModalPerKg) / weekEntry.normalizedModalPerKg) * 100)
    : null;
  const periodChangePct = periodEntry
    ? round2(((currentPricePerKg - periodEntry.normalizedModalPerKg) / periodEntry.normalizedModalPerKg) * 100)
    : null;
  const spanChangePct = earliestEntry
    ? round2(((currentPricePerKg - earliestEntry.normalizedModalPerKg) / earliestEntry.normalizedModalPerKg) * 100)
    : null;

  return {
    dailyChangePct,
    weeklyChangePct,
    previousDayPrice: dayEntry ? dayEntry.normalizedModalPerKg : null,
    previousWeekPrice: weekEntry ? weekEntry.normalizedModalPerKg : null,
    isDailySpike: dailyChangePct !== null && dailyChangePct >= thresholdPct,
    isWeeklySpike: weeklyChangePct !== null && weeklyChangePct >= thresholdPct,
    previousPeriodPrice: periodEntry ? periodEntry.normalizedModalPerKg : null,
    previousPeriodDate: periodEntry ? periodEntry.priceDate : null,
    periodChangePct,
    isPeriodSpike: periodChangePct !== null && periodChangePct >= thresholdPct,
    spanStartDate: earliestEntry ? earliestEntry.priceDate : null,
    spanStartPrice: earliestEntry ? earliestEntry.normalizedModalPerKg : null,
    spanChangePct,
    isSpanSpike: spanChangePct !== null && spanChangePct >= thresholdPct,
    thresholdPct,
  };
}

export function computeRecordPriceChangeMetrics(
  history: MarketPriceHistoryEntry[],
  record: MarketPriceRecord,
  thresholdPct: number = PRICE_SPIKE_THRESHOLD_PCT,
): PriceChangeMetrics {
  const key = normalizeCommodityKey(record.commodity, record.variety, record.market);
  return computePriceChangeMetrics(
    history,
    key,
    record.normalizedModalPerKg,
    record.priceDate,
    thresholdPct,
    {
      priceClassification: record.priceClassification ?? 'wholesale',
      originalUnit: record.originalUnit,
    },
  );
}

export function evaluateRecordFreshness(
  record: MarketPriceRecord,
  now: Date = new Date(),
  staleAfterHours: number = 36,
): MarketPriceRecord {
  if (
    record.dataStatus === 'manual' ||
    record.dataStatus === 'sample' ||
    record.dataStatus === 'unavailable' ||
    // Dated official imported snapshots (e.g. DoCA PMS All India avg) are static references, not failed live polls
    record.source === 'doca_pms'
  ) {
    return record;
  }
  const fetchedMs = Date.parse(record.fetchedAt);
  if (Number.isNaN(fetchedMs)) {
    return { ...record, dataStatus: 'stale', errorReason: record.errorReason ?? 'Missing fetch timestamp.' };
  }
  const ageHours = (now.getTime() - fetchedMs) / 3600000;
  if (ageHours > staleAfterHours) {
    return {
      ...record,
      dataStatus: 'stale',
      errorReason: record.errorReason ?? `Older than ${staleAfterHours} hours (last fetched ${record.fetchedAt.slice(0, 10)}).`,
    };
  }
  return record;
}

/* --- CSV helpers (RFC-style quoted field splitting + BOM stripping + no formulas) --- */

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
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

function sanitizeCell(value: string): string {
  const trimmed = value.trim();
  // Neutralize spreadsheet formula injection characters when displaying/exporting
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return trimmed;
}

export function buildBlankAgmarknetCsvTemplate(): string {
  return [
    'State,District,Market,Commodity,Variety,Grade,Arrival_Date,Min_Price,Max_Price,Modal_Price,Unit',
  ].join('\n');
}

export function buildBlankEggCsvTemplate(): string {
  return [
    'Region,Price_Date,Source_Unit,Advisory_Price,Actual_Purchase_Price_Per_Egg,Source_Name,Notes',
  ].join('\n');
}

export function parseAgmarknetCsv(
  csvText: string,
  existingRecords: MarketPriceRecord[] = [],
  fetchedAt: string = new Date().toISOString(),
): AgmarknetCsvParseResult {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return {
      validRecords: [],
      issues: [{ row: 1, commodity: '', reason: 'CSV file is empty.' }],
      skippedDuplicates: 0,
    };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const col = (...aliases: string[]) => {
    for (const a of aliases) {
      const idx = headers.indexOf(a);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const stateIdx = col('state');
  const distIdx = col('district');
  const marketIdx = col('market');
  const commIdx = col('commodity');
  const varIdx = col('variety');
  const gradeIdx = col('grade');
  const dateIdx = col('arrival_date', 'price_date', 'date');
  const minIdx = col('min_price', 'min_x0020_price', 'min');
  const maxIdx = col('max_price', 'max_x0020_price', 'max');
  const modalIdx = col('modal_price', 'modal_x0020_price', 'modal');
  const unitIdx = col('unit', 'price_unit');

  if (marketIdx === -1 || commIdx === -1 || modalIdx === -1) {
    return {
      validRecords: [],
      issues: [
        {
          row: 1,
          commodity: '',
          reason:
            'Missing required AGMARKNET CSV columns. Expected at least Market, Commodity, and Modal_Price.',
        },
      ],
      skippedDuplicates: 0,
    };
  }

  const seenKeys = new Set(
    existingRecords.map((r) => `${normalizeCommodityKey(r.commodity, r.variety, r.market)}::${r.priceDate}`),
  );
  const validRecords: MarketPriceRecord[] = [];
  const issues: AgmarknetCsvIssue[] = [];
  let skippedDuplicates = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    const state = sanitizeCell(stateIdx >= 0 ? cells[stateIdx] ?? '' : 'Karnataka') || 'Karnataka';
    const district = sanitizeCell(distIdx >= 0 ? cells[distIdx] ?? '' : '');
    const market = sanitizeCell(cells[marketIdx] ?? '');
    const commodity = sanitizeCell(cells[commIdx] ?? '');
    const variety = sanitizeCell(varIdx >= 0 ? cells[varIdx] ?? '' : '');
    const grade = sanitizeCell(gradeIdx >= 0 ? cells[gradeIdx] ?? '' : '');
    const rawDate = dateIdx >= 0 ? cells[dateIdx] ?? '' : '';
    const parsedDate = rawDate ? parseArrivalDate(rawDate) : todayIso();
    const rawModal = (cells[modalIdx] ?? '').replace(/,/g, '');
    const rawMin = minIdx >= 0 ? (cells[minIdx] ?? '').replace(/,/g, '') : '';
    const rawMax = maxIdx >= 0 ? (cells[maxIdx] ?? '').replace(/,/g, '') : '';
    const rawUnit = unitIdx >= 0 ? cells[unitIdx] ?? '' : '';

    if (!market || !commodity) {
      issues.push({ row: i + 1, commodity, reason: 'Market and Commodity are required.' });
      continue;
    }
    if (!parsedDate) {
      issues.push({ row: i + 1, commodity, reason: `Invalid Arrival_Date "${rawDate}". Use DD/MM/YYYY or YYYY-MM-DD.` });
      continue;
    }
    const unit = parseWeightUnit(rawUnit);
    if (!unit) {
      issues.push({ row: i + 1, commodity, reason: `Unsupported price unit "${rawUnit}".` });
      continue;
    }
    const modalPrice = Number(rawModal);
    if (!rawModal || !Number.isFinite(modalPrice) || modalPrice < 0) {
      issues.push({ row: i + 1, commodity, reason: `Invalid Modal_Price "${rawModal}". Must be a non-negative number.` });
      continue;
    }
    const minPrice = rawMin === '' ? null : Number(rawMin);
    const maxPrice = rawMax === '' ? null : Number(rawMax);
    if (minPrice !== null && (!Number.isFinite(minPrice) || minPrice < 0)) {
      issues.push({ row: i + 1, commodity, reason: `Invalid Min_Price "${rawMin}".` });
      continue;
    }
    if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice < 0)) {
      issues.push({ row: i + 1, commodity, reason: `Invalid Max_Price "${rawMax}".` });
      continue;
    }
    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
      issues.push({ row: i + 1, commodity, reason: 'Min_Price cannot exceed Max_Price.' });
      continue;
    }

    const dedupeKey = `${normalizeCommodityKey(commodity, variety, market)}::${parsedDate}`;
    if (seenKeys.has(dedupeKey)) {
      skippedDuplicates += 1;
      continue;
    }
    seenKeys.add(dedupeKey);

    const normModal = normalizeWeightPriceToKg(modalPrice, unit);
    const normMin = minPrice !== null ? normalizeWeightPriceToKg(minPrice, unit).pricePerKg : null;
    const normMax = maxPrice !== null ? normalizeWeightPriceToKg(maxPrice, unit).pricePerKg : null;

    validRecords.push({
      id: makeId('mkt'),
      source: 'csv_import',
      sourceResourceId: AGMARKNET_RESOURCE_ID,
      state,
      district,
      market,
      commodity,
      variety,
      grade,
      commodityForm: inferCommodityForm(commodity),
      priceDate: parsedDate,
      originalUnit: unit,
      originalMinPrice: minPrice,
      originalModalPrice: modalPrice,
      originalMaxPrice: maxPrice,
      normalizedMinPerKg: normMin,
      normalizedModalPerKg: normModal.pricePerKg,
      normalizedMaxPerKg: normMax,
      fetchedAt,
      // CSV imports are always labelled 'cached' — never falsely labelled 'live'
      dataStatus: 'cached',
      errorReason: null,
    });
  }

  return { validRecords, issues, skippedDuplicates };
}

export function parseEggCsv(
  csvText: string,
  existingRecords: EggPriceRecord[] = [],
  fetchedAt: string = new Date().toISOString(),
): EggCsvParseResult {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return {
      validRecords: [],
      issues: [{ row: 1, region: '', reason: 'Egg CSV file is empty.' }],
      skippedDuplicates: 0,
    };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const col = (...aliases: string[]) => {
    for (const a of aliases) {
      const idx = headers.indexOf(a);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const regionIdx = col('region', 'zone', 'market');
  const dateIdx = col('price_date', 'date');
  const unitIdx = col('source_unit', 'unit');
  const advIdx = col('advisory_price', 'necc_price', 'price');
  const actualIdx = col('actual_purchase_price_per_egg', 'actual_price_per_egg');
  const notesIdx = col('notes');

  if (regionIdx === -1 || dateIdx === -1 || advIdx === -1) {
    return {
      validRecords: [],
      issues: [
        {
          row: 1,
          region: '',
          reason: 'Missing required columns. Expected Region, Price_Date, and Advisory_Price.',
        },
      ],
      skippedDuplicates: 0,
    };
  }

  const seen = new Set(existingRecords.map((r) => `${r.region.toLowerCase()}::${r.priceDate}`));
  const validRecords: EggPriceRecord[] = [];
  const issues: { row: number; region: string; reason: string }[] = [];
  let skippedDuplicates = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    const region = sanitizeCell(cells[regionIdx] ?? '');
    const parsedDate = parseArrivalDate(cells[dateIdx] ?? '');
    const unit = parseEggUnit(unitIdx >= 0 ? cells[unitIdx] ?? '' : 'Rs/100_eggs');
    const rawAdv = (cells[advIdx] ?? '').replace(/,/g, '');
    const rawActual = actualIdx >= 0 ? (cells[actualIdx] ?? '').replace(/,/g, '') : '';
    const notes = sanitizeCell(notesIdx >= 0 ? cells[notesIdx] ?? '' : '');

    if (!region) {
      issues.push({ row: i + 1, region, reason: 'Region is required.' });
      continue;
    }
    if (!parsedDate) {
      issues.push({ row: i + 1, region, reason: 'Invalid Price_Date. Use DD/MM/YYYY or YYYY-MM-DD.' });
      continue;
    }
    if (!unit) {
      issues.push({ row: i + 1, region, reason: 'Unsupported egg price unit.' });
      continue;
    }
    const advVal = Number(rawAdv);
    if (!rawAdv || !Number.isFinite(advVal) || advVal < 0) {
      issues.push({ row: i + 1, region, reason: `Invalid Advisory_Price "${rawAdv}".` });
      continue;
    }
    const actualVal = rawActual === '' ? null : Number(rawActual);
    if (actualVal !== null && (!Number.isFinite(actualVal) || actualVal < 0)) {
      issues.push({ row: i + 1, region, reason: `Invalid Actual_Purchase_Price_Per_Egg "${rawActual}".` });
      continue;
    }

    const key = `${region.toLowerCase()}::${parsedDate}`;
    if (seen.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    seen.add(key);

    const norm = normalizeEggPricePerEgg(advVal, unit);
    validRecords.push({
      id: makeId('egg'),
      region,
      priceDate: parsedDate,
      sourceUnit: unit,
      rawAdvisoryPrice: advVal,
      normalizedPricePerEgg: norm.pricePerEgg,
      actualPurchasePricePerEgg: actualVal !== null ? round4(actualVal) : null,
      sourceName: 'necc_csv',
      sourceClarification: NECC_ADVISORY_CLARIFICATION,
      dataStatus: 'cached',
      fetchedAt,
      notes,
    });
  }

  return { validRecords, issues, skippedDuplicates };
}

/* --- Syncing wholesale refs safely (NEVER overwrite canteen purchase price!) --- */

export interface OfficialWholesaleReference {
  pricePerKg: number;
  priceDate: string;
  originalPrice: number;
  originalUnit: WeightPriceUnit;
  source: MarketPriceRecord['source'];
  sourceName: string;
  sourceUrl: string;
  geographicCoverage: string;
  priceType: string;
  referenceLabel: string;
  commodity: string;
}

export interface OfficialMarketReference extends OfficialWholesaleReference {
  classification: 'wholesale' | 'retail';
  priceBasis: 'wholesale_ref' | 'retail_ref';
  dataStatus: MarketPriceStatus;
  /** Unrounded normalized per-kg / per-litre rate retained for full-precision internal math. */
  preciseNormalizedPerKg: number;
}

export interface LatestEggReference {
  pricePerEgg: number;
  priceDate: string;
  priceBasis: 'purchase' | 'retail_ref' | 'wholesale_ref';
  priceSource: PriceDataSource;
  originalPrice: number;
  originalUnit: EggPriceUnit;
  region: string;
  referenceLabel: string;
  sourceName: string;
  dataStatus: MarketPriceStatus;
}

function toMarketReference(record: MarketPriceRecord): OfficialMarketReference {
  const classification: 'wholesale' | 'retail' =
    record.priceClassification === 'retail' ? 'retail' : 'wholesale';
  return {
    pricePerKg: round2(record.normalizedModalPerKg),
    preciseNormalizedPerKg: record.normalizedModalPerKg,
    priceDate: record.priceDate,
    originalPrice: record.originalModalPrice,
    originalUnit: record.originalUnit,
    source: record.source,
    sourceName: record.sourceName ?? (record.source === 'doca_pms' ? DOCA_PMS_SOURCE_NAME : 'AGMARKNET / data.gov.in'),
    sourceUrl: record.sourceUrl ?? (record.source === 'doca_pms' ? DOCA_PMS_SOURCE_URL : AGMARKNET_RESOURCE_URL),
    geographicCoverage: record.geographicCoverage ?? record.market,
    priceType:
      record.priceType ??
      (classification === 'retail' ? 'Retail reference' : DOCA_PRICE_TYPE),
    referenceLabel:
      record.referenceLabel ??
      (record.source === 'doca_pms'
        ? classification === 'retail'
          ? DOCA_RETAIL_REFERENCE_LABEL
          : DOCA_OFFICIAL_REFERENCE_LABEL
        : `${classification === 'retail' ? 'Retail' : 'Wholesale'} reference — ${record.market}`),
    commodity: record.commodity,
    classification,
    priceBasis: classification === 'retail' ? 'retail_ref' : 'wholesale_ref',
    dataStatus: record.dataStatus,
  };
}

function findMatchingRecordsForIngredient(
  ingredientName: string,
  store: MarketPriceStore,
): { records: MarketPriceRecord[]; mapping: CommodityIngredientMapping } | null {
  const ingNorm = normalizeIngredientName(ingredientName);
  const mapping = store.mappings.find(
    (m) => m.verified && m.ingredientNormalizedName === ingNorm,
  );
  if (!mapping) return null;

  const allowedNames = new Set(
    [mapping.commodityName, ...(mapping.commodityAliases ?? [])]
      .map(normalizeIngredientName)
      .filter(Boolean),
  );
  const varNorm = normalizeIngredientName(mapping.variety);
  const blockedNorms = new Set(mapping.blockedCommodities.map(normalizeIngredientName));

  const records = store.records.filter((r) => {
    const rComm = normalizeIngredientName(r.commodity);
    if (blockedNorms.has(rComm)) return false;
    if (!isCommodityFormCompatible(mapping.ingredientForm, r.commodityForm).compatible) {
      return false;
    }
    if (!allowedNames.has(rComm)) return false;
    // Strict variety check: generic commodity (variety === '') NEVER auto-matches a specific variety
    if (varNorm && normalizeIngredientName(r.variety) !== varNorm) return false;
    return true;
  });

  if (records.length === 0) return null;
  return { records, mapping };
}

export function matchLatestRecordForIngredient(
  ingredientName: string,
  store: MarketPriceStore,
): { record: MarketPriceRecord; mapping: CommodityIngredientMapping } | null {
  const matched = findMatchingRecordsForIngredient(ingredientName, store);
  if (!matched) return null;

  // Priority: wholesale/non-retail reference BEFORE retail reference, then newest date first
  const sorted = [...matched.records].sort((a, b) => {
    const aTier = a.priceClassification === 'retail' ? 1 : 0;
    const bTier = b.priceClassification === 'retail' ? 1 : 0;
    if (aTier !== bTier) return aTier - bTier;
    return b.priceDate.localeCompare(a.priceDate);
  });

  return { record: sorted[0], mapping: matched.mapping };
}

export function getMarketReferencesForIngredient(
  ingredientName: string,
  store: MarketPriceStore | null | undefined,
): {
  wholesale: OfficialMarketReference | null;
  retail: OfficialMarketReference | null;
  best: OfficialMarketReference | null;
} {
  if (!store) return { wholesale: null, retail: null, best: null };
  const matched = findMatchingRecordsForIngredient(ingredientName, store);
  if (!matched) return { wholesale: null, retail: null, best: null };

  const wholesaleRec =
    [...matched.records]
      .filter((r) => r.priceClassification !== 'retail')
      .sort((a, b) => b.priceDate.localeCompare(a.priceDate))[0] ?? null;
  const retailRec =
    [...matched.records]
      .filter((r) => r.priceClassification === 'retail')
      .sort((a, b) => b.priceDate.localeCompare(a.priceDate))[0] ?? null;

  const wholesale = wholesaleRec ? toMarketReference(wholesaleRec) : null;
  const retail = retailRec ? toMarketReference(retailRec) : null;
  return { wholesale, retail, best: wholesale ?? retail };
}

export function getLatestEggReference(
  store: MarketPriceStore | null | undefined,
): LatestEggReference | null {
  if (!store || store.eggRecords.length === 0) return null;

  // Priority 1: Any record carrying an actual canteen purchase price per egg (newest date first)
  const withPurchase = store.eggRecords
    .filter(
      (e) =>
        e.actualPurchasePricePerEgg !== null &&
        e.actualPurchasePricePerEgg !== undefined &&
        Number.isFinite(e.actualPurchasePricePerEgg),
    )
    .sort((a, b) => b.priceDate.localeCompare(a.priceDate));

  if (withPurchase.length > 0) {
    const rec = withPurchase[0];
    return {
      pricePerEgg: rec.actualPurchasePricePerEgg!,
      priceDate: rec.priceDate,
      priceBasis: 'purchase',
      priceSource: rec.dataStatus === 'manual' ? 'manual' : 'cached',
      originalPrice: rec.actualPurchasePricePerEgg!,
      originalUnit: 'Rs/egg',
      region: rec.region,
      referenceLabel: `Canteen egg purchase (${rec.region})`,
      sourceName: rec.sourceName === 'vendor_invoice' ? 'Canteen vendor invoice' : 'Canteen manual entry',
      dataStatus: rec.dataStatus,
    };
  }

  // Priority 2: Official retail / NECC advisory normalized price per egg (newest date, manual/csv first)
  const sortedAdvisory = [...store.eggRecords]
    .filter((e) => Number.isFinite(e.normalizedPricePerEgg))
    .sort((a, b) => {
      const dateDiff = b.priceDate.localeCompare(a.priceDate);
      if (dateDiff !== 0) return dateDiff;
      const aManual = a.dataStatus === 'manual' ? 0 : 1;
      const bManual = b.dataStatus === 'manual' ? 0 : 1;
      return aManual - bManual;
    });

  if (sortedAdvisory.length === 0) return null;
  const rec = sortedAdvisory[0];
  return {
    pricePerEgg: rec.normalizedPricePerEgg,
    priceDate: rec.priceDate,
    priceBasis: 'retail_ref',
    priceSource: rec.dataStatus === 'manual' ? 'manual' : 'cached',
    originalPrice: rec.rawAdvisoryPrice,
    originalUnit: rec.sourceUnit,
    region: rec.region,
    referenceLabel:
      rec.sourceName === 'doca_pms'
        ? DOCA_RETAIL_REFERENCE_LABEL
        : `Egg advisory reference (${rec.region})`,
    sourceName:
      rec.sourceName === 'doca_pms'
        ? DOCA_PMS_SOURCE_NAME
        : rec.sourceName === 'necc_csv'
          ? 'NECC CSV Import'
          : 'NECC Advisory Entry',
    dataStatus: rec.dataStatus,
  };
}

export function getOfficialWholesaleReferenceForIngredient(
  ingredientName: string,
  store: MarketPriceStore | null | undefined,
): OfficialWholesaleReference | null {
  if (!store) return null;
  const { best } = getMarketReferencesForIngredient(ingredientName, store);
  if (!best) return null;
  return {
    pricePerKg: best.pricePerKg,
    priceDate: best.priceDate,
    originalPrice: best.originalPrice,
    originalUnit: best.originalUnit,
    source: best.source,
    sourceName: best.sourceName,
    sourceUrl: best.sourceUrl,
    geographicCoverage: best.geographicCoverage,
    priceType: best.priceType,
    referenceLabel: best.referenceLabel,
    commodity: best.commodity,
  };
}

export interface IngredientMarketSyncResult {
  updatedIngredients: IngredientRecord[];
  syncedCount: number;
  preservedPurchaseCount: number;
}

/**
 * Updates wholesale & retail reference prices (`marketRefPricePerKg`, `retailRefPricePerKg`)
 * on ingredients from verified mappings.
 *
 * CRITICAL GUARANTEES:
 * 1. Never overwrites `purchasePricePerKg` (Priority: purchase > wholesale > retail).
 * 2. Never copies a `sample` price into `previousPricePerKg` as historical evidence.
 */
export function applyMarketRefToIngredients(
  items: IngredientRecord[],
  store: MarketPriceStore,
): IngredientMarketSyncResult {
  let syncedCount = 0;
  let preservedPurchaseCount = 0;

  const updatedIngredients = items.map((item) => {
    const matched = findMatchingRecordsForIngredient(item.name, store);
    if (!matched) return item;

    const wholesaleRec =
      [...matched.records]
        .filter((r) => r.priceClassification !== 'retail')
        .sort((a, b) => b.priceDate.localeCompare(a.priceDate))[0] ?? null;
    const retailRec =
      [...matched.records]
        .filter((r) => r.priceClassification === 'retail')
        .sort((a, b) => b.priceDate.localeCompare(a.priceDate))[0] ?? null;
    const primaryRec = wholesaleRec ?? retailRec;
    if (!primaryRec) return item;

    const hasPurchasePrice =
      item.purchasePricePerKg !== null && Number.isFinite(item.purchasePricePerKg);
    if (hasPurchasePrice) {
      preservedPurchaseCount += 1;
    }

    const mappedSource: PriceDataSource =
      primaryRec.dataStatus === 'live'
        ? 'live'
        : primaryRec.dataStatus === 'manual'
          ? 'manual'
          : 'cached';

    const nextMarketRef = wholesaleRec ? round2(wholesaleRec.normalizedModalPerKg) : item.marketRefPricePerKg;
    const nextRetailRef = retailRec ? round2(retailRec.normalizedModalPerKg) : (item.retailRefPricePerKg ?? null);
    const wasSample = item.dataSource === 'sample';

    // Never invent historical baselines from sample prices
    const nextPreviousPrice = wasSample
      ? null
      : !hasPurchasePrice &&
          wholesaleRec &&
          item.marketRefPricePerKg !== null &&
          item.marketRefPricePerKg !== nextMarketRef
        ? item.marketRefPricePerKg
        : !hasPurchasePrice &&
            !wholesaleRec &&
            item.marketRefPricePerKg === null &&
            retailRec &&
            item.retailRefPricePerKg !== null &&
            item.retailRefPricePerKg !== undefined &&
            item.retailRefPricePerKg !== nextRetailRef
          ? item.retailRefPricePerKg
          : item.previousPricePerKg;

    syncedCount += 1;
    return {
      ...item,
      // Explicitly keep actual canteen purchase price completely untouched
      purchasePricePerKg: item.purchasePricePerKg,
      marketRefPricePerKg: nextMarketRef,
      marketRefDate: wholesaleRec ? wholesaleRec.priceDate : item.marketRefDate,
      retailRefPricePerKg: nextRetailRef,
      retailRefDate: retailRec ? retailRec.priceDate : (item.retailRefDate ?? null),
      previousPricePerKg: nextPreviousPrice,
      dataSource: hasPurchasePrice ? item.dataSource : mappedSource,
      lastUpdated: primaryRec.priceDate,
    };
  });

  return { updatedIngredients, syncedCount, preservedPurchaseCount };
}

export function reevaluateSubstitutionsForMarketPrices(
  ingredients: IngredientRecord[],
  marketStore: MarketPriceStore,
  subStore: SubstitutionMetadataStore,
  profile: Profile,
  weights: WeightSet,
  now: Date = new Date(),
): {
  syncedIngredients: IngredientRecord[];
  updatedApprovals: ApprovedWeeklySubstitution[];
  flaggedCount: number;
} {
  const { updatedIngredients } = applyMarketRefToIngredients(ingredients, marketStore);
  const updatedApprovals = reevaluateApprovals(
    subStore.approvals,
    updatedIngredients,
    subStore,
    profile,
    weights,
    now,
  );
  const flaggedCount = updatedApprovals.filter(
    (a, idx) =>
      a.status === 'needs_reevaluation' &&
      subStore.approvals[idx]?.status !== 'needs_reevaluation',
  ).length;
  return { syncedIngredients: updatedIngredients, updatedApprovals, flaggedCount };
}

/* --- Append history safely --- */

export function appendHistoryEntries(
  existingHistory: MarketPriceHistoryEntry[],
  newRecords: MarketPriceRecord[],
): MarketPriceHistoryEntry[] {
  const seen = new Set(
    existingHistory.map(
      (h) =>
        `${h.recordKey}::${h.priceClassification ?? ''}::${h.originalUnit ?? ''}::${h.priceDate}`,
    ),
  );
  const additions: MarketPriceHistoryEntry[] = [];
  for (const r of newRecords) {
    const recordKey = normalizeCommodityKey(r.commodity, r.variety, r.market);
    const classification = r.priceClassification ?? 'wholesale';
    const key = `${recordKey}::${classification}::${r.originalUnit}::${r.priceDate}`;
    const legacyKey = `${recordKey}::::::${r.priceDate}`;
    if (seen.has(key) || seen.has(legacyKey)) continue;
    seen.add(key);
    additions.push({
      id: makeId('mhist'),
      recordKey,
      commodity: r.commodity,
      variety: r.variety,
      market: r.market,
      priceDate: r.priceDate,
      normalizedModalPerKg: r.normalizedModalPerKg,
      priceClassification: classification,
      originalUnit: r.originalUnit,
      source: r.source,
      recordedAt: r.fetchedAt,
    });
  }
  return [...existingHistory, ...additions].sort((a, b) => (a.priceDate < b.priceDate ? 1 : -1));
}

export function mergeMarketRecords(
  existing: MarketPriceRecord[],
  incoming: MarketPriceRecord[],
): MarketPriceRecord[] {
  const byKey = new Map<string, MarketPriceRecord>();
  for (const r of existing) {
    byKey.set(
      `${normalizeComparableKey(r.commodity, r.variety, r.market, r.priceClassification, r.originalUnit)}::${r.priceDate}`,
      r,
    );
  }
  for (const r of incoming) {
    byKey.set(
      `${normalizeComparableKey(r.commodity, r.variety, r.market, r.priceClassification, r.originalUnit)}::${r.priceDate}`,
      r,
    );
  }
  return Array.from(byKey.values()).sort((a, b) => (a.priceDate < b.priceDate ? 1 : -1));
}

export function mergeEggRecords(
  existing: EggPriceRecord[],
  incoming: EggPriceRecord[],
): EggPriceRecord[] {
  const byId = new Map<string, EggPriceRecord>();
  for (const r of existing) {
    byId.set(r.id, r);
  }
  for (const r of incoming) {
    const prev = byId.get(r.id);
    // Never overwrite manually entered records with cached reference imports
    if (prev && prev.dataStatus === 'manual' && r.dataStatus !== 'manual') {
      continue;
    }
    byId.set(r.id, r);
  }
  return Array.from(byId.values()).sort((a, b) => {
    const dateDiff = b.priceDate.localeCompare(a.priceDate);
    if (dateDiff !== 0) return dateDiff;
    const aManual = a.dataStatus === 'manual' || a.actualPurchasePricePerEgg !== null ? 0 : 1;
    const bManual = b.dataStatus === 'manual' || b.actualPurchasePricePerEgg !== null ? 0 : 1;
    return aManual - bManual;
  });
}

/* --- Honest proxy refresh client (NEVER fabricates live responses!) --- */

export function isValidProxyEndpoint(endpoint: string): boolean {
  const trimmed = endpoint.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/')) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export interface RefreshProxyPayload {
  records?: {
    state?: string;
    district?: string;
    market?: string;
    commodity?: string;
    variety?: string;
    grade?: string;
    priceDate?: string;
    arrivalDate?: string;
    unit?: string;
    minPrice?: number | null;
    modalPrice?: number;
    maxPrice?: number | null;
  }[];
  fetchedAt?: string;
  source?: 'agmarknet';
  error?: string;
}

export async function refreshMarketPricesViaProxy(
  store: MarketPriceStore,
  options?: {
    fetchFn?: typeof fetch;
    authToken?: string | null;
    now?: Date;
  },
): Promise<MarketRefreshResult> {
  const now = options?.now ?? new Date();
  const attemptAt = now.toISOString();
  const fetchFn = options?.fetchFn ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  const endpoint = store.config.proxyEndpoint.trim();

  const markExistingStale = (reason: string): MarketPriceRecord[] =>
    store.records.map((r) => {
      if (r.dataStatus === 'manual' || r.dataStatus === 'sample' || r.source === 'doca_pms') return r;
      return { ...r, dataStatus: 'stale', errorReason: reason };
    });

  if (!endpoint || !isValidProxyEndpoint(endpoint)) {
    const reason =
      'Server-side AGMARKNET proxy endpoint is not configured (DATA_GOV_IN_API_KEY must remain on the server).';
    const staleRecords = markExistingStale(reason);
    const preservedStaleCount = staleRecords.filter((r) => r.dataStatus === 'stale').length;
    const nextStore: MarketPriceStore = {
      ...store,
      records: staleRecords,
      lastRefreshAttemptAt: attemptAt,
      lastRefreshStatus: preservedStaleCount > 0 ? 'stale' : 'unavailable',
      lastRefreshMessage: reason,
    };
    return {
      status: preservedStaleCount > 0 ? 'stale' : 'unavailable',
      refreshedCount: 0,
      preservedStaleCount,
      store: nextStore,
      message: reason,
      errorReason: reason,
    };
  }

  if (!fetchFn) {
    const reason = 'Fetch API is unavailable in this environment.';
    const staleRecords = markExistingStale(reason);
    const preservedStaleCount = staleRecords.filter((r) => r.dataStatus === 'stale').length;
    return {
      status: preservedStaleCount > 0 ? 'stale' : 'unavailable',
      refreshedCount: 0,
      preservedStaleCount,
      store: {
        ...store,
        records: staleRecords,
        lastRefreshAttemptAt: attemptAt,
        lastRefreshStatus: 'unavailable',
        lastRefreshMessage: reason,
      },
      message: reason,
      errorReason: reason,
    };
  }

  const params = new URLSearchParams();
  if (store.config.state) params.set('state', store.config.state);
  if (store.config.district) params.set('district', store.config.district);
  if (store.config.market) params.set('market', store.config.market);
  if (store.config.commodity) params.set('commodity', store.config.commodity);
  if (store.config.variety) params.set('variety', store.config.variety);

  const requestUrl = `${endpoint}${endpoint.includes('?') ? '&' : '?'}${params.toString()}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options?.authToken) {
    headers.Authorization = `Bearer ${options.authToken}`;
  }

  try {
    const res = await fetchFn(requestUrl, { method: 'GET', headers });
    if (!res.ok) {
      const reason = `Market price proxy returned HTTP ${res.status}. Retained previous cached records as stale.`;
      const staleRecords = markExistingStale(reason);
      const preservedStaleCount = staleRecords.filter((r) => r.dataStatus === 'stale').length;
      const nextStore: MarketPriceStore = {
        ...store,
        records: staleRecords,
        lastRefreshAttemptAt: attemptAt,
        lastRefreshStatus: preservedStaleCount > 0 ? 'stale' : 'unavailable',
        lastRefreshMessage: reason,
      };
      return {
        status: nextStore.lastRefreshStatus,
        refreshedCount: 0,
        preservedStaleCount,
        store: nextStore,
        message: reason,
        errorReason: reason,
      };
    }

    const payload = (await res.json()) as RefreshProxyPayload;
    if (payload.error) {
      throw new Error(payload.error);
    }
    const rawList = Array.isArray(payload.records) ? payload.records : [];
    const fetchedAt = payload.fetchedAt && !Number.isNaN(Date.parse(payload.fetchedAt))
      ? payload.fetchedAt
      : attemptAt;

    const normalizedIncoming: MarketPriceRecord[] = [];
    for (const item of rawList) {
      const market = sanitizeCell(item.market ?? '');
      const commodity = sanitizeCell(item.commodity ?? '');
      const parsedDate = parseArrivalDate(item.priceDate ?? item.arrivalDate ?? '');
      const unit = parseWeightUnit(item.unit ?? 'Rs/Quintal');
      const modal = typeof item.modalPrice === 'number' ? item.modalPrice : Number(item.modalPrice);
      if (!market || !commodity || !parsedDate || !unit || !Number.isFinite(modal) || modal < 0) {
        continue;
      }
      const min = item.minPrice === null || item.minPrice === undefined ? null : Number(item.minPrice);
      const max = item.maxPrice === null || item.maxPrice === undefined ? null : Number(item.maxPrice);
      if (min !== null && (!Number.isFinite(min) || min < 0)) continue;
      if (max !== null && (!Number.isFinite(max) || max < 0)) continue;

      normalizedIncoming.push({
        id: makeId('mkt'),
        source: 'agmarknet',
        sourceResourceId: AGMARKNET_RESOURCE_ID,
        state: sanitizeCell(item.state ?? store.config.state),
        district: sanitizeCell(item.district ?? store.config.district),
        market,
        commodity,
        variety: sanitizeCell(item.variety ?? ''),
        grade: sanitizeCell(item.grade ?? ''),
        commodityForm: inferCommodityForm(commodity),
        priceDate: parsedDate,
        originalUnit: unit,
        originalMinPrice: min,
        originalModalPrice: modal,
        originalMaxPrice: max,
        normalizedMinPerKg: min !== null ? normalizeWeightPriceToKg(min, unit).pricePerKg : null,
        normalizedModalPerKg: normalizeWeightPriceToKg(modal, unit).pricePerKg,
        normalizedMaxPerKg: max !== null ? normalizeWeightPriceToKg(max, unit).pricePerKg : null,
        fetchedAt,
        dataStatus: 'live',
        errorReason: null,
      });
    }

    if (normalizedIncoming.length === 0) {
      const reason =
        'Proxy responded, but returned no valid mandi records for the selected Karnataka market filters.';
      const staleRecords = markExistingStale(reason);
      const preservedStaleCount = staleRecords.filter((r) => r.dataStatus === 'stale').length;
      const nextStore: MarketPriceStore = {
        ...store,
        records: staleRecords,
        lastRefreshAttemptAt: attemptAt,
        lastRefreshStatus: preservedStaleCount > 0 ? 'stale' : 'unavailable',
        lastRefreshMessage: reason,
      };
      return {
        status: nextStore.lastRefreshStatus,
        refreshedCount: 0,
        preservedStaleCount,
        store: nextStore,
        message: reason,
        errorReason: reason,
      };
    }

    const merged = mergeMarketRecords(store.records, normalizedIncoming);
    const updatedHistory = appendHistoryEntries(store.history, normalizedIncoming);
    const message = `Refreshed ${normalizedIncoming.length} live mandi price record${normalizedIncoming.length === 1 ? '' : 's'} from AGMARKNET proxy.`;

    const nextStore: MarketPriceStore = {
      ...store,
      records: merged,
      history: updatedHistory,
      lastRefreshAttemptAt: attemptAt,
      lastRefreshStatus: 'live',
      lastRefreshMessage: message,
    };

    return {
      status: 'live',
      refreshedCount: normalizedIncoming.length,
      preservedStaleCount: 0,
      store: nextStore,
      message,
      errorReason: null,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Network error contacting market price proxy.';
    const reason = `Refresh failed (${detail}). Retained previous valid cached records as stale.`;
    const staleRecords = markExistingStale(reason);
    const preservedStaleCount = staleRecords.filter((r) => r.dataStatus === 'stale').length;
    const nextStore: MarketPriceStore = {
      ...store,
      records: staleRecords,
      lastRefreshAttemptAt: attemptAt,
      lastRefreshStatus: preservedStaleCount > 0 ? 'stale' : 'unavailable',
      lastRefreshMessage: reason,
    };
    return {
      status: nextStore.lastRefreshStatus,
      refreshedCount: 0,
      preservedStaleCount,
      store: nextStore,
      message: reason,
      errorReason: detail,
    };
  }
}

/* --- Summary metrics --- */

export function computeMarketPriceSummary(
  store: MarketPriceStore,
  now: Date = new Date(),
): MarketPriceSummary {
  const byStatus: Record<MarketPriceStatus, number> = {
    live: 0,
    cached: 0,
    manual: 0,
    sample: 0,
    stale: 0,
    unavailable: 0,
  };

  let spikeCount = 0;
  let latestDate: string | null = null;
  let earliestPriceDate: string | null = null;
  let wholesaleRecordCount = 0;
  let retailRecordCount = 0;
  const reportingDates = new Set<string>();

  for (const rawRec of store.records) {
    const rec = evaluateRecordFreshness(rawRec, now, store.config.staleAfterHours);
    byStatus[rec.dataStatus] += 1;
    if (rec.priceClassification === 'retail') {
      retailRecordCount += 1;
    } else {
      wholesaleRecordCount += 1;
    }
    if (rec.priceDate) {
      reportingDates.add(rec.priceDate);
      if (!latestDate || rec.priceDate > latestDate) latestDate = rec.priceDate;
      if (!earliestPriceDate || rec.priceDate < earliestPriceDate) earliestPriceDate = rec.priceDate;
    }
    const metrics = computeRecordPriceChangeMetrics(store.history, rec);
    if (metrics.isDailySpike || metrics.isWeeklySpike || metrics.isPeriodSpike) {
      spikeCount += 1;
    }
  }

  const latestEgg =
    [...store.eggRecords].sort((a, b) => {
      const dateDiff = b.priceDate.localeCompare(a.priceDate);
      if (dateDiff !== 0) return dateDiff;
      const aManual = a.dataStatus === 'manual' || a.actualPurchasePricePerEgg !== null ? 0 : 1;
      const bManual = b.dataStatus === 'manual' || b.actualPurchasePricePerEgg !== null ? 0 : 1;
      return aManual - bManual;
    })[0] ?? null;
  const verifiedMappingCount = store.mappings.filter((m) => m.verified).length;
  const latestEggSource = latestEgg
    ? latestEgg.sourceName === 'doca_pms'
      ? DOCA_PMS_SOURCE_NAME
      : latestEgg.sourceName === 'vendor_invoice'
        ? 'Canteen vendor invoice'
        : latestEgg.sourceName === 'necc_csv'
          ? 'NECC CSV Import'
          : 'NECC Advisory Entry'
    : null;

  return {
    totalRecords: store.records.length,
    wholesaleRecordCount,
    retailRecordCount,
    reportingDatesCount: reportingDates.size,
    earliestPriceDate,
    eggRecordCount: store.eggRecords.length,
    mappingCount: store.mappings.length,
    verifiedMappingCount,
    byStatus,
    staleCount: byStatus.stale,
    spikeCount,
    latestDate,
    latestEggAdvisoryPerEgg: latestEgg ? latestEgg.normalizedPricePerEgg : null,
    latestEggRegion: latestEgg ? latestEgg.region : null,
    latestEggDate: latestEgg ? latestEgg.priceDate : null,
    latestEggSource,
    lastRefreshStatus: store.lastRefreshStatus,
    lastRefreshMessage: store.lastRefreshMessage,
    proxyConfigured: isValidProxyEndpoint(store.config.proxyEndpoint),
  };
}

/* --- Local repository persistence (swappable to Supabase after review) --- */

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

export function loadMarketPriceStore(
  storage: StorageLike | null = getDefaultStorage(),
): MarketPriceStore {
  const defaults = createInitialMarketPriceStore();
  if (isLiveMode || !storage) return defaults;
  try {
    const raw = storage.getItem(STORAGE_KEY_MARKET_PRICES);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<MarketPriceStore>;
    const mergedConfig: MarketConfig = {
      ...defaults.config,
      ...(parsed.config && typeof parsed.config === 'object' ? parsed.config : {}),
    };

    // Strip legacy 11-record snapshot (and any stale DoCA egg rows in records) while preserving
    // 100% of manual, CSV-imported, and AGMARKNET records.
    const existingRecords = Array.isArray(parsed.records)
      ? parsed.records.filter(
          (r) =>
            !(
              r.source === 'doca_pms' &&
              (r.id.startsWith('doca-pms-2026-12-29-') || r.commodityForm === 'egg')
            ),
        )
      : [];
    const docaRecords = docaToMarketPriceRecords();
    const mergedRecords = mergeMarketRecords(docaRecords, existingRecords);

    const existingHistory = Array.isArray(parsed.history)
      ? parsed.history.filter(
          (h) =>
            !(
              h.source === 'doca_pms' &&
              (h.recordKey.includes('::::all india average') || h.recordKey.startsWith('eggs::'))
            ),
        )
      : [];
    const mergedHistory = appendHistoryEntries(existingHistory, docaRecords);

    const existingEggRecords = Array.isArray(parsed.eggRecords) ? parsed.eggRecords : [];
    const mergedEggRecords = mergeEggRecords(docaToEggPriceRecords(), existingEggRecords);

    // Ensure default verified mappings include official DoCA aliases & strict variety rules
    const rawMappings = Array.isArray(parsed.mappings) && parsed.mappings.length > 0
      ? parsed.mappings
      : defaults.mappings;
    const defaultById = new Map(defaults.mappings.map((m) => [m.id, m]));
    const mergedMappings: CommodityIngredientMapping[] = rawMappings.map((m) => {
      const def = defaultById.get(m.id);
      if (!def) return m;
      const mergedBlocked = Array.from(new Set([...(m.blockedCommodities ?? []), ...def.blockedCommodities]));
      return {
        ...m,
        commodityAliases:
          Array.isArray(m.commodityAliases) && m.commodityAliases.length > 0
            ? m.commodityAliases
            : def.commodityAliases,
        blockedCommodities: mergedBlocked,
      };
    });
    const existingMapIds = new Set(mergedMappings.map((m) => m.id));
    for (const def of defaults.mappings) {
      if (!existingMapIds.has(def.id)) mergedMappings.push(def);
    }

    return {
      config: mergedConfig,
      records: mergedRecords,
      history: mergedHistory,
      eggRecords: mergedEggRecords,
      mappings: mergedMappings,
      lastRefreshAttemptAt:
        typeof parsed.lastRefreshAttemptAt === 'string' ? parsed.lastRefreshAttemptAt : null,
      lastRefreshStatus: parsed.lastRefreshStatus ?? defaults.lastRefreshStatus,
      lastRefreshMessage:
        typeof parsed.lastRefreshMessage === 'string' ? parsed.lastRefreshMessage : defaults.lastRefreshMessage,
    };
  } catch {
    return defaults;
  }
}

export async function saveMarketPriceStore(
  store: MarketPriceStore,
  storage: StorageLike | null = getDefaultStorage(),
  previous?: MarketPriceStore,
): Promise<void> {
  if (isLiveMode) {
    if (!previous) throw new Error('Load shared market prices before saving changes.');
    await saveMarketPriceStoreToSupabase(store, supabase, previous);
    return;
  }
  if (storage) storage.setItem(STORAGE_KEY_MARKET_PRICES, JSON.stringify(store));
}

export async function loadMarketPriceStoreFromSupabase(client: SupabaseClient = supabase): Promise<MarketPriceStore> {
  const defaults = createInitialMarketPriceStore();
  const [recRes, histRes, eggRes, mapRes] = await Promise.all([
    client.from('market_price_records').select('*'),
    client.from('market_price_history').select('*'),
    client.from('egg_price_records').select('*'),
    client.from('commodity_ingredient_mappings').select('*'),
  ]);

  if (recRes.error) throw new Error(formatSupabaseError(recRes.error, 'Could not load market price records from Supabase.'));
  if (histRes.error) throw new Error(formatSupabaseError(histRes.error, 'Could not load market price history from Supabase.'));
  if (eggRes.error) throw new Error(formatSupabaseError(eggRes.error, 'Could not load egg price records from Supabase.'));
  if (mapRes.error) throw new Error(formatSupabaseError(mapRes.error, 'Could not load commodity ingredient mappings from Supabase.'));

  const records: MarketPriceRecord[] = (recRes.data || []).map((r: Record<string, unknown>) => ({
    id: String(r.id ?? ''),
    source: (r.source as MarketPriceRecord['source']) ?? 'doca_pms',
    sourceResourceId: String(r.source_resource_id ?? ''),
    sourceName: r.source === 'doca_pms' ? DOCA_PMS_SOURCE_NAME : undefined,
    sourceUrl: r.source === 'doca_pms' ? defaults.records.find(d => d.source === 'doca_pms')?.sourceUrl : undefined,
    geographicCoverage: r.source === 'doca_pms' ? DOCA_GEOGRAPHIC_COVERAGE : undefined,
    priceType: r.price_type ? String(r.price_type) : undefined,
    priceClassification: (r.price_classification as 'wholesale' | 'retail') ?? 'wholesale',
    referenceLabel: r.source === 'doca_pms' ? (r.price_classification === 'retail' ? DOCA_RETAIL_REFERENCE_LABEL : DOCA_OFFICIAL_REFERENCE_LABEL) : undefined,
    state: String(r.state ?? 'All India'),
    district: String(r.district ?? ''),
    market: String(r.market ?? ''),
    commodity: String(r.commodity ?? ''),
    variety: String(r.variety ?? ''),
    grade: String(r.grade ?? ''),
    commodityForm: (r.commodity_form as CommodityForm) ?? 'other',
    priceDate: String(r.price_date ?? todayIso()),
    originalUnit: (r.original_unit as WeightPriceUnit) ?? 'Rs/kg',
    originalMinPrice: r.original_min_price !== null && r.original_min_price !== undefined ? Number(r.original_min_price) : null,
    originalModalPrice: Number(r.original_modal_price ?? 0),
    originalMaxPrice: r.original_max_price !== null && r.original_max_price !== undefined ? Number(r.original_max_price) : null,
    normalizedMinPerKg: r.normalized_min_per_kg !== null && r.normalized_min_per_kg !== undefined ? Number(r.normalized_min_per_kg) : null,
    normalizedModalPerKg: Number(r.normalized_modal_per_kg ?? 0),
    normalizedMaxPerKg: r.normalized_max_per_kg !== null && r.normalized_max_per_kg !== undefined ? Number(r.normalized_max_per_kg) : null,
    fetchedAt: String(r.fetched_at ?? new Date().toISOString()),
    dataStatus: (r.data_status as MarketPriceStatus) ?? 'cached',
    errorReason: r.error_reason ? String(r.error_reason) : null,
  }));

  const history: MarketPriceHistoryEntry[] = (histRes.data || []).map((h: Record<string, unknown>) => ({
    id: String(h.id ?? ''),
    recordKey: String(h.record_key ?? '').split('::').slice(0, 3).join('::'),
    priceClassification: String(h.record_key ?? '').split('::')[3] as MarketPriceHistoryEntry['priceClassification'] || undefined,
    originalUnit: String(h.record_key ?? '').split('::')[4] as MarketPriceHistoryEntry['originalUnit'] || undefined,
    commodity: String(h.commodity ?? ''),
    variety: String(h.variety ?? ''),
    market: String(h.market ?? ''),
    priceDate: String(h.price_date ?? todayIso()),
    normalizedModalPerKg: Number(h.normalized_modal_per_kg ?? 0),
    source: (h.source as MarketPriceHistoryEntry['source']) ?? 'doca_pms',
    recordedAt: String(h.recorded_at ?? new Date().toISOString()),
  }));

  const eggRecords: EggPriceRecord[] = (eggRes.data || []).map((e: Record<string, unknown>) => ({
    id: String(e.id ?? ''),
    region: String(e.region ?? ''),
    priceDate: String(e.price_date ?? todayIso()),
    sourceUnit: (e.source_unit as EggPriceUnit) ?? 'Rs/100_eggs',
    rawAdvisoryPrice: Number(e.raw_advisory_price ?? 0),
    normalizedPricePerEgg: Number(e.normalized_price_per_egg ?? 0),
    actualPurchasePricePerEgg: e.actual_purchase_price_per_egg !== null && e.actual_purchase_price_per_egg !== undefined ? Number(e.actual_purchase_price_per_egg) : null,
    sourceName: (e.source_name as EggPriceRecord['sourceName']) ?? 'necc_manual',
    sourceClarification: String(e.source_clarification ?? ''),
    dataStatus: (e.data_status as MarketPriceStatus) ?? 'cached',
    fetchedAt: String(e.fetched_at ?? new Date().toISOString()),
    notes: String(e.notes ?? ''),
  }));

  const mappings: CommodityIngredientMapping[] = (mapRes.data || []).map((m: Record<string, unknown>) => ({
    id: String(m.id ?? ''),
    ingredientNormalizedName: String(m.ingredient_normalized_name ?? ''),
    ingredientDisplayName: String(m.ingredient_display_name ?? ''),
    ingredientForm: (m.ingredient_form as CommodityForm) ?? 'other',
    commodityName: String(m.commodity_name ?? ''),
    commodityAliases: defaults.mappings.find(d => d.ingredientNormalizedName === m.ingredient_normalized_name && d.commodityName === m.commodity_name)?.commodityAliases ?? [],
    variety: String(m.variety ?? ''),
    commodityForm: (m.commodity_form as CommodityForm) ?? 'other',
    verified: Boolean(m.verified),
    blockedCommodities: Array.isArray(m.blocked_commodities) ? (m.blocked_commodities as string[]) : [],
    notes: String(m.notes ?? ''),
  }));

  return {
    config: defaults.config,
    records: mergeMarketRecords(defaults.records, records),
    history: appendHistoryEntries(history, mergeMarketRecords(defaults.records, records)),
    eggRecords: [...new Map([...defaults.eggRecords, ...eggRecords].map(e => [e.region + "::" + e.priceDate, e])).values()],
    mappings: [...new Map([...defaults.mappings, ...mappings].map(m => [m.ingredientNormalizedName, m])).values()],
    lastRefreshAttemptAt: null,
    lastRefreshStatus: 'cached',
    lastRefreshMessage: 'Shared database loaded; bundled dated government references are included where absent.',
  };
}

export async function saveMarketPriceStoreToSupabase(
  store: MarketPriceStore, client: SupabaseClient = supabase, previous?: MarketPriceStore,
  importOnly = false,
): Promise<void> {
  const changed = <T extends { id: string }>(rows: T[], prior: T[] = []) =>
    rows.filter(r => !prior.some(p => p.id === r.id && JSON.stringify(p) === JSON.stringify(r)));
  const records = changed(store.records, previous?.records).filter(r => r.dataStatus !== 'sample');
  const eggs = changed(store.eggRecords, previous?.eggRecords).filter(e => e.dataStatus !== 'sample');
  const mappings = importOnly ? [] : changed(store.mappings, previous?.mappings);
  const rows = records.map(r => ({
    source: r.source, source_resource_id: r.sourceResourceId,
    state: r.state, district: r.district, market: r.market, commodity: r.commodity,
    variety: r.variety, grade: r.grade, commodity_form: r.commodityForm,
    price_date: r.priceDate, price_classification: r.priceClassification ?? 'wholesale',
    original_unit: r.originalUnit, original_min_price: r.originalMinPrice,
    original_modal_price: r.originalModalPrice, original_max_price: r.originalMaxPrice,
    normalized_min_per_kg: r.normalizedMinPerKg, normalized_modal_per_kg: r.normalizedModalPerKg,
    normalized_max_per_kg: r.normalizedMaxPerKg, fetched_at: r.fetchedAt,
    data_status: r.dataStatus, error_reason: r.errorReason,
  }));
  const history = appendHistoryEntries([], records).map(h => ({
    record_key: h.recordKey + '::' + h.priceClassification + '::' + h.originalUnit,
    commodity: h.commodity, variety: h.variety, market: h.market, price_date: h.priceDate,
    normalized_modal_per_kg: h.normalizedModalPerKg, source: h.source, recorded_at: h.recordedAt,
  }));
  const eggRows = eggs.map(e => ({
    region: e.region, price_date: e.priceDate, source_unit: e.sourceUnit,
    raw_advisory_price: e.rawAdvisoryPrice, normalized_price_per_egg: e.normalizedPricePerEgg,
    actual_purchase_price_per_egg: e.actualPurchasePricePerEgg, source_name: e.sourceName,
    source_clarification: e.sourceClarification, data_status: e.dataStatus,
    fetched_at: e.fetchedAt, notes: e.notes,
  }));
  const mapRows = mappings.map(m => ({
    ingredient_normalized_name: m.ingredientNormalizedName,
    ingredient_display_name: m.ingredientDisplayName, ingredient_form: m.ingredientForm,
    commodity_name: m.commodityName, variety: m.variety, commodity_form: m.commodityForm,
    verified: m.verified, blocked_commodities: m.blockedCommodities, notes: m.notes,
  }));
  const write = async (table: string, data: object[], key: string) => {
    if (!data.length) return;
    // Unique keys, rather than application string IDs, address rows in the deployed UUID schema.
    const unique = [...new Map(data.map(r => [key.split(',').map(k => String((r as Record<string, unknown>)[k])).join('\u0000'), r])).values()];
    const { error } = await client.from(table).upsert(unique, { onConflict: key, ignoreDuplicates: importOnly });
    if (error) throw new Error(formatSupabaseError(error, 'Could not save ' + table + '.'));
  };
  const removedEggs = previous?.eggRecords.filter(e => !store.eggRecords.some(n => n.id === e.id)) ?? [];
  if (removedEggs.some(e => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(e.id) || e.sourceName === 'doca_pms')) {
    throw new Error('Bundled government reference prices cannot be deleted.');
  }
  await write('market_price_records', rows, 'source,commodity,variety,market,price_date,price_classification');
  await write('market_price_history', history, 'record_key,price_date');
  await write('egg_price_records', eggRows, 'region,price_date');
  await write('commodity_ingredient_mappings', mapRows, 'ingredient_normalized_name');
  for (const e of removedEggs) {
    const { error } = await client.from('egg_price_records').delete().eq('id', e.id);
    if (error) throw new Error(formatSupabaseError(error, 'Could not delete egg record.'));
  }
}

export async function importDocaRecordsToSupabase(client: SupabaseClient = supabase): Promise<{ insertedCount: number; message: string }> {
  const store = createInitialMarketPriceStore();
  await saveMarketPriceStoreToSupabase(store, client, undefined, true);
  return {
    insertedCount: store.records.length + store.eggRecords.length,
    message: '388 dated government observations synchronized or already present. Existing prices were preserved.',
  };
}

export function createEggPriceRecord(input: {
  region: string;
  priceDate: string;
  sourceUnit: EggPriceUnit;
  rawAdvisoryPrice: number;
  actualPurchasePricePerEgg: number | null;
  sourceName: EggPriceRecord['sourceName'];
  notes?: string;
}): EggPriceRecord {
  const region = input.region.trim();
  if (!region) throw new Error('Egg price region is required.');
  const date = parseArrivalDate(input.priceDate);
  if (!date) throw new Error('Price date must be a valid YYYY-MM-DD or DD/MM/YYYY date.');
  const norm = normalizeEggPricePerEgg(input.rawAdvisoryPrice, input.sourceUnit);
  if (
    input.actualPurchasePricePerEgg !== null &&
    (!Number.isFinite(input.actualPurchasePricePerEgg) || input.actualPurchasePricePerEgg < 0)
  ) {
    throw new Error('Actual canteen purchase price per egg must be a non-negative number.');
  }

  return {
    id: makeId('egg'),
    region,
    priceDate: date,
    sourceUnit: input.sourceUnit,
    rawAdvisoryPrice: input.rawAdvisoryPrice,
    normalizedPricePerEgg: norm.pricePerEgg,
    actualPurchasePricePerEgg:
      input.actualPurchasePricePerEgg !== null ? round4(input.actualPurchasePricePerEgg) : null,
    sourceName: input.sourceName,
    sourceClarification: NECC_ADVISORY_CLARIFICATION,
    dataStatus: 'manual',
    fetchedAt: new Date().toISOString(),
    notes: (input.notes ?? '').trim(),
  };
}

/* --- Historical 6-Date Comparable Trends, Spike Alerts & Unmatched Ingredient Helpers --- */

export interface HistoricalTrendPoint {
  priceDate: string;
  originalPrice: number;
  originalUnit: WeightPriceUnit;
  normalizedPerKg: number;
  pctChangeFromPrev: number | null;
  isSpikeFromPrev: boolean;
}

export interface ComparableCommodityTrend {
  seriesKey: string;
  commodity: string;
  market: string;
  priceClassification: 'wholesale' | 'retail';
  originalUnit: WeightPriceUnit;
  commodityForm: CommodityForm;
  sourceName: string;
  source: MarketPriceRecord['source'];
  dataStatus: MarketPriceStatus;
  referenceLabel: string;
  points: HistoricalTrendPoint[];
  latestDate: string;
  latestNormalizedPerKg: number;
  earliestDate: string;
  earliestNormalizedPerKg: number;
  latestChangePct: number | null;
  spanChangePct: number | null;
  hasLatestSpike: boolean;
  maxStepSpikePct: number | null;
}

export interface EggTrendPoint {
  priceDate: string;
  region: string;
  rawAdvisoryPrice: number;
  sourceUnit: EggPriceUnit;
  normalizedPricePerEgg: number;
  actualPurchasePricePerEgg: number | null;
  pctChangeFromPrev: number | null;
  isSpikeFromPrev: boolean;
  dataStatus: MarketPriceStatus;
}

export interface ComparableSpikeAlert {
  id: string;
  commodity: string;
  market: string;
  priceClassification: 'wholesale' | 'retail';
  originalUnit: WeightPriceUnit;
  fromDate: string;
  toDate: string;
  fromPricePerKg: number;
  toPricePerKg: number;
  pctChange: number;
  isLatestPeriod: boolean;
  sourceName: string;
  dataStatus: MarketPriceStatus;
}

export interface UnmatchedIngredientEntry {
  ingredientId: string | null;
  normalizedName: string;
  displayName: string;
  inInventory: boolean;
  purchasePricePerKg: number | null;
  dataSource: PriceDataSource | 'missing';
  reason: string;
}

/**
 * Builds chronological multi-date series strictly grouped by matching
 * commodity + market + priceClassification + originalUnit so wholesale (100 Kg)
 * and retail (1 Kg) or differing measurement units are NEVER mixed.
 */
export function getComparableCommodityTrends(
  store: MarketPriceStore,
): ComparableCommodityTrend[] {
  const buckets = new Map<string, MarketPriceRecord[]>();

  for (const r of store.records) {
    const classification: 'wholesale' | 'retail' =
      r.priceClassification === 'retail' ? 'retail' : 'wholesale';
    const key = [
      normalizeIngredientName(r.commodity),
      normalizeIngredientName(r.market),
      classification,
      r.originalUnit.trim().toLowerCase(),
    ].join('::');
    const arr = buckets.get(key) ?? [];
    arr.push(r);
    buckets.set(key, arr);
  }

  const out: ComparableCommodityTrend[] = [];
  for (const [seriesKey, recs] of buckets.entries()) {
    const sorted = [...recs].sort((a, b) => a.priceDate.localeCompare(b.priceDate));
    // Deduplicate same date keeping newest fetched record
    const byDate = new Map<string, MarketPriceRecord>();
    for (const r of sorted) byDate.set(r.priceDate, r);
    const deduped = Array.from(byDate.values()).sort((a, b) =>
      a.priceDate.localeCompare(b.priceDate),
    );
    if (deduped.length === 0) continue;

    let maxStepSpikePct: number | null = null;
    const points: HistoricalTrendPoint[] = deduped.map((rec, idx) => {
      const prev = idx > 0 ? deduped[idx - 1] : null;
      const pct =
        prev && prev.normalizedModalPerKg > 0
          ? round2(
              ((rec.normalizedModalPerKg - prev.normalizedModalPerKg) /
                prev.normalizedModalPerKg) *
                100,
            )
          : null;
      const isSpike = pct !== null && pct >= PRICE_SPIKE_THRESHOLD_PCT;
      if (isSpike && (maxStepSpikePct === null || pct > maxStepSpikePct)) {
        maxStepSpikePct = pct;
      }
      return {
        priceDate: rec.priceDate,
        originalPrice: rec.originalModalPrice,
        originalUnit: rec.originalUnit,
        normalizedPerKg: rec.normalizedModalPerKg,
        pctChangeFromPrev: pct,
        isSpikeFromPrev: isSpike,
      };
    });

    const first = deduped[0];
    const last = deduped[deduped.length - 1];
    const lastPoint = points[points.length - 1];
    const spanChangePct =
      deduped.length >= 2 && first.normalizedModalPerKg > 0
        ? round2(
            ((last.normalizedModalPerKg - first.normalizedModalPerKg) /
              first.normalizedModalPerKg) *
              100,
          )
        : null;

    const classification: 'wholesale' | 'retail' =
      last.priceClassification === 'retail' ? 'retail' : 'wholesale';

    out.push({
      seriesKey,
      commodity: last.commodity,
      market: last.market,
      priceClassification: classification,
      originalUnit: last.originalUnit,
      commodityForm: last.commodityForm,
      sourceName:
        last.sourceName ??
        (last.source === 'doca_pms' ? DOCA_PMS_SOURCE_NAME : 'AGMARKNET / data.gov.in'),
      source: last.source,
      dataStatus: last.dataStatus,
      referenceLabel:
        last.referenceLabel ??
        (last.source === 'doca_pms'
          ? classification === 'retail'
            ? DOCA_RETAIL_REFERENCE_LABEL
            : DOCA_OFFICIAL_REFERENCE_LABEL
          : `${classification === 'retail' ? 'Retail' : 'Wholesale'} reference — ${last.market}`),
      points,
      latestDate: last.priceDate,
      latestNormalizedPerKg: last.normalizedModalPerKg,
      earliestDate: first.priceDate,
      earliestNormalizedPerKg: first.normalizedModalPerKg,
      latestChangePct: lastPoint.pctChangeFromPrev,
      spanChangePct,
      hasLatestSpike: lastPoint.isSpikeFromPrev,
      maxStepSpikePct,
    });
  }

  return out.sort((a, b) => {
    const cDiff = a.commodity.localeCompare(b.commodity);
    if (cDiff !== 0) return cDiff;
    return a.priceClassification.localeCompare(b.priceClassification);
  });
}

/**
 * Returns chronologically ordered DoCA / advisory egg trend points grouped
 * strictly by comparable region and source unit (defaulting to DoCA All-India Dozen series).
 */
export function getEggTrendSeries(
  store: MarketPriceStore,
  regionFilter: string = DOCA_GEOGRAPHIC_COVERAGE,
): EggTrendPoint[] {
  const matches = store.eggRecords
    .filter(
      (e) => e.region.trim().toLowerCase() === regionFilter.trim().toLowerCase(),
    )
    .sort((a, b) => a.priceDate.localeCompare(b.priceDate));

  return matches.map((rec, idx) => {
    const prev = idx > 0 && matches[idx - 1].sourceUnit === rec.sourceUnit ? matches[idx - 1] : null;
    const pct =
      prev && prev.normalizedPricePerEgg > 0
        ? round2(
            ((rec.normalizedPricePerEgg - prev.normalizedPricePerEgg) /
              prev.normalizedPricePerEgg) *
              100,
          )
        : null;
    return {
      priceDate: rec.priceDate,
      region: rec.region,
      rawAdvisoryPrice: rec.rawAdvisoryPrice,
      sourceUnit: rec.sourceUnit,
      normalizedPricePerEgg: rec.normalizedPricePerEgg,
      actualPurchasePricePerEgg: rec.actualPurchasePricePerEgg,
      pctChangeFromPrev: pct,
      isSpikeFromPrev: pct !== null && pct >= PRICE_SPIKE_THRESHOLD_PCT,
      dataStatus: rec.dataStatus,
    };
  });
}

/**
 * Identifies verified >=15% price spikes using strictly comparable commodity,
 * original unit, and market classification across all consecutive reporting dates.
 */
export function getComparableSpikeAlerts(
  store: MarketPriceStore,
  thresholdPct: number = PRICE_SPIKE_THRESHOLD_PCT,
): ComparableSpikeAlert[] {
  const trends = getComparableCommodityTrends(store);
  const alerts: ComparableSpikeAlert[] = [];

  for (const series of trends) {
    for (let i = 1; i < series.points.length; i += 1) {
      const prev = series.points[i - 1];
      const cur = series.points[i];
      if (cur.pctChangeFromPrev !== null && cur.pctChangeFromPrev >= thresholdPct) {
        alerts.push({
          id: `${series.seriesKey}::${prev.priceDate}->${cur.priceDate}`,
          commodity: series.commodity,
          market: series.market,
          priceClassification: series.priceClassification,
          originalUnit: series.originalUnit,
          fromDate: prev.priceDate,
          toDate: cur.priceDate,
          fromPricePerKg: prev.normalizedPerKg,
          toPricePerKg: cur.normalizedPerKg,
          pctChange: cur.pctChangeFromPrev,
          isLatestPeriod: i === series.points.length - 1,
          sourceName: series.sourceName,
          dataStatus: series.dataStatus,
        });
      }
    }
  }

  return alerts.sort((a, b) => {
    if (a.isLatestPeriod !== b.isLatestPeriod) return a.isLatestPeriod ? -1 : 1;
    const dDiff = b.toDate.localeCompare(a.toDate);
    if (dDiff !== 0) return dDiff;
    return b.pctChange - a.pctChange;
  });
}

const UNMATCHED_BLOCK_REASONS: Record<string, string> = {
  'whole green moong': 'Raw whole pulse kept strictly separate from processed/split Moong Dal.',
  'sona masoori rice': 'Specific variety kept separate from generic Rice.',
  'tomato (hybrid)': 'Hybrid variety kept separate from generic Tomato.',
  'ragi flour (finger millet)': 'Milled flour kept separate from whole-grain Ragi.',
  'jowar flour (sorghum)': 'Milled flour kept separate from whole-grain Jowar.',
  'groundnut (peanuts)': 'Whole peanuts kept separate from refined Groundnut Oil.',
  'cooking oil (refined sunflower)': 'Specific refined sunflower oil requires an exact oil commodity match.',
  'rajma (kidney beans)': 'No verified DoCA / AGMARKNET rajma record loaded.',
  'brown rice': 'Unpolished brown rice kept separate from generic Rice.',
  'chickpeas (kabuli/kala chana)': 'Whole chickpeas kept separate from split Gram Dal.',
};

export function getUnmatchedIngredientsList(
  ingredients: IngredientRecord[],
  store: MarketPriceStore,
  additionalCanonicalNames: ReadonlyArray<{ normalizedName: string; displayName: string }> = [],
): UnmatchedIngredientEntry[] {
  const byNorm = new Map(ingredients.map((i) => [i.normalizedName, i]));
  const candidates = new Map<string, { displayName: string; rec: IngredientRecord | null }>();

  for (const item of ingredients) {
    candidates.set(item.normalizedName, { displayName: item.name, rec: item });
  }
  for (const extra of additionalCanonicalNames) {
    if (!candidates.has(extra.normalizedName)) {
      candidates.set(extra.normalizedName, {
        displayName: extra.displayName,
        rec: byNorm.get(extra.normalizedName) ?? null,
      });
    }
  }

  const unmatched: UnmatchedIngredientEntry[] = [];
  for (const [normalizedName, info] of candidates.entries()) {
    const refs = getMarketReferencesForIngredient(info.displayName, store);
    if (refs.best) continue;

    const explicitReason =
      UNMATCHED_BLOCK_REASONS[normalizedName] ??
      'No verified official commodity mapping — enter manual canteen purchase price.';

    unmatched.push({
      ingredientId: info.rec?.id ?? null,
      normalizedName,
      displayName: info.displayName,
      inInventory: Boolean(info.rec),
      purchasePricePerKg: info.rec?.purchasePricePerKg ?? null,
      dataSource: info.rec ? info.rec.dataSource : 'missing',
      reason: explicitReason,
    });
  }

  return unmatched;
}

