/*
 * Round 3 Module 2: Nutrition-First Smart Ingredient Substitution Engine.
 *
 * Mandatory recommendation rules (ALL 5 must pass):
 *   1. Resulting dish/meal has a STRICTLY HIGHER Poshan Score (using the
 *      existing Poshan Score v3 `scoreOf` formula).
 *   2. Total recipe cost is STRICTLY LOWER.
 *   3. Sufficient stock is available for the scaled serving quantity.
 *   4. Recipe compatibility, dietary restrictions, and verified allergen
 *      requirements are satisfied.
 *   5. Nutritional comparison is supported by verified data (with source ref).
 *
 * Honesty & safety guarantees:
 * - Never fabricates nutritional values, allergen-free claims, or market prices.
 * - Never deducts inventory stock automatically.
 * - Never permanently modifies the original recipe.
 * - Keeps the existing dish-level menu optimiser (`optimise`) untouched.
 */

import {
  buildSubstitutionContext,
  getEffectivePrice,
  normalizeIngredientName,
  round2,
  type IngredientRecord,
  type PriceDataSource,
  type SubstitutionIngredientContext,
} from '@/lib/ingredients';
import {
  scoreOf,
  type Dish,
  type MealRole,
  type Profile,
  type WeightSet,
} from '@/lib/scoring';
import {
  CANONICAL_MENU_SPECS,
  calculateCentralizedRecipeCostWithMarketRefs,
  type RecipeQuantityUnit,
} from '@/lib/nutritionCostService';
import {
  applyMarketRefToIngredients,
  type MarketPriceStore,
} from '@/lib/marketPrices';
import {
  isRecordAuthorisedForCalculation,
  type NutritionDatasetStore,
} from '@/lib/nutritionDataset';

export type DietaryTag = 'veg' | 'vegan' | 'egg' | 'non_veg';
export type DietaryRequirement = 'veg' | 'vegan' | 'any';
export type VerificationStatus = 'unverified' | 'verified';
export type AllergenStatus = 'pending_verification' | 'unknown' | 'verified';

export interface VerifiedIngredientNutrition {
  normalizedName: string;
  proteinPer100g: number | null;
  ironPer100g: number | null;
  fibrePer100g: number | null;
  /** True if legume, pulse, milk, or egg (Poshan Score v3 0.83 factor rule). */
  complement: boolean;
  status: VerificationStatus;
  sourceRef: string;
  verifiedAt: string | null;
}

export interface IngredientCompatibilityProfile {
  normalizedName: string;
  /** Culinary roles this ingredient can fulfil, e.g. 'sambar_base', 'chutney_base'. */
  compatibleRoles: string[];
  dietaryTags: DietaryTag[];
  allergenStatus: AllergenStatus;
  allergens: string[];
  notes?: string;
}

export interface RecipeBaseNutrition {
  protein: number;
  iron: number;
  fibre: number;
  complement: boolean;
  sourceRef: string;
  status: VerificationStatus;
  verifiedAt: string | null;
}

export interface RecipeIngredientLine {
  normalizedName: string;
  displayName: string;
  qtyPerServingKg: number;
  qtyUnit?: RecipeQuantityUnit;
  qtyInUnit?: number;
  roleTag: string;
}

export interface SubstitutionRecipe {
  id: string;
  dishId: string;
  dishName: string;
  dishRole: MealRole;
  dietaryRequirement: DietaryRequirement;
  /** Lower-cased allergen names prohibited in this recipe. */
  restrictedAllergens: string[];
  defaultServingsPerDay: number;
  servingDaysPerWeek: number;
  otherCostPerServing: number;
  /** Null until verified base-dish nutrition (excluding target line) is provided. */
  otherNutritionPerServing: RecipeBaseNutrition | null;
  lines: RecipeIngredientLine[];
}

export interface WeekPeriod {
  startDate: string;
  endDate: string;
  label: string;
}

export interface SubstitutionChecks {
  higherPoshanScore: boolean;
  strictlyLowerCost: boolean;
  sufficientStock: boolean;
  compatibleAndAllergenSafe: boolean;
  verifiedNutrition: boolean;
}

export interface NutritionComparison {
  origProteinPer100g: number;
  altProteinPer100g: number;
  proteinDeltaPer100g: number;
  origIronPer100g: number;
  altIronPer100g: number;
  ironDeltaPer100g: number;
  origFibrePer100g: number;
  altFibrePer100g: number;
  fibreDeltaPer100g: number;
  origDishProteinG: number;
  altDishProteinG: number;
  origDishIronMg: number;
  altDishIronMg: number;
  origDishFibreG: number;
  altDishFibreG: number;
}

export interface EvaluatedCandidate {
  ingredient: SubstitutionIngredientContext;
  originalQtyKg: number;
  replacementQtyKg: number;
  originalLineCost: number | null;
  replacementLineCost: number | null;
  originalCostPerServing: number | null;
  replacementCostPerServing: number | null;
  originalRecipeCostTotal: number | null;
  replacementRecipeCostTotal: number | null;
  costSavingsTotal: number | null;
  costSavingsPct: number | null;
  estimatedWeeklySavings: number | null;
  originalPoshanScore: number | null;
  alternativePoshanScore: number | null;
  scoreDelta: number | null;
  nutritionComparison: NutritionComparison | null;
  checks: SubstitutionChecks;
  blockingReasons: string[];
  eligible: boolean;
  approvalBlocked: boolean;
  rankScore: number;
  recommendationReason: string;
  validityPeriod: WeekPeriod;
  dataSourceSummary: PriceDataSource;
}

export interface SubstitutionEvaluation {
  originalIngredient: SubstitutionIngredientContext;
  triggerReasons: string[];
  recipe: SubstitutionRecipe;
  targetLine: RecipeIngredientLine;
  servingsScaled: number;
  servingsPerWeek: number;
  weekPeriod: WeekPeriod;
  candidates: EvaluatedCandidate[];
  eligibleCandidates: EvaluatedCandidate[];
  recommended: EvaluatedCandidate | null;
}

export interface ApprovedWeeklySubstitution {
  id: string;
  recipeId: string;
  dishName: string;
  roleTag: string;
  originalNormalizedName: string;
  originalName: string;
  replacementNormalizedName: string;
  replacementName: string;
  servingsPerWeekSnapshot: number;
  originalPricePerKgSnapshot: number;
  replacementPricePerKgSnapshot: number;
  originalPoshanScoreSnapshot: number;
  alternativePoshanScoreSnapshot: number;
  scoreDeltaSnapshot: number;
  costSavingsPctSnapshot: number;
  estimatedWeeklySavingsSnapshot: number;
  validFrom: string;
  validUntil: string;
  approvedAt: string;
  approvedByEmail: string;
  reason: string;
  status: 'active' | 'needs_reevaluation' | 'undone';
  reevaluationIssues: string[];
}

export interface SubstitutionMetadataStore {
  nutrition: Record<string, VerifiedIngredientNutrition>;
  compatibility: Record<string, IngredientCompatibilityProfile>;
  recipes: SubstitutionRecipe[];
  approvals: ApprovedWeeklySubstitution[];
}

export const STORAGE_KEY_SUBSTITUTIONS = 'poshanplate2.substitutions.v1';

export const ROLE_TAG_LABELS: Record<string, string> = {
  sambar_base: 'Sambar / Dal base',
  gravy_base: 'Tangy gravy / Curry base',
  chutney_base: 'Chutney / Protein garnish',
  flour_base: 'Flour / Millet base',
  grain_base: 'Rice / Grain base',
  fat_base: 'Cooking oil / Fat',
  spice_aromatic: 'Spice / Aromatic',
};

export function getCurrentWeekPeriod(now: Date = new Date()): WeekPeriod {
  const utc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = utc.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(utc);
  monday.setUTCDate(utc.getUTCDate() + diffToMonday);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const fmtIso = (d: Date) => d.toISOString().slice(0, 10);
  const fmtHuman = (d: Date) =>
    d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

  return {
    startDate: fmtIso(monday),
    endDate: fmtIso(sunday),
    label: `${fmtHuman(monday)} – ${fmtHuman(sunday)} ${sunday.getUTCFullYear()}`,
  };
}

/**
 * Default draft recipe mappings linking existing menu dishes to Module 1
 * ingredient names.
 *
 * Honesty note: `otherNutritionPerServing` intentionally starts as `null`
 * (pending verification) so no unverified scores are ever fabricated.
 */
export function createDefaultRecipes(): SubstitutionRecipe[] {
  const sambar = CANONICAL_MENU_SPECS.sambar;
  const dosa = CANONICAL_MENU_SPECS.dosa;
  const friedrice = CANONICAL_MENU_SPECS.friedrice;
  return [
    {
      id: 'recipe-sambar',
      dishId: 'sambar',
      dishName: 'Rice + sambar meals',
      dishRole: 'meal',
      dietaryRequirement: 'veg',
      restrictedAllergens: ['peanuts'],
      defaultServingsPerDay: 200,
      servingDaysPerWeek: 6,
      otherCostPerServing: sambar.otherCostPerServing,
      otherNutritionPerServing: null,
      lines: sambar.lines.map((l) => ({
        normalizedName: l.normalizedName,
        displayName: l.displayName,
        qtyPerServingKg: l.qtyPerServingKg,
        qtyUnit: l.qtyUnit,
        qtyInUnit: l.qtyInUnit,
        roleTag: l.roleTag,
      })),
    },
    {
      id: 'recipe-dosa',
      dishId: 'dosa',
      dishName: 'Plain dosa + chutney',
      dishRole: 'tiffin',
      dietaryRequirement: 'veg',
      restrictedAllergens: [],
      defaultServingsPerDay: 180,
      servingDaysPerWeek: 6,
      otherCostPerServing: dosa.otherCostPerServing,
      otherNutritionPerServing: null,
      lines: dosa.lines.map((l) => ({
        normalizedName: l.normalizedName,
        displayName: l.displayName,
        qtyPerServingKg: l.qtyPerServingKg,
        qtyUnit: l.qtyUnit,
        qtyInUnit: l.qtyInUnit,
        roleTag: l.roleTag,
      })),
    },
    {
      id: 'recipe-friedrice',
      dishId: 'friedrice',
      dishName: 'Veg fried rice',
      dishRole: 'meal',
      dietaryRequirement: 'veg',
      restrictedAllergens: ['peanuts'],
      defaultServingsPerDay: 150,
      servingDaysPerWeek: 5,
      otherCostPerServing: friedrice.otherCostPerServing,
      otherNutritionPerServing: null,
      lines: friedrice.lines.map((l) => ({
        normalizedName: l.normalizedName,
        displayName: l.displayName,
        qtyPerServingKg: l.qtyPerServingKg,
        qtyUnit: l.qtyUnit,
        qtyInUnit: l.qtyInUnit,
        roleTag: l.roleTag,
      })),
    },
  ];
}

export function createDefaultCompatibilityProfiles(): Record<string, IngredientCompatibilityProfile> {
  return {
    'toor dal': {
      normalizedName: 'toor dal',
      compatibleRoles: ['sambar_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'pending_verification',
      allergens: [],
    },
    'horse gram (hurali)': {
      normalizedName: 'horse gram (hurali)',
      compatibleRoles: ['sambar_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'pending_verification',
      allergens: [],
    },
    'whole green moong': {
      normalizedName: 'whole green moong',
      compatibleRoles: ['sambar_base', 'chutney_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'pending_verification',
      allergens: [],
    },
    'tomato (hybrid)': {
      normalizedName: 'tomato (hybrid)',
      compatibleRoles: ['gravy_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'pending_verification',
      allergens: [],
    },
    'groundnut (peanuts)': {
      normalizedName: 'groundnut (peanuts)',
      compatibleRoles: ['chutney_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: ['peanuts'],
      notes: 'Known peanut allergen.',
    },
    'ragi flour (finger millet)': {
      normalizedName: 'ragi flour (finger millet)',
      compatibleRoles: ['flour_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'pending_verification',
      allergens: [],
    },
    'sona masoori rice': {
      normalizedName: 'sona masoori rice',
      compatibleRoles: ['grain_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'pending_verification',
      allergens: [],
    },
    'cooking oil (refined sunflower)': {
      normalizedName: 'cooking oil (refined sunflower)',
      compatibleRoles: ['fat_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'unknown',
      allergens: [],
    },
  };
}

export function createInitialMetadataStore(): SubstitutionMetadataStore {
  return {
    nutrition: {},
    compatibility: createDefaultCompatibilityProfiles(),
    recipes: createDefaultRecipes(),
    approvals: [],
  };
}

export function isNutritionVerified(n: VerifiedIngredientNutrition | undefined): n is VerifiedIngredientNutrition {
  return Boolean(
    n &&
      n.status === 'verified' &&
      n.sourceRef.trim().length > 0 &&
      n.proteinPer100g !== null &&
      Number.isFinite(n.proteinPer100g) &&
      n.proteinPer100g >= 0 &&
      n.ironPer100g !== null &&
      Number.isFinite(n.ironPer100g) &&
      n.ironPer100g >= 0 &&
      n.fibrePer100g !== null &&
      Number.isFinite(n.fibrePer100g) &&
      n.fibrePer100g >= 0,
  );
}

/**
 * Merges ONLY authorised & verified records from the centralized
 * NutritionDatasetStore into a substitution metadata view without mutating
 * localStorage or touching allergen/compatibility verification profiles.
 */
export function mergeAuthorisedDatasetNutrition(
  metadata: SubstitutionMetadataStore,
  nutritionStore: NutritionDatasetStore | null | undefined,
  expectedState: 'raw' | 'cooked' = 'raw',
): SubstitutionMetadataStore {
  if (!nutritionStore) return metadata;
  const byId = new Map(nutritionStore.records.map((r) => [r.id, r]));
  const mergedNutrition: Record<string, VerifiedIngredientNutrition> = { ...metadata.nutrition };

  for (const [normName, mapping] of Object.entries(nutritionStore.mappings)) {
    const rec = byId.get(mapping.nutritionRecordId);
    if (!rec || !isRecordAuthorisedForCalculation(rec)) continue;
    // Never silently mix raw and cooked composition bases without a documented yield factor
    let stateMultiplier = 1;
    if (rec.state !== expectedState) {
      if (rec.yieldFactorToCooked === null || rec.yieldFactorToCooked <= 0) continue;
      stateMultiplier = expectedState === 'raw' && rec.state === 'cooked'
        ? rec.yieldFactorToCooked
        : 1 / rec.yieldFactorToCooked;
    }
    const ep = rec.ediblePortionBasis ?? 1;
    const factor = ep * stateMultiplier;
    mergedNutrition[normName] = {
      normalizedName: normName,
      proteinPer100g: round2(rec.proteinPer100g! * factor),
      ironPer100g: round2(rec.ironPer100g! * factor),
      fibrePer100g: round2(rec.fibrePer100g! * factor),
      complement: rec.isComplementaryProtein,
      status: 'verified',
      sourceRef: rec.foodCode ? `${rec.foodCode} · ${rec.sourceCitation}` : rec.sourceCitation,
      verifiedAt: rec.verifiedAt,
    };
  }

  return {
    ...metadata,
    nutrition: mergedNutrition,
  };
}

export function isBaseNutritionVerified(b: RecipeBaseNutrition | null | undefined): b is RecipeBaseNutrition {
  return Boolean(
    b &&
      b.status === 'verified' &&
      b.sourceRef.trim().length > 0 &&
      Number.isFinite(b.protein) &&
      b.protein >= 0 &&
      Number.isFinite(b.iron) &&
      b.iron >= 0 &&
      Number.isFinite(b.fibre) &&
      b.fibre >= 0,
  );
}

export function getAlertIngredients(items: IngredientRecord[]): SubstitutionIngredientContext[] {
  return buildSubstitutionContext(items).filter((c) => c.isPriceSpike || c.isLowStock);
}

function buildTriggerReasons(ctx: SubstitutionIngredientContext): string[] {
  const reasons: string[] = [];
  if (ctx.isPriceSpike && ctx.priceChangePct !== null) {
    reasons.push(`Price spike +${Math.round(ctx.priceChangePct)}%`);
  }
  if (ctx.isLowStock) {
    reasons.push(`Low stock (${ctx.stockKg}/${ctx.weeklyRequiredKg} kg, short ${ctx.shortageKg} kg)`);
  }
  if (reasons.length === 0) {
    reasons.push('Manual review');
  }
  return reasons;
}

function checkDietaryMatch(req: DietaryRequirement, tags: DietaryTag[]): boolean {
  if (req === 'any') return true;
  if (req === 'vegan') return tags.includes('vegan');
  return tags.includes('veg') || tags.includes('vegan');
}

function buildDishFromIngredient(
  recipe: SubstitutionRecipe,
  base: RecipeBaseNutrition,
  nutr: VerifiedIngredientNutrition,
  qtyPerServingKg: number,
  costPerServing: number,
): Dish {
  const factor = (qtyPerServingKg * 1000) / 100; // kg -> 100g units
  return {
    id: recipe.dishId,
    name: recipe.dishName,
    role: recipe.dishRole,
    protein: base.protein + (nutr.proteinPer100g ?? 0) * factor,
    iron: base.iron + (nutr.ironPer100g ?? 0) * factor,
    fibre: base.fibre + (nutr.fibrePer100g ?? 0) * factor,
    cost: costPerServing,
    complement: base.complement || nutr.complement,
    tag: 'A', // Verified nutrition data supplied with source citation
    bank: false,
  };
}

export interface EvaluateOptions {
  ingredients: IngredientRecord[];
  originalNormalizedName: string;
  recipe: SubstitutionRecipe;
  metadata: SubstitutionMetadataStore;
  profile: Profile;
  weights: WeightSet;
  servingsScaled: number;
  now?: Date;
  marketStore?: MarketPriceStore | null;
}

/**
 * Evaluates all candidate ingredient substitutions for a recipe line against
 * ALL 5 mandatory nutrition-first conditions.
 */
export function evaluateSubstitutions(opts: EvaluateOptions): SubstitutionEvaluation | null {
  const {
    ingredients,
    originalNormalizedName,
    recipe,
    metadata,
    profile,
    weights,
    servingsScaled,
    now = new Date(),
    marketStore = null,
  } = opts;

  const effectiveIngredients = marketStore
    ? applyMarketRefToIngredients(ingredients, marketStore).updatedIngredients
    : ingredients;
  const contexts = buildSubstitutionContext(effectiveIngredients);
  const origCtx = contexts.find((c) => c.normalizedName === originalNormalizedName);
  const targetLine = recipe.lines.find((l) => l.normalizedName === originalNormalizedName);
  if (!origCtx || !targetLine) return null;

  const safeServings = Math.max(1, Math.round(servingsScaled || recipe.defaultServingsPerDay));
  const servingsPerWeek = Math.max(1, Math.round(recipe.defaultServingsPerDay * recipe.servingDaysPerWeek));
  const weekPeriod = getCurrentWeekPeriod(now);

  // Centralized full-recipe cost calculation across ALL lines (fixes double-counting bug)
  // Priority enforced inside cost service: canteen purchase > wholesale ref > retail ref
  const origFullCost = calculateCentralizedRecipeCostWithMarketRefs(
    recipe.lines.map((l) => ({
      normalizedName: l.normalizedName,
      qtyPerServingKg: l.qtyPerServingKg,
      qtyUnit: l.qtyUnit,
      qtyInUnit: l.qtyInUnit,
    })),
    recipe.otherCostPerServing,
    effectiveIngredients,
    safeServings,
    marketStore,
  );
  const origCostPerServing = origFullCost.costPerServing;
  const origRecipeCostTotal = origFullCost.totalRecipeCost;

  const origRecord = effectiveIngredients.find((i) => i.normalizedName === originalNormalizedName);
  const origLineCosted = origFullCost.lines.find((l) => l.normalizedName === originalNormalizedName);
  const origPrice =
    origLineCosted?.unitPricePerKg ??
    (origRecord ? getEffectivePrice(origRecord).pricePerKg : null);
  const origQtyKg = origLineCosted?.requiredQtyKg ?? round2(targetLine.qtyPerServingKg * safeServings);
  const origLineCost =
    origLineCosted?.lineCost ?? (origPrice !== null ? round2(origPrice * origQtyKg) : null);

  const origNutr = metadata.nutrition[originalNormalizedName];
  const origNutrOk = isNutritionVerified(origNutr);
  const baseNutrOk = isBaseNutritionVerified(recipe.otherNutritionPerServing);

  const originalPoshanScore =
    origNutrOk && baseNutrOk && origCostPerServing !== null
      ? scoreOf(
          buildDishFromIngredient(
            recipe,
            recipe.otherNutritionPerServing!,
            origNutr,
            targetLine.qtyPerServingKg,
            origCostPerServing,
          ),
          profile,
          weights,
        )
      : null;

  const candidates: EvaluatedCandidate[] = contexts
    .filter((c) => c.normalizedName !== originalNormalizedName)
    .map((cand) => {
      const blockingReasons: string[] = [];

      // Full-recipe cost with ONLY the target line swapped to candidate
      const candLines = recipe.lines.map((l) =>
        l.normalizedName === originalNormalizedName
          ? {
              normalizedName: cand.normalizedName,
              qtyPerServingKg: l.qtyPerServingKg,
              qtyUnit: l.qtyUnit,
              qtyInUnit: l.qtyInUnit,
            }
          : {
              normalizedName: l.normalizedName,
              qtyPerServingKg: l.qtyPerServingKg,
              qtyUnit: l.qtyUnit,
              qtyInUnit: l.qtyInUnit,
            },
      );
      const candFullCost = calculateCentralizedRecipeCostWithMarketRefs(
        candLines,
        recipe.otherCostPerServing,
        effectiveIngredients,
        safeServings,
        marketStore,
      );
      const replacementCostPerServing = candFullCost.costPerServing;
      const replacementRecipeCostTotal = candFullCost.totalRecipeCost;

      const candRecord = effectiveIngredients.find((i) => i.normalizedName === cand.normalizedName);
      const candLineCosted = candFullCost.lines.find((l) => l.normalizedName === cand.normalizedName);
      const candPrice =
        candLineCosted?.unitPricePerKg ??
        (candRecord ? getEffectivePrice(candRecord).pricePerKg : null);
      const replacementQtyKg =
        candLineCosted?.requiredQtyKg ?? round2(targetLine.qtyPerServingKg * safeServings);
      const replacementLineCost =
        candLineCosted?.lineCost ?? (candPrice !== null ? round2(candPrice * replacementQtyKg) : null);

      const preciseOrigTotal = origFullCost.preciseTotalRecipeCost ?? origRecipeCostTotal;
      const preciseCandTotal = candFullCost.preciseTotalRecipeCost ?? replacementRecipeCostTotal;
      const preciseOrigPerSrv = origFullCost.preciseCostPerServing ?? origCostPerServing;
      const preciseCandPerSrv = candFullCost.preciseCostPerServing ?? replacementCostPerServing;
      const preciseOrigLine = origLineCosted?.preciseLineCost ?? origLineCost;
      const preciseCandLine = candLineCosted?.preciseLineCost ?? replacementLineCost;

      const costSavingsTotal =
        preciseOrigTotal !== null && preciseCandTotal !== null
          ? round2(preciseOrigTotal - preciseCandTotal)
          : preciseOrigLine !== null && preciseCandLine !== null
            ? round2(preciseOrigLine - preciseCandLine)
            : null;
      const costSavingsPct =
        preciseOrigLine !== null && preciseCandLine !== null && preciseOrigLine > 0
          ? round2(((preciseOrigLine - preciseCandLine) / preciseOrigLine) * 100)
          : null;
      const estimatedWeeklySavings =
        preciseOrigPerSrv !== null && preciseCandPerSrv !== null
          ? round2((preciseOrigPerSrv - preciseCandPerSrv) * servingsPerWeek)
          : origPrice !== null && candPrice !== null
            ? round2((origPrice - candPrice) * targetLine.qtyPerServingKg * servingsPerWeek)
            : null;

      // Gate 2: strictly lower recipe cost
      const fullCostOk =
        origCostPerServing !== null && replacementCostPerServing !== null
          ? replacementCostPerServing < origCostPerServing - 1e-9
          : false;
      const totalCostOk =
        origRecipeCostTotal !== null && replacementRecipeCostTotal !== null
          ? replacementRecipeCostTotal < origRecipeCostTotal - 1e-9
          : false;
      const lineCostOk =
        origLineCost !== null &&
        replacementLineCost !== null &&
        replacementLineCost < origLineCost - 1e-9;
      const strictlyLowerCost = fullCostOk && totalCostOk && lineCostOk;

      if (origPrice === null || candPrice === null) {
        blockingReasons.push('Missing effective price data for cost comparison.');
      } else if (!strictlyLowerCost) {
        blockingReasons.push(
          `Total recipe cost is not strictly lower (Rs ${replacementRecipeCostTotal ?? '—'} vs Rs ${origRecipeCostTotal ?? '—'}). Only strictly cost-reducing substitutions are allowed.`,
        );
      }

      // Gate 3: sufficient stock available
      const sufficientStock = cand.stockKg >= replacementQtyKg;
      if (!sufficientStock) {
        blockingReasons.push(
          `Insufficient stock (${cand.stockKg} kg available, ${replacementQtyKg} kg needed for ${safeServings} servings).`,
        );
      }

      // Gate 4: recipe compatibility, dietary restriction & verified allergens
      const compat = metadata.compatibility[cand.normalizedName];
      let compatibleAndAllergenSafe = true;
      if (!compat) {
        compatibleAndAllergenSafe = false;
        blockingReasons.push('Missing recipe compatibility & dietary profile.');
      } else {
        if (!compat.compatibleRoles.includes(targetLine.roleTag)) {
          compatibleAndAllergenSafe = false;
          blockingReasons.push(`Not compatible with culinary role (${ROLE_TAG_LABELS[targetLine.roleTag] ?? targetLine.roleTag}).`);
        }
        if (!checkDietaryMatch(recipe.dietaryRequirement, compat.dietaryTags)) {
          compatibleAndAllergenSafe = false;
          blockingReasons.push(`Does not meet recipe dietary requirement (${recipe.dietaryRequirement}).`);
        }
        if (compat.allergenStatus !== 'verified') {
          compatibleAndAllergenSafe = false;
          blockingReasons.push('Allergen verification is pending or unknown.');
        } else {
          const hit = compat.allergens.find((a) =>
            recipe.restrictedAllergens.includes(a.trim().toLowerCase()),
          );
          if (hit) {
            compatibleAndAllergenSafe = false;
            blockingReasons.push(`Contains restricted allergen: ${hit}.`);
          }
        }
      }

      // Gate 5: verified nutritional comparison
      const candNutr = metadata.nutrition[cand.normalizedName];
      const candNutrOk = isNutritionVerified(candNutr);
      const verifiedNutrition = origNutrOk && candNutrOk && baseNutrOk;

      if (!origNutrOk) {
        blockingReasons.push(`Missing verified nutrition data for ${origCtx.name}.`);
      }
      if (!candNutrOk) {
        blockingReasons.push(`Missing verified nutrition data for ${cand.name}.`);
      }
      if (!baseNutrOk) {
        blockingReasons.push(`Missing verified base-dish nutrition for ${recipe.dishName}.`);
      }

      // Gate 1: strictly higher Poshan Score v3
      let alternativePoshanScore: number | null = null;
      let scoreDelta: number | null = null;
      let nutritionComparison: NutritionComparison | null = null;

      if (verifiedNutrition && replacementCostPerServing !== null && origCostPerServing !== null) {
        const factor = (targetLine.qtyPerServingKg * 1000) / 100;
        const origDish = buildDishFromIngredient(
          recipe,
          recipe.otherNutritionPerServing!,
          origNutr!,
          targetLine.qtyPerServingKg,
          origCostPerServing,
        );
        const altDish = buildDishFromIngredient(
          recipe,
          recipe.otherNutritionPerServing!,
          candNutr!,
          targetLine.qtyPerServingKg,
          replacementCostPerServing,
        );
        alternativePoshanScore = scoreOf(altDish, profile, weights);
        scoreDelta = originalPoshanScore !== null ? alternativePoshanScore - originalPoshanScore : null;
        nutritionComparison = {
          origProteinPer100g: origNutr!.proteinPer100g!,
          altProteinPer100g: candNutr!.proteinPer100g!,
          proteinDeltaPer100g: round2(candNutr!.proteinPer100g! - origNutr!.proteinPer100g!),
          origIronPer100g: origNutr!.ironPer100g!,
          altIronPer100g: candNutr!.ironPer100g!,
          ironDeltaPer100g: round2(candNutr!.ironPer100g! - origNutr!.ironPer100g!),
          origFibrePer100g: origNutr!.fibrePer100g!,
          altFibrePer100g: candNutr!.fibrePer100g!,
          fibreDeltaPer100g: round2(candNutr!.fibrePer100g! - origNutr!.fibrePer100g!),
          origDishProteinG: round2(origDish.protein),
          altDishProteinG: round2(altDish.protein),
          origDishIronMg: round2(origDish.iron),
          altDishIronMg: round2(altDish.iron),
          origDishFibreG: round2(origDish.fibre),
          altDishFibreG: round2(altDish.fibre),
        };
        // Avoid unused var warnings if factor is referenced directly
        void factor;
      }

      const higherPoshanScore =
        verifiedNutrition &&
        originalPoshanScore !== null &&
        alternativePoshanScore !== null &&
        alternativePoshanScore > originalPoshanScore + 1e-9;

      if (verifiedNutrition && !higherPoshanScore) {
        blockingReasons.push(
          `Poshan Score v3 does not improve (${originalPoshanScore?.toFixed(1) ?? '—'} → ${alternativePoshanScore?.toFixed(1) ?? '—'}). Nutritionally equal or inferior swaps are rejected.`,
        );
      }

      const checks: SubstitutionChecks = {
        higherPoshanScore,
        strictlyLowerCost,
        sufficientStock,
        compatibleAndAllergenSafe,
        verifiedNutrition,
      };
      const eligible =
        checks.higherPoshanScore &&
        checks.strictlyLowerCost &&
        checks.sufficientStock &&
        checks.compatibleAndAllergenSafe &&
        checks.verifiedNutrition;

      const rankScore = eligible
        ? (scoreDelta ?? 0) * 10 + Math.max(0, costSavingsPct ?? 0)
        : -1000 + Object.values(checks).filter(Boolean).length * 10;

      const recommendationReason = eligible
        ? `Higher Poshan Score v3 (+${(scoreDelta ?? 0).toFixed(1)} pts), ${costSavingsPct?.toFixed(1)}% lower ingredient cost, sufficient stock (${cand.stockKg} kg), verified nutrition & allergens, compatible with ${ROLE_TAG_LABELS[targetLine.roleTag] ?? targetLine.roleTag}.`
        : blockingReasons[0] ?? 'Does not meet all mandatory substitution conditions.';

      return {
        ingredient: cand,
        originalQtyKg: origQtyKg,
        replacementQtyKg,
        originalLineCost: origLineCost,
        replacementLineCost,
        originalCostPerServing: origCostPerServing,
        replacementCostPerServing,
        originalRecipeCostTotal: origRecipeCostTotal,
        replacementRecipeCostTotal,
        costSavingsTotal,
        costSavingsPct,
        estimatedWeeklySavings,
        originalPoshanScore,
        alternativePoshanScore,
        scoreDelta,
        nutritionComparison,
        checks,
        blockingReasons,
        eligible,
        approvalBlocked: !eligible,
        rankScore,
        recommendationReason,
        validityPeriod: weekPeriod,
        dataSourceSummary: cand.dataSource,
      };
    })
    .sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      if (a.eligible && b.eligible) return b.rankScore - a.rankScore;
      return b.rankScore - a.rankScore;
    });

  const eligibleCandidates = candidates.filter((c) => c.eligible);

  return {
    originalIngredient: origCtx,
    triggerReasons: buildTriggerReasons(origCtx),
    recipe,
    targetLine,
    servingsScaled: safeServings,
    servingsPerWeek,
    weekPeriod,
    candidates,
    eligibleCandidates,
    recommended: eligibleCandidates[0] ?? null,
  };
}

/**
 * Re-evaluates active weekly approvals against current prices, stock, and
 * verified profiles without modifying recipes or deducting stock.
 */
export function reevaluateApprovals(
  approvals: ApprovedWeeklySubstitution[],
  ingredients: IngredientRecord[],
  metadata: SubstitutionMetadataStore,
  profile: Profile,
  weights: WeightSet,
  now: Date = new Date(),
  marketStore: MarketPriceStore | null = null,
): ApprovedWeeklySubstitution[] {
  const today = now.toISOString().slice(0, 10);

  return approvals.map((approval) => {
    if (approval.status === 'undone') return approval;

    const issues: string[] = [];
    if (today > approval.validUntil) {
      issues.push(`Validity period ended on ${approval.validUntil}.`);
    }

    const recipe = metadata.recipes.find((r) => r.id === approval.recipeId);
    if (!recipe) {
      issues.push('Linked recipe mapping is no longer available.');
      return { ...approval, status: 'needs_reevaluation', reevaluationIssues: issues };
    }

    const evaluation = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: approval.originalNormalizedName,
      recipe,
      metadata,
      profile,
      weights,
      servingsScaled: approval.servingsPerWeekSnapshot,
      now,
      marketStore,
    });
    const cand = evaluation?.candidates.find(
      (c) => c.ingredient.normalizedName === approval.replacementNormalizedName,
    );
    if (!cand) {
      issues.push('Replacement ingredient is no longer in inventory.');
    } else if (!cand.eligible) {
      issues.push(...cand.blockingReasons);
    }

    return {
      ...approval,
      status: issues.length === 0 ? 'active' : 'needs_reevaluation',
      reevaluationIssues: issues,
    };
  });
}

/* --- Local development persistence (separate from Module 1 & Supabase) --- */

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

export function loadSubstitutionStore(storage: StorageLike | null = getDefaultStorage()): SubstitutionMetadataStore {
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY_SUBSTITUTIONS);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SubstitutionMetadataStore>;
        return {
          nutrition: parsed.nutrition && typeof parsed.nutrition === 'object' ? parsed.nutrition : {},
          compatibility:
            parsed.compatibility && typeof parsed.compatibility === 'object'
              ? parsed.compatibility
              : createDefaultCompatibilityProfiles(),
          recipes: Array.isArray(parsed.recipes) && parsed.recipes.length > 0 ? parsed.recipes : createDefaultRecipes(),
          approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        };
      }
    } catch {
      /* fall through to defaults */
    }
  }
  return createInitialMetadataStore();
}

export function saveSubstitutionStore(
  store: SubstitutionMetadataStore,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY_SUBSTITUTIONS, JSON.stringify(store));
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

export function createWeeklyApproval(
  evaluation: SubstitutionEvaluation,
  candidate: EvaluatedCandidate,
  approvedByEmail: string,
): ApprovedWeeklySubstitution {
  if (!candidate.eligible || candidate.approvalBlocked) {
    throw new Error(
      `Approval blocked: ${candidate.blockingReasons.join(' ') || 'Mandatory substitution conditions are not met.'}`,
    );
  }
  const origPrice = evaluation.originalIngredient.effectivePricePerKg!;
  const replPrice = candidate.ingredient.effectivePricePerKg!;
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `swap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    id,
    recipeId: evaluation.recipe.id,
    dishName: evaluation.recipe.dishName,
    roleTag: evaluation.targetLine.roleTag,
    originalNormalizedName: evaluation.originalIngredient.normalizedName,
    originalName: evaluation.originalIngredient.name,
    replacementNormalizedName: candidate.ingredient.normalizedName,
    replacementName: candidate.ingredient.name,
    servingsPerWeekSnapshot: evaluation.servingsPerWeek,
    originalPricePerKgSnapshot: origPrice,
    replacementPricePerKgSnapshot: replPrice,
    originalPoshanScoreSnapshot: candidate.originalPoshanScore!,
    alternativePoshanScoreSnapshot: candidate.alternativePoshanScore!,
    scoreDeltaSnapshot: candidate.scoreDelta!,
    costSavingsPctSnapshot: candidate.costSavingsPct!,
    estimatedWeeklySavingsSnapshot: candidate.estimatedWeeklySavings ?? 0,
    validFrom: evaluation.weekPeriod.startDate,
    validUntil: evaluation.weekPeriod.endDate,
    approvedAt: new Date().toISOString(),
    approvedByEmail,
    reason: candidate.recommendationReason,
    status: 'active',
    reevaluationIssues: [],
  };
}

export function normalizeAllergenList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => normalizeIngredientName(s))
    .filter((s) => s.length > 0);
}
