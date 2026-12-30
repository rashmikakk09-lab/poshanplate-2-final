/*
 * Phase 8A: Centralized Recipe Cost & Nutritional Calculation Services.
 *
 * Single source of truth consumed across:
 *   - Plan & Poshan Score (ScoreEngine)
 *   - Smart Ingredient Substitution Engine (substitutions.ts)
 *   - Smart Recipe Cards (smartRecipes.ts)
 *   - Voice Assistant (voiceAssistant.ts)
 *   - Monthly Impact Report (monthlyReport.ts)
 *
 * Key fixes & guarantees:
 * - Reconciles `Rice + sambar meals` (and all menu recipes) so non-itemized
 *   `otherCostPerServing` NEVER double-counts itemized ingredients like tomato
 *   or rice (`35.86 + 10.08 + 4.20 + 4.86 = Rs 55.00` at sample prices).
 * - Never treats missing prices or missing nutrient values as zero (`null` stays `null`).
 * - Strictly separates raw and cooked weights (`weightState`: 'raw' | 'cooked').
 *   Refuses cross-state calculations unless a documented `yieldFactorToCooked` exists.
 * - Uses ONLY authorised & verified records from the centralized NutritionDatasetStore.
 */

import {
  getEffectivePrice,
  round2,
  type IngredientRecord,
  type PriceBasis,
  type PriceDataSource,
} from '@/lib/ingredients';
import {
  isRecordAuthorisedForCalculation,
  resolveMappedNutritionRecord,
  type FoodPhysicalState,
  type NutritionDatasetRecord,
  type NutritionDatasetStore,
} from '@/lib/nutritionDataset';
import {
  getLatestEggReference,
  getMarketReferencesForIngredient,
  type MarketPriceStore,
  type OfficialMarketReference,
} from '@/lib/marketPrices';
import { scoreFull, type Dish, type MealRole, type Profile, type WeightSet } from '@/lib/scoring';

export type RecipeQuantityUnit = 'kg' | 'g' | 'gm' | 'ltr' | 'l' | 'ml' | 'egg' | 'dozen';

export interface CanonicalIngredientLine {
  normalizedName: string;
  displayName: string;
  qtyPerServingKg: number;
  qtyUnit?: RecipeQuantityUnit;
  qtyInUnit?: number;
  /** Physical state in which `qtyPerServingKg` is measured (raw vs cooked kept strictly separate). */
  weightState: FoodPhysicalState;
  roleTag: string;
  note?: string;
}

export interface CanonicalRecipeSpec {
  dishId: string;
  otherCostPerServing: number;
  lines: CanonicalIngredientLine[];
}

/**
 * Explicitly referenced recipe ingredients currently missing from the seeded
 * 8-item IngredientRepository (tracked honestly without fabricating prices).
 */
export const MISSING_RECIPE_INGREDIENTS: ReadonlyArray<{
  normalizedName: string;
  displayName: string;
  usedIn: string[];
}> = [
  { normalizedName: 'whole wheat flour (atta)', displayName: 'Whole wheat flour (Atta)', usedIn: ['chapati', 'menu-puri'] },
  { normalizedName: 'jowar flour (sorghum)', displayName: 'Jowar flour (Sorghum)', usedIn: ['jowar'] },
  { normalizedName: 'rajma (kidney beans)', displayName: 'Rajma (Kidney beans)', usedIn: ['rajma'] },
  { normalizedName: 'brown rice', displayName: 'Brown rice', usedIn: ['rajma'] },
  { normalizedName: 'chickpeas (kabuli/kala chana)', displayName: 'Chickpeas (Sprouted)', usedIn: ['sundal'] },
];

/**
 * Single canonical recipe breakdown for Recipe Bank dishes (8) and Canteen Menu dishes (5).
 * Fixes the prior `recipe-sambar` discrepancy between `substitutions.ts` (`44.92`) and
 * `smartRecipes.ts` (`35.00`) by strictly separating non-itemized overheads from all itemized lines.
 */
export const CANONICAL_BANK_SPECS: Record<string, CanonicalRecipeSpec> = {
  ragidosa: {
    dishId: 'ragidosa',
    otherCostPerServing: 21.5,
    lines: [
      { normalizedName: 'ragi flour (finger millet)', displayName: 'Ragi flour (Finger millet)', qtyPerServingKg: 0.065, weightState: 'raw', roleTag: 'flour_base' },
      { normalizedName: 'sona masoori rice', displayName: 'Sona masoori rice', qtyPerServingKg: 0.025, weightState: 'raw', roleTag: 'grain_base' },
      { normalizedName: 'groundnut (peanuts)', displayName: 'Groundnut (Peanuts)', qtyPerServingKg: 0.025, weightState: 'raw', roleTag: 'chutney_base' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.01, weightState: 'raw', roleTag: 'fat_base' },
    ],
  },
  ragimudde: {
    dishId: 'ragimudde',
    otherCostPerServing: 27.5,
    lines: [
      { normalizedName: 'ragi flour (finger millet)', displayName: 'Ragi flour (Finger millet)', qtyPerServingKg: 0.12, weightState: 'raw', roleTag: 'flour_base' },
      { normalizedName: 'horse gram (hurali)', displayName: 'Horse gram (Hurali)', qtyPerServingKg: 0.05, weightState: 'raw', roleTag: 'sambar_base' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.03, weightState: 'raw', roleTag: 'gravy_base' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.01, weightState: 'raw', roleTag: 'fat_base' },
    ],
  },
  chapati: {
    dishId: 'chapati',
    otherCostPerServing: 24,
    lines: [
      { normalizedName: 'whole green moong', displayName: 'Whole green moong', qtyPerServingKg: 0.05, weightState: 'raw', roleTag: 'sambar_base' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.04, weightState: 'raw', roleTag: 'gravy_base' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.01, weightState: 'raw', roleTag: 'fat_base' },
      { normalizedName: 'whole wheat flour (atta)', displayName: 'Whole wheat flour (Atta)', qtyPerServingKg: 0.08, weightState: 'raw', roleTag: 'flour_base', note: 'Not yet in IngredientRepository' },
    ],
  },
  ragiidli: {
    dishId: 'ragiidli',
    otherCostPerServing: 14,
    lines: [
      { normalizedName: 'ragi flour (finger millet)', displayName: 'Ragi flour (Finger millet)', qtyPerServingKg: 0.06, weightState: 'raw', roleTag: 'flour_base' },
      { normalizedName: 'toor dal', displayName: 'Toor dal', qtyPerServingKg: 0.035, weightState: 'raw', roleTag: 'sambar_base' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.03, weightState: 'raw', roleTag: 'gravy_base' },
    ],
  },
  pesarattu: {
    dishId: 'pesarattu',
    otherCostPerServing: 20,
    lines: [
      { normalizedName: 'whole green moong', displayName: 'Whole green moong', qtyPerServingKg: 0.075, weightState: 'raw', roleTag: 'sambar_base' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.01, weightState: 'raw', roleTag: 'fat_base' },
    ],
  },
  jowar: {
    dishId: 'jowar',
    otherCostPerServing: 26,
    lines: [
      { normalizedName: 'jowar flour (sorghum)', displayName: 'Jowar flour (Sorghum)', qtyPerServingKg: 0.09, weightState: 'raw', roleTag: 'flour_base', note: 'Not yet in IngredientRepository' },
      { normalizedName: 'toor dal', displayName: 'Toor dal', qtyPerServingKg: 0.045, weightState: 'raw', roleTag: 'sambar_base' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.03, weightState: 'raw', roleTag: 'gravy_base' },
    ],
  },
  rajma: {
    dishId: 'rajma',
    otherCostPerServing: 30,
    lines: [
      { normalizedName: 'rajma (kidney beans)', displayName: 'Rajma (Kidney beans)', qtyPerServingKg: 0.06, weightState: 'raw', roleTag: 'sambar_base', note: 'Not yet in IngredientRepository' },
      { normalizedName: 'brown rice', displayName: 'Brown rice', qtyPerServingKg: 0.09, weightState: 'raw', roleTag: 'grain_base', note: 'Not yet in IngredientRepository' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.04, weightState: 'raw', roleTag: 'gravy_base' },
    ],
  },
  sundal: {
    dishId: 'sundal',
    otherCostPerServing: 18,
    lines: [
      { normalizedName: 'chickpeas (kabuli/kala chana)', displayName: 'Chickpeas (Sprouted)', qtyPerServingKg: 0.07, weightState: 'raw', roleTag: 'sambar_base', note: 'Not yet in IngredientRepository' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.03, weightState: 'raw', roleTag: 'gravy_base' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.008, weightState: 'raw', roleTag: 'fat_base' },
    ],
  },
};

export const CANONICAL_MENU_SPECS: Record<string, CanonicalRecipeSpec> = {
  sambar: {
    dishId: 'sambar',
    // Reconciled non-itemized cost: 35.86 + (0.06*168 + 0.05*84 + 0.09*54 = 19.14) = Rs 55.00 exact.
    otherCostPerServing: 35.86,
    lines: [
      { normalizedName: 'toor dal', displayName: 'Toor dal', qtyPerServingKg: 0.06, weightState: 'raw', roleTag: 'sambar_base' },
      { normalizedName: 'tomato (hybrid)', displayName: 'Tomato (Hybrid)', qtyPerServingKg: 0.05, weightState: 'raw', roleTag: 'gravy_base' },
      { normalizedName: 'sona masoori rice', displayName: 'Sona masoori rice', qtyPerServingKg: 0.09, weightState: 'raw', roleTag: 'grain_base' },
    ],
  },
  dosa: {
    dishId: 'dosa',
    // 31.90 + (0.025*124 = 3.10) = Rs 35.00 exact.
    otherCostPerServing: 31.9,
    lines: [
      { normalizedName: 'groundnut (peanuts)', displayName: 'Groundnut (Peanuts)', qtyPerServingKg: 0.025, weightState: 'raw', roleTag: 'chutney_base' },
    ],
  },
  friedrice: {
    dishId: 'friedrice',
    // 43.07 + (0.09*54 + 0.015*138 = 6.93) = Rs 50.00 exact.
    otherCostPerServing: 43.07,
    lines: [
      { normalizedName: 'sona masoori rice', displayName: 'Sona masoori rice', qtyPerServingKg: 0.09, weightState: 'raw', roleTag: 'grain_base' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.015, weightState: 'raw', roleTag: 'fat_base' },
    ],
  },
  puri: {
    dishId: 'puri',
    otherCostPerServing: 32,
    lines: [
      { normalizedName: 'whole wheat flour (atta)', displayName: 'Whole wheat flour (Atta)', qtyPerServingKg: 0.08, weightState: 'raw', roleTag: 'flour_base', note: 'Not yet in IngredientRepository' },
      { normalizedName: 'cooking oil (refined sunflower)', displayName: 'Cooking oil (Refined sunflower)', qtyPerServingKg: 0.02, weightState: 'raw', roleTag: 'fat_base' },
    ],
  },
  curdrice: {
    dishId: 'curdrice',
    otherCostPerServing: 26,
    lines: [
      { normalizedName: 'sona masoori rice', displayName: 'Sona masoori rice', qtyPerServingKg: 0.09, weightState: 'raw', roleTag: 'grain_base' },
    ],
  },
};

/* --- Centralized Cost Calculation --- */

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function isEggIngredientName(normalizedName: string): boolean {
  const n = normalizedName.trim().toLowerCase();
  return n === 'egg' || n === 'eggs' || n === 'hen egg' || n === 'hen eggs';
}

/**
 * Converts recipe line quantities in kg, g/gm, ltr/l, ml, egg, or dozen
 * into standardized pricing units (`kg`, `ltr`, or individual `egg`).
 */
export function convertRecipeQuantityToPricingUnits(
  qty: number,
  unit: RecipeQuantityUnit = 'kg',
): { normalizedQty: number; pricingUnit: 'kg' | 'ltr' | 'egg' } {
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
  switch (unit) {
    case 'g':
    case 'gm':
      return { normalizedQty: safeQty / 1000, pricingUnit: 'kg' };
    case 'ml':
      return { normalizedQty: safeQty / 1000, pricingUnit: 'ltr' };
    case 'ltr':
    case 'l':
      return { normalizedQty: safeQty, pricingUnit: 'ltr' };
    case 'egg':
      return { normalizedQty: safeQty, pricingUnit: 'egg' };
    case 'dozen':
      return { normalizedQty: safeQty * 12, pricingUnit: 'egg' };
    case 'kg':
    default:
      return { normalizedQty: safeQty, pricingUnit: 'kg' };
  }
}

export interface CostCalculationLineInput {
  normalizedName: string;
  qtyPerServingKg: number;
  qtyUnit?: RecipeQuantityUnit;
  qtyInUnit?: number;
}

export interface CostedLineResult {
  normalizedName: string;
  qtyPerServingKg: number;
  requiredQtyKg: number;
  pricingUnit: 'kg' | 'ltr' | 'egg';
  unitPricePerKg: number | null;
  /** Full unrounded normalized price retained internally until display rounding. */
  preciseUnitPrice?: number | null;
  priceBasis: PriceBasis | null;
  priceSource: PriceDataSource | 'missing';
  lineCost: number | null;
  lineCostPerServing: number | null;
  /** Full unrounded batch line cost for internal aggregation. */
  preciseLineCost?: number | null;
}

export interface CentralizedCostResult {
  servings: number;
  lines: CostedLineResult[];
  missingPriceCount: number;
  knownIngredientCostTotal: number;
  knownIngredientCostPerServing: number;
  ingredientCostTotal: number | null;
  otherCostPerServing: number;
  otherCostTotal: number;
  totalRecipeCost: number | null;
  costPerServing: number | null;
  /** Full unrounded totals retained internally before display formatting. */
  preciseTotalRecipeCost?: number | null;
  preciseCostPerServing?: number | null;
  hasCompletePricing: boolean;
  priceSourceSummary: PriceDataSource | 'mixed' | 'missing';
}

export function calculateCentralizedRecipeCost(
  lines: CostCalculationLineInput[],
  otherCostPerServing: number,
  ingredients: IngredientRecord[],
  servings: number,
): CentralizedCostResult {
  const safeServings = Math.max(1, Math.round(servings));
  const byNorm = new Map(ingredients.map((i) => [i.normalizedName, i]));
  const sources = new Set<PriceDataSource>();

  const costedLines: CostedLineResult[] = lines.map((line) => {
    const inferredUnit: RecipeQuantityUnit =
      line.qtyUnit ?? (isEggIngredientName(line.normalizedName) ? 'egg' : 'kg');
    const rawPerServing = line.qtyInUnit !== undefined ? line.qtyInUnit : line.qtyPerServingKg;
    const { normalizedQty: perServingQty, pricingUnit } = convertRecipeQuantityToPricingUnits(
      rawPerServing,
      inferredUnit,
    );
    const exactRequiredQty = perServingQty * safeServings;
    const requiredQtyKg = round4(exactRequiredQty);
    const rec = byNorm.get(line.normalizedName);
    if (!rec) {
      return {
        normalizedName: line.normalizedName,
        qtyPerServingKg: perServingQty,
        requiredQtyKg,
        pricingUnit,
        unitPricePerKg: null,
        preciseUnitPrice: null,
        priceBasis: null,
        priceSource: 'missing',
        lineCost: null,
        lineCostPerServing: null,
        preciseLineCost: null,
      };
    }
    const eff = getEffectivePrice(rec);
    if (eff.pricePerKg === null) {
      return {
        normalizedName: line.normalizedName,
        qtyPerServingKg: perServingQty,
        requiredQtyKg,
        pricingUnit,
        unitPricePerKg: null,
        preciseUnitPrice: null,
        priceBasis: null,
        priceSource: 'missing',
        lineCost: null,
        lineCostPerServing: null,
        preciseLineCost: null,
      };
    }
    sources.add(rec.dataSource);
    const preciseLineCost = eff.pricePerKg * exactRequiredQty;
    const precisePerServing = eff.pricePerKg * perServingQty;
    return {
      normalizedName: line.normalizedName,
      qtyPerServingKg: perServingQty,
      requiredQtyKg,
      pricingUnit,
      unitPricePerKg: eff.pricePerKg,
      preciseUnitPrice: eff.pricePerKg,
      priceBasis: eff.basis,
      priceSource: rec.dataSource,
      lineCost: round2(preciseLineCost),
      lineCostPerServing: round2(precisePerServing),
      preciseLineCost,
    };
  });

  const missingPriceCount = costedLines.filter((l) => l.unitPricePerKg === null).length;
  const preciseKnownTotal = costedLines.reduce((s, l) => s + (l.preciseLineCost ?? 0), 0);
  const preciseKnownPerServing = costedLines.reduce(
    (s, l) => s + (l.preciseUnitPrice !== null && l.preciseUnitPrice !== undefined ? l.preciseUnitPrice * l.qtyPerServingKg : 0),
    0,
  );
  const knownIngredientCostTotal = round2(preciseKnownTotal);
  const knownIngredientCostPerServing = round2(preciseKnownPerServing);
  const hasCompletePricing = costedLines.length > 0 && missingPriceCount === 0;
  const ingredientCostTotal = hasCompletePricing ? knownIngredientCostTotal : null;
  const exactOtherTotal = otherCostPerServing * safeServings;
  const otherCostTotal = round2(exactOtherTotal);
  const preciseTotalRecipeCost = hasCompletePricing ? preciseKnownTotal + exactOtherTotal : null;
  const preciseCostPerServing = hasCompletePricing ? otherCostPerServing + preciseKnownPerServing : null;
  const totalRecipeCost = preciseTotalRecipeCost !== null ? round2(preciseTotalRecipeCost) : null;
  const costPerServing = preciseCostPerServing !== null ? round2(preciseCostPerServing) : null;

  const priceSourceSummary: CentralizedCostResult['priceSourceSummary'] =
    sources.size === 0 ? 'missing' : sources.size === 1 ? Array.from(sources)[0] : 'mixed';

  return {
    servings: safeServings,
    lines: costedLines,
    missingPriceCount,
    knownIngredientCostTotal,
    knownIngredientCostPerServing,
    ingredientCostTotal,
    otherCostPerServing: round2(otherCostPerServing),
    otherCostTotal,
    totalRecipeCost,
    costPerServing,
    preciseTotalRecipeCost,
    preciseCostPerServing,
    hasCompletePricing,
    priceSourceSummary,
  };
}

export interface OfficialRefCostedLine extends CostedLineResult {
  officialReference: OfficialMarketReference | null;
}

export interface CentralizedCostWithRefsResult extends Omit<CentralizedCostResult, 'lines'> {
  lines: OfficialRefCostedLine[];
  officialRefLineCount: number;
}

/**
 * Extends `calculateCentralizedRecipeCost` with official wholesale & retail
 * reference prices (DoCA PMS All India avg / AGMARKNET / NECC eggs) using strict
 * validation and priority:
 *   1. Canteen actual purchase price (`purchase`)
 *   2. Official wholesale reference (`wholesale_ref`)
 *   3. Official retail reference (`retail_ref`)
 */
export function calculateCentralizedRecipeCostWithMarketRefs(
  lines: CostCalculationLineInput[],
  otherCostPerServing: number,
  ingredients: IngredientRecord[],
  servings: number,
  marketStore: MarketPriceStore | null | undefined,
): CentralizedCostWithRefsResult {
  const effectiveIngredients: IngredientRecord[] = marketStore
    ? ingredients.map((item) => {
        const refs = getMarketReferencesForIngredient(item.name, marketStore);
        const hasPurchase =
          item.purchasePricePerKg !== null &&
          item.purchasePricePerKg !== undefined &&
          Number.isFinite(item.purchasePricePerKg);
        if (!refs.best) return item;
        const primary = refs.wholesale ?? refs.retail;
        const mappedSource: PriceDataSource =
          primary?.dataStatus === 'live'
            ? 'live'
            : primary?.dataStatus === 'manual'
              ? 'manual'
              : 'cached';
        return {
          ...item,
          // NEVER overwrite canteen actual purchase price
          purchasePricePerKg: item.purchasePricePerKg,
          marketRefPricePerKg: refs.wholesale ? refs.wholesale.pricePerKg : item.marketRefPricePerKg,
          marketRefDate: refs.wholesale ? refs.wholesale.priceDate : item.marketRefDate,
          retailRefPricePerKg: refs.retail ? refs.retail.pricePerKg : (item.retailRefPricePerKg ?? null),
          retailRefDate: refs.retail ? refs.retail.priceDate : (item.retailRefDate ?? null),
          // Never reuse sample prices as historical baseline
          previousPricePerKg: item.dataSource === 'sample' ? null : item.previousPricePerKg,
          dataSource: hasPurchase ? item.dataSource : mappedSource,
        };
      })
    : ingredients;

  const base = calculateCentralizedRecipeCost(
    lines,
    otherCostPerServing,
    effectiveIngredients,
    servings,
  );

  // Also resolve official refs for recipe lines missing from IngredientRepository (and egg lines)
  const byNorm = new Map(effectiveIngredients.map((i) => [i.normalizedName, i]));
  const eggRef = marketStore ? getLatestEggReference(marketStore) : null;

  const enrichedLines: OfficialRefCostedLine[] = base.lines.map((line) => {
    const ingRec = byNorm.get(line.normalizedName);
    if (line.pricingUnit === 'egg' && eggRef) {
      const eggOfficialRef: OfficialMarketReference = {
        pricePerKg: eggRef.pricePerEgg,
        preciseNormalizedPerKg: eggRef.pricePerEgg,
        priceDate: eggRef.priceDate,
        originalPrice: eggRef.originalPrice,
        originalUnit: '1 Dozen',
        source: 'doca_pms',
        sourceName: eggRef.sourceName,
        sourceUrl: 'https://fcainfoweb.nic.in/Default.aspx',
        geographicCoverage: eggRef.region,
        priceType: eggRef.priceBasis === 'purchase' ? 'Canteen purchase' : 'Retail reference',
        referenceLabel: eggRef.referenceLabel,
        commodity: 'Eggs',
        classification: 'retail',
        priceBasis: 'retail_ref',
        dataStatus: eggRef.dataStatus,
      };
      const hasRepoPurchase =
        ingRec?.purchasePricePerKg !== null &&
        ingRec?.purchasePricePerKg !== undefined &&
        Number.isFinite(ingRec.purchasePricePerKg);
      if (!hasRepoPurchase && (eggRef.priceBasis === 'purchase' || line.unitPricePerKg === null)) {
        const preciseLineCost = eggRef.pricePerEgg * line.qtyPerServingKg * base.servings;
        return {
          ...line,
          unitPricePerKg: eggRef.pricePerEgg,
          preciseUnitPrice: eggRef.pricePerEgg,
          priceBasis: eggRef.priceBasis,
          priceSource: eggRef.priceSource,
          lineCost: round2(preciseLineCost),
          lineCostPerServing: round2(eggRef.pricePerEgg * line.qtyPerServingKg),
          preciseLineCost,
          officialReference: eggOfficialRef,
        };
      }
      return { ...line, officialReference: eggOfficialRef };
    }

    const refs = getMarketReferencesForIngredient(
      ingRec?.name ?? line.normalizedName,
      marketStore,
    );
    const officialRef = refs.best;
    if (line.unitPricePerKg === null && officialRef) {
      const preciseLineCost = officialRef.pricePerKg * line.qtyPerServingKg * base.servings;
      const lineCost = round2(preciseLineCost);
      const lineCostPerServing = round2(officialRef.pricePerKg * line.qtyPerServingKg);
      const mappedSource: PriceDataSource =
        officialRef.dataStatus === 'live'
          ? 'live'
          : officialRef.dataStatus === 'manual'
            ? 'manual'
            : 'cached';
      return {
        ...line,
        unitPricePerKg: officialRef.pricePerKg,
        preciseUnitPrice: officialRef.preciseNormalizedPerKg,
        priceBasis: officialRef.priceBasis,
        priceSource: mappedSource,
        lineCost,
        lineCostPerServing,
        preciseLineCost,
        officialReference: officialRef,
      };
    }
    return { ...line, officialReference: officialRef };
  });

  const missingPriceCount = enrichedLines.filter((l) => l.unitPricePerKg === null).length;
  const preciseKnownTotal = enrichedLines.reduce(
    (s, l) => s + (l.preciseLineCost ?? l.lineCost ?? 0),
    0,
  );
  const preciseKnownPerServing = enrichedLines.reduce(
    (s, l) =>
      s +
      (l.unitPricePerKg !== null ? l.unitPricePerKg * l.qtyPerServingKg : 0),
    0,
  );
  const knownIngredientCostTotal = round2(preciseKnownTotal);
  const knownIngredientCostPerServing = round2(preciseKnownPerServing);
  const hasCompletePricing = enrichedLines.length > 0 && missingPriceCount === 0;
  const ingredientCostTotal = hasCompletePricing ? knownIngredientCostTotal : null;
  const exactOtherTotal = otherCostPerServing * base.servings;
  const preciseTotalRecipeCost = hasCompletePricing ? preciseKnownTotal + exactOtherTotal : null;
  const preciseCostPerServing = hasCompletePricing ? otherCostPerServing + preciseKnownPerServing : null;
  const totalRecipeCost = preciseTotalRecipeCost !== null ? round2(preciseTotalRecipeCost) : null;
  const costPerServing = preciseCostPerServing !== null ? round2(preciseCostPerServing) : null;

  const activeSources = new Set<PriceDataSource>();
  for (const l of enrichedLines) {
    if (l.priceSource !== 'missing') activeSources.add(l.priceSource);
  }
  const priceSourceSummary: CentralizedCostResult['priceSourceSummary'] =
    activeSources.size === 0
      ? 'missing'
      : activeSources.size === 1
        ? Array.from(activeSources)[0]
        : 'mixed';

  return {
    ...base,
    lines: enrichedLines,
    missingPriceCount,
    knownIngredientCostTotal,
    knownIngredientCostPerServing,
    ingredientCostTotal,
    totalRecipeCost,
    costPerServing,
    preciseTotalRecipeCost,
    preciseCostPerServing,
    hasCompletePricing,
    priceSourceSummary,
    officialRefLineCount: enrichedLines.filter((l) => l.officialReference !== null).length,
  };
}

export interface DishMarketCostSummary {
  dish: Dish;
  baselineCost: number;
  marketCostPerServing: number | null;
  costStatus: 'market_recalculated' | 'partial_reference' | 'modelled_baseline';
  costResult: CentralizedCostWithRefsResult | null;
}

/**
 * Recalculates plate costs for Plan dishes linked to canonical recipes using
 * the centralized cost service (canteen purchase > wholesale > retail).
 * Preserves nutritional values identically so Poshan Score calculations are unaffected.
 */
export function recalculateMenuDishCosts(
  menu: Dish[],
  ingredients: IngredientRecord[],
  marketStore: MarketPriceStore | null | undefined,
  overriddenDishIds: ReadonlySet<string> = new Set(),
): DishMarketCostSummary[] {
  return menu.map((dish) => {
    const spec = CANONICAL_MENU_SPECS[dish.id] ?? CANONICAL_BANK_SPECS[dish.id];
    if (!spec || overriddenDishIds.has(dish.id)) {
      return {
        dish,
        baselineCost: dish.cost,
        marketCostPerServing: null,
        costStatus: 'modelled_baseline',
        costResult: null,
      };
    }

    const costResult = calculateCentralizedRecipeCostWithMarketRefs(
      spec.lines,
      spec.otherCostPerServing,
      ingredients,
      100,
      marketStore,
    );

    if (costResult.hasCompletePricing && costResult.costPerServing !== null) {
      return {
        dish: { ...dish, cost: costResult.costPerServing },
        baselineCost: dish.cost,
        marketCostPerServing: costResult.costPerServing,
        costStatus: 'market_recalculated',
        costResult,
      };
    }

    return {
      dish,
      baselineCost: dish.cost,
      marketCostPerServing: null,
      costStatus: costResult.officialRefLineCount > 0 || costResult.knownIngredientCostPerServing > 0
        ? 'partial_reference'
        : 'modelled_baseline',
      costResult,
    };
  });
}

/* --- Centralized Nutritional Calculation (Strictly Raw/Cooked & Authorised Gated) --- */

export type LineNutritionStatus =
  | 'calculated'
  | 'missing_mapping'
  | 'permission_pending'
  | 'unverified'
  | 'state_mismatch';

export interface LineNutritionResult {
  normalizedName: string;
  weightState: FoodPhysicalState;
  status: LineNutritionStatus;
  foodCode: string | null;
  sourceCitation: string | null;
  ediblePortionBasis: number | null;
  edibleGramsUsed: number | null;
  proteinG: number | null;
  ironMg: number | null;
  fibreG: number | null;
  energyKcal: number | null;
  complement: boolean;
  reason: string | null;
}

export interface RecipeNutritionCalculation {
  status: 'verified' | 'partial' | 'permission_pending' | 'missing';
  servingsUsed: number;
  lineResults: LineNutritionResult[];
  mappedCount: number;
  authorisedCount: number;
  pendingPermissionCount: number;
  missingLines: string[];
  stateMismatchLines: string[];
  /** Per-serving totals: non-null ONLY when 100% of recipe lines pass authorisation, verification & state checks. */
  proteinG: number | null;
  ironMg: number | null;
  fibreG: number | null;
  /** Non-null only when EVERY line also provides non-null energyKcalPer100g. */
  energyKcal: number | null;
  /** Batch totals scaled by servingsUsed (full unrounded intermediate math, rounded at final display). */
  batchProteinG: number | null;
  batchIronMg: number | null;
  batchFibreG: number | null;
  batchEnergyKcal: number | null;
  complement: boolean;
  sourceCitations: string[];
  foodCodes: string[];
  verifiedScoreV3: number | null;
}

/**
 * Converts a recipe line weight (kg) on `weightState` into equivalent edible
 * grams matching the nutrition record's physical state (`raw` vs `cooked`).
 * Returns null if states disagree and no documented `yieldFactorToCooked` exists.
 */
export function resolveEquivalentEdibleGrams(
  qtyPerServingKg: number,
  lineState: FoodPhysicalState,
  record: NutritionDatasetRecord,
): { edibleGrams: number | null; reason: string | null } {
  if (record.ediblePortionBasis === null || record.ediblePortionBasis <= 0 || record.ediblePortionBasis > 1) {
    return { edibleGrams: null, reason: 'Missing valid edible portion basis.' };
  }
  const inputGrams = qtyPerServingKg * 1000;
  if (lineState === record.state) {
    return { edibleGrams: inputGrams * record.ediblePortionBasis, reason: null };
  }
  // Cross-state conversion ONLY when an explicit, positive yield factor is documented
  if (record.yieldFactorToCooked === null || record.yieldFactorToCooked <= 0) {
    return {
      edibleGrams: null,
      reason: `State mismatch: recipe line is ${lineState}, dataset record is ${record.state}, and no yield factor is documented.`,
    };
  }
  if (lineState === 'raw' && record.state === 'cooked') {
    return { edibleGrams: inputGrams * record.yieldFactorToCooked * record.ediblePortionBasis, reason: null };
  }
  // cooked line -> raw record
  return { edibleGrams: (inputGrams / record.yieldFactorToCooked) * record.ediblePortionBasis, reason: null };
}

function calculateIngredientLineNutritionInternal(
  line: { normalizedName: string; qtyPerServingKg: number; weightState: FoodPhysicalState },
  record: NutritionDatasetRecord | null,
): {
  result: LineNutritionResult;
  exactProteinG: number | null;
  exactIronMg: number | null;
  exactFibreG: number | null;
  exactEnergyKcal: number | null;
} {
  if (!record) {
    return {
      result: {
        normalizedName: line.normalizedName,
        weightState: line.weightState,
        status: 'missing_mapping',
        foodCode: null,
        sourceCitation: null,
        ediblePortionBasis: null,
        edibleGramsUsed: null,
        proteinG: null,
        ironMg: null,
        fibreG: null,
        energyKcal: null,
        complement: false,
        reason: 'Ingredient is not mapped to a nutrition dataset record.',
      },
      exactProteinG: null,
      exactIronMg: null,
      exactFibreG: null,
      exactEnergyKcal: null,
    };
  }
  if (record.sourcePermission === 'pending_permission' || record.sourcePermission === 'restricted') {
    return {
      result: {
        normalizedName: line.normalizedName,
        weightState: line.weightState,
        status: 'permission_pending',
        foodCode: record.foodCode,
        sourceCitation: record.sourceCitation || null,
        ediblePortionBasis: record.ediblePortionBasis,
        edibleGramsUsed: null,
        proteinG: null,
        ironMg: null,
        fibreG: null,
        energyKcal: null,
        complement: false,
        reason: `Source permission is ${record.sourcePermission.replace('_', ' ')} — excluded from verified calculations.`,
      },
      exactProteinG: null,
      exactIronMg: null,
      exactFibreG: null,
      exactEnergyKcal: null,
    };
  }
  if (!isRecordAuthorisedForCalculation(record)) {
    return {
      result: {
        normalizedName: line.normalizedName,
        weightState: line.weightState,
        status: 'unverified',
        foodCode: record.foodCode,
        sourceCitation: record.sourceCitation || null,
        ediblePortionBasis: record.ediblePortionBasis,
        edibleGramsUsed: null,
        proteinG: null,
        ironMg: null,
        fibreG: null,
        energyKcal: null,
        complement: false,
        reason: 'Record is not verified with complete nutrient fields and citation.',
      },
      exactProteinG: null,
      exactIronMg: null,
      exactFibreG: null,
      exactEnergyKcal: null,
    };
  }

  const eq = resolveEquivalentEdibleGrams(line.qtyPerServingKg, line.weightState, record);
  if (eq.edibleGrams === null) {
    return {
      result: {
        normalizedName: line.normalizedName,
        weightState: line.weightState,
        status: 'state_mismatch',
        foodCode: record.foodCode,
        sourceCitation: record.sourceCitation,
        ediblePortionBasis: record.ediblePortionBasis,
        edibleGramsUsed: null,
        proteinG: null,
        ironMg: null,
        fibreG: null,
        energyKcal: null,
        complement: false,
        reason: eq.reason,
      },
      exactProteinG: null,
      exactIronMg: null,
      exactFibreG: null,
      exactEnergyKcal: null,
    };
  }

  const factor = eq.edibleGrams / 100;
  const exactProteinG = record.proteinPer100g! * factor;
  const exactIronMg = record.ironPer100g! * factor;
  const exactFibreG = record.fibrePer100g! * factor;
  const exactEnergyKcal = record.energyKcalPer100g !== null ? record.energyKcalPer100g * factor : null;

  return {
    result: {
      normalizedName: line.normalizedName,
      weightState: line.weightState,
      status: 'calculated',
      foodCode: record.foodCode,
      sourceCitation: record.sourceCitation,
      ediblePortionBasis: record.ediblePortionBasis,
      edibleGramsUsed: round2(eq.edibleGrams),
      proteinG: round2(exactProteinG),
      ironMg: round2(exactIronMg),
      fibreG: round2(exactFibreG),
      energyKcal: exactEnergyKcal !== null ? round2(exactEnergyKcal) : null,
      complement: record.isComplementaryProtein,
      reason: null,
    },
    exactProteinG,
    exactIronMg,
    exactFibreG,
    exactEnergyKcal,
  };
}

export function calculateIngredientLineNutrition(
  line: { normalizedName: string; qtyPerServingKg: number; weightState: FoodPhysicalState },
  record: NutritionDatasetRecord | null,
): LineNutritionResult {
  return calculateIngredientLineNutritionInternal(line, record).result;
}

export function calculateRecipeNutrition(
  lines: Array<{ normalizedName: string; qtyPerServingKg: number; weightState?: FoodPhysicalState }>,
  store: NutritionDatasetStore | null | undefined,
  dishMeta?: { id: string; name: string; role: MealRole; cost: number; profile: Profile; weights: WeightSet },
  servings = 1,
): RecipeNutritionCalculation {
  const servingsUsed = Math.max(1, Math.round(Number.isFinite(servings) ? servings : 1));
  if (!store || lines.length === 0) {
    return {
      status: 'missing',
      servingsUsed,
      lineResults: [],
      mappedCount: 0,
      authorisedCount: 0,
      pendingPermissionCount: 0,
      missingLines: lines.map((l) => l.normalizedName),
      stateMismatchLines: [],
      proteinG: null,
      ironMg: null,
      fibreG: null,
      energyKcal: null,
      batchProteinG: null,
      batchIronMg: null,
      batchFibreG: null,
      batchEnergyKcal: null,
      complement: false,
      sourceCitations: [],
      foodCodes: [],
      verifiedScoreV3: null,
    };
  }

  const internals = lines.map((line) => {
    const rec = resolveMappedNutritionRecord(line.normalizedName, store);
    return calculateIngredientLineNutritionInternal(
      {
        normalizedName: line.normalizedName,
        qtyPerServingKg: line.qtyPerServingKg,
        weightState: line.weightState ?? 'raw',
      },
      rec,
    );
  });
  const lineResults = internals.map((x) => x.result);

  const mappedCount = lineResults.filter((r) => r.status !== 'missing_mapping').length;
  const authorisedCount = lineResults.filter((r) => r.status === 'calculated').length;
  const pendingPermissionCount = lineResults.filter((r) => r.status === 'permission_pending').length;
  const missingLines = lineResults.filter((r) => r.status === 'missing_mapping').map((r) => r.normalizedName);
  const stateMismatchLines = lineResults.filter((r) => r.status === 'state_mismatch').map((r) => r.normalizedName);

  const allCalculated = lineResults.length > 0 && authorisedCount === lineResults.length;
  const status: RecipeNutritionCalculation['status'] = allCalculated
    ? 'verified'
    : pendingPermissionCount > 0 && authorisedCount === 0
      ? 'permission_pending'
      : authorisedCount > 0 || mappedCount > 0
        ? 'partial'
        : 'missing';

  const sourceCitations = Array.from(
    new Set(lineResults.map((r) => r.sourceCitation).filter((s): s is string => Boolean(s))),
  );
  const foodCodes = Array.from(
    new Set(lineResults.map((r) => r.foodCode).filter((s): s is string => Boolean(s))),
  );

  if (!allCalculated) {
    return {
      status,
      servingsUsed,
      lineResults,
      mappedCount,
      authorisedCount,
      pendingPermissionCount,
      missingLines,
      stateMismatchLines,
      proteinG: null,
      ironMg: null,
      fibreG: null,
      energyKcal: null,
      batchProteinG: null,
      batchIronMg: null,
      batchFibreG: null,
      batchEnergyKcal: null,
      complement: lineResults.some((r) => r.complement),
      sourceCitations,
      foodCodes,
      verifiedScoreV3: null,
    };
  }

  const exactProtein = internals.reduce((s, r) => s + (r.exactProteinG ?? 0), 0);
  const exactIron = internals.reduce((s, r) => s + (r.exactIronMg ?? 0), 0);
  const exactFibre = internals.reduce((s, r) => s + (r.exactFibreG ?? 0), 0);
  const allHaveEnergy = internals.every((r) => r.exactEnergyKcal !== null);
  const exactEnergy = allHaveEnergy
    ? internals.reduce((s, r) => s + (r.exactEnergyKcal ?? 0), 0)
    : null;

  const proteinG = round2(exactProtein);
  const ironMg = round2(exactIron);
  const fibreG = round2(exactFibre);
  const energyKcal = exactEnergy !== null ? round2(exactEnergy) : null;
  const batchProteinG = round2(exactProtein * servingsUsed);
  const batchIronMg = round2(exactIron * servingsUsed);
  const batchFibreG = round2(exactFibre * servingsUsed);
  const batchEnergyKcal = exactEnergy !== null ? round2(exactEnergy * servingsUsed) : null;
  const complement = lineResults.some((r) => r.complement);

  let verifiedScoreV3: number | null = null;
  if (dishMeta) {
    const dish: Dish = {
      id: dishMeta.id,
      name: dishMeta.name,
      role: dishMeta.role,
      protein: proteinG,
      iron: ironMg,
      fibre: fibreG,
      cost: dishMeta.cost,
      complement,
      tag: 'A',
      bank: false,
    };
    verifiedScoreV3 = scoreFull(dish, dishMeta.profile, dishMeta.weights).score;
  }

  return {
    status: 'verified',
    servingsUsed,
    lineResults,
    mappedCount,
    authorisedCount,
    pendingPermissionCount,
    missingLines,
    stateMismatchLines,
    proteinG,
    ironMg,
    fibreG,
    energyKcal,
    batchProteinG,
    batchIronMg,
    batchFibreG,
    batchEnergyKcal,
    complement,
    sourceCitations,
    foodCodes,
    verifiedScoreV3,
  };
}

export interface DishMarketNutritionSummary {
  dish: Dish;
  nutritionStatus: RecipeNutritionCalculation['status'];
  nutritionCalc: RecipeNutritionCalculation | null;
  effectiveProtein: number;
  effectiveIron: number;
  effectiveFibre: number;
  effectiveComplement: boolean;
  effectiveScore: number;
}

/**
 * Recalculates dynamic recipe-level nutrition for Plan / Menu dishes linked to
 * canonical recipes when 100% of recipe lines have authorised, verified,
 * state-consistent dataset mappings. Otherwise preserves baseline modelled dish
 * values intact without fabricating any nutrients.
 */
export function recalculateMenuDishNutrition(
  menu: Dish[],
  nutritionStore: NutritionDatasetStore | null | undefined,
  profile: Profile,
  weights: WeightSet,
): DishMarketNutritionSummary[] {
  return menu.map((dish) => {
    const spec = CANONICAL_MENU_SPECS[dish.id] ?? CANONICAL_BANK_SPECS[dish.id];
    const baselineScore = scoreFull(dish, profile, weights).score;
    if (!spec) {
      return {
        dish,
        nutritionStatus: 'missing',
        nutritionCalc: null,
        effectiveProtein: dish.protein,
        effectiveIron: dish.iron,
        effectiveFibre: dish.fibre,
        effectiveComplement: dish.complement,
        effectiveScore: baselineScore,
      };
    }

    const calc = calculateRecipeNutrition(
      spec.lines,
      nutritionStore,
      {
        id: dish.id,
        name: dish.name,
        role: dish.role,
        cost: dish.cost,
        profile,
        weights,
      },
      1,
    );

    if (calc.status === 'verified' && calc.proteinG !== null && calc.ironMg !== null && calc.fibreG !== null) {
      const updatedDish: Dish = {
        ...dish,
        protein: calc.proteinG,
        iron: calc.ironMg,
        fibre: calc.fibreG,
        complement: calc.complement,
      };
      return {
        dish: updatedDish,
        nutritionStatus: 'verified',
        nutritionCalc: calc,
        effectiveProtein: calc.proteinG,
        effectiveIron: calc.ironMg,
        effectiveFibre: calc.fibreG,
        effectiveComplement: calc.complement,
        effectiveScore: calc.verifiedScoreV3 ?? scoreFull(updatedDish, profile, weights).score,
      };
    }

    return {
      dish,
      nutritionStatus: calc.status,
      nutritionCalc: calc,
      effectiveProtein: dish.protein,
      effectiveIron: dish.iron,
      effectiveFibre: dish.fibre,
      effectiveComplement: dish.complement,
      effectiveScore: baselineScore,
    };
  });
}
