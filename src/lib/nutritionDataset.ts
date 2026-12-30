/*
 * Phase 8A: Unified Nutrition Dataset Infrastructure.
 *
 * Centralized repository for authoritative food composition datasets
 * (e.g. ICMR-NIN IFCT 2017 once written product-use permission is granted).
 *
 * Strict honesty & separation rules:
 * - Ships with ZERO embedded IFCT 2017 nutritional records.
 * - Never fabricates nutrient values, food codes, or source citations.
 * - Never coerces missing/blank nutrient fields to zero (`null` stays `null`).
 * - Keeps raw and cooked food weights/records strictly separate.
 * - Keeps nutrition verification, allergen verification, and culinary
 *   compatibility verification strictly separate.
 * - Only records with `sourcePermission` in ('authorised', 'internal_lab'),
 *   `verificationStatus === 'verified'`, non-empty `sourceCitation`, valid
 *   `ediblePortionBasis` in (0, 1], and complete non-null core nutrients may
 *   drive verified nutritional calculations.
 * - Temporarily persists in browser localStorage (`poshanplate2.nutritionDataset.v1`)
 *   via a swappable repository interface ready for Supabase after review.
 */

import { normalizeIngredientName, type StorageLike } from '@/lib/ingredients';

export type NutritionFoodCategory =
  | 'vegetable'
  | 'grain'
  | 'millet'
  | 'pulse'
  | 'dairy'
  | 'egg'
  | 'meat'
  | 'fish'
  | 'oil_fat'
  | 'nut_seed'
  | 'spice_condiment'
  | 'other';

export type FoodPhysicalState = 'raw' | 'cooked';

export type SourcePermissionStatus =
  | 'pending_permission'
  | 'authorised'
  | 'restricted'
  | 'internal_lab';

export type NutritionVerificationStatus =
  | 'pending_review'
  | 'verified'
  | 'rejected';

export interface NutritionDatasetRecord {
  id: string;
  /** Authoritative food identification code (e.g. source table code). */
  foodCode: string;
  /** Primary canonical ingredient name. */
  name: string;
  normalizedName: string;
  /** Alternative English names/synonyms. */
  alternativeNames: string[];
  /** Regional/local names (e.g. Kannada, Hindi, Tamil). */
  localNames: string[];
  category: NutritionFoodCategory;
  /** Strictly separates raw vs cooked composition bases. */
  state: FoodPhysicalState;
  /** Edible portion fraction in (0, 1] (formatted as % in UI). Null if unverified. */
  ediblePortionBasis: number | null;
  /** Optional documented raw-to-cooked yield factor (> 0). Never guessed. */
  yieldFactorToCooked: number | null;
  /** Core Poshan Score v3 nutrients (per 100 g edible portion). Never coerce null to 0. */
  proteinPer100g: number | null;
  ironPer100g: number | null;
  fibrePer100g: number | null;
  energyKcalPer100g: number | null;
  /** True only when food provides complementary protein (legume, pulse, dairy, egg, meat, fish). */
  isComplementaryProtein: boolean;
  /** Exact citation / table reference. Required for verified status. */
  sourceCitation: string;
  /** Product-use licensing/permission state (separate from verification). */
  sourcePermission: SourcePermissionStatus;
  /** Data verification state (separate from allergen & compatibility checks). */
  verificationStatus: NutritionVerificationStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
  verifiedAt: string | null;
}

export interface NutritionRecordInput {
  foodCode: string;
  name: string;
  alternativeNames?: string[];
  localNames?: string[];
  category: NutritionFoodCategory;
  state: FoodPhysicalState;
  ediblePortionBasis?: number | null;
  yieldFactorToCooked?: number | null;
  proteinPer100g?: number | null;
  ironPer100g?: number | null;
  fibrePer100g?: number | null;
  energyKcalPer100g?: number | null;
  isComplementaryProtein?: boolean;
  sourceCitation?: string;
  sourcePermission?: SourcePermissionStatus;
  verificationStatus?: NutritionVerificationStatus;
  notes?: string;
}

export interface IngredientNutritionMapping {
  ingredientNormalizedName: string;
  nutritionRecordId: string;
  foodCode: string;
  preferredState: FoodPhysicalState;
  mappedBy: 'auto' | 'manual';
  mappedAt: string;
}

export interface NutritionDatasetStore {
  schemaVersion: 1;
  records: NutritionDatasetRecord[];
  mappings: Record<string, IngredientNutritionMapping>;
}

export interface NutritionValidationResult {
  valid: boolean;
  errors: string[];
}

export interface NutritionCsvRowIssue {
  row: number;
  foodCode: string;
  name: string;
  reason: string;
  kind: 'validation' | 'duplicate_in_csv' | 'duplicate_existing';
}

export interface NutritionCsvParseResult {
  validRows: NutritionRecordInput[];
  issues: NutritionCsvRowIssue[];
  duplicatesSkipped: number;
  totalDataRows: number;
}

export interface NutritionImportResult {
  added: NutritionDatasetRecord[];
  skippedDuplicates: { foodCode: string; name: string; reason: string }[];
  failed: { foodCode: string; name: string; reason: string }[];
}

export interface AutoMapResult {
  mapped: IngredientNutritionMapping[];
  unmatched: string[];
  skippedExisting: string[];
  /** Matches skipped for verified calculation because record permission is pending/restricted. */
  matchedPendingPermission: { ingredientNormalizedName: string; foodCode: string; name: string }[];
}

export interface NutritionDatasetSummary {
  totalRecords: number;
  authorisedAndVerified: number;
  pendingPermission: number;
  pendingReview: number;
  restricted: number;
  rejected: number;
  byCategory: Record<NutritionFoodCategory, number>;
  byState: Record<FoodPhysicalState, number>;
  mappedIngredientCount: number;
  authorisedMappedCount: number;
  unmappedIngredientNames: string[];
}

export const STORAGE_KEY_NUTRITION_DATASET = 'poshanplate2.nutritionDataset.v1';

export const NUTRITION_CATEGORY_LABELS: Record<NutritionFoodCategory, string> = {
  vegetable: 'Vegetable',
  grain: 'Grain / Cereal',
  millet: 'Millet',
  pulse: 'Pulse / Legume',
  dairy: 'Dairy',
  egg: 'Egg',
  meat: 'Meat',
  fish: 'Fish & Seafood',
  oil_fat: 'Oil / Fat',
  nut_seed: 'Nut / Seed',
  spice_condiment: 'Spice / Condiment',
  other: 'Other',
};

export const NUTRITION_CATEGORIES = Object.keys(NUTRITION_CATEGORY_LABELS) as NutritionFoodCategory[];

export const FOOD_STATE_LABELS: Record<FoodPhysicalState, string> = {
  raw: 'Raw',
  cooked: 'Cooked',
};

export const SOURCE_PERMISSION_LABELS: Record<SourcePermissionStatus, string> = {
  pending_permission: 'Permission pending',
  authorised: 'Authorised',
  restricted: 'Restricted',
  internal_lab: 'Internal lab',
};

export const VERIFICATION_STATUS_LABELS: Record<NutritionVerificationStatus, string> = {
  pending_review: 'Pending review',
  verified: 'Verified',
  rejected: 'Rejected',
};

export const NUTRITION_CSV_HEADERS = [
  'food_code',
  'ingredient_name',
  'alternative_names',
  'local_names',
  'category',
  'state',
  'edible_portion_basis',
  'yield_factor_to_cooked',
  'protein_per_100g',
  'iron_per_100g',
  'fibre_per_100g',
  'energy_kcal_per_100g',
  'is_complementary_protein',
  'source_citation',
  'source_permission',
  'verification_status',
  'notes',
] as const;

/**
 * Blank CSV template (headers only — zero fabricated IFCT records or values).
 */
export function buildBlankNutritionCsvTemplate(): string {
  return NUTRITION_CSV_HEADERS.join(',') + '\n';
}

export function normalizeFoodCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Formats a fractional ratio (e.g. 0.3333333333 -> "33.3%", 0.85 -> "85%", 1 -> "100%").
 */
export function formatPercentValue(fraction: number | null | undefined, maxDecimals = 1): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return '—';
  const pct = fraction * 100;
  const factor = Math.pow(10, maxDecimals);
  const rounded = Math.round(pct * factor) / factor;
  if (Number.isInteger(rounded)) return `${rounded}%`;
  return `${rounded.toFixed(maxDecimals).replace(/\.?0+$/, '')}%`;
}

function makeId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `nut-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function cleanStringList(values: string[] | undefined): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = normalizeIngredientName(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function splitAliasList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return cleanStringList(raw.split(/[;|]/));
}

function isComplementaryCategory(cat: NutritionFoodCategory): boolean {
  return cat === 'pulse' || cat === 'dairy' || cat === 'egg' || cat === 'meat' || cat === 'fish';
}

/**
 * Authorisation & verification gate: ONLY records that pass ALL checks below
 * may drive verified nutritional calculations across PoshanPlate modules.
 */
export function isRecordAuthorisedForCalculation(
  rec: NutritionDatasetRecord | null | undefined,
): boolean {
  if (!rec) return false;
  const permissionOk = rec.sourcePermission === 'authorised' || rec.sourcePermission === 'internal_lab';
  if (!permissionOk) return false;
  if (rec.verificationStatus !== 'verified') return false;
  if (!rec.sourceCitation.trim()) return false;
  if (rec.ediblePortionBasis === null || !Number.isFinite(rec.ediblePortionBasis) || rec.ediblePortionBasis <= 0 || rec.ediblePortionBasis > 1) {
    return false;
  }
  if (rec.proteinPer100g === null || !Number.isFinite(rec.proteinPer100g) || rec.proteinPer100g < 0) return false;
  if (rec.ironPer100g === null || !Number.isFinite(rec.ironPer100g) || rec.ironPer100g < 0) return false;
  if (rec.fibrePer100g === null || !Number.isFinite(rec.fibrePer100g) || rec.fibrePer100g < 0) return false;
  return true;
}

export function createEmptyNutritionStore(): NutritionDatasetStore {
  return {
    schemaVersion: 1,
    records: [],
    mappings: {},
  };
}

export function validateNutritionRecordInput(input: NutritionRecordInput): NutritionValidationResult {
  const errors: string[] = [];

  const code = (input.foodCode ?? '').trim();
  if (!code) errors.push('Food identification code is required.');
  else if (code.length > 40) errors.push('Food identification code must be 40 characters or fewer.');

  const name = (input.name ?? '').trim();
  if (!name) errors.push('Ingredient name is required.');
  else if (name.length > 120) errors.push('Ingredient name must be 120 characters or fewer.');

  if (!NUTRITION_CATEGORIES.includes(input.category)) {
    errors.push('Invalid food category.');
  }
  if (input.state !== 'raw' && input.state !== 'cooked') {
    errors.push('State must be either "raw" or "cooked".');
  }

  if (input.ediblePortionBasis !== null && input.ediblePortionBasis !== undefined) {
    if (!Number.isFinite(input.ediblePortionBasis) || input.ediblePortionBasis <= 0 || input.ediblePortionBasis > 1) {
      errors.push('Edible portion basis must be greater than 0 and at most 1 (or 1% to 100%).');
    }
  }

  if (input.yieldFactorToCooked !== null && input.yieldFactorToCooked !== undefined) {
    if (!Number.isFinite(input.yieldFactorToCooked) || input.yieldFactorToCooked <= 0 || input.yieldFactorToCooked > 20) {
      errors.push('Yield factor to cooked must be a positive number (<= 20).');
    }
  }

  const nutrientFields: Array<[string, number | null | undefined, number]> = [
    ['Protein (g per 100 g)', input.proteinPer100g, 100],
    ['Iron (mg per 100 g)', input.ironPer100g, 500],
    ['Fibre (g per 100 g)', input.fibrePer100g, 100],
    ['Energy (kcal per 100 g)', input.energyKcalPer100g, 1000],
  ];
  for (const [label, val, max] of nutrientFields) {
    if (val === null || val === undefined) continue;
    if (!Number.isFinite(val) || val < 0) errors.push(`${label} cannot be negative or invalid.`);
    else if (val > max) errors.push(`${label} exceeds realistic upper bound (${max}).`);
  }

  const permission = input.sourcePermission ?? 'pending_permission';
  const verification = input.verificationStatus ?? 'pending_review';
  const citation = (input.sourceCitation ?? '').trim();

  if (verification === 'verified') {
    if (!citation) {
      errors.push('A source citation is required when verification status is "verified".');
    }
    if (permission === 'pending_permission' || permission === 'restricted') {
      errors.push('Cannot mark a record verified while source permission is pending or restricted.');
    }
    if (input.proteinPer100g === null || input.proteinPer100g === undefined) {
      errors.push('Protein per 100 g is required when verification status is "verified".');
    }
    if (input.ironPer100g === null || input.ironPer100g === undefined) {
      errors.push('Iron per 100 g is required when verification status is "verified".');
    }
    if (input.fibrePer100g === null || input.fibrePer100g === undefined) {
      errors.push('Fibre per 100 g is required when verification status is "verified".');
    }
    if (input.ediblePortionBasis === null || input.ediblePortionBasis === undefined) {
      errors.push('Edible portion basis is required when verification status is "verified".');
    }
  }

  if (citation.length > 240) errors.push('Source citation must be 240 characters or fewer.');
  if ((input.notes ?? '').length > 400) errors.push('Notes must be 400 characters or fewer.');

  return { valid: errors.length === 0, errors };
}

/* --- RFC-safe CSV parser with duplicate & validation detection --- */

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

function parseNullableNumber(raw: string | undefined): number | null | 'invalid' {
  if (raw === undefined || raw.trim() === '') return null;
  const cleaned = raw.trim().replace(/%$/, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return 'invalid';
  return n;
}

function parseEdiblePortion(raw: string | undefined): number | null | 'invalid' {
  if (raw === undefined || raw.trim() === '') return null;
  const trimmed = raw.trim();
  const hasPct = trimmed.endsWith('%');
  const num = Number(hasPct ? trimmed.slice(0, -1).trim() : trimmed);
  if (!Number.isFinite(num)) return 'invalid';
  if (hasPct) return num / 100;
  // Values > 1 and <= 100 entered without '%' are normalized from percentage to fraction
  if (num > 1 && num <= 100) return num / 100;
  return num;
}

function normalizeFoodCategory(raw: string | undefined): NutritionFoodCategory | null {
  const v = (raw ?? '').trim().toLowerCase().replace(/[\s/]+/g, '_');
  if (!v) return null;
  if (v.includes('millet') || v.includes('ragi') || v.includes('jowar') || v.includes('bajra') || v.includes('sorghum')) return 'millet';
  if (v.includes('grain') || v.includes('cereal') || v.includes('rice') || v.includes('wheat') || v.includes('flour')) return 'grain';
  if (v.includes('pulse') || v.includes('legume') || v.includes('dal') || v.includes('bean') || v.includes('lentil') || v.includes('gram')) return 'pulse';
  if (v.includes('veg') || v.includes('green') || v.includes('leaf') || v.includes('root') || v.includes('tuber')) return 'vegetable';
  if (v.includes('dairy') || v.includes('milk') || v.includes('curd') || v.includes('paneer') || v.includes('cheese')) return 'dairy';
  if (v.includes('egg')) return 'egg';
  if (v.includes('fish') || v.includes('seafood') || v.includes('prawn')) return 'fish';
  if (v.includes('meat') || v.includes('poultry') || v.includes('chicken') || v.includes('mutton') || v.includes('beef')) return 'meat';
  if (v.includes('oil') || v.includes('fat') || v.includes('ghee')) return 'oil_fat';
  if (v.includes('nut') || v.includes('seed') || v.includes('peanut')) return 'nut_seed';
  if (v.includes('spice') || v.includes('condiment') || v.includes('herb')) return 'spice_condiment';
  if (v === 'other') return 'other';
  return null;
}

function parseFoodState(raw: string | undefined): FoodPhysicalState | null {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'raw' || v === 'uncooked' || v === 'dry') return 'raw';
  if (v === 'cooked' || v === 'boiled' || v === 'steamed' || v === 'prepared') return 'cooked';
  return null;
}

function parsePermissionStatus(raw: string | undefined): SourcePermissionStatus {
  const v = (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'authorised' || v === 'authorized' || v === 'approved' || v === 'licensed') return 'authorised';
  if (v === 'internal_lab' || v === 'lab' || v === 'internal') return 'internal_lab';
  if (v === 'restricted' || v === 'denied' || v === 'reference_only') return 'restricted';
  return 'pending_permission';
}

function parseVerificationStatus(raw: string | undefined): NutritionVerificationStatus {
  const v = (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'verified') return 'verified';
  if (v === 'rejected') return 'rejected';
  return 'pending_review';
}

function parseBooleanCell(raw: string | undefined, fallback: boolean): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return fallback;
  return v === 'true' || v === '1' || v === 'yes' || v === 'y';
}

export function parseNutritionCsv(
  csvText: string,
  existingRecords: NutritionDatasetRecord[] = [],
): NutritionCsvParseResult {
  const stripped = csvText.replace(/^\uFEFF/, '');
  const lines = stripped
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return {
      validRows: [],
      issues: [{ row: 1, foodCode: '', name: '', reason: 'CSV file is empty.', kind: 'validation' }],
      duplicatesSkipped: 0,
      totalDataRows: 0,
    };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h));

  const codeIdx = col('food_code', 'source_food_code', 'food_id', 'code');
  const nameIdx = col('ingredient_name', 'canonical_name', 'name', 'food_name');
  const altIdx = col('alternative_names', 'alt_names', 'synonyms');
  const localIdx = col('local_names', 'regional_names');
  const localKnIdx = col('local_name_kn', 'kannada_name');
  const localHiIdx = col('local_name_hi', 'hindi_name');
  const catIdx = col('category', 'food_category');
  const stateIdx = col('state', 'food_state', 'raw_or_cooked');
  const epIdx = col('edible_portion_basis', 'edible_portion', 'ep_basis');
  const yieldIdx = col('yield_factor_to_cooked', 'yield_factor');
  const protIdx = col('protein_per_100g', 'protein_g', 'protein');
  const ironIdx = col('iron_per_100g', 'iron_mg', 'iron');
  const fibreIdx = col('fibre_per_100g', 'fiber_per_100g', 'fibre_g', 'fibre', 'fiber');
  const energyIdx = col('energy_kcal_per_100g', 'energy_per_100g', 'energy_kcal', 'kcal', 'energy');
  const compIdx = col('is_complementary_protein', 'complementary_protein', 'complement');
  const citeIdx = col('source_citation', 'source_reference', 'citation', 'source');
  const permIdx = col('source_permission', 'permission_status', 'permission');
  const verIdx = col('verification_status', 'status');
  const notesIdx = col('notes', 'note');

  if (codeIdx === -1) {
    return {
      validRows: [],
      issues: [{ row: 1, foodCode: '', name: '', reason: 'Missing required column: food_code (or source_food_code).', kind: 'validation' }],
      duplicatesSkipped: 0,
      totalDataRows: Math.max(0, lines.length - 1),
    };
  }
  if (nameIdx === -1) {
    return {
      validRows: [],
      issues: [{ row: 1, foodCode: '', name: '', reason: 'Missing required column: ingredient_name (or canonical_name).', kind: 'validation' }],
      duplicatesSkipped: 0,
      totalDataRows: Math.max(0, lines.length - 1),
    };
  }

  const existingCodes = new Set(existingRecords.map((r) => normalizeFoodCode(r.foodCode)));
  const existingNameState = new Set(existingRecords.map((r) => `${r.normalizedName}::${r.state}`));
  const seenCodes = new Set<string>();
  const seenNameState = new Set<string>();

  const validRows: NutritionRecordInput[] = [];
  const issues: NutritionCsvRowIssue[] = [];
  let duplicatesSkipped = 0;

  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    const rowNum = i + 1;
    const foodCode = (cells[codeIdx] ?? '').trim();
    const name = (cells[nameIdx] ?? '').trim();

    if (!foodCode || !name) {
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: 'Both food_code and ingredient_name are required.',
        kind: 'validation',
      });
      continue;
    }

    const normCode = normalizeFoodCode(foodCode);
    const state = stateIdx >= 0 ? parseFoodState(cells[stateIdx]) : 'raw';
    if (!state) {
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: 'Invalid state value. Use "raw" or "cooked".',
        kind: 'validation',
      });
      continue;
    }

    const nameStateKey = `${normalizeIngredientName(name)}::${state}`;
    if (seenCodes.has(normCode)) {
      duplicatesSkipped += 1;
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: `Duplicate food_code "${foodCode}" inside this CSV file.`,
        kind: 'duplicate_in_csv',
      });
      continue;
    }
    if (seenNameState.has(nameStateKey)) {
      duplicatesSkipped += 1;
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: `Duplicate ingredient name + state ("${name}", ${state}) inside this CSV file.`,
        kind: 'duplicate_in_csv',
      });
      continue;
    }
    if (existingCodes.has(normCode)) {
      duplicatesSkipped += 1;
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: `food_code "${foodCode}" already exists in the nutrition dataset.`,
        kind: 'duplicate_existing',
      });
      continue;
    }
    if (existingNameState.has(nameStateKey)) {
      duplicatesSkipped += 1;
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: `"${name}" (${state}) already exists in the nutrition dataset.`,
        kind: 'duplicate_existing',
      });
      continue;
    }

    const category = catIdx >= 0 ? normalizeFoodCategory(cells[catIdx]) : 'other';
    if (!category) {
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: `Unrecognised food category "${cells[catIdx] ?? ''}".`,
        kind: 'validation',
      });
      continue;
    }

    const edibleRaw = epIdx >= 0 ? parseEdiblePortion(cells[epIdx]) : null;
    const yieldRaw = yieldIdx >= 0 ? parseNullableNumber(cells[yieldIdx]) : null;
    const proteinRaw = protIdx >= 0 ? parseNullableNumber(cells[protIdx]) : null;
    const ironRaw = ironIdx >= 0 ? parseNullableNumber(cells[ironIdx]) : null;
    const fibreRaw = fibreIdx >= 0 ? parseNullableNumber(cells[fibreIdx]) : null;
    const energyRaw = energyIdx >= 0 ? parseNullableNumber(cells[energyIdx]) : null;

    if (
      edibleRaw === 'invalid' ||
      yieldRaw === 'invalid' ||
      proteinRaw === 'invalid' ||
      ironRaw === 'invalid' ||
      fibreRaw === 'invalid' ||
      energyRaw === 'invalid'
    ) {
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: 'One or more numeric columns contain an invalid non-numeric value.',
        kind: 'validation',
      });
      continue;
    }

    const localNames = cleanStringList([
      ...(localIdx >= 0 ? splitAliasList(cells[localIdx]) : []),
      ...(localKnIdx >= 0 && cells[localKnIdx]?.trim() ? [cells[localKnIdx]] : []),
      ...(localHiIdx >= 0 && cells[localHiIdx]?.trim() ? [cells[localHiIdx]] : []),
    ]);

    const input: NutritionRecordInput = {
      foodCode,
      name,
      alternativeNames: altIdx >= 0 ? splitAliasList(cells[altIdx]) : [],
      localNames,
      category,
      state,
      ediblePortionBasis: edibleRaw,
      yieldFactorToCooked: yieldRaw,
      proteinPer100g: proteinRaw,
      ironPer100g: ironRaw,
      fibrePer100g: fibreRaw,
      energyKcalPer100g: energyRaw,
      isComplementaryProtein: compIdx >= 0 ? parseBooleanCell(cells[compIdx], isComplementaryCategory(category)) : isComplementaryCategory(category),
      sourceCitation: citeIdx >= 0 ? (cells[citeIdx] ?? '').trim() : '',
      sourcePermission: permIdx >= 0 ? parsePermissionStatus(cells[permIdx]) : 'pending_permission',
      verificationStatus: verIdx >= 0 ? parseVerificationStatus(cells[verIdx]) : 'pending_review',
      notes: notesIdx >= 0 ? (cells[notesIdx] ?? '').trim() : '',
    };

    const check = validateNutritionRecordInput(input);
    if (!check.valid) {
      issues.push({
        row: rowNum,
        foodCode,
        name,
        reason: check.errors.join(' '),
        kind: 'validation',
      });
      continue;
    }

    seenCodes.add(normCode);
    seenNameState.add(nameStateKey);
    validRows.push(input);
  }

  return {
    validRows,
    issues,
    duplicatesSkipped,
    totalDataRows: Math.max(0, lines.length - 1),
  };
}

/* --- Search & Filtering --- */

export interface NutritionFilterOptions {
  query?: string;
  category?: NutritionFoodCategory | 'all';
  state?: FoodPhysicalState | 'all';
  permission?: SourcePermissionStatus | 'all';
  verification?: NutritionVerificationStatus | 'all';
}

export function filterNutritionRecords(
  records: NutritionDatasetRecord[],
  opts: NutritionFilterOptions,
): NutritionDatasetRecord[] {
  const q = normalizeIngredientName(opts.query ?? '');
  return records.filter((r) => {
    if (opts.category && opts.category !== 'all' && r.category !== opts.category) return false;
    if (opts.state && opts.state !== 'all' && r.state !== opts.state) return false;
    if (opts.permission && opts.permission !== 'all' && r.sourcePermission !== opts.permission) return false;
    if (opts.verification && opts.verification !== 'all' && r.verificationStatus !== opts.verification) return false;
    if (q) {
      const hay = [
        r.foodCode,
        r.name,
        ...r.alternativeNames,
        ...r.localNames,
        r.sourceCitation,
        NUTRITION_CATEGORY_LABELS[r.category],
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/* --- Culinary Form Separation (Whole Grain vs Flour, Whole Pulse vs Processed Dal) --- */

export type NutritionFoodForm =
  | 'whole_grain'
  | 'flour'
  | 'whole_pulse'
  | 'processed_dal'
  | 'egg'
  | 'dairy'
  | 'vegetable'
  | 'oil_fat'
  | 'nut_seed'
  | 'spice_condiment'
  | 'meat'
  | 'fish'
  | 'other';

export const NUTRITION_FORM_LABELS: Record<NutritionFoodForm, string> = {
  whole_grain: 'Whole grain / cereal',
  flour: 'Flour / atta / milled',
  whole_pulse: 'Whole pulse / legume',
  processed_dal: 'Processed / split dal',
  egg: 'Egg',
  dairy: 'Dairy / milk product',
  vegetable: 'Vegetable / green / fruit',
  oil_fat: 'Oil / fat',
  nut_seed: 'Nut / oilseed',
  spice_condiment: 'Spice / condiment',
  meat: 'Meat / poultry',
  fish: 'Fish & seafood',
  other: 'Other',
};

/**
 * Classifies an ingredient or dataset entry by culinary processing form so
 * whole grains are never confused with flours and whole pulses are never
 * equated with split/decorticated dals.
 */
export function inferNutritionFoodForm(
  name: string,
  category?: NutritionFoodCategory,
): NutritionFoodForm {
  const q = normalizeIngredientName(name);

  if (/\b(flour|atta|hittu|besan|maida|suji|rava|semolina|starch|powdered)\b/i.test(q)) {
    return 'flour';
  }
  if (/\b(oil|ghee|butter|vanaspati|fat)\b/i.test(q) || category === 'oil_fat') {
    return 'oil_fat';
  }
  if (/\b(egg|eggs)\b/i.test(q) || category === 'egg') {
    return 'egg';
  }
  if (
    /\b(peanut|groundnut|sesame|til|almond|cashew|walnut|flax|sunflower\s*seed|pumpkin\s*seed)\b/i.test(q) ||
    category === 'nut_seed'
  ) {
    return 'nut_seed';
  }
  if (
    /\b(milk|curd|dahi|yogurt|paneer|cheese|buttermilk|mosaru)\b/i.test(q) ||
    category === 'dairy'
  ) {
    return 'dairy';
  }
  if (/\b(fish|rohu|mackerel|sardine|prawn|seafood|meenu)\b/i.test(q) || category === 'fish') {
    return 'fish';
  }
  if (/\b(chicken|mutton|meat|poultry|goat|beef|koli)\b/i.test(q) || category === 'meat') {
    return 'meat';
  }
  // Check whole pulse forms BEFORE processed dal tokens (e.g. "whole green moong" vs "moong dal")
  if (
    /\b(whole\s+[\w\s]*(moong|green\s*gram|urad|black\s*gram|masoor|chana|gram|lentil)|horse\s*gram|hurali|kulthi|rajma|kidney\s*bean|chickpea|kabuli|kala\s*chana|cowpea|lobia|matki)\b/i.test(
      q,
    )
  ) {
    return 'whole_pulse';
  }
  if (/\b(dal|dhal|dahl|split\s+pulse|decorticated|bele)\b/i.test(q)) {
    return 'processed_dal';
  }
  if (category === 'pulse') {
    return 'whole_pulse';
  }
  if (
    category === 'grain' ||
    category === 'millet' ||
    /\b(rice|sona\s*masoori|wheat|ragi|finger\s*millet|jowar|sorghum|bajra|pearl\s*millet|millet|barley|oats|quinoa|maize)\b/i.test(
      q,
    )
  ) {
    return 'whole_grain';
  }
  if (category === 'vegetable') return 'vegetable';
  if (category === 'spice_condiment') return 'spice_condiment';
  return 'other';
}

export function areNutritionFormsCompatible(
  ingredientForm: NutritionFoodForm,
  recordForm: NutritionFoodForm,
): boolean {
  if (ingredientForm === recordForm) return true;
  // Never conflate distinct culinary forms (whole grain vs flour, whole pulse vs processed dal, oil vs nut/seed)
  if (ingredientForm === 'other' || recordForm === 'other') return true;
  return false;
}

export function describeMappingCompatibility(
  ingredientName: string,
  record: NutritionDatasetRecord,
  expectedState?: FoodPhysicalState,
): { compatible: boolean; warnings: string[] } {
  const warnings: string[] = [];
  const ingForm = inferNutritionFoodForm(ingredientName);
  const recForm = inferNutritionFoodForm(
    [record.name, ...record.alternativeNames].join(' '),
    record.category,
  );
  if (!areNutritionFormsCompatible(ingForm, recForm)) {
    warnings.push(
      `Form mismatch: "${ingredientName}" (${NUTRITION_FORM_LABELS[ingForm]}) mapped to "${record.name}" (${NUTRITION_FORM_LABELS[recForm]}).`,
    );
  }
  if (expectedState && record.state !== expectedState) {
    warnings.push(
      `State mismatch: expected ${expectedState}, record is ${record.state}${
        record.yieldFactorToCooked ? ` (yield factor ${record.yieldFactorToCooked}× documented)` : ' (no yield factor)'
      }.`,
    );
  }
  return { compatible: warnings.length === 0, warnings };
}

/* --- Automatic Ingredient Mapping --- */

function ingredientMatchTokens(name: string): string[] {
  const norm = normalizeIngredientName(name);
  const tokens = new Set<string>([norm]);
  const parenMatch = norm.match(/\(([^)]+)\)/);
  if (parenMatch) {
    const inside = parenMatch[1].trim();
    const outside = norm.replace(/\([^)]*\)/g, '').trim();
    if (inside.length >= 3) tokens.add(inside);
    if (outside.length >= 3) tokens.add(outside);
    inside.split('/').forEach((p) => {
      const clean = p.trim();
      if (clean.length >= 3) tokens.add(clean);
    });
  }
  return Array.from(tokens);
}

function recordMatchTokens(rec: NutritionDatasetRecord): string[] {
  const tokens = new Set<string>([rec.normalizedName]);
  rec.alternativeNames.forEach((n) => tokens.add(normalizeIngredientName(n)));
  rec.localNames.forEach((n) => tokens.add(normalizeIngredientName(n)));
  // Also strip parenthetical aliases in the record name
  ingredientMatchTokens(rec.name).forEach((t) => tokens.add(t));
  return Array.from(tokens);
}

export function findMatchingNutritionRecord(
  ingredientName: string,
  records: NutritionDatasetRecord[],
  preferredState: FoodPhysicalState = 'raw',
): { record: NutritionDatasetRecord | null; authorisationBlocked: boolean } {
  const ingTokens = ingredientMatchTokens(ingredientName);
  const ingForm = inferNutritionFoodForm(ingredientName);
  const stateMatched = records.filter((r) => r.state === preferredState);

  // Score matches: exact canonical > exact alias/local > authorised+verified boost
  let bestAuth: { rec: NutritionDatasetRecord; score: number } | null = null;
  let bestPending: { rec: NutritionDatasetRecord; score: number } | null = null;

  for (const rec of stateMatched) {
    const recForm = inferNutritionFoodForm(
      [rec.name, ...rec.alternativeNames].join(' '),
      rec.category,
    );
    if (!areNutritionFormsCompatible(ingForm, recForm)) continue;

    const recTokens = recordMatchTokens(rec);
    let score = 0;
    if (rec.normalizedName === ingTokens[0]) score = 100;
    else if (ingTokens.some((t) => recTokens.includes(t))) score = 80;
    if (score === 0) continue;

    if (isRecordAuthorisedForCalculation(rec)) {
      if (!bestAuth || score > bestAuth.score) bestAuth = { rec, score };
    } else if (!bestPending || score > bestPending.score) {
      bestPending = { rec, score };
    }
  }

  if (bestAuth) return { record: bestAuth.rec, authorisationBlocked: false };
  if (bestPending) return { record: bestPending.rec, authorisationBlocked: true };
  return { record: null, authorisationBlocked: false };
}

export function computeAutoMappings(
  ingredientNames: string[],
  store: NutritionDatasetStore,
  preferredState: FoodPhysicalState = 'raw',
): AutoMapResult {
  const mapped: IngredientNutritionMapping[] = [];
  const unmatched: string[] = [];
  const skippedExisting: string[] = [];
  const matchedPendingPermission: AutoMapResult['matchedPendingPermission'] = [];

  for (const rawName of ingredientNames) {
    const norm = normalizeIngredientName(rawName);
    if (store.mappings[norm]) {
      skippedExisting.push(norm);
      continue;
    }
    const { record, authorisationBlocked } = findMatchingNutritionRecord(rawName, store.records, preferredState);
    if (!record) {
      unmatched.push(rawName);
      continue;
    }
    if (authorisationBlocked) {
      matchedPendingPermission.push({
        ingredientNormalizedName: norm,
        foodCode: record.foodCode,
        name: record.name,
      });
      continue;
    }
    mapped.push({
      ingredientNormalizedName: norm,
      nutritionRecordId: record.id,
      foodCode: record.foodCode,
      preferredState,
      mappedBy: 'auto',
      mappedAt: nowIso(),
    });
  }

  return { mapped, unmatched, skippedExisting, matchedPendingPermission };
}

/* --- Summary Metrics --- */

export function computeNutritionDatasetSummary(
  store: NutritionDatasetStore,
  trackedIngredientNames: string[] = [],
): NutritionDatasetSummary {
  const byCategory: Record<NutritionFoodCategory, number> = {
    vegetable: 0,
    grain: 0,
    millet: 0,
    pulse: 0,
    dairy: 0,
    egg: 0,
    meat: 0,
    fish: 0,
    oil_fat: 0,
    nut_seed: 0,
    spice_condiment: 0,
    other: 0,
  };
  const byState: Record<FoodPhysicalState, number> = { raw: 0, cooked: 0 };

  let authorisedAndVerified = 0;
  let pendingPermission = 0;
  let pendingReview = 0;
  let restricted = 0;
  let rejected = 0;

  const byId = new Map<string, NutritionDatasetRecord>();
  for (const r of store.records) {
    byId.set(r.id, r);
    byCategory[r.category] += 1;
    byState[r.state] += 1;
    if (isRecordAuthorisedForCalculation(r)) authorisedAndVerified += 1;
    if (r.sourcePermission === 'pending_permission') pendingPermission += 1;
    if (r.sourcePermission === 'restricted') restricted += 1;
    if (r.verificationStatus === 'pending_review') pendingReview += 1;
    if (r.verificationStatus === 'rejected') rejected += 1;
  }

  const mappings = Object.values(store.mappings);
  const authorisedMappedCount = mappings.filter((m) => isRecordAuthorisedForCalculation(byId.get(m.nutritionRecordId))).length;
  const unmappedIngredientNames = trackedIngredientNames.filter(
    (name) => !store.mappings[normalizeIngredientName(name)],
  );

  return {
    totalRecords: store.records.length,
    authorisedAndVerified,
    pendingPermission,
    pendingReview,
    restricted,
    rejected,
    byCategory,
    byState,
    mappedIngredientCount: mappings.length,
    authorisedMappedCount,
    unmappedIngredientNames,
  };
}

/* --- Swappable Repository Interface (local dev storage now, Supabase later) --- */

export interface NutritionDatasetRepository {
  readonly mode: 'local-dev' | 'supabase';
  load(): NutritionDatasetStore;
  listRecords(): Promise<NutritionDatasetRecord[]>;
  createRecord(input: NutritionRecordInput): Promise<NutritionDatasetRecord>;
  updateRecord(id: string, patch: Partial<NutritionRecordInput>): Promise<NutritionDatasetRecord>;
  importRecords(rows: NutritionRecordInput[]): Promise<NutritionImportResult>;
  removeRecord(id: string): Promise<void>;
  setMapping(ingredientName: string, recordId: string | null, preferredState?: FoodPhysicalState, mappedBy?: 'auto' | 'manual'): Promise<NutritionDatasetStore>;
  applyAutoMappings(ingredientNames: string[], preferredState?: FoodPhysicalState): Promise<AutoMapResult>;
  clearAll(): Promise<void>;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function createLocalNutritionRepository(
  storage: StorageLike | null = getDefaultStorage(),
): NutritionDatasetRepository {
  let memory: NutritionDatasetStore | null = null;

  const read = (): NutritionDatasetStore => {
    if (storage) {
      try {
        const raw = storage.getItem(STORAGE_KEY_NUTRITION_DATASET);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<NutritionDatasetStore>;
          if (Array.isArray(parsed.records) && parsed.mappings && typeof parsed.mappings === 'object') {
            return {
              schemaVersion: 1,
              records: parsed.records,
              mappings: parsed.mappings,
            };
          }
        }
      } catch {
        /* fall through to empty store */
      }
      return createEmptyNutritionStore();
    }
    if (!memory) memory = createEmptyNutritionStore();
    return {
      schemaVersion: 1,
      records: [...memory.records],
      mappings: { ...memory.mappings },
    };
  };

  const write = (store: NutritionDatasetStore): void => {
    memory = {
      schemaVersion: 1,
      records: [...store.records],
      mappings: { ...store.mappings },
    };
    if (storage) {
      try {
        storage.setItem(STORAGE_KEY_NUTRITION_DATASET, JSON.stringify(store));
      } catch {
        /* ignore quota / private mode errors */
      }
    }
  };

  const buildRecord = (input: NutritionRecordInput, existing: NutritionDatasetRecord[]): NutritionDatasetRecord => {
    const check = validateNutritionRecordInput(input);
    if (!check.valid) throw new Error(check.errors.join(' '));

    const normCode = normalizeFoodCode(input.foodCode);
    const normName = normalizeIngredientName(input.name);
    if (existing.some((r) => normalizeFoodCode(r.foodCode) === normCode)) {
      throw new Error(`Food code "${input.foodCode.trim()}" already exists in the nutrition dataset.`);
    }
    if (existing.some((r) => r.normalizedName === normName && r.state === input.state)) {
      throw new Error(`"${input.name.trim()}" (${input.state}) already exists in the nutrition dataset.`);
    }

    const ts = nowIso();
    const verificationStatus: NutritionVerificationStatus = input.verificationStatus ?? 'pending_review';
    const sourcePermission: SourcePermissionStatus = input.sourcePermission ?? 'pending_permission';

    return {
      id: makeId(),
      foodCode: input.foodCode.trim(),
      name: input.name.trim(),
      normalizedName: normName,
      alternativeNames: cleanStringList(input.alternativeNames),
      localNames: cleanStringList(input.localNames),
      category: input.category,
      state: input.state,
      ediblePortionBasis:
        input.ediblePortionBasis !== null && input.ediblePortionBasis !== undefined
          ? Math.round(input.ediblePortionBasis * 10000) / 10000
          : null,
      yieldFactorToCooked:
        input.yieldFactorToCooked !== null && input.yieldFactorToCooked !== undefined
          ? Math.round(input.yieldFactorToCooked * 1000) / 1000
          : null,
      proteinPer100g: input.proteinPer100g ?? null,
      ironPer100g: input.ironPer100g ?? null,
      fibrePer100g: input.fibrePer100g ?? null,
      energyKcalPer100g: input.energyKcalPer100g ?? null,
      isComplementaryProtein: input.isComplementaryProtein ?? isComplementaryCategory(input.category),
      sourceCitation: (input.sourceCitation ?? '').trim(),
      sourcePermission,
      verificationStatus,
      notes: (input.notes ?? '').trim(),
      createdAt: ts,
      updatedAt: ts,
      verifiedAt: verificationStatus === 'verified' ? ts : null,
    };
  };

  return {
    mode: 'local-dev',

    load() {
      return read();
    },

    async listRecords() {
      return read().records;
    },

    async createRecord(input) {
      const store = read();
      const record = buildRecord(input, store.records);
      write({ ...store, records: [record, ...store.records] });
      return record;
    },

    async updateRecord(id, patch) {
      const store = read();
      const idx = store.records.findIndex((r) => r.id === id);
      if (idx === -1) throw new Error('Nutrition dataset record not found.');
      const current = store.records[idx];
      const mergedInput: NutritionRecordInput = {
        foodCode: patch.foodCode ?? current.foodCode,
        name: patch.name ?? current.name,
        alternativeNames: patch.alternativeNames ?? current.alternativeNames,
        localNames: patch.localNames ?? current.localNames,
        category: patch.category ?? current.category,
        state: patch.state ?? current.state,
        ediblePortionBasis: patch.ediblePortionBasis !== undefined ? patch.ediblePortionBasis : current.ediblePortionBasis,
        yieldFactorToCooked: patch.yieldFactorToCooked !== undefined ? patch.yieldFactorToCooked : current.yieldFactorToCooked,
        proteinPer100g: patch.proteinPer100g !== undefined ? patch.proteinPer100g : current.proteinPer100g,
        ironPer100g: patch.ironPer100g !== undefined ? patch.ironPer100g : current.ironPer100g,
        fibrePer100g: patch.fibrePer100g !== undefined ? patch.fibrePer100g : current.fibrePer100g,
        energyKcalPer100g: patch.energyKcalPer100g !== undefined ? patch.energyKcalPer100g : current.energyKcalPer100g,
        isComplementaryProtein: patch.isComplementaryProtein ?? current.isComplementaryProtein,
        sourceCitation: patch.sourceCitation ?? current.sourceCitation,
        sourcePermission: patch.sourcePermission ?? current.sourcePermission,
        verificationStatus: patch.verificationStatus ?? current.verificationStatus,
        notes: patch.notes ?? current.notes,
      };
      const others = store.records.filter((r) => r.id !== id);
      const check = validateNutritionRecordInput(mergedInput);
      if (!check.valid) throw new Error(check.errors.join(' '));
      const normCode = normalizeFoodCode(mergedInput.foodCode);
      const normName = normalizeIngredientName(mergedInput.name);
      if (others.some((r) => normalizeFoodCode(r.foodCode) === normCode)) {
        throw new Error(`Food code "${mergedInput.foodCode.trim()}" already exists.`);
      }
      if (others.some((r) => r.normalizedName === normName && r.state === mergedInput.state)) {
        throw new Error(`"${mergedInput.name.trim()}" (${mergedInput.state}) already exists.`);
      }

      const ts = nowIso();
      const updated: NutritionDatasetRecord = {
        ...current,
        foodCode: mergedInput.foodCode.trim(),
        name: mergedInput.name.trim(),
        normalizedName: normName,
        alternativeNames: cleanStringList(mergedInput.alternativeNames),
        localNames: cleanStringList(mergedInput.localNames),
        category: mergedInput.category,
        state: mergedInput.state,
        ediblePortionBasis:
          mergedInput.ediblePortionBasis !== null && mergedInput.ediblePortionBasis !== undefined
            ? Math.round(mergedInput.ediblePortionBasis * 10000) / 10000
            : null,
        yieldFactorToCooked:
          mergedInput.yieldFactorToCooked !== null && mergedInput.yieldFactorToCooked !== undefined
            ? Math.round(mergedInput.yieldFactorToCooked * 1000) / 1000
            : null,
        proteinPer100g: mergedInput.proteinPer100g ?? null,
        ironPer100g: mergedInput.ironPer100g ?? null,
        fibrePer100g: mergedInput.fibrePer100g ?? null,
        energyKcalPer100g: mergedInput.energyKcalPer100g ?? null,
        isComplementaryProtein: Boolean(mergedInput.isComplementaryProtein),
        sourceCitation: (mergedInput.sourceCitation ?? '').trim(),
        sourcePermission: mergedInput.sourcePermission ?? current.sourcePermission,
        verificationStatus: mergedInput.verificationStatus ?? current.verificationStatus,
        notes: (mergedInput.notes ?? '').trim(),
        updatedAt: ts,
        verifiedAt:
          (mergedInput.verificationStatus ?? current.verificationStatus) === 'verified'
            ? current.verifiedAt ?? ts
            : null,
      };
      const nextRecords = [...store.records];
      nextRecords[idx] = updated;
      write({ ...store, records: nextRecords });
      return updated;
    },

    async importRecords(rows) {
      const store = read();
      const working = [...store.records];
      const added: NutritionDatasetRecord[] = [];
      const skippedDuplicates: NutritionImportResult['skippedDuplicates'] = [];
      const failed: NutritionImportResult['failed'] = [];

      for (const row of rows) {
        const normCode = normalizeFoodCode(row.foodCode);
        const normName = normalizeIngredientName(row.name);
        if (working.some((r) => normalizeFoodCode(r.foodCode) === normCode)) {
          skippedDuplicates.push({ foodCode: row.foodCode, name: row.name, reason: 'Duplicate food_code already stored.' });
          continue;
        }
        if (working.some((r) => r.normalizedName === normName && r.state === row.state)) {
          skippedDuplicates.push({ foodCode: row.foodCode, name: row.name, reason: `Duplicate ingredient + state (${row.state}).` });
          continue;
        }
        try {
          const rec = buildRecord(row, working);
          added.push(rec);
          working.unshift(rec);
        } catch (err) {
          failed.push({
            foodCode: row.foodCode,
            name: row.name,
            reason: err instanceof Error ? err.message : 'Invalid row.',
          });
        }
      }

      if (added.length > 0) {
        write({ ...store, records: working });
      }
      return { added, skippedDuplicates, failed };
    },

    async removeRecord(id) {
      const store = read();
      const nextRecords = store.records.filter((r) => r.id !== id);
      const nextMappings: Record<string, IngredientNutritionMapping> = {};
      for (const [k, m] of Object.entries(store.mappings)) {
        if (m.nutritionRecordId !== id) nextMappings[k] = m;
      }
      write({ ...store, records: nextRecords, mappings: nextMappings });
    },

    async setMapping(ingredientName, recordId, preferredState = 'raw', mappedBy = 'manual') {
      const store = read();
      const norm = normalizeIngredientName(ingredientName);
      const nextMappings = { ...store.mappings };
      if (!recordId) {
        delete nextMappings[norm];
        const next = { ...store, mappings: nextMappings };
        write(next);
        return next;
      }
      const rec = store.records.find((r) => r.id === recordId);
      if (!rec) throw new Error('Referenced nutrition dataset record not found.');
      nextMappings[norm] = {
        ingredientNormalizedName: norm,
        nutritionRecordId: rec.id,
        foodCode: rec.foodCode,
        preferredState,
        mappedBy,
        mappedAt: nowIso(),
      };
      const next = { ...store, mappings: nextMappings };
      write(next);
      return next;
    },

    async applyAutoMappings(ingredientNames, preferredState = 'raw') {
      const store = read();
      const result = computeAutoMappings(ingredientNames, store, preferredState);
      if (result.mapped.length > 0) {
        const nextMappings = { ...store.mappings };
        for (const m of result.mapped) {
          nextMappings[m.ingredientNormalizedName] = m;
        }
        write({ ...store, mappings: nextMappings });
      }
      return result;
    },

    async clearAll() {
      write(createEmptyNutritionStore());
    },
  };
}

/** Shared default repository instance (local dev storage until Supabase migration is approved). */
export const nutritionDatasetRepository: NutritionDatasetRepository = createLocalNutritionRepository();

/** Convenience synchronous snapshot loader matching existing local store helpers. */
export function loadNutritionDatasetStore(
  storage: StorageLike | null = getDefaultStorage(),
): NutritionDatasetStore {
  return createLocalNutritionRepository(storage).load();
}

export function resolveMappedNutritionRecord(
  ingredientNormalizedName: string,
  store: NutritionDatasetStore | null | undefined,
): NutritionDatasetRecord | null {
  if (!store) return null;
  const mapping = store.mappings[ingredientNormalizedName];
  if (!mapping) return null;
  return store.records.find((r) => r.id === mapping.nutritionRecordId) ?? null;
}

/**
 * Exports ONLY authorised & verified dataset records as normalized nutrition
 * lookup objects (strictly separate from allergens & compatibility profiles).
 */
export function getAuthorisedNutritionLookup(
  store: NutritionDatasetStore | null | undefined,
): Record<string, NutritionDatasetRecord> {
  if (!store) return {};
  const byId = new Map(store.records.map((r) => [r.id, r]));
  const out: Record<string, NutritionDatasetRecord> = {};
  for (const [normName, mapping] of Object.entries(store.mappings)) {
    const rec = byId.get(mapping.nutritionRecordId);
    if (rec && isRecordAuthorisedForCalculation(rec)) {
      out[normName] = rec;
    }
  }
  return out;
}
