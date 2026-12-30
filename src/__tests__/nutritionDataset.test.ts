import { describe, expect, it } from 'vitest';
import { createSampleIngredients, type StorageLike } from '@/lib/ingredients';
import {
  buildBlankNutritionCsvTemplate,
  computeAutoMappings,
  computeNutritionDatasetSummary,
  createLocalNutritionRepository,
  filterNutritionRecords,
  formatPercentValue,
  isRecordAuthorisedForCalculation,
  NUTRITION_CSV_HEADERS,
  parseNutritionCsv,
  type NutritionRecordInput,
} from '@/lib/nutritionDataset';
import {
  calculateCentralizedRecipeCost,
  calculateRecipeNutrition,
  CANONICAL_MENU_SPECS,
  MISSING_RECIPE_INGREDIENTS,
} from '@/lib/nutritionCostService';
import { formatWeightPct, STARTING_MENU } from '@/lib/scoring';
import {
  createDefaultRecipes,
  createInitialMetadataStore,
  evaluateSubstitutions,
  mergeAuthorisedDatasetNutrition,
} from '@/lib/substitutions';
import { computeScaledRecipe, getSmartRecipes } from '@/lib/smartRecipes';
import { buildMonthlyImpactReport, buildMonthlyReportCsv, buildMonthlyReportHtml } from '@/lib/monthlyReport';
import { processAssistantCommand } from '@/lib/voiceAssistant';

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

/** Clearly synthetic lab-test fixtures — NOT ICMR-NIN IFCT 2017 records. */
function makeSyntheticAuthorisedRecord(overrides: Partial<NutritionRecordInput> = {}): NutritionRecordInput {
  return {
    foodCode: 'SYN-LAB-001',
    name: 'Toor dal',
    alternativeNames: ['Pigeon pea'],
    localNames: ['Togari bele'],
    category: 'pulse',
    state: 'raw',
    ediblePortionBasis: 1,
    yieldFactorToCooked: null,
    proteinPer100g: 20,
    ironPer100g: 3.5,
    fibrePer100g: 8,
    energyKcalPer100g: 320,
    isComplementaryProtein: true,
    sourceCitation: 'Synthetic Internal Unit Test Fixture v1',
    sourcePermission: 'internal_lab',
    verificationStatus: 'verified',
    notes: 'Synthetic test record only',
    ...overrides,
  };
}

describe('Phase 8A: Unified Nutrition Dataset Repository', () => {
  it('starts completely empty with zero embedded IFCT records', () => {
    const repo = createLocalNutritionRepository(makeMemoryStorage());
    const store = repo.load();
    expect(store.records).toHaveLength(0);
    expect(Object.keys(store.mappings)).toHaveLength(0);
  });

  it('generates a blank headers-only CSV template', () => {
    const csv = buildBlankNutritionCsvTemplate();
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(NUTRITION_CSV_HEADERS.join(','));
  });

  it('parses valid multi-category CSV rows with BOM, quoted fields, and percentage edible portion', () => {
    const csv =
      '\uFEFF' +
      NUTRITION_CSV_HEADERS.join(',') +
      '\n' +
      'TST-01,"Horse gram (Hurali)",kulthi;madras gram,Hurali,pulse,raw,100%,,21.0,5.0,9.5,310,true,"Internal lab report #1",internal_lab,verified,"Test pulse"\n' +
      'TST-02,Egg whole,hen egg,Motte,egg,raw,88%,,12.5,1.8,0,150,true,"Internal lab report #2",authorised,verified,"Edible basis"\n' +
      'TST-03,Rohu fish,,Meenu,fish,raw,75%,,16.0,1.2,0,,true,"Internal lab report #3",authorised,verified,"Blank energy stays null"\n' +
      'TST-04,Chicken breast,,Koli,meat,cooked,1,,25.0,1.0,0,165,true,"Internal lab report #4",authorised,verified,"Cooked"\n' +
      'TST-05,Curd (dahi),,Mosaru,dairy,raw,1,,3.2,0.1,0,60,true,"Pending source doc",pending_permission,pending_review,"Pending"\n' +
      'TST-06,Ragi flour,finger millet,Ragi,millet,raw,100,,7.0,3.8,11.0,330,false,"Internal lab report #5",authorised,verified,"Normalized from 100"';

    const parsed = parseNutritionCsv(csv, []);
    expect(parsed.issues).toHaveLength(0);
    expect(parsed.duplicatesSkipped).toBe(0);
    expect(parsed.validRows).toHaveLength(6);

    const horseGram = parsed.validRows.find((r) => r.foodCode === 'TST-01')!;
    expect(horseGram.ediblePortionBasis).toBe(1);
    expect(horseGram.alternativeNames).toEqual(['kulthi', 'madras gram']);

    const fish = parsed.validRows.find((r) => r.foodCode === 'TST-03')!;
    expect(fish.energyKcalPer100g).toBeNull();
  });

  it('rejects negative/invalid nutrients, blocks verified status when permission is pending, and keeps blank nutrients as null', () => {
    const csv = [
      NUTRITION_CSV_HEADERS.join(','),
      // Blank energy allowed on verified record; stays null (never 0)
      'TST-A,Tomato (Hybrid),,Tamatar,vegetable,raw,95%,,0.9,0.5,1.2,,false,"Lab test A",internal_lab,verified,',
      // Negative protein rejected
      'TST-B,Bad neg,,Bad,vegetable,raw,1,,-1,0.5,1.2,20,false,"Lab test B",internal_lab,verified,',
      // Verified with pending_permission rejected
      'TST-C,Pending verified,,Pend,grain,raw,1,,7,1,2,340,false,"IFCT pending",pending_permission,verified,',
      // Missing citation rejected on verified
      'TST-D,No cite,,Cite,grain,raw,1,,7,1,2,340,false,,authorised,verified,',
      // Blank core nutrients on pending_review stay null
      'TST-E,Incomplete draft,,Draft,vegetable,raw,1,,,,,,false,"Pending",pending_permission,pending_review,',
    ].join('\n');

    const parsed = parseNutritionCsv(csv, []);
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.validRows[0].foodCode).toBe('TST-A');
    expect(parsed.validRows[0].energyKcalPer100g).toBeNull();
    expect(parsed.validRows[1].foodCode).toBe('TST-E');
    expect(parsed.validRows[1].proteinPer100g).toBeNull();
    expect(parsed.validRows[1].ironPer100g).toBeNull();
    expect(parsed.validRows[1].fibrePer100g).toBeNull();
    expect(parsed.issues).toHaveLength(3);
  });

  it('detects duplicates inside CSV and against existing stored records by foodCode and name+state', async () => {
    const repo = createLocalNutritionRepository(makeMemoryStorage());
    await repo.createRecord(makeSyntheticAuthorisedRecord());
    const existing = repo.load().records;

    const csv = [
      NUTRITION_CSV_HEADERS.join(','),
      // Duplicate foodCode of existing
      'syn-lab-001,Another dal,,Dal,pulse,raw,1,,20,3,8,320,"Ref",internal_lab,verified,',
      // Duplicate name + state of existing
      'SYN-LAB-099,Toor dal,,Dal,pulse,raw,1,,20,3,8,320,"Ref",internal_lab,verified,',
      // Same name but COOKED state is strictly allowed (raw vs cooked separated)
      'SYN-LAB-002,Toor dal,,Dal,pulse,cooked,1,,7,1,3,110,"Ref",internal_lab,verified,',
      // Duplicate inside CSV
      'SYN-LAB-002,Toor dal dup,,Dal,pulse,cooked,1,,7,1,3,110,"Ref",internal_lab,verified,',
    ].join('\n');

    const parsed = parseNutritionCsv(csv, existing);
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0].foodCode).toBe('SYN-LAB-002');
    expect(parsed.validRows[0].state).toBe('cooked');
    expect(parsed.duplicatesSkipped).toBe(3);
    expect(parsed.issues.map((i) => i.kind)).toEqual([
      'duplicate_existing',
      'duplicate_existing',
      'duplicate_in_csv',
    ]);
  });

  it('enforces authorisation gate and separates raw vs cooked in auto-mapping & search', async () => {
    const repo = createLocalNutritionRepository(makeMemoryStorage());
    const auth = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'AUTH-1',
        name: 'Finger millet flour',
        alternativeNames: ['Ragi flour (Finger millet)'],
        localNames: ['Ragi hittu'],
        category: 'millet',
        state: 'raw',
        isComplementaryProtein: false,
      }),
    );
    const pending = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'PEND-1',
        name: 'Tomato (Hybrid)',
        category: 'vegetable',
        state: 'raw',
        sourcePermission: 'pending_permission',
        verificationStatus: 'pending_review',
        isComplementaryProtein: false,
      }),
    );
    await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'COOK-1',
        name: 'Sona masoori rice',
        category: 'grain',
        state: 'cooked',
        isComplementaryProtein: false,
      }),
    );

    expect(isRecordAuthorisedForCalculation(auth)).toBe(true);
    expect(isRecordAuthorisedForCalculation(pending)).toBe(false);

    const store = repo.load();
    const auto = computeAutoMappings(
      ['Ragi flour (Finger millet)', 'Tomato (Hybrid)', 'Sona masoori rice'],
      store,
      'raw',
    );
    expect(auto.mapped).toHaveLength(1);
    expect(auto.mapped[0].foodCode).toBe('AUTH-1');
    expect(auto.matchedPendingPermission).toHaveLength(1);
    expect(auto.matchedPendingPermission[0].foodCode).toBe('PEND-1');
    // Sona masoori rice only exists as COOKED, so RAW auto-map leaves it unmatched
    expect(auto.unmatched).toEqual(['Sona masoori rice']);

    // Search matches local name & code
    expect(filterNutritionRecords(store.records, { query: 'ragi hittu' })).toHaveLength(1);
    expect(filterNutritionRecords(store.records, { category: 'millet' })).toHaveLength(1);
    expect(filterNutritionRecords(store.records, { state: 'cooked' })).toHaveLength(1);
  });
});

describe('Phase 8A: Formatting & Centralized Cost/Nutrition Reconciliation', () => {
  it('formats decimal weights and fractions as readable percentages', () => {
    expect(formatWeightPct(1 / 3)).toBe('33.3%');
    expect(formatWeightPct(0.45)).toBe('45%');
    expect(formatWeightPct(0.3)).toBe('30%');
    expect(formatWeightPct(1)).toBe('100%');
    expect(formatPercentValue(0.85)).toBe('85%');
    expect(formatPercentValue(null)).toBe('—');
  });

  it('tracks missing recipe ingredients honestly without fabricating prices', () => {
    expect(MISSING_RECIPE_INGREDIENTS.length).toBe(5);
    const names = MISSING_RECIPE_INGREDIENTS.map((i) => i.normalizedName);
    expect(names).toContain('whole wheat flour (atta)');
    expect(names).toContain('jowar flour (sorghum)');
    expect(names).toContain('rajma (kidney beans)');
    expect(names).toContain('brown rice');
    expect(names).toContain('chickpeas (kabuli/kala chana)');
  });

  it('reconciles Rice + sambar meals identically across canonical service, Smart Recipe Cards, and Substitutions (Rs 55.00 exact, zero double counting)', () => {
    const ingredients = createSampleIngredients();
    const sambarSpec = CANONICAL_MENU_SPECS.sambar;
    expect(sambarSpec.otherCostPerServing).toBe(35.86);

    const central = calculateCentralizedRecipeCost(sambarSpec.lines, sambarSpec.otherCostPerServing, ingredients, 200);
    expect(central.hasCompletePricing).toBe(true);
    expect(central.costPerServing).toBe(55);
    expect(central.totalRecipeCost).toBe(11000);

    const smartSambar = getSmartRecipes().find((r) => r.id === 'menu-sambar')!;
    const scaled = computeScaledRecipe({
      recipe: smartSambar,
      servings: 200,
      ingredients,
      profile: 'mixed',
      weights: 'equal',
    });
    expect(scaled.costPerServing).toBe(55);
    expect(scaled.totalRecipeCost).toBe(11000);

    const defaultSubRecipe = createDefaultRecipes().find((r) => r.id === 'recipe-sambar')!;
    expect(defaultSubRecipe.otherCostPerServing).toBe(35.86);
    const evalRes = evaluateSubstitutions({
      ingredients,
      originalNormalizedName: 'toor dal',
      recipe: defaultSubRecipe,
      metadata: createInitialMetadataStore(),
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
    })!;
    expect(evalRes.candidates[0].originalCostPerServing).toBe(55);
    expect(evalRes.candidates[0].originalRecipeCostTotal).toBe(11000);
  });

  it('enforces raw/cooked separation and null propagation in calculateRecipeNutrition', async () => {
    const repo = createLocalNutritionRepository(makeMemoryStorage());
    const r1 = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'SYN-R1',
        name: 'Toor dal',
        state: 'raw',
        ediblePortionBasis: 1,
        proteinPer100g: 20,
        ironPer100g: 4,
        fibrePer100g: 8,
        energyKcalPer100g: 300,
      }),
    );
    const r2CookedNoYield = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'SYN-R2',
        name: 'Tomato (Hybrid)',
        category: 'vegetable',
        state: 'cooked',
        ediblePortionBasis: 1,
        yieldFactorToCooked: null,
        proteinPer100g: 1,
        ironPer100g: 0.5,
        fibrePer100g: 1,
        energyKcalPer100g: null,
        isComplementaryProtein: false,
      }),
    );
    await repo.setMapping('Toor dal', r1.id, 'raw', 'manual');
    await repo.setMapping('Tomato (Hybrid)', r2CookedNoYield.id, 'cooked', 'manual');

    // Mismatched cooked record on a raw line MUST be rejected (not silently combined)
    const mismatchCalc = calculateRecipeNutrition(
      [
        { normalizedName: 'toor dal', qtyPerServingKg: 0.05, weightState: 'raw' },
        { normalizedName: 'tomato (hybrid)', qtyPerServingKg: 0.05, weightState: 'raw' },
      ],
      repo.load(),
    );
    expect(mismatchCalc.status).toBe('partial');
    expect(mismatchCalc.stateMismatchLines).toEqual(['tomato (hybrid)']);
    expect(mismatchCalc.proteinG).toBeNull();
    expect(mismatchCalc.ironMg).toBeNull();
    expect(mismatchCalc.fibreG).toBeNull();
    expect(mismatchCalc.verifiedScoreV3).toBeNull();

    // Exact state match computes nutrients cleanly, keeping energyKcal null when any line lacks energy
    const matchedCalc = calculateRecipeNutrition(
      [
        { normalizedName: 'toor dal', qtyPerServingKg: 0.05, weightState: 'raw' },
        { normalizedName: 'tomato (hybrid)', qtyPerServingKg: 0.05, weightState: 'cooked' },
      ],
      repo.load(),
      { id: 'test', name: 'Test', role: 'meal', cost: 40, profile: 'mixed', weights: 'equal' },
    );
    expect(matchedCalc.status).toBe('verified');
    expect(matchedCalc.proteinG).toBe(10.5);
    expect(matchedCalc.ironMg).toBe(2.25);
    expect(matchedCalc.fibreG).toBe(4.5);
    expect(matchedCalc.energyKcal).toBeNull();
    expect(matchedCalc.verifiedScoreV3).not.toBeNull();
  });
});

describe('Phase 8A: Module Integrations', () => {
  it('merges authorised nutrition into substitutions without altering allergen or compatibility profiles', async () => {
    const repo = createLocalNutritionRepository(makeMemoryStorage());
    const authRec = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'SYN-M1',
        name: 'Toor dal',
        state: 'raw',
        proteinPer100g: 22,
        ironPer100g: 3,
        fibrePer100g: 7,
      }),
    );
    const pendingRec = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'SYN-M2',
        name: 'Horse gram (Hurali)',
        state: 'raw',
        sourcePermission: 'pending_permission',
        verificationStatus: 'pending_review',
      }),
    );
    await repo.setMapping('Toor dal', authRec.id, 'raw', 'manual');
    await repo.setMapping('Horse gram (Hurali)', pendingRec.id, 'raw', 'manual');

    const baseMeta = createInitialMetadataStore();
    const merged = mergeAuthorisedDatasetNutrition(baseMeta, repo.load(), 'raw');

    expect(merged.nutrition['toor dal']?.status).toBe('verified');
    expect(merged.nutrition['horse gram (hurali)']).toBeUndefined();
    // Allergen verification remains strictly untouched
    expect(merged.compatibility['toor dal'].allergenStatus).toBe('pending_verification');
    expect(merged.compatibility['groundnut (peanuts)'].allergenStatus).toBe('verified');
  });

  it('reports honest dataset status in Monthly Impact Report, exports, and Voice Assistant', async () => {
    const repo = createLocalNutritionRepository(makeMemoryStorage());
    const pend = await repo.createRecord(
      makeSyntheticAuthorisedRecord({
        foodCode: 'PEND-RPT',
        name: 'Toor dal',
        sourcePermission: 'pending_permission',
        verificationStatus: 'pending_review',
      }),
    );
    await repo.setMapping('Toor dal', pend.id, 'raw', 'manual');

    const store = repo.load();
    const summary = computeNutritionDatasetSummary(store, ['Toor dal']);
    expect(summary.totalRecords).toBe(1);
    expect(summary.authorisedAndVerified).toBe(0);
    expect(summary.pendingPermission).toBe(1);

    const report = buildMonthlyImpactReport({
      range: { mode: 'month', monthKey: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31' },
      source: 'actual',
      menu: STARTING_MENU,
      profile: 'mixed',
      weights: 'equal',
      ingredients: createSampleIngredients(),
      approvals: [],
      wasteLogs: [],
      forecastPlans: [],
      pilotMeasurements: [],
      publishedMeals: [],
      studentFeedback: [],
      nutritionStore: store,
    });
    const dqRow = report.dataQuality.find((d) => d.moduleName.includes('Nutrition Dataset'));
    expect(dqRow).toBeDefined();
    expect(dqRow?.classification).toBe('missing');
    expect(dqRow?.statusNote).toContain('0 authorised & verified');
    expect(dqRow?.statusNote).toContain('1 pending permission');
    expect(buildMonthlyReportCsv(report)).toContain('Pending-Permission Dataset Records,1');
    expect(buildMonthlyReportHtml(report)).toContain('0 authorised, 1 pending permission');

    // Voice assistant honors auth boundary
    const pubReply = processAssistantCommand('Show protein, iron and fibre', {
      menu: STARTING_MENU,
      profile: 'mixed',
      weights: 'equal',
      isAuthenticated: false,
      ingredients: [],
      approvals: [],
      wasteLogs: [],
      forecastPlans: [],
      nutritionStore: store,
      lang: 'en-IN',
    });
    expect(pubReply.text).toContain('modelled menu estimates only');

    const adminReply = processAssistantCommand('What is the price of toor dal?', {
      menu: STARTING_MENU,
      profile: 'mixed',
      weights: 'equal',
      isAuthenticated: true,
      ingredients: createSampleIngredients(),
      approvals: [],
      wasteLogs: [],
      forecastPlans: [],
      nutritionStore: store,
      lang: 'en-IN',
    });
    expect(adminReply.text).toContain('PEND-RPT');
    expect(adminReply.text).toContain('permission pending');
  });
});
