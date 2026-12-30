import { describe, expect, it } from 'vitest';
import { createSampleIngredients } from '@/lib/ingredients';
import {
  DEMO_SCENARIOS,
  buildSimulatedInventory,
  createDemoApproval,
  createDemoMetadataStore,
  createDemoModelledNutrition,
  createDemoRecipes,
  evaluateDemoSubstitutions,
  loadDemoApprovals,
  saveDemoApprovals,
} from '@/lib/substitutionsDemo';
import {
  STORAGE_KEY_SUBSTITUTIONS,
  evaluateSubstitutions,
  loadSubstitutionStore,
  type StorageLike,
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

const FIXED_NOW = new Date('2026-12-29T10:00:00.000Z');

describe('Demonstration Mode — Smart Ingredient Substitution Engine', () => {
  it('Scenario 1 (Dal Crisis): successfully recommends Horse Gram with strictly higher score & lower cost', () => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === 'scenario-dal-crisis')!;
    expect(scenario).toBeDefined();

    const simInventory = buildSimulatedInventory(createSampleIngredients(), scenario.overrides);
    const demoRecipes = createDemoRecipes();
    const recipe = demoRecipes.find((r) => r.id === scenario.recipeId)!;

    const evalRes = evaluateDemoSubstitutions({
      simulatedIngredients: simInventory,
      originalNormalizedName: scenario.targetIngredientNormalizedName,
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: scenario.defaultServings,
      now: FIXED_NOW,
    });

    expect(evalRes).not.toBeNull();
    expect(evalRes!.recommended).not.toBeNull();
    const rec = evalRes!.recommended!;

    // Must recommend Horse Gram (Hurali)
    expect(rec.ingredient.normalizedName).toBe('horse gram (hurali)');

    // Gate 1: Strictly higher Poshan Score v3
    expect(rec.checks.higherPoshanScore).toBe(true);
    expect(rec.alternativePoshanScore!).toBeGreaterThan(rec.originalPoshanScore!);
    expect(rec.scoreDelta!).toBeGreaterThan(0);

    // Gate 2: Strictly lower recipe cost
    expect(rec.checks.strictlyLowerCost).toBe(true);
    expect(rec.replacementRecipeCostTotal!).toBeLessThan(rec.originalRecipeCostTotal!);
    expect(rec.costSavingsPct!).toBeGreaterThan(40); // 175 vs 95 -> ~45.7% line savings

    // Gate 3: Sufficient stock
    expect(rec.checks.sufficientStock).toBe(true);
    expect(rec.ingredient.stockKg).toBe(100);
    expect(rec.replacementQtyKg).toBe(12);

    // Gate 4: Compatible and allergen safe
    expect(rec.checks.compatibleAndAllergenSafe).toBe(true);

    // Weekly savings calculated
    expect(rec.estimatedWeeklySavings!).toBeGreaterThan(5000);

    // Groundnut (peanuts) must be blocked due to restricted allergen in sambar
    const peanut = evalRes!.candidates.find((c) => c.ingredient.normalizedName === 'groundnut (peanuts)')!;
    expect(peanut.checks.compatibleAndAllergenSafe).toBe(false);
    expect(peanut.blockingReasons.some((r) => /restricted allergen: peanuts/i.test(r))).toBe(true);
    expect(peanut.eligible).toBe(false);

    // Moong qualifies as ranked #2 alternative
    const moong = evalRes!.candidates.find((c) => c.ingredient.normalizedName === 'whole green moong')!;
    expect(moong.eligible).toBe(true);
    expect(evalRes!.eligibleCandidates[1].ingredient.normalizedName).toBe('whole green moong');
  });

  it('Scenario 2 (Moong Fallback): promotes Whole Green Moong when Horse Gram is out of stock', () => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === 'scenario-moong-backup')!;
    expect(scenario).toBeDefined();

    const simInventory = buildSimulatedInventory(createSampleIngredients(), scenario.overrides);
    const demoRecipes = createDemoRecipes();
    const recipe = demoRecipes.find((r) => r.id === scenario.recipeId)!;

    const evalRes = evaluateDemoSubstitutions({
      simulatedIngredients: simInventory,
      originalNormalizedName: scenario.targetIngredientNormalizedName,
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: scenario.defaultServings,
      now: FIXED_NOW,
    })!;

    expect(evalRes.recommended).not.toBeNull();
    expect(evalRes.recommended!.ingredient.normalizedName).toBe('whole green moong');
    expect(evalRes.recommended!.checks.higherPoshanScore).toBe(true);
    expect(evalRes.recommended!.checks.strictlyLowerCost).toBe(true);

    // Horse gram must be blocked due to stock = 0
    const hurali = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(hurali.checks.sufficientStock).toBe(false);
    expect(hurali.blockingReasons.some((r) => /Insufficient stock/i.test(r))).toBe(true);
  });

  it('Scenario 3 (Allergen & Role Block): rejects incompatible roles and restricted allergens', () => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === 'scenario-allergen-role-block')!;
    const simInventory = buildSimulatedInventory(createSampleIngredients(), scenario.overrides);
    const demoRecipes = createDemoRecipes();
    const recipe = demoRecipes.find((r) => r.id === scenario.recipeId)!;

    const evalRes = evaluateDemoSubstitutions({
      simulatedIngredients: simInventory,
      originalNormalizedName: scenario.targetIngredientNormalizedName,
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: scenario.defaultServings,
      now: FIXED_NOW,
    })!;

    // No alternative passes all gates
    expect(evalRes.recommended).toBeNull();
    expect(evalRes.eligibleCandidates).toHaveLength(0);

    // Peanut blocked for allergen
    const peanut = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'groundnut (peanuts)')!;
    expect(peanut.blockingReasons.some((r) => /restricted allergen/i.test(r))).toBe(true);

    // Cooking oil and rice blocked for incompatible culinary role
    const oil = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'cooking oil (refined sunflower)')!;
    expect(oil.blockingReasons.some((r) => /culinary role/i.test(r))).toBe(true);

    const rice = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'sona masoori rice')!;
    expect(rice.blockingReasons.some((r) => /culinary role/i.test(r))).toBe(true);
  });

  it('Scenario 4 (Nutrition Inversion Block): rejects cheaper alternatives when Poshan Score does not improve', () => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === 'scenario-inferior-nutrition-block')!;
    const simInventory = buildSimulatedInventory(createSampleIngredients(), scenario.overrides);
    const demoRecipes = createDemoRecipes();
    const recipe = demoRecipes.find((r) => r.id === scenario.recipeId)!;

    // Provide an inferior modelled nutrition profile for Horse Gram (low protein/iron/fibre)
    const customNutrition = {
      ...createDemoModelledNutrition(),
      'horse gram (hurali)': {
        normalizedName: 'horse gram (hurali)',
        proteinPer100g: 8.0,
        ironPer100g: 1.0,
        fibrePer100g: 2.0,
        complement: true,
        status: 'verified' as const,
        sourceRef: 'INFERIOR-DEMO-TEST',
        verifiedAt: '2026-12-28T00:00:00.000Z',
      },
    };

    const evalRes = evaluateDemoSubstitutions({
      simulatedIngredients: simInventory,
      originalNormalizedName: scenario.targetIngredientNormalizedName,
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: scenario.defaultServings,
      now: FIXED_NOW,
      customNutrition,
    })!;

    const hurali = evalRes.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(hurali.checks.strictlyLowerCost).toBe(true);
    expect(hurali.checks.higherPoshanScore).toBe(false);
    expect(hurali.eligible).toBe(false);
    expect(hurali.blockingReasons.some((r) => /Poshan Score v3 does not improve/i.test(r))).toBe(true);
    expect(hurali.scoreDelta!).toBeLessThan(0);
  });

  it('Interactive simulation: price and stock sliders dynamically trigger gate changes', () => {
    const baseInventory = createSampleIngredients();
    const demoRecipes = createDemoRecipes();
    const recipe = demoRecipes.find((r) => r.id === 'recipe-sambar')!;

    // Test 1: Price slider increase above original price -> Gate 2 fails
    const priceSurgeInventory = buildSimulatedInventory(baseInventory, {
      'toor dal': { pricePerKg: 150 },
      'horse gram (hurali)': { pricePerKg: 165 }, // More expensive than Toor Dal!
    });

    const evalPrice = evaluateDemoSubstitutions({
      simulatedIngredients: priceSurgeInventory,
      originalNormalizedName: 'toor dal',
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;

    const huraliPrice = evalPrice.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(huraliPrice.checks.strictlyLowerCost).toBe(false);
    expect(huraliPrice.blockingReasons.some((r) => /Recipe cost is not strictly lower/i.test(r))).toBe(true);

    // Test 2: Stock slider drops below batch requirement (12 kg needed for 200 servings) -> Gate 3 fails
    const lowStockInventory = buildSimulatedInventory(baseInventory, {
      'toor dal': { pricePerKg: 175 },
      'horse gram (hurali)': { pricePerKg: 95, stockKg: 8 }, // Only 8 kg available!
    });

    const evalStock = evaluateDemoSubstitutions({
      simulatedIngredients: lowStockInventory,
      originalNormalizedName: 'toor dal',
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;

    const huraliStock = evalStock.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(huraliStock.checks.sufficientStock).toBe(false);
    expect(huraliStock.blockingReasons.some((r) => /Insufficient stock \(8 kg available, 12 kg needed/i.test(r))).toBe(true);
  });

  it('Demonstration Approvals: isolated storage, approval creation, and undo without modifying real data', () => {
    const storage = memoryStorage();
    const demoStore = createDemoMetadataStore();
    expect(demoStore.approvals).toHaveLength(0);

    const scenario = DEMO_SCENARIOS[0];
    const simInventory = buildSimulatedInventory(createSampleIngredients(), scenario.overrides);
    const recipe = createDemoRecipes().find((r) => r.id === scenario.recipeId)!;

    const evalRes = evaluateDemoSubstitutions({
      simulatedIngredients: simInventory,
      originalNormalizedName: scenario.targetIngredientNormalizedName,
      recipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: scenario.defaultServings,
      now: FIXED_NOW,
    })!;

    // Create demo approval
    const demoApproval = createDemoApproval(evalRes, evalRes.recommended!, 'manager@canteen.local');
    expect(demoApproval.isDemo).toBe(true);
    expect(demoApproval.nutritionBasis).toBe('modelled_demonstration');
    expect(demoApproval.status).toBe('active');
    expect(demoApproval.replacementNormalizedName).toBe('horse gram (hurali)');

    saveDemoApprovals([demoApproval], storage);

    // Loaded from demo storage
    const loadedDemo = loadDemoApprovals(storage);
    expect(loadedDemo).toHaveLength(1);
    expect(loadedDemo[0].id).toBe(demoApproval.id);
    expect(loadedDemo[0].isDemo).toBe(true);

    // CRITICAL: Real operational storage MUST remain completely untouched!
    const realStore = loadSubstitutionStore(storage);
    expect(realStore.approvals).toHaveLength(0);
    expect(storage.getItem(STORAGE_KEY_SUBSTITUTIONS)).toBeNull();

    // Undo demo approval
    const undoneDemo = loadedDemo.map((a) => (a.id === demoApproval.id ? { ...a, status: 'undone' as const } : a));
    saveDemoApprovals(undoneDemo, storage);
    const reloadedUndone = loadDemoApprovals(storage);
    expect(reloadedUndone[0].status).toBe('undone');
  });

  it('Verified Operations Mode honesty: retains strict verification gates and rejects unverified records', () => {
    const sample = createSampleIngredients();
    const recipe = createDemoRecipes()[0]; // unverified in operational store
    const realMetadata = loadSubstitutionStore(memoryStorage());

    // Without verified data in real metadata, Verified Operations Mode blocks candidates
    const opEval = evaluateSubstitutions({
      ingredients: sample,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata: realMetadata,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
      now: FIXED_NOW,
    })!;

    expect(opEval.recommended).toBeNull();
    expect(opEval.eligibleCandidates).toHaveLength(0);
    const hurali = opEval.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(hurali.checks.verifiedNutrition).toBe(false);
    expect(hurali.approvalBlocked).toBe(true);
  });
});
