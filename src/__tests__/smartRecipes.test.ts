import { describe, expect, it } from 'vitest';
import { createSampleIngredients, type IngredientRecord } from '@/lib/ingredients';
import { ALL_RECIPES, STARTING_MENU } from '@/lib/scoring';
import {
  createDefaultCompatibilityProfiles,
  createDefaultRecipes,
  createWeeklyApproval,
  evaluateSubstitutions,
  type ApprovedWeeklySubstitution,
  type SubstitutionMetadataStore,
} from '@/lib/substitutions';
import {
  SERVING_PRESETS,
  buildChefShareUrl,
  buildDownloadableRecipeSheetHtml,
  clampServings,
  computeScaledRecipe,
  findMatchingApproval,
  getSmartRecipes,
  loadRecipePreferences,
  saveRecipePreferences,
  type StorageLike,
} from '@/lib/smartRecipes';

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeIngredient(
  overrides: Partial<IngredientRecord> & Pick<IngredientRecord, 'id' | 'name'>,
): IngredientRecord {
  return {
    normalizedName: overrides.name.trim().toLowerCase().replace(/\s+/g, ' '),
    category: 'pulse',
    unit: 'kg',
    purchasePricePerKg: 100,
    marketRefPricePerKg: 95,
    marketRefDate: null,
    previousPricePerKg: 100,
    stockKg: 100,
    weeklyRequiredKg: 20,
    allergenInfo: 'Pending verification',
    nutritionStatus: 'pending_verification',
    dataSource: 'manual',
    lastUpdated: '2026-12-28T08:00:00.000Z',
    notes: '',
    ...overrides,
  };
}

const FIXED_NOW = new Date('2026-12-29T10:00:00.000Z');

describe('Smart Recipe Cards — preservation, translations, videos & share links', () => {
  it('preserves all 8 existing Recipe Bank dishes and all 5 canteen menu dishes with 3-language instructions', () => {
    const defs = getSmartRecipes();
    const bank = defs.filter((r) => r.group === 'report' || r.group === 'draft');
    const menu = defs.filter((r) => r.group === 'menu');

    expect(bank).toHaveLength(ALL_RECIPES.length);
    expect(menu).toHaveLength(STARTING_MENU.length);
    expect(defs.filter((r) => r.group === 'report')).toHaveLength(3);
    expect(defs.filter((r) => r.group === 'draft')).toHaveLength(5);

    for (const r of defs) {
      expect(r.instructions.en.steps.length).toBeGreaterThan(0);
      expect(r.instructions.kn.steps.length).toBeGreaterThan(0);
      expect(r.instructions.hi.steps.length).toBeGreaterThan(0);
      // Newly added Kannada & Hindi translations must be honestly marked unreviewed
      expect(r.instructions.kn.reviewStatus).toBe('unreviewed_draft');
      expect(r.instructions.hi.reviewStatus).toBe('unreviewed_draft');
      // Never fabricate video URLs
      if (r.video) {
        expect(r.video.url).toMatch(/^https:\/\//);
        expect(r.video.isReference).toBe(true);
      }
    }

    const ragiMudde = defs.find((r) => r.id === 'ragimudde')!;
    expect(ragiMudde.video?.url).toBe('https://www.youtube.com/shorts/a7iQ5pgFCxE');
    const ragiDosa = defs.find((r) => r.id === 'ragidosa')!;
    expect(ragiDosa.video).toBeNull();
  });

  it('builds recipe-specific Chef Video Portal share links and persists UI preferences', () => {
    const ragiMudde = getSmartRecipes().find((r) => r.id === 'ragimudde')!;
    expect(buildChefShareUrl(ragiMudde, 'https://example.org/poshanplate/')).toBe(
      'https://example.org/poshanplate/#/chef/ragimudde',
    );
    expect(SERVING_PRESETS).toEqual([50, 100, 200, 500]);

    const store = memoryStorage();
    saveRecipePreferences({ customServingsByRecipe: { ragimudde: 250 }, preferredLang: 'kn' }, store);
    expect(loadRecipePreferences(store)).toEqual({
      customServingsByRecipe: { ragimudde: 250 },
      preferredLang: 'kn',
    });
  });
});

describe('Smart Recipe Cards — scaling, cost recalculation & inventory availability', () => {
  it('scales ingredient quantities and recalculates full live repository costs across presets and custom servings', () => {
    const ragiMudde = getSmartRecipes().find((r) => r.id === 'ragimudde')!;
    const ingredients = createSampleIngredients();

    const s50 = computeScaledRecipe({ recipe: ragiMudde, servings: 50, ingredients, profile: 'mixed', weights: 'equal' });
    const s200 = computeScaledRecipe({ recipe: ragiMudde, servings: 200, ingredients, profile: 'mixed', weights: 'equal' });
    const sCustom = computeScaledRecipe({ recipe: ragiMudde, servings: 137, ingredients, profile: 'mixed', weights: 'equal' });

    expect(s50.hasCompleteIngredientPricing).toBe(true);
    expect(s50.costBasis).toBe('repository_complete');
    // Sample seeded records must NEVER be labelled as live market prices
    expect(s50.priceSourceSummary).toBe('sample');
    expect(s50.priceSourceLabel).toBe('Sample');
    expect(s50.verificationLabel).toContain('Sample prices');
    expect(s50.verificationLabel.toLowerCase()).not.toContain('live');

    // Exact cost reconciliation: sum of rounded line costs + additional costs === totalRecipeCost
    const lineSum = s50.lines.reduce((sum, l) => sum + (l.lineCost ?? 0), 0);
    expect(s50.knownIngredientCostTotal).toBeCloseTo(lineSum, 2);
    expect(s50.totalRecipeCost!).toBeCloseTo(lineSum + s50.otherCostTotal, 2);
    expect(s50.costPerServing).toBeCloseTo(s50.totalRecipeCost! / 50, 2);

    // Downloadable HTML sheet reconciles subtotal, additional costs, and total
    const html50 = buildDownloadableRecipeSheetHtml(s50, 'https://example.org/#/chef/ragimudde');
    expect(html50).toContain('Ingredients subtotal');
    expect(html50).toContain('Additional costs');
    expect(html50).toContain('Estimated batch total (reconciled)');
    expect(html50).toContain('(Sample)');

    expect(s200.lines[0].requiredQtyKg).toBeCloseTo(s50.lines[0].requiredQtyKg * 4, 5);
    expect(s200.totalRecipeCost!).toBeCloseTo(s50.totalRecipeCost! * 4, 1);
    expect(sCustom.servings).toBe(137);
    expect(sCustom.lines[0].requiredQtyKg).toBeCloseTo(0.12 * 137, 2);

    // Invalid/negative servings clamp safely
    expect(clampServings(-10, 100)).toBe(1);
    expect(clampServings(Number.NaN, 100)).toBe(100);
    expect(clampServings(99999, 100)).toBe(5000);
  });

  it('distinguishes Sample, Manual, Cached, Live market, and Mixed price source labels accurately', () => {
    const ragiMudde = getSmartRecipes().find((r) => r.id === 'ragimudde')!;
    const manualAll = createSampleIngredients().map((i) => ({ ...i, dataSource: 'manual' as const }));
    expect(
      computeScaledRecipe({ recipe: ragiMudde, servings: 100, ingredients: manualAll, profile: 'mixed', weights: 'equal' }).priceSourceLabel,
    ).toBe('Manual');

    const cachedAll = createSampleIngredients().map((i) => ({ ...i, dataSource: 'cached' as const }));
    expect(
      computeScaledRecipe({ recipe: ragiMudde, servings: 100, ingredients: cachedAll, profile: 'mixed', weights: 'equal' }).priceSourceLabel,
    ).toBe('Cached');

    const liveAll = createSampleIngredients().map((i) => ({ ...i, dataSource: 'live' as const }));
    expect(
      computeScaledRecipe({ recipe: ragiMudde, servings: 100, ingredients: liveAll, profile: 'mixed', weights: 'equal' }).priceSourceLabel,
    ).toBe('Live market');

    const mixed = createSampleIngredients().map((i) =>
      i.normalizedName === 'ragi flour (finger millet)' ? { ...i, dataSource: 'manual' as const } : i,
    );
    const mixedRes = computeScaledRecipe({ recipe: ragiMudde, servings: 100, ingredients: mixed, profile: 'mixed', weights: 'equal' });
    expect(mixedRes.priceSourceSummary).toBe('mixed');
    expect(mixedRes.priceSourceLabel).toBe('Mixed sources');
  });

  it('prioritizes canteen actual purchase price over AGMARKNET wholesale reference', () => {
    const ragiMudde = getSmartRecipes().find((r) => r.id === 'ragimudde')!;
    const base = createSampleIngredients().map((i) =>
      i.normalizedName === 'ragi flour (finger millet)'
        ? { ...i, purchasePricePerKg: 60, marketRefPricePerKg: 40 }
        : i,
    );
    const res = computeScaledRecipe({ recipe: ragiMudde, servings: 100, ingredients: base, profile: 'mixed', weights: 'equal' });
    const ragiLine = res.lines.find((l) => l.normalizedName === 'ragi flour (finger millet)')!;
    expect(ragiLine.unitPricePerKg).toBe(60);
    expect(ragiLine.priceBasis).toBe('purchase');
    expect(ragiLine.lineCost).toBeCloseTo(60 * 12, 2);
  });

  it('detects sufficient, low stock (with exact shortage), out_of_stock, and unlinked ingredients', () => {
    const chapati = getSmartRecipes().find((r) => r.id === 'chapati')!; // has whole wheat flour unlinked
    const ingredients = createSampleIngredients().map((i) => {
      if (i.normalizedName === 'whole green moong') return { ...i, stockKg: 2 }; // need 5 kg for 100 srv
      if (i.normalizedName === 'tomato (hybrid)') return { ...i, stockKg: 0 };
      return i;
    });

    const res = computeScaledRecipe({ recipe: chapati, servings: 100, ingredients, profile: 'mixed', weights: 'equal' });
    const moong = res.lines.find((l) => l.normalizedName === 'whole green moong')!;
    const tomato = res.lines.find((l) => l.normalizedName === 'tomato (hybrid)')!;
    const oil = res.lines.find((l) => l.normalizedName === 'cooking oil (refined sunflower)')!;
    const atta = res.lines.find((l) => l.normalizedName === 'whole wheat flour (atta)')!;

    expect(moong.stockStatus).toBe('low');
    expect(moong.shortageKg).toBe(3);
    expect(tomato.stockStatus).toBe('out_of_stock');
    expect(oil.stockStatus).toBe('sufficient');
    expect(atta.stockStatus).toBe('unlinked');

    expect(res.shortageCount).toBe(1);
    expect(res.outOfStockCount).toBe(1);
    expect(res.unlinkedIngredientCount).toBe(1);
    expect(res.hasCompleteIngredientPricing).toBe(false);
    expect(res.costBasis).toBe('partial_estimate');
    expect(res.totalRecipeCost).toBeNull();
  });
});

describe('Smart Recipe Cards — Module 2 substitution overlay & missing data honesty', () => {
  function buildSwapScenario() {
    const ingredients: IngredientRecord[] = [
      makeIngredient({
        id: 'ing-toor',
        name: 'Toor dal',
        purchasePricePerKg: 168,
        previousPricePerKg: 135,
        stockKg: 6,
        weeklyRequiredKg: 18,
      }),
      makeIngredient({
        id: 'ing-hurali',
        name: 'Horse gram (Hurali)',
        purchasePricePerKg: 95,
        stockKg: 120,
        weeklyRequiredKg: 20,
      }),
      makeIngredient({
        id: 'ing-tomato',
        name: 'Tomato (Hybrid)',
        purchasePricePerKg: 42,
        stockKg: 60,
        weeklyRequiredKg: 20,
      }),
      makeIngredient({
        id: 'ing-rice',
        name: 'Sona masoori rice',
        purchasePricePerKg: 58,
        stockKg: 120,
        weeklyRequiredKg: 40,
      }),
    ];

    const subRecipe = {
      ...createDefaultRecipes()[0], // recipe-sambar
      otherNutritionPerServing: {
        protein: 5.5,
        iron: 1.1,
        fibre: 1.5,
        complement: true,
        sourceRef: 'UNIT-TEST-BASE',
        status: 'verified' as const,
        verifiedAt: '2026-12-28T00:00:00.000Z',
      },
    };

    const metadata: SubstitutionMetadataStore = {
      nutrition: {
        'toor dal': {
          normalizedName: 'toor dal',
          proteinPer100g: 20,
          ironPer100g: 3,
          fibrePer100g: 6,
          complement: true,
          status: 'verified',
          sourceRef: 'UNIT-TEST-TOOR',
          verifiedAt: '2026-12-28T00:00:00.000Z',
        },
        'horse gram (hurali)': {
          normalizedName: 'horse gram (hurali)',
          proteinPer100g: 24,
          ironPer100g: 6.5,
          fibrePer100g: 10,
          complement: true,
          status: 'verified',
          sourceRef: 'UNIT-TEST-HURALI',
          verifiedAt: '2026-12-28T00:00:00.000Z',
        },
      },
      compatibility: {
        ...createDefaultCompatibilityProfiles(),
        'toor dal': { normalizedName: 'toor dal', compatibleRoles: ['sambar_base'], dietaryTags: ['veg', 'vegan'], allergenStatus: 'verified', allergens: [] },
        'horse gram (hurali)': { normalizedName: 'horse gram (hurali)', compatibleRoles: ['sambar_base'], dietaryTags: ['veg', 'vegan'], allergenStatus: 'verified', allergens: [] },
      },
      recipes: [subRecipe],
      approvals: [],
    };

    const evalRes = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe: subRecipe,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;
    metadata.approvals = [createWeeklyApproval(evalRes, evalRes.recommended!, 'admin@test.local')];
    return { ingredients, metadata };
  }

  it('overlays an active nutrition-improving swap without modifying the original recipe', () => {
    const { ingredients, metadata } = buildSwapScenario();
    const sambarCard = getSmartRecipes().find((r) => r.id === 'menu-sambar')!;
    const originalSnapshot = JSON.stringify(sambarCard);

    const withSwap = computeScaledRecipe({
      recipe: sambarCard,
      servings: 200,
      ingredients,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      applyApprovedSwap: true,
      now: FIXED_NOW,
    });

    expect(withSwap.substitutionApplied).toBe(true);
    expect(withSwap.activeSubstitution?.status).toBe('active');
    expect(withSwap.effectiveScore).toBeGreaterThan(withSwap.activeSubstitution!.originalPoshanScore);
    expect(withSwap.activeSubstitution!.costSavingsForBatch).toBeCloseTo((168 - 95) * 0.06 * 200, 1);
    const swappedLine = withSwap.lines.find((l) => l.isSubstituted)!;
    expect(swappedLine.normalizedName).toBe('horse gram (hurali)');
    expect(swappedLine.originalDisplayName).toBe('Toor dal');

    // Original recipe remains completely unmodified
    expect(JSON.stringify(sambarCard)).toBe(originalSnapshot);

    // Toggling swap preview off restores original ingredient line
    const withoutSwap = computeScaledRecipe({
      recipe: sambarCard,
      servings: 200,
      ingredients,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      applyApprovedSwap: false,
      now: FIXED_NOW,
    });
    expect(withoutSwap.substitutionApplied).toBe(false);
    expect(withoutSwap.lines.some((l) => l.normalizedName === 'toor dal')).toBe(true);
  });

  it('rejects nutritionally inferior swaps and flags invalidated swaps for re-evaluation', () => {
    const sambarCard = getSmartRecipes().find((r) => r.id === 'menu-sambar')!;
    const inferiorApproval: ApprovedWeeklySubstitution = {
      id: 'bad-swap',
      recipeId: 'recipe-sambar',
      dishName: 'Rice + sambar meals',
      roleTag: 'sambar_base',
      originalNormalizedName: 'toor dal',
      originalName: 'Toor dal',
      replacementNormalizedName: 'horse gram (hurali)',
      replacementName: 'Horse gram (Hurali)',
      servingsPerWeekSnapshot: 1200,
      originalPricePerKgSnapshot: 168,
      replacementPricePerKgSnapshot: 60,
      originalPoshanScoreSnapshot: 55,
      alternativePoshanScoreSnapshot: 50,
      scoreDeltaSnapshot: -5,
      costSavingsPctSnapshot: 64,
      estimatedWeeklySavingsSnapshot: 5000,
      validFrom: '2026-12-28',
      validUntil: '2027-01-03',
      approvedAt: '2026-12-28T00:00:00.000Z',
      approvedByEmail: 'admin@test.local',
      reason: 'Cheaper only',
      status: 'active',
      reevaluationIssues: [],
    };
    expect(findMatchingApproval(sambarCard, [inferiorApproval])).toBeNull();

    // Active valid swap becomes needs_reevaluation when stock drops below weekly need
    const { ingredients, metadata } = buildSwapScenario();
    const lowStock = ingredients.map((i) =>
      i.normalizedName === 'horse gram (hurali)' ? { ...i, stockKg: 10 } : i,
    );
    const rechecked = computeScaledRecipe({
      recipe: sambarCard,
      servings: 200,
      ingredients: lowStock,
      metadata,
      profile: 'mixed',
      weights: 'equal',
      applyApprovedSwap: true,
      now: FIXED_NOW,
    });
    expect(rechecked.activeSubstitution?.status).toBe('needs_reevaluation');
    expect(rechecked.substitutionApplied).toBe(false);
  });

  it('never fabricates allergen-free claims and safely escapes downloadable HTML recipe sheets', () => {
    const ragiDosa = getSmartRecipes().find((r) => r.id === 'ragidosa')!;
    const scaled = computeScaledRecipe({
      recipe: ragiDosa,
      servings: 100,
      ingredients: createSampleIngredients(),
      profile: 'mixed',
      weights: 'equal',
    });

    expect(scaled.allergenTags).toContain('Peanuts');
    expect(scaled.allergenPending).toBe(true);
    expect(scaled.verificationBadge).not.toBe('verified');

    const html = buildDownloadableRecipeSheetHtml(scaled, 'https://example.org/#/chef/ragidosa');
    expect(html).toContain('Ragi dosa + peanut chutney');
    expect(html).toContain('100 servings');
    expect(html).toContain('Cooking video not available.');
    expect(html).toContain('Unreviewed translation');
    expect(html).toContain('Peanuts');

    const htmlWithOverride = buildDownloadableRecipeSheetHtml(
      scaled,
      'https://example.org/#/chef/ragidosa',
      {
        url: 'https://youtu.be/HQz39q7zZNc',
        title: 'Kitchen Ragi Dosa Guide',
        attribution: 'Mess Cook',
      },
    );
    expect(htmlWithOverride).toContain('Kitchen Ragi Dosa Guide');
    expect(htmlWithOverride).toContain('https://youtu.be/HQz39q7zZNc');
  });
});
