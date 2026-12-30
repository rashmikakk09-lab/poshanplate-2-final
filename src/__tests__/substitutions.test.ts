import { describe, expect, it } from 'vitest';
import {
  createSampleIngredients,
  type IngredientRecord,
} from '@/lib/ingredients';
import {
  createDefaultCompatibilityProfiles,
  createDefaultRecipes,
  createInitialMetadataStore,
  createWeeklyApproval,
  evaluateSubstitutions,
  getAlertIngredients,
  getCurrentWeekPeriod,
  loadSubstitutionStore,
  normalizeAllergenList,
  reevaluateApprovals,
  saveSubstitutionStore,
  type StorageLike,
  type SubstitutionMetadataStore,
  type SubstitutionRecipe,
} from '@/lib/substitutions';

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeTestIngredient(
  overrides: Partial<IngredientRecord> & Pick<IngredientRecord, 'id' | 'name'>,
): IngredientRecord {
  return {
    normalizedName: overrides.name.trim().toLowerCase().replace(/\s+/g, ' '),
    category: 'pulse',
    unit: 'kg',
    purchasePricePerKg: 120,
    marketRefPricePerKg: 115,
    marketRefDate: null,
    previousPricePerKg: 100,
    stockKg: 50,
    weeklyRequiredKg: 20,
    allergenInfo: 'Pending verification',
    nutritionStatus: 'pending_verification',
    dataSource: 'manual',
    lastUpdated: '2026-12-28T08:00:00.000Z',
    notes: '',
    ...overrides,
  };
}

/**
 * Synthetic fixture where ALL 5 mandatory gates pass for `horse gram (hurali)`
 * replacing `toor dal` in `recipe-sambar`.
 * Note: Figures below are strictly unit-test fixtures, not app defaults.
 */
function buildVerifiedFixture() {
  const ingredients: IngredientRecord[] = [
    makeTestIngredient({
      id: 'ing-toor',
      name: 'Toor dal',
      purchasePricePerKg: 168,
      marketRefPricePerKg: 150,
      previousPricePerKg: 135,
      stockKg: 6,
      weeklyRequiredKg: 18,
    }),
    makeTestIngredient({
      id: 'ing-horsegram',
      name: 'Horse gram (Hurali)',
      purchasePricePerKg: 95,
      marketRefPricePerKg: 90,
      previousPricePerKg: 95,
      stockKg: 100,
      weeklyRequiredKg: 20,
    }),
    makeTestIngredient({
      id: 'ing-moong',
      name: 'Whole green moong',
      purchasePricePerKg: 125,
      marketRefPricePerKg: 120,
      previousPricePerKg: 125,
      stockKg: 100,
      weeklyRequiredKg: 20,
    }),
    makeTestIngredient({
      id: 'ing-peanut',
      name: 'Groundnut (Peanuts)',
      purchasePricePerKg: 110,
      marketRefPricePerKg: 105,
      previousPricePerKg: 110,
      stockKg: 100,
      weeklyRequiredKg: 20,
      allergenInfo: 'Peanuts',
    }),
  ];

  const recipe: SubstitutionRecipe = {
    id: 'recipe-sambar',
    dishId: 'sambar',
    dishName: 'Rice + sambar meals',
    dishRole: 'meal',
    dietaryRequirement: 'veg',
    restrictedAllergens: ['peanuts'],
    defaultServingsPerDay: 200,
    servingDaysPerWeek: 6,
    otherCostPerServing: 44.92,
    otherNutritionPerServing: {
      protein: 5.5,
      iron: 1.1,
      fibre: 1.5,
      complement: true,
      sourceRef: 'UNIT-TEST-FIXTURE-BASE',
      status: 'verified',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    },
    lines: [
      { normalizedName: 'toor dal', displayName: 'Toor dal', qtyPerServingKg: 0.06, roleTag: 'sambar_base' },
    ],
  };

  const metadata: SubstitutionMetadataStore = {
    nutrition: {
      'toor dal': {
        normalizedName: 'toor dal',
        proteinPer100g: 20,
        ironPer100g: 3.0,
        fibrePer100g: 6.0,
        complement: true,
        status: 'verified',
        sourceRef: 'UNIT-TEST-FIXTURE-TOOR',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      },
      'horse gram (hurali)': {
        normalizedName: 'horse gram (hurali)',
        proteinPer100g: 24,
        ironPer100g: 6.5,
        fibrePer100g: 10.0,
        complement: true,
        status: 'verified',
        sourceRef: 'UNIT-TEST-FIXTURE-HURALI',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      },
      'whole green moong': {
        normalizedName: 'whole green moong',
        proteinPer100g: 23,
        ironPer100g: 4.5,
        fibrePer100g: 8.5,
        complement: true,
        status: 'verified',
        sourceRef: 'UNIT-TEST-FIXTURE-MOONG',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      },
      'groundnut (peanuts)': {
        normalizedName: 'groundnut (peanuts)',
        proteinPer100g: 26,
        ironPer100g: 4.0,
        fibrePer100g: 9.0,
        complement: true,
        status: 'verified',
        sourceRef: 'UNIT-TEST-FIXTURE-PEANUT',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      },
    },
    compatibility: {
      ...createDefaultCompatibilityProfiles(),
      'toor dal': {
        normalizedName: 'toor dal',
        compatibleRoles: ['sambar_base'],
        dietaryTags: ['veg', 'vegan'],
        allergenStatus: 'verified',
        allergens: [],
      },
      'horse gram (hurali)': {
        normalizedName: 'horse gram (hurali)',
        compatibleRoles: ['sambar_base'],
        dietaryTags: ['veg', 'vegan'],
        allergenStatus: 'verified',
        allergens: [],
      },
      'whole green moong': {
        normalizedName: 'whole green moong',
        compatibleRoles: ['sambar_base'],
        dietaryTags: ['veg', 'vegan'],
        allergenStatus: 'verified',
        allergens: [],
      },
      'groundnut (peanuts)': {
        normalizedName: 'groundnut (peanuts)',
        compatibleRoles: ['sambar_base'],
        dietaryTags: ['veg', 'vegan'],
        allergenStatus: 'verified',
        allergens: ['peanuts'],
      },
    },
    recipes: [recipe],
    approvals: [],
  };

  return { ingredients, recipe, metadata };
}

const FIXED_NOW = new Date('2026-12-29T10:00:00.000Z'); // Tuesday

describe('Smart Ingredient Substitution Engine — honesty & defaults', () => {
  it('blocks recommendations by default when seeded ingredients lack verified nutrition & allergens', () => {
    const sample = createSampleIngredients();
    const metadata = createInitialMetadataStore();
    const recipe = createDefaultRecipes()[0]; // recipe-sambar

    const alerts = getAlertIngredients(sample);
    expect(alerts.map((a) => a.name)).toContain('Toor dal');

    const evalRes = evaluateSubstitutions({
      ingredients: sample,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    });

    expect(evalRes).not.toBeNull();
    expect(evalRes!.recommended).toBeNull();
    expect(evalRes!.eligibleCandidates).toHaveLength(0);

    const hurali = evalRes!.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(hurali.checks.verifiedNutrition).toBe(false);
    expect(hurali.checks.compatibleAndAllergenSafe).toBe(false);
    expect(hurali.approvalBlocked).toBe(true);
    expect(hurali.blockingReasons.some((r) => /allergen/i.test(r))).toBe(true);
    expect(hurali.blockingReasons.some((r) => /verified nutrition/i.test(r))).toBe(true);
    expect(hurali.blockingReasons.some((r) => /base-dish nutrition/i.test(r))).toBe(true);
  });

  it('persists local metadata store and normalizes allergen lists cleanly', () => {
    const store = memoryStorage();
    const initial = loadSubstitutionStore(store);
    expect(initial.recipes.length).toBeGreaterThanOrEqual(3);

    const updated: SubstitutionMetadataStore = {
      ...initial,
      nutrition: {
        'toor dal': {
          normalizedName: 'toor dal',
          proteinPer100g: 22,
          ironPer100g: 3,
          fibrePer100g: 6,
          complement: true,
          status: 'verified',
          sourceRef: 'TEST-REF',
          verifiedAt: '2026-12-29T00:00:00.000Z',
        },
      },
    };
    saveSubstitutionStore(updated, store);
    const reloaded = loadSubstitutionStore(store);
    expect(reloaded.nutrition['toor dal'].sourceRef).toBe('TEST-REF');
    expect(normalizeAllergenList(' Peanuts,  Sesame , ')).toEqual(['peanuts', 'sesame']);
  });
});

describe('Smart Ingredient Substitution Engine — 5 mandatory nutrition-first gates', () => {
  it('Gate 1: rejects cheaper alternatives that do NOT strictly improve Poshan Score v3', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    // Make horse gram cheaper (Rs 60/kg vs Rs 168/kg) but nutritionally inferior
    ingredients[1].purchasePricePerKg = 60;
    metadata.nutrition['horse gram (hurali)'] = {
      normalizedName: 'horse gram (hurali)',
      proteinPer100g: 10,
      ironPer100g: 1.0,
      fibrePer100g: 2.0,
      complement: true,
      status: 'verified',
      sourceRef: 'UNIT-TEST-INFERIOR',
      verifiedAt: '2026-12-28T00:00:00.000Z',
    };

    const evalRes = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;

    const hurali = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(hurali.checks.strictlyLowerCost).toBe(true);
    expect(hurali.checks.verifiedNutrition).toBe(true);
    expect(hurali.checks.higherPoshanScore).toBe(false);
    expect(hurali.eligible).toBe(false);
    expect(hurali.scoreDelta!).toBeLessThan(0);
    expect(hurali.blockingReasons.some((r) => /Poshan Score v3 does not improve/i.test(r))).toBe(true);

    // Ensure approval cannot be forced for an inferior swap
    expect(() => createWeeklyApproval(evalRes, hurali, 'admin@test.local')).toThrow(/Approval blocked/i);
  });

  it('Gate 2: rejects nutritionally superior alternatives whose cost is equal or higher', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    // Equal price (Rs 168/kg) — NOT strictly lower
    ingredients[1].purchasePricePerKg = 168;
    // Higher price (Rs 185/kg) — NOT strictly lower
    ingredients[2].purchasePricePerKg = 185;

    const evalRes = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;

    const hurali = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    const moong = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'whole green moong')!;

    expect(hurali.checks.higherPoshanScore).toBe(true);
    expect(hurali.checks.strictlyLowerCost).toBe(false);
    expect(hurali.eligible).toBe(false);

    expect(moong.checks.higherPoshanScore).toBe(true);
    expect(moong.checks.strictlyLowerCost).toBe(false);
    expect(moong.eligible).toBe(false);
  });

  it('Gate 3: enforces stock availability against scaled serving quantities', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    // Need 0.06 * 200 = 12 kg for 200 servings, or 0.06 * 500 = 30 kg for 500 servings
    ingredients[1].stockKg = 15;

    const smallBatch = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    const huraliSmall = smallBatch.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(huraliSmall.replacementQtyKg).toBe(12);
    expect(huraliSmall.checks.sufficientStock).toBe(true);
    expect(huraliSmall.eligible).toBe(true);

    const largeBatch = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 500,
      now: FIXED_NOW,
    })!;
    const huraliLarge = largeBatch.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(huraliLarge.replacementQtyKg).toBe(30);
    expect(huraliLarge.checks.sufficientStock).toBe(false);
    expect(huraliLarge.eligible).toBe(false);
    expect(huraliLarge.blockingReasons.some((r) => /Insufficient stock/i.test(r))).toBe(true);
  });

  it('Gate 4: blocks restricted allergens, pending allergen status, dietary mismatches, and incompatible roles', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    // Restricted allergen (peanuts)
    const eval1 = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    const peanut = eval1.candidates.find((c) => c.ingredient.normalizedName === 'groundnut (peanuts)')!;
    expect(peanut.checks.compatibleAndAllergenSafe).toBe(false);
    expect(peanut.blockingReasons.some((r) => /restricted allergen: peanuts/i.test(r))).toBe(true);

    // Dietary mismatch (recipe requires vegan, moong lacks vegan tag)
    metadata.compatibility['whole green moong'].dietaryTags = ['veg'];
    recipe.dietaryRequirement = 'vegan';
    // Role mismatch (horse gram only compatible with flour_base)
    metadata.compatibility['horse gram (hurali)'].compatibleRoles = ['flour_base'];

    const eval2 = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    expect(eval2.recommended).toBeNull();
    const hurali = eval2.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    const moong = eval2.candidates.find((c) => c.ingredient.normalizedName === 'whole green moong')!;
    expect(hurali.blockingReasons.some((r) => /culinary role/i.test(r))).toBe(true);
    expect(moong.blockingReasons.some((r) => /dietary requirement/i.test(r))).toBe(true);
  });

  it('Gate 5: blocks candidates when nutrition is unverified, sourceRef is blank, or base-dish nutrition is missing', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    metadata.nutrition['horse gram (hurali)'].sourceRef = '   ';
    metadata.nutrition['whole green moong'].status = 'unverified';

    const eval1 = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    expect(eval1.recommended).toBeNull();
    const hurali = eval1.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    const moong = eval1.candidates.find((c) => c.ingredient.normalizedName === 'whole green moong')!;
    expect(hurali.checks.verifiedNutrition).toBe(false);
    expect(moong.checks.verifiedNutrition).toBe(false);

    // Base dish nutrition missing
    const { ingredients: ing2, recipe: rec2, metadata: meta2 } = buildVerifiedFixture();
    rec2.otherNutritionPerServing = null;
    const eval2 = evaluateSubstitutions({
      ingredients: ing2,
      originalNormalizedName: 'toor dal',
      recipe: rec2,
      metadata: meta2,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    expect(eval2.recommended).toBeNull();
    expect(eval2.candidates.every((c) => !c.checks.verifiedNutrition)).toBe(true);
  });
});

describe('Ranking, calculations, weekly approvals, re-evaluation & non-mutation', () => {
  it('ranks multiple eligible alternatives accurately and calculates costs, savings, and score deltas', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    const origStockSnapshot = ingredients[1].stockKg;
    const origRecipeSnapshot = JSON.stringify(recipe);

    const evalRes = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;

    expect(evalRes.eligibleCandidates.map((c) => c.ingredient.normalizedName)).toEqual([
      'horse gram (hurali)',
      'whole green moong',
    ]);
    const top = evalRes.recommended!;
    expect(top.ingredient.normalizedName).toBe('horse gram (hurali)');
    expect(top.originalPoshanScore).not.toBeNull();
    expect(top.alternativePoshanScore!).toBeGreaterThan(top.originalPoshanScore!);
    expect(top.scoreDelta!).toBeGreaterThan(0);

    // Exact cost math for 200 servings * 0.06 kg = 12 kg
    // Orig line: 12 * 168 = 2016; Repl line: 12 * 95 = 1140; Diff = 876
    expect(top.originalQtyKg).toBe(12);
    expect(top.replacementQtyKg).toBe(12);
    expect(top.originalLineCost).toBe(2016);
    expect(top.replacementLineCost).toBe(1140);
    expect(top.costSavingsTotal).toBe(876);
    expect(top.costSavingsPct).toBeCloseTo(((2016 - 1140) / 2016) * 100, 1);

    // Weekly savings: (168 - 95) * 0.06 * (200 * 6) = 5256
    expect(evalRes.servingsPerWeek).toBe(1200);
    expect(top.estimatedWeeklySavings).toBe(5256);

    // Current week period Mon 28 Dec 2026 – Sun 3 Jan 2027
    expect(top.validityPeriod).toEqual(getCurrentWeekPeriod(FIXED_NOW));
    expect(top.validityPeriod.startDate).toBe('2026-12-28');
    expect(top.validityPeriod.endDate).toBe('2027-01-03');

    // Nutrition comparison populated
    expect(top.nutritionComparison?.proteinDeltaPer100g).toBe(4);
    expect(top.nutritionComparison?.ironDeltaPer100g).toBe(3.5);
    expect(top.nutritionComparison?.fibreDeltaPer100g).toBe(4);

    // Must not mutate inventory stock or recipe
    expect(ingredients[1].stockKg).toBe(origStockSnapshot);
    expect(JSON.stringify(recipe)).toBe(origRecipeSnapshot);
  });

  it('creates weekly approvals and flags them for re-evaluation on price rise, stock drop, or expiry', () => {
    const { ingredients, recipe, metadata } = buildVerifiedFixture();
    const evalRes = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    const approval = createWeeklyApproval(evalRes, evalRes.recommended!, 'manager@canteen.local');
    expect(approval.status).toBe('active');
    expect(approval.validFrom).toBe('2026-12-28');
    expect(approval.validUntil).toBe('2027-01-03');

    // Still active when stock covers weekly demand (1200 * 0.06 = 72 kg) and price unchanged
    const stillActive = reevaluateApprovals([approval], ingredients, metadata, 'mixed', 'equal', FIXED_NOW);
    expect(stillActive[0].status).toBe('active');
    expect(stillActive[0].reevaluationIssues).toHaveLength(0);

    // Price spike makes replacement more expensive than original -> needs re-evaluation
    const pricey = ingredients.map((i) =>
      i.normalizedName === 'horse gram (hurali)' ? { ...i, purchasePricePerKg: 175 } : i,
    );
    const afterPrice = reevaluateApprovals([approval], pricey, metadata, 'mixed', 'equal', FIXED_NOW);
    expect(afterPrice[0].status).toBe('needs_reevaluation');
    expect(afterPrice[0].reevaluationIssues.some((s) => /not strictly lower/i.test(s))).toBe(true);

    // Stock drop below weekly demand (72 kg) -> needs re-evaluation
    const lowStock = ingredients.map((i) =>
      i.normalizedName === 'horse gram (hurali)' ? { ...i, stockKg: 40 } : i,
    );
    const afterStock = reevaluateApprovals([approval], lowStock, metadata, 'mixed', 'equal', FIXED_NOW);
    expect(afterStock[0].status).toBe('needs_reevaluation');
    expect(afterStock[0].reevaluationIssues.some((s) => /Insufficient stock/i.test(s))).toBe(true);

    // Validity period ended -> needs re-evaluation
    const nextWeek = new Date('2027-01-05T10:00:00.000Z');
    const afterExpiry = reevaluateApprovals([approval], ingredients, metadata, 'mixed', 'equal', nextWeek);
    expect(afterExpiry[0].status).toBe('needs_reevaluation');
    expect(afterExpiry[0].reevaluationIssues.some((s) => /Validity period ended/i.test(s))).toBe(true);

    // Undone approvals remain untouched
    const undone = { ...approval, status: 'undone' as const };
    const afterUndone = reevaluateApprovals([undone], pricey, metadata, 'mixed', 'equal', nextWeek);
    expect(afterUndone[0].status).toBe('undone');
  });
});
