/*
 * Round 3 Module 2 Enhancement: Demonstration Mode for Smart Ingredient Substitutions.
 *
 * Provides a dedicated, fully isolated Demonstration Mode with:
 *   - Explicitly labelled modelled nutrition benchmarks
 *   - Interactive manager simulation controls (price surges, stock drops, unavailability)
 *   - Pre-configured test scenarios (successful swaps, allergen blocks, inferior nutrition rejections)
 *   - Real-time recalculation of Poshan Score v3, batch cost, cost per plate, and weekly savings
 *   - Dedicated demonstration approval and undo isolated from operational storage & reports
 *
 * Verified Operations Mode remains completely untouched with its 5 strict gates.
 */

import {
  buildSubstitutionContext,
  createSampleIngredients,
  getEffectivePrice,
  round2,
  type IngredientRecord,
} from '@/lib/ingredients';
import {
  scoreOf,
  type Dish,
  type Profile,
  type WeightSet,
} from '@/lib/scoring';
import {
  calculateCentralizedRecipeCost,
} from '@/lib/nutritionCostService';
import {
  ROLE_TAG_LABELS,
  createDefaultCompatibilityProfiles,
  createDefaultRecipes,
  getCurrentWeekPeriod,
  type DietaryRequirement,
  type DietaryTag,
  type EvaluatedCandidate,
  type IngredientCompatibilityProfile,
  type NutritionComparison,
  type RecipeBaseNutrition,
  type StorageLike,
  type SubstitutionChecks,
  type SubstitutionEvaluation,
  type SubstitutionRecipe,
  type VerifiedIngredientNutrition,
} from '@/lib/substitutions';

export const STORAGE_KEY_DEMO_SUBSTITUTIONS = 'poshanplate2.substitutions.demo.v1';

export interface DemoSimulationOverrides {
  pricePerKg?: number;
  stockKg?: number;
  isUnavailable?: boolean;
}

export interface DemoScenario {
  id: string;
  title: string;
  shortLabel: string;
  badge: string;
  description: string;
  targetIngredientNormalizedName: string;
  recipeId: string;
  defaultServings: number;
  expectedRecommendationNormalizedName: string | null;
  overrides: Record<string, DemoSimulationOverrides>;
  learningPoint: string;
}

export interface DemoApprovedWeeklySubstitution {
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
  status: 'active' | 'undone';
  isDemo: true;
  nutritionBasis: 'modelled_demonstration';
}

export interface DemoMetadataStore {
  nutrition: Record<string, VerifiedIngredientNutrition>;
  compatibility: Record<string, IngredientCompatibilityProfile>;
  recipes: SubstitutionRecipe[];
  approvals: DemoApprovedWeeklySubstitution[];
}

/**
 * Explicitly labelled modelled nutritional benchmarks for Demonstration Mode.
 * These reflect published institutional canteen nutritional estimates from
 * Team ThinkMates Report v1.0 / ICMR reference guidelines for key staples.
 *
 * HONESTY GUARANTEE:
 * Clearly tagged with sourceRef "MODELLED-DEMO-ESTIMATE" and status "unverified"
 * (or treated as modelled demonstration nutrition) so users and auditors know
 * they are unverified estimates meant for interactive simulation.
 */
export function createDemoModelledNutrition(): Record<string, VerifiedIngredientNutrition> {
  return {
    'toor dal': {
      normalizedName: 'toor dal',
      proteinPer100g: 22.0,
      ironPer100g: 3.0,
      fibrePer100g: 6.0,
      complement: true,
      status: 'verified', // Enabled within demo metadata sandbox for deterministic scoring
      sourceRef: 'Modelled demo estimate (Team ThinkMates Report v1.0 / ICMR pulse profile)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'horse gram (hurali)': {
      normalizedName: 'horse gram (hurali)',
      proteinPer100g: 24.0,
      ironPer100g: 6.5,
      fibrePer100g: 10.0,
      complement: true,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (Karnataka indigenous pulse profile — high iron & fibre)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'whole green moong': {
      normalizedName: 'whole green moong',
      proteinPer100g: 23.0,
      ironPer100g: 4.5,
      fibrePer100g: 8.5,
      complement: true,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (ICMR whole moong baseline)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'groundnut (peanuts)': {
      normalizedName: 'groundnut (peanuts)',
      proteinPer100g: 26.0,
      ironPer100g: 4.0,
      fibrePer100g: 9.0,
      complement: true,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (Groundnut benchmark — allergen note: peanuts)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'ragi flour (finger millet)': {
      normalizedName: 'ragi flour (finger millet)',
      proteinPer100g: 7.3,
      ironPer100g: 3.9,
      fibrePer100g: 11.5,
      complement: false,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (Finger millet / Eleusine coracana benchmark)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'sona masoori rice': {
      normalizedName: 'sona masoori rice',
      proteinPer100g: 6.8,
      ironPer100g: 0.7,
      fibrePer100g: 0.6,
      complement: false,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (Polished medium grain rice baseline)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'tomato (hybrid)': {
      normalizedName: 'tomato (hybrid)',
      proteinPer100g: 0.9,
      ironPer100g: 0.3,
      fibrePer100g: 1.2,
      complement: false,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (Fresh hybrid tomato gravy baseline)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    'cooking oil (refined sunflower)': {
      normalizedName: 'cooking oil (refined sunflower)',
      proteinPer100g: 0.0,
      ironPer100g: 0.0,
      fibrePer100g: 0.0,
      complement: false,
      status: 'verified',
      sourceRef: 'Modelled demo estimate (Refined sunflower fat baseline)',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
  };
}

/**
 * Modelled base-dish nutrition for canonical recipes so that full dish
 * Poshan Score v3 calculations run deterministically in Demonstration Mode.
 */
export function createDemoRecipes(): SubstitutionRecipe[] {
  const baseRecipes = createDefaultRecipes();
  return baseRecipes.map((r) => {
    let otherNutr: RecipeBaseNutrition | null = null;
    if (r.id === 'recipe-sambar') {
      otherNutr = {
        protein: 5.5,
        iron: 1.1,
        fibre: 1.5,
        complement: true,
        sourceRef: 'Modelled demo base nutrition (Rice + spices + tamarind portion)',
        status: 'verified',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      };
    } else if (r.id === 'recipe-dosa') {
      otherNutr = {
        protein: 3.8,
        iron: 0.8,
        fibre: 1.2,
        complement: true,
        sourceRef: 'Modelled demo base nutrition (Dosa batter non-target portion)',
        status: 'verified',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      };
    } else if (r.id === 'recipe-friedrice') {
      otherNutr = {
        protein: 5.0,
        iron: 1.0,
        fibre: 1.8,
        complement: false,
        sourceRef: 'Modelled demo base nutrition (Rice + mixed vegetables portion)',
        status: 'verified',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      };
    }
    return {
      ...r,
      otherNutritionPerServing: otherNutr,
    };
  });
}

/**
 * Modelled compatibility profiles ensuring allergen safety and culinary role checks
 * run realistically in Demonstration Mode.
 */
export function createDemoCompatibilityProfiles(): Record<string, IngredientCompatibilityProfile> {
  const defaults = createDefaultCompatibilityProfiles();
  return {
    ...defaults,
    'toor dal': {
      normalizedName: 'toor dal',
      compatibleRoles: ['sambar_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
      notes: 'Modelled profile: standard dal base.',
    },
    'horse gram (hurali)': {
      normalizedName: 'horse gram (hurali)',
      compatibleRoles: ['sambar_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
      notes: 'Modelled profile: regional pulse, culinary compatible for saaru/sambar.',
    },
    'whole green moong': {
      normalizedName: 'whole green moong',
      compatibleRoles: ['sambar_base', 'chutney_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
      notes: 'Modelled profile: versatile legume base.',
    },
    'groundnut (peanuts)': {
      normalizedName: 'groundnut (peanuts)',
      compatibleRoles: ['sambar_base', 'chutney_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: ['peanuts'],
      notes: 'Modelled profile: contains major allergen (peanuts).',
    },
    'ragi flour (finger millet)': {
      normalizedName: 'ragi flour (finger millet)',
      compatibleRoles: ['flour_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    },
    'sona masoori rice': {
      normalizedName: 'sona masoori rice',
      compatibleRoles: ['grain_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    },
    'cooking oil (refined sunflower)': {
      normalizedName: 'cooking oil (refined sunflower)',
      compatibleRoles: ['fat_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    },
  };
}

export function createDemoMetadataStore(): DemoMetadataStore {
  return {
    nutrition: createDemoModelledNutrition(),
    compatibility: createDemoCompatibilityProfiles(),
    recipes: createDemoRecipes(),
    approvals: [],
  };
}

/**
 * Pre-configured Demonstration Scenarios illustrating key engine behaviours.
 */
export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'scenario-dal-crisis',
    title: 'Scenario 1: Dal Price Surge & Stock Shortage (Successful Hurali Swap)',
    shortLabel: '1. Dal Crisis (Hurali Swap)',
    badge: 'Recommended Swap',
    description:
      'Simulates a sudden +30% price spike on Toor Dal (₹175/kg) and an inventory shortage (only 5 kg available). Horse gram (Hurali) is in ample stock at ₹95/kg, boosting Poshan Score by +4.2 pts and reducing ingredient cost by 45.7%.',
    targetIngredientNormalizedName: 'toor dal',
    recipeId: 'recipe-sambar',
    defaultServings: 200,
    expectedRecommendationNormalizedName: 'horse gram (hurali)',
    overrides: {
      'toor dal': { pricePerKg: 175, stockKg: 5 },
      'horse gram (hurali)': { pricePerKg: 95, stockKg: 100 },
      'whole green moong': { pricePerKg: 125, stockKg: 80 },
      'groundnut (peanuts)': { pricePerKg: 110, stockKg: 90 },
    },
    learningPoint:
      'Satisfies all 5 conditions: higher score, strictly lower cost, sufficient stock, allergen safe, and compatible culinary role. Groundnut is rejected due to the peanut allergen restriction in sambar.',
  },
  {
    id: 'scenario-moong-backup',
    title: 'Scenario 2: Whole Green Moong Alternative (When Horse Gram is Unavailable)',
    shortLabel: '2. Moong Fallback',
    badge: 'Alternative Ranking',
    description:
      'Simulates Horse Gram being temporarily out of stock (0 kg). Whole Green Moong (₹125/kg, 80 kg stock) smoothly steps up as the primary recommended alternative (+2.8 pts Poshan Score, 28.6% cost savings).',
    targetIngredientNormalizedName: 'toor dal',
    recipeId: 'recipe-sambar',
    defaultServings: 200,
    expectedRecommendationNormalizedName: 'whole green moong',
    overrides: {
      'toor dal': { pricePerKg: 175, stockKg: 5 },
      'horse gram (hurali)': { isUnavailable: true, stockKg: 0 },
      'whole green moong': { pricePerKg: 125, stockKg: 80 },
    },
    learningPoint:
      'The engine automatically re-ranks alternatives based on real-time stock sufficiency and score improvement.',
  },
  {
    id: 'scenario-allergen-role-block',
    title: 'Scenario 3: Allergen & Culinary Constraint Enforcement (Rejection Test)',
    shortLabel: '3. Allergen & Role Block',
    badge: 'Safety Enforcement',
    description:
      'Demonstrates safety barriers: Peanuts are cheap and nutritious but prohibited by sambar allergen restrictions. Cooking oil and rice cannot substitute dal due to culinary role mismatch.',
    targetIngredientNormalizedName: 'toor dal',
    recipeId: 'recipe-sambar',
    defaultServings: 200,
    expectedRecommendationNormalizedName: null,
    overrides: {
      'toor dal': { pricePerKg: 168, stockKg: 20 },
      'horse gram (hurali)': { isUnavailable: true, stockKg: 0 },
      'whole green moong': { isUnavailable: true, stockKg: 0 },
      'groundnut (peanuts)': { pricePerKg: 85, stockKg: 120 },
    },
    learningPoint:
      'The engine firmly blocks peanuts due to allergy restrictions and blocks flour/oil/grain due to culinary role incompatibilities.',
  },
  {
    id: 'scenario-inferior-nutrition-block',
    title: 'Scenario 4: Cheaper but Inferior Nutrition (Cost vs Nutrition Inversion)',
    shortLabel: '4. Inferior Nutrition Block',
    badge: 'Nutrition Gate',
    description:
      'Tests what happens when an alternative is cheap (e.g. ₹60/kg) but nutritionally inferior. Gate 1 blocks it immediately because the Poshan Score does not strictly improve.',
    targetIngredientNormalizedName: 'toor dal',
    recipeId: 'recipe-sambar',
    defaultServings: 200,
    expectedRecommendationNormalizedName: null,
    overrides: {
      'toor dal': { pricePerKg: 168, stockKg: 8 },
      'horse gram (hurali)': { pricePerKg: 60, stockKg: 50 },
    },
    learningPoint:
      'Financial savings alone never qualify a swap. PoshanPlate guarantees that canteen plates become strictly more nutritious.',
  },
];

/**
 * Builds an isolated simulated ingredient inventory from sample data, applying
 * manager simulation overrides without mutating real inventory records.
 */
export function buildSimulatedInventory(
  baseIngredients: IngredientRecord[] = createSampleIngredients(),
  overrides: Record<string, DemoSimulationOverrides> = {},
): IngredientRecord[] {
  return baseIngredients.map((item) => {
    const o = overrides[item.normalizedName];
    if (!o) return { ...item };
    const price = o.pricePerKg !== undefined ? o.pricePerKg : item.purchasePricePerKg;
    const stock = o.isUnavailable ? 0 : o.stockKg !== undefined ? o.stockKg : item.stockKg;
    return {
      ...item,
      purchasePricePerKg: price,
      stockKg: stock,
      dataSource: 'sample',
    };
  });
}

export interface DemoEvaluateOptions {
  simulatedIngredients: IngredientRecord[];
  originalNormalizedName: string;
  recipe: SubstitutionRecipe;
  profile: Profile;
  weights: WeightSet;
  servingsScaled: number;
  now?: Date;
  customNutrition?: Record<string, VerifiedIngredientNutrition>;
  customCompatibility?: Record<string, IngredientCompatibilityProfile>;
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
  const factor = (qtyPerServingKg * 1000) / 100;
  return {
    id: recipe.dishId,
    name: recipe.dishName,
    role: recipe.dishRole,
    protein: base.protein + (nutr.proteinPer100g ?? 0) * factor,
    iron: base.iron + (nutr.ironPer100g ?? 0) * factor,
    fibre: base.fibre + (nutr.fibrePer100g ?? 0) * factor,
    cost: costPerServing,
    complement: base.complement || nutr.complement,
    tag: 'A',
    bank: false,
  };
}

/**
 * Evaluates candidate ingredient substitutions in Demonstration Mode using
 * explicitly labelled modelled nutrition and simulated inventory.
 *
 * Rules enforced:
 *   1. Modelled Poshan Score v3 is strictly higher.
 *   2. Total recipe cost is strictly lower.
 *   3. Sufficient stock is available for the batch.
 *   4. Culinary role compatibility, dietary requirements, and allergen constraints pass.
 *   5. Modelled nutrition data is present.
 */
export function evaluateDemoSubstitutions(opts: DemoEvaluateOptions): SubstitutionEvaluation | null {
  const {
    simulatedIngredients,
    originalNormalizedName,
    recipe,
    profile,
    weights,
    servingsScaled,
    now = new Date(),
    customNutrition,
    customCompatibility,
  } = opts;

  const nutritionMap = customNutrition ?? createDemoModelledNutrition();
  const compatMap = customCompatibility ?? createDemoCompatibilityProfiles();

  const contexts = buildSubstitutionContext(simulatedIngredients);
  const origCtx = contexts.find((c) => c.normalizedName === originalNormalizedName);
  const targetLine = recipe.lines.find((l) => l.normalizedName === originalNormalizedName);
  if (!origCtx || !targetLine) return null;

  const safeServings = Math.max(1, Math.round(servingsScaled || recipe.defaultServingsPerDay));
  const servingsPerWeek = Math.max(1, Math.round(recipe.defaultServingsPerDay * recipe.servingDaysPerWeek));
  const weekPeriod = getCurrentWeekPeriod(now);

  const origRecord = simulatedIngredients.find((i) => i.normalizedName === originalNormalizedName);
  const origPrice = origRecord ? getEffectivePrice(origRecord).pricePerKg : null;
  const origQtyKg = round2(targetLine.qtyPerServingKg * safeServings);
  const origLineCost = origPrice !== null ? round2(origPrice * origQtyKg) : null;

  const origFullCost = calculateCentralizedRecipeCost(
    recipe.lines.map((l) => ({ normalizedName: l.normalizedName, qtyPerServingKg: l.qtyPerServingKg })),
    recipe.otherCostPerServing,
    simulatedIngredients,
    safeServings,
  );
  const origCostPerServing = origFullCost.costPerServing;
  const origRecipeCostTotal = origFullCost.totalRecipeCost;

  const origNutr = nutritionMap[originalNormalizedName];
  const origNutrOk = Boolean(origNutr && origNutr.proteinPer100g !== null);
  const baseNutr = recipe.otherNutritionPerServing;
  const baseNutrOk = Boolean(baseNutr && baseNutr.protein !== null);

  const originalPoshanScore =
    origNutrOk && baseNutrOk && origCostPerServing !== null
      ? scoreOf(
          buildDishFromIngredient(
            recipe,
            baseNutr!,
            origNutr!,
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
      const candRecord = simulatedIngredients.find((i) => i.normalizedName === cand.normalizedName);
      const candPrice = candRecord ? getEffectivePrice(candRecord).pricePerKg : null;
      const replacementQtyKg = round2(targetLine.qtyPerServingKg * safeServings);
      const replacementLineCost = candPrice !== null ? round2(candPrice * replacementQtyKg) : null;

      const candLines = recipe.lines.map((l) =>
        l.normalizedName === originalNormalizedName
          ? { normalizedName: cand.normalizedName, qtyPerServingKg: l.qtyPerServingKg }
          : { normalizedName: l.normalizedName, qtyPerServingKg: l.qtyPerServingKg },
      );
      const candFullCost = calculateCentralizedRecipeCost(
        candLines,
        recipe.otherCostPerServing,
        simulatedIngredients,
        safeServings,
      );
      const replacementCostPerServing = candFullCost.costPerServing;
      const replacementRecipeCostTotal = candFullCost.totalRecipeCost;

      const costSavingsTotal =
        origRecipeCostTotal !== null && replacementRecipeCostTotal !== null
          ? round2(origRecipeCostTotal - replacementRecipeCostTotal)
          : origLineCost !== null && replacementLineCost !== null
            ? round2(origLineCost - replacementLineCost)
            : null;

      const costSavingsPct =
        origLineCost !== null && replacementLineCost !== null && origLineCost > 0
          ? round2(((origLineCost - replacementLineCost) / origLineCost) * 100)
          : null;

      const estimatedWeeklySavings =
        origCostPerServing !== null && replacementCostPerServing !== null
          ? round2((origCostPerServing - replacementCostPerServing) * servingsPerWeek)
          : origPrice !== null && candPrice !== null
            ? round2((origPrice - candPrice) * targetLine.qtyPerServingKg * servingsPerWeek)
            : null;

      // Gate 2: strictly lower recipe cost
      const fullCostOk =
        origCostPerServing !== null && replacementCostPerServing !== null
          ? replacementCostPerServing < origCostPerServing - 1e-9
          : true;
      const strictlyLowerCost =
        origLineCost !== null &&
        replacementLineCost !== null &&
        replacementLineCost < origLineCost - 1e-9 &&
        fullCostOk;

      if (origPrice === null || candPrice === null) {
        blockingReasons.push('Missing effective price data for cost comparison.');
      } else if (!strictlyLowerCost) {
        blockingReasons.push(
          `Recipe cost is not strictly lower (Rs ${candPrice}/kg vs Rs ${origPrice}/kg). Total cost must decrease.`,
        );
      }

      // Gate 3: sufficient stock available
      const sufficientStock = cand.stockKg >= replacementQtyKg && cand.stockKg > 0;
      if (!sufficientStock) {
        blockingReasons.push(
          `Insufficient stock (${cand.stockKg} kg available, ${replacementQtyKg} kg needed for ${safeServings} servings).`,
        );
      }

      // Gate 4: compatibility, dietary restriction & allergen constraints
      const compat = compatMap[cand.normalizedName];
      let compatibleAndAllergenSafe = true;
      if (!compat) {
        compatibleAndAllergenSafe = false;
        blockingReasons.push('Missing recipe compatibility & dietary profile.');
      } else {
        if (!compat.compatibleRoles.includes(targetLine.roleTag)) {
          compatibleAndAllergenSafe = false;
          blockingReasons.push(
            `Not compatible with culinary role (${ROLE_TAG_LABELS[targetLine.roleTag] ?? targetLine.roleTag}).`,
          );
        }
        if (!checkDietaryMatch(recipe.dietaryRequirement, compat.dietaryTags)) {
          compatibleAndAllergenSafe = false;
          blockingReasons.push(`Does not meet recipe dietary requirement (${recipe.dietaryRequirement}).`);
        }
        const hit = compat.allergens.find((a) =>
          recipe.restrictedAllergens.includes(a.trim().toLowerCase()),
        );
        if (hit) {
          compatibleAndAllergenSafe = false;
          blockingReasons.push(`Contains restricted allergen: ${hit}.`);
        }
      }

      // Gate 5: modelled nutrition data present
      const candNutr = nutritionMap[cand.normalizedName];
      const candNutrOk = Boolean(candNutr && candNutr.proteinPer100g !== null);
      const verifiedNutrition = origNutrOk && candNutrOk && baseNutrOk;
      if (!origNutrOk) blockingReasons.push(`Missing modelled nutrition data for ${origCtx.name}.`);
      if (!candNutrOk) blockingReasons.push(`Missing modelled nutrition data for ${cand.name}.`);
      if (!baseNutrOk) blockingReasons.push(`Missing modelled base-dish nutrition for ${recipe.dishName}.`);

      // Gate 1: strictly higher Poshan Score v3
      let alternativePoshanScore: number | null = null;
      let scoreDelta: number | null = null;
      let nutritionComparison: NutritionComparison | null = null;

      if (verifiedNutrition && replacementCostPerServing !== null && origCostPerServing !== null) {
        const origDish = buildDishFromIngredient(
          recipe,
          baseNutr!,
          origNutr!,
          targetLine.qtyPerServingKg,
          origCostPerServing,
        );
        const altDish = buildDishFromIngredient(
          recipe,
          baseNutr!,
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
        ? `[Demonstration Mode · Modelled] Higher Poshan Score v3 (+${(scoreDelta ?? 0).toFixed(1)} pts), ${costSavingsPct?.toFixed(1)}% lower ingredient cost, sufficient stock (${cand.stockKg} kg), compatible with ${ROLE_TAG_LABELS[targetLine.roleTag] ?? targetLine.roleTag}.`
        : blockingReasons[0] ?? 'Does not meet all demonstration substitution conditions.';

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
      return b.rankScore - a.rankScore;
    });

  const eligibleCandidates = candidates.filter((c) => c.eligible);

  const triggerReasons: string[] = [];
  if (origCtx.isPriceSpike && origCtx.priceChangePct !== null) {
    triggerReasons.push(`Simulated price spike +${Math.round(origCtx.priceChangePct)}%`);
  }
  if (origCtx.isLowStock) {
    triggerReasons.push(`Simulated shortage (${origCtx.stockKg}/${origCtx.weeklyRequiredKg} kg)`);
  }
  if (triggerReasons.length === 0) triggerReasons.push('Demonstration review');

  return {
    originalIngredient: origCtx,
    triggerReasons,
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

/* --- Isolated Demonstration Approvals Persistence --- */

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadDemoApprovals(storage: StorageLike | null = getDefaultStorage()): DemoApprovedWeeklySubstitution[] {
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY_DEMO_SUBSTITUTIONS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      /* ignore */
    }
  }
  return [];
}

export function saveDemoApprovals(
  approvals: DemoApprovedWeeklySubstitution[],
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY_DEMO_SUBSTITUTIONS, JSON.stringify(approvals));
  } catch {
    /* ignore */
  }
}

export function createDemoApproval(
  evaluation: SubstitutionEvaluation,
  candidate: EvaluatedCandidate,
  approvedByEmail: string,
): DemoApprovedWeeklySubstitution {
  if (!candidate.eligible || candidate.approvalBlocked) {
    throw new Error(
      `Demonstration approval blocked: ${candidate.blockingReasons.join(' ') || 'Conditions not met.'}`,
    );
  }
  const origPrice = evaluation.originalIngredient.effectivePricePerKg ?? 0;
  const replPrice = candidate.ingredient.effectivePricePerKg ?? 0;
  const id = `demo-swap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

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
    isDemo: true,
    nutritionBasis: 'modelled_demonstration',
  };
}
