import { describe, expect, it, vi } from 'vitest';
import {
  DOCA_GEOGRAPHIC_COVERAGE,
  DOCA_OFFICIAL_REFERENCE_LABEL,
  DOCA_PMS_2026_12_29_SNAPSHOT,
  DOCA_PMS_SOURCE_URL,
  DOCA_SNAPSHOT_DATE,
  NECC_ADVISORY_CLARIFICATION,
  STORAGE_KEY_MARKET_PRICES,
  appendHistoryEntries,
  applyMarketRefToIngredients,
  buildBlankAgmarknetCsvTemplate,
  computeMarketPriceSummary,
  computePriceChangeMetrics,
  computeRecordPriceChangeMetrics,
  createDefaultCommodityMappings,
  createDocaPms20261229Records,
  createEggPriceRecord,
  createInitialMarketPriceStore,
  evaluateRecordFreshness,
  getComparableCommodityTrends,
  getComparableSpikeAlerts,
  getEggTrendSeries,
  getOfficialWholesaleReferenceForIngredient,
  getUnmatchedIngredientsList,
  isCommodityFormCompatible,
  loadMarketPriceStore,
  matchLatestRecordForIngredient,
  normalizeCommodityKey,
  normalizeEggPricePerEgg,
  normalizeWeightPriceToKg,
  parseAgmarknetCsv,
  parseEggCsv,
  reevaluateSubstitutionsForMarketPrices,
  refreshMarketPricesViaProxy,
  saveMarketPriceStore,
  validateCommodityMapping,
  type MarketPriceHistoryEntry,
  type MarketPriceRecord,
  type StorageLike,
} from '@/lib/marketPrices';
import {
  DOCA_ALL_OBSERVATIONS,
  DOCA_PMS_FULL_SOURCE_NAME,
  DOCA_REPORTING_DATES,
  DOCA_RETAIL_OBSERVATION_COUNT,
  DOCA_TOTAL_OBSERVATION_COUNT,
  DOCA_WHOLESALE_OBSERVATION_COUNT,
} from '@/lib/docaEssentialCommoditiesData';
import {
  calculateCentralizedRecipeCostWithMarketRefs,
  recalculateMenuDishCosts,
} from '@/lib/nutritionCostService';
import {
  PRICE_SPIKE_THRESHOLD_PCT,
  createSampleIngredients,
  getEffectivePrice,
  type IngredientRecord,
} from '@/lib/ingredients';
import {
  createInitialMetadataStore,
  createWeeklyApproval,
  evaluateSubstitutions,
} from '@/lib/substitutions';
import {
  computeScaledRecipe,
  getSmartRecipes,
} from '@/lib/smartRecipes';
import {
  STARTING_MENU,
  avgOf,
  menuScore,
  scoreFull,
} from '@/lib/scoring';
import {
  buildSimulatedInventory,
  createDemoRecipes,
  evaluateDemoSubstitutions,
} from '@/lib/substitutionsDemo';

describe('Phase 9: price-unit normalization', () => {
  it('normalizes Rs/Quintal, Rs/100kg, Rs/50kg, Rs/kg, and Rs/Ton accurately to Rs/kg', () => {
    expect(normalizeWeightPriceToKg(4500, 'Rs/Quintal').pricePerKg).toBe(45);
    expect(normalizeWeightPriceToKg(3200, 'Rs/100kg').pricePerKg).toBe(32);
    expect(normalizeWeightPriceToKg(1750, 'Rs/50kg').pricePerKg).toBe(35);
    expect(normalizeWeightPriceToKg(62.5, 'Rs/kg').pricePerKg).toBe(62.5);
    expect(normalizeWeightPriceToKg(50000, 'Rs/Ton').pricePerKg).toBe(50);
  });

  it('rejects negative or non-finite prices', () => {
    expect(() => normalizeWeightPriceToKg(-10, 'Rs/kg')).toThrow();
    expect(() => normalizeWeightPriceToKg(Number.NaN, 'Rs/Quintal')).toThrow();
  });

  it('parses official AGMARKNET CSV with DD/MM/YYYY dates and marks imports as cached (never live)', () => {
    const csv = [
      buildBlankAgmarknetCsvTemplate(),
      'Karnataka,Bangalore,Yeshwanthpur,Tomato,Hybrid,FAQ,20/03/2026,2000,2600,2300,Rs/Quintal',
      'Karnataka,Bangalore,Yeshwanthpur,Arhar Dal (Tur Dal),,FAQ,20/03/2026,11000,12000,11500,Rs/Quintal',
    ].join('\n');

    const res = parseAgmarknetCsv(csv, [], '2026-03-20T06:00:00.000Z');
    expect(res.issues).toEqual([]);
    expect(res.validRecords).toHaveLength(2);
    expect(res.validRecords[0].priceDate).toBe('2026-03-20');
    expect(res.validRecords[0].normalizedModalPerKg).toBe(23);
    expect(res.validRecords[0].dataStatus).toBe('cached');
    expect(res.validRecords[1].normalizedModalPerKg).toBe(115);
    expect(res.validRecords[1].commodityForm).toBe('processed_dal');
  });

  it('rejects invalid CSV rows and skips duplicates', () => {
    const header = buildBlankAgmarknetCsvTemplate();
    const row = 'Karnataka,Bangalore,Yeshwanthpur,Tomato,Hybrid,FAQ,20/03/2026,2500,2000,2200,Rs/Quintal';
    const dupRow = 'Karnataka,Bangalore,Yeshwanthpur,Tomato,Hybrid,FAQ,20/03/2026,2000,2600,2300,Rs/Quintal';
    const res = parseAgmarknetCsv([header, row, dupRow, dupRow].join('\n'));
    expect(res.issues).toHaveLength(1);
    expect(res.validRecords).toHaveLength(1);
    expect(res.skippedDuplicates).toBe(1);
  });
});

describe('Phase 9: egg-price calculations & NECC advisory separation', () => {
  it('normalizes Rs/100 eggs, tray (30), dozen (12), and per egg accurately', () => {
    expect(normalizeEggPricePerEgg(540, 'Rs/100_eggs').pricePerEgg).toBe(5.4);
    expect(normalizeEggPricePerEgg(165, 'Rs/tray_30').pricePerEgg).toBe(5.5);
    expect(normalizeEggPricePerEgg(72, 'Rs/dozen').pricePerEgg).toBe(6);
    expect(normalizeEggPricePerEgg(5.75, 'Rs/egg').pricePerEgg).toBe(5.75);
  });

  it('keeps NECC advisory price separate from actual canteen purchase price', () => {
    const rec = createEggPriceRecord({
      region: 'Bengaluru (Karnataka)',
      priceDate: '2026-03-20',
      sourceUnit: 'Rs/100_eggs',
      rawAdvisoryPrice: 525,
      actualPurchasePricePerEgg: 5.8,
      sourceName: 'necc_manual',
    });
    expect(rec.normalizedPricePerEgg).toBe(5.25);
    expect(rec.actualPurchasePricePerEgg).toBe(5.8);
    expect(rec.sourceClarification).toBe(NECC_ADVISORY_CLARIFICATION);
    expect(rec.dataStatus).toBe('manual');
  });

  it('parses authorised egg advisory CSV rows cleanly', () => {
    const csv = [
      'Region,Price_Date,Source_Unit,Advisory_Price,Actual_Purchase_Price_Per_Egg,Source_Name,Notes',
      'Bengaluru (Karnataka),2026-03-20,Rs/100_eggs,510,5.60,necc_csv,Weekly check',
    ].join('\n');
    const parsed = parseEggCsv(csv);
    expect(parsed.issues).toEqual([]);
    expect(parsed.validRecords).toHaveLength(1);
    expect(parsed.validRecords[0].normalizedPricePerEgg).toBe(5.1);
    expect(parsed.validRecords[0].actualPurchasePricePerEgg).toBe(5.6);
    expect(parsed.validRecords[0].dataStatus).toBe('cached');
  });
});

describe('Phase 9: commodity mapping (whole pulse vs processed dal)', () => {
  it('strictly rejects mapping raw whole pulses to processed/split dal and whole grain to flour', () => {
    expect(isCommodityFormCompatible('whole_pulse', 'processed_dal').compatible).toBe(false);
    expect(isCommodityFormCompatible('processed_dal', 'whole_pulse').compatible).toBe(false);
    expect(isCommodityFormCompatible('whole_grain', 'flour').compatible).toBe(false);
    expect(isCommodityFormCompatible('flour', 'whole_grain').compatible).toBe(false);
    expect(isCommodityFormCompatible('processed_dal', 'processed_dal').compatible).toBe(true);
  });

  it('blocks Arhar (Tur/Red Gram)(Whole) from mapping to Toor Dal', () => {
    const defaults = createDefaultCommodityMappings();
    const toor = defaults.find((m) => m.ingredientNormalizedName === 'toor dal')!;
    expect(toor.verified).toBe(true);
    const badCheck = validateCommodityMapping({
      ingredientDisplayName: 'Toor dal',
      ingredientForm: 'processed_dal',
      commodityName: 'Arhar (Tur/Red Gram)(Whole)',
      commodityForm: 'processed_dal',
      blockedCommodities: toor.blockedCommodities,
    });
    expect(badCheck.valid).toBe(false);
  });
});

describe('Phase 9: price-spike detection (15% threshold + daily/weekly %)', () => {
  it('computes daily and weekly % change and flags spikes >= 15%', () => {
    const recordKey = normalizeCommodityKey('Tomato', 'Hybrid', 'Yeshwanthpur');
    const history: MarketPriceHistoryEntry[] = [
      {
        id: 'h1',
        recordKey,
        commodity: 'Tomato',
        variety: 'Hybrid',
        market: 'Yeshwanthpur',
        priceDate: '2026-03-13',
        normalizedModalPerKg: 20,
        source: 'agmarknet',
        recordedAt: '2026-03-13T06:00:00Z',
      },
      {
        id: 'h2',
        recordKey,
        commodity: 'Tomato',
        variety: 'Hybrid',
        market: 'Yeshwanthpur',
        priceDate: '2026-03-19',
        normalizedModalPerKg: 22,
        source: 'agmarknet',
        recordedAt: '2026-03-19T06:00:00Z',
      },
    ];

    const metrics = computePriceChangeMetrics(history, recordKey, 26, '2026-03-20', PRICE_SPIKE_THRESHOLD_PCT);
    expect(metrics.dailyChangePct).toBeCloseTo(18.18, 1);
    expect(metrics.weeklyChangePct).toBeCloseTo(30.0, 1);
    expect(metrics.isDailySpike).toBe(true);
    expect(metrics.isWeeklySpike).toBe(true);

    const mild = computePriceChangeMetrics(history, recordKey, 23, '2026-03-20', PRICE_SPIKE_THRESHOLD_PCT);
    expect(mild.isDailySpike).toBe(false);
    expect(mild.isWeeklySpike).toBe(true);
  });
});

describe('Phase 9: cache, stale-data handling & purchase-price preservation', () => {
  it('marks cached/live records older than threshold as stale while keeping manual records intact', () => {
    const rec: MarketPriceRecord = {
      id: 'm1',
      source: 'agmarknet',
      sourceResourceId: '9ef84268-d588-465a-a308-a864a43d0070',
      state: 'Karnataka',
      district: 'Bangalore',
      market: 'Yeshwanthpur',
      commodity: 'Tomato',
      variety: 'Hybrid',
      grade: 'FAQ',
      commodityForm: 'vegetable',
      priceDate: '2026-03-18',
      originalUnit: 'Rs/Quintal',
      originalMinPrice: 2000,
      originalModalPrice: 2200,
      originalMaxPrice: 2400,
      normalizedMinPerKg: 20,
      normalizedModalPerKg: 22,
      normalizedMaxPerKg: 24,
      fetchedAt: '2026-03-18T00:00:00.000Z',
      dataStatus: 'live',
      errorReason: null,
    };

    const evaluated = evaluateRecordFreshness(rec, new Date('2026-03-20T12:00:00.000Z'), 36);
    expect(evaluated.dataStatus).toBe('stale');
    expect(evaluated.errorReason).toBeTruthy();

    const manual = { ...rec, dataStatus: 'manual' as const };
    expect(evaluateRecordFreshness(manual, new Date('2026-03-25T00:00:00.000Z'), 36).dataStatus).toBe('manual');
  });

  it('never overwrites actual canteen purchasePricePerKg when syncing wholesale mandi refs', () => {
    const baseStore = createInitialMarketPriceStore();
    const tomatoRec: MarketPriceRecord = {
      id: 'm2',
      source: 'csv_import',
      sourceResourceId: '9ef84268-d588-465a-a308-a864a43d0070',
      state: 'Karnataka',
      district: 'Bangalore',
      market: 'Yeshwanthpur',
      commodity: 'Tomato',
      variety: 'Hybrid',
      grade: 'FAQ',
      commodityForm: 'vegetable',
      priceDate: '2026-03-20',
      originalUnit: 'Rs/Quintal',
      originalMinPrice: 1800,
      originalModalPrice: 1950,
      originalMaxPrice: 2100,
      normalizedMinPerKg: 18,
      normalizedModalPerKg: 19.5,
      normalizedMaxPerKg: 21,
      fetchedAt: '2026-03-20T06:00:00.000Z',
      dataStatus: 'cached',
      errorReason: null,
    };
    const store = { ...baseStore, records: [tomatoRec], history: appendHistoryEntries([], [tomatoRec]) };
    const ingredients: IngredientRecord[] = createSampleIngredients().map((i) =>
      i.normalizedName === 'tomato (hybrid)' ? { ...i, purchasePricePerKg: 42 } : i,
    );

    const { updatedIngredients, syncedCount, preservedPurchaseCount } = applyMarketRefToIngredients(
      ingredients,
      store,
    );
    expect(syncedCount).toBe(1);
    expect(preservedPurchaseCount).toBe(1);
    const tomato = updatedIngredients.find((i) => i.normalizedName === 'tomato (hybrid)')!;
    expect(tomato.purchasePricePerKg).toBe(42);
    expect(tomato.marketRefPricePerKg).toBe(19.5);
    expect(getEffectivePrice(tomato).pricePerKg).toBe(42);
    expect(getEffectivePrice(tomato).basis).toBe('purchase');
  });
});

describe('Phase 9: API failure handling (no fake live responses)', () => {
  it('returns unavailable when proxy endpoint is unconfigured and never fabricates live prices', async () => {
    const store = createInitialMarketPriceStore();
    store.config.proxyEndpoint = '';
    const res = await refreshMarketPricesViaProxy(store);
    expect(res.status).toBe('unavailable');
    expect(res.refreshedCount).toBe(0);
    // Retains only the 11 official DoCA PMS cached snapshot records (never marked live or stale)
    expect(res.store.records.every((r) => r.source === 'doca_pms')).toBe(true);
    expect(res.store.records.filter((r) => r.dataStatus === 'live')).toHaveLength(0);
    expect(res.store.records.filter((r) => r.dataStatus === 'stale')).toHaveLength(0);
  });

  it('retains previous valid cached records marked stale when proxy returns HTTP 500 or network error', async () => {
    const existing: MarketPriceRecord = {
      id: 'm3',
      source: 'agmarknet',
      sourceResourceId: '9ef84268-d588-465a-a308-a864a43d0070',
      state: 'Karnataka',
      district: 'Bangalore',
      market: 'Yeshwanthpur',
      commodity: 'Tomato',
      variety: 'Hybrid',
      grade: 'FAQ',
      commodityForm: 'vegetable',
      priceDate: '2026-03-19',
      originalUnit: 'Rs/Quintal',
      originalMinPrice: 2000,
      originalModalPrice: 2200,
      originalMaxPrice: 2400,
      normalizedMinPerKg: 20,
      normalizedModalPerKg: 22,
      normalizedMaxPerKg: 24,
      fetchedAt: '2026-03-19T06:00:00.000Z',
      dataStatus: 'cached',
      errorReason: null,
    };
    const store = {
      ...createInitialMarketPriceStore(),
      config: {
        ...createInitialMarketPriceStore().config,
        proxyEndpoint: '/api/market-prices',
      },
      records: [existing],
    };

    const failingFetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    const res = await refreshMarketPricesViaProxy(store, { fetchFn: failingFetch as unknown as typeof fetch });
    expect(res.status).toBe('stale');
    expect(res.preservedStaleCount).toBe(1);
    expect(res.store.records[0].normalizedModalPerKg).toBe(22);
    expect(res.store.records[0].dataStatus).toBe('stale');
    expect(res.errorReason).toContain('HTTP 500');
  });

  it('accepts a valid live proxy response, normalizes units, and updates history', async () => {
    const store = {
      ...createInitialMarketPriceStore(),
      config: {
        ...createInitialMarketPriceStore().config,
        proxyEndpoint: '/api/market-prices',
      },
    };
    const baseHistoryLen = store.history.length;
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        source: 'agmarknet',
        fetchedAt: '2026-03-20T08:00:00.000Z',
        records: [
          {
            state: 'Karnataka',
            district: 'Bangalore',
            market: 'Yeshwanthpur',
            commodity: 'Tomato',
            variety: 'Hybrid',
            priceDate: '2026-03-20',
            unit: 'Rs/Quintal',
            minPrice: 2000,
            modalPrice: 2400,
            maxPrice: 2800,
          },
        ],
      }),
    });
    const res = await refreshMarketPricesViaProxy(store, { fetchFn: okFetch as unknown as typeof fetch });
    expect(res.status).toBe('live');
    expect(res.refreshedCount).toBe(1);
    const liveRec = res.store.records.find((r) => r.source === 'agmarknet')!;
    expect(liveRec.normalizedModalPerKg).toBe(24);
    expect(res.store.history).toHaveLength(baseHistoryLen + 1);

    const summary = computeMarketPriceSummary(res.store, new Date('2026-03-20T10:00:00.000Z'));
    expect(summary.byStatus.live).toBe(1);
    expect(summary.proxyConfigured).toBe(true);
  });
});

describe('Phase 9: substitution re-evaluation on market price changes', () => {
  it('flags active weekly approval for re-evaluation when wholesale reference cost eliminates savings', () => {
    const subStore = createInitialMetadataStore();
    const recipe = subStore.recipes.find((r) =>
      r.lines.some((l) => l.normalizedName === 'toor dal'),
    )!;
    // Set verified nutrition & allergen profiles strictly in test fixture
    subStore.nutrition['toor dal'] = {
      normalizedName: 'toor dal',
      proteinPer100g: 22,
      ironPer100g: 2.7,
      fibrePer100g: 15,
      complement: true,
      status: 'verified',
      sourceRef: 'Test fixture',
      verifiedAt: '2026-03-20',
    };
    subStore.nutrition['horse gram (hurali)'] = {
      normalizedName: 'horse gram (hurali)',
      proteinPer100g: 23,
      ironPer100g: 6.8,
      fibrePer100g: 16,
      complement: true,
      status: 'verified',
      sourceRef: 'Test fixture',
      verifiedAt: '2026-03-20',
    };
    const targetLine = recipe.lines.find((l) => l.normalizedName === 'toor dal')!;
    subStore.compatibility['toor dal'] = {
      normalizedName: 'toor dal',
      compatibleRoles: [targetLine.roleTag],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    };
    subStore.compatibility['horse gram (hurali)'] = {
      normalizedName: 'horse gram (hurali)',
      compatibleRoles: [targetLine.roleTag],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    };
    recipe.otherNutritionPerServing = {
      protein: 4,
      iron: 1,
      fibre: 2,
      complement: false,
      sourceRef: 'Test fixture',
      status: 'verified',
      verifiedAt: '2026-03-20',
    };

    const baseIngredients: IngredientRecord[] = createSampleIngredients().map((i) => {
      if (i.normalizedName === 'toor dal') {
        return { ...i, purchasePricePerKg: null, marketRefPricePerKg: 140, stockKg: 500 };
      }
      if (i.normalizedName === 'horse gram (hurali)') {
        return { ...i, purchasePricePerKg: null, marketRefPricePerKg: 90, stockKg: 500 };
      }
      return i;
    });

    const evalInitial = evaluateSubstitutions({
      ingredients: baseIngredients,
      originalNormalizedName: 'toor dal',
      recipe,
      metadata: subStore,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 100,
    });
    const eligible = evalInitial?.eligibleCandidates.find(
      (c) => c.ingredient.normalizedName === 'horse gram (hurali)',
    );
    expect(eligible).toBeDefined();
    const approval = createWeeklyApproval(evalInitial!, eligible!, 'admin@test.org');
    subStore.approvals = [approval];

    // Now Horse Gram wholesale market price jumps ABOVE Toor Dal (160 > 140 Rs/kg)
    const spikedMarketStore = {
      ...createInitialMarketPriceStore(),
      records: [
        {
          id: 'hg-spike',
          source: 'agmarknet' as const,
          sourceResourceId: '9ef84268-d588-465a-a308-a864a43d0070',
          state: 'Karnataka',
          district: 'Bangalore',
          market: 'Yeshwanthpur',
          commodity: 'Kulthi (Horse Gram)',
          variety: '',
          grade: 'FAQ',
          commodityForm: 'whole_pulse' as const,
          priceDate: '2026-03-21',
          originalUnit: 'Rs/Quintal' as const,
          originalMinPrice: 15500,
          originalModalPrice: 16000,
          originalMaxPrice: 16500,
          normalizedMinPerKg: 155,
          normalizedModalPerKg: 160,
          normalizedMaxPerKg: 165,
          fetchedAt: '2026-03-21T06:00:00.000Z',
          dataStatus: 'live' as const,
          errorReason: null,
        },
      ],
    };

    const reeval = reevaluateSubstitutionsForMarketPrices(
      baseIngredients,
      spikedMarketStore,
      subStore,
      'mixed',
      'equal',
      new Date('2026-03-21T08:00:00.000Z'),
    );
    expect(reeval.flaggedCount).toBe(1);
    expect(reeval.updatedApprovals[0].status).toBe('needs_reevaluation');
  });
});

describe('Phase 9: DoCA PMS 388-observation dataset (2024–2026 retail & wholesale)', () => {
  it('loads all 388 observations (382 commodity records + 6 egg records) across 6 historical dates without double-counting', () => {
    expect(DOCA_TOTAL_OBSERVATION_COUNT).toBe(388);
    expect(DOCA_RETAIL_OBSERVATION_COUNT).toBe(246);
    expect(DOCA_WHOLESALE_OBSERVATION_COUNT).toBe(142);
    expect(DOCA_ALL_OBSERVATIONS).toHaveLength(388);
    expect(DOCA_REPORTING_DATES).toHaveLength(6);

    const store = createInitialMarketPriceStore();
    // 240 non-egg retail + 142 wholesale = 382 in store.records; 6 eggs routed exclusively to store.eggRecords
    expect(store.records).toHaveLength(382);
    expect(store.records.filter((r) => r.priceClassification === 'retail')).toHaveLength(240);
    expect(store.records.filter((r) => r.priceClassification === 'wholesale')).toHaveLength(142);
    expect(store.records.filter((r) => r.commodityForm === 'egg')).toHaveLength(0);
    expect(store.eggRecords).toHaveLength(6);
    expect(store.records.length + store.eggRecords.length).toBe(388);

    // History matches 382 commodity records across all 6 dates
    expect(store.history).toHaveLength(382);
    const historyDates = new Set(store.history.map((h) => h.priceDate));
    expect(Array.from(historyDates).sort()).toEqual([...DOCA_REPORTING_DATES].sort());

    // Representative 2026-12-29 wholesale records match exact PDF quintal-to-kg figures
    for (const expected of DOCA_PMS_2026_12_29_SNAPSHOT) {
      const rec = store.records.find(
        (r) =>
          r.commodity === expected.commodity &&
          r.priceClassification === 'wholesale' &&
          r.priceDate === DOCA_SNAPSHOT_DATE,
      );
      expect(rec).toBeDefined();
      expect(rec!.originalModalPrice).toBe(expected.pricePerQuintal);
      expect(rec!.originalUnit).toBe('100 Kg');
      expect(rec!.normalizedModalPerKg).toBeCloseTo(expected.pricePerQuintal / 100, 4);
      expect(rec!.priceDate).toBe(DOCA_SNAPSHOT_DATE);
      expect(rec!.source).toBe('doca_pms');
      expect(rec!.sourceName).toBe(DOCA_PMS_FULL_SOURCE_NAME);
      expect(rec!.sourceUrl).toBe(DOCA_PMS_SOURCE_URL);
      expect(rec!.geographicCoverage).toBe(DOCA_GEOGRAPHIC_COVERAGE);
      expect(rec!.referenceLabel).toBe(DOCA_OFFICIAL_REFERENCE_LABEL);
      // Never labeled as live API data, sample data, or Bengaluru market prices
      expect(rec!.dataStatus).toBe('cached');
      expect(rec!.market).not.toMatch(/bengaluru|bangalore/i);
      expect(rec!.district).toBe('');
      // Static official snapshot never expires to stale
      expect(evaluateRecordFreshness(rec!, new Date('2027-01-15T00:00:00Z'), 36).dataStatus).toBe('cached');
    }
  });

  it('replaces the legacy 11-record snapshot without duplicating DoCA records or deleting manual prices', () => {
    const map = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
    };

    // Simulate an older persisted store with the 11-record snapshot + custom manual commodity & egg records
    const legacySnapshot = createDocaPms20261229Records();
    const manualCommodity: MarketPriceRecord = {
      id: 'manual-yesh-tomato-1',
      source: 'manual',
      sourceResourceId: 'canteen-ledger',
      state: 'Karnataka',
      district: 'Bangalore',
      market: 'Yeshwanthpur',
      commodity: 'Tomato',
      variety: 'Hybrid',
      grade: 'FAQ',
      commodityForm: 'vegetable',
      priceDate: '2026-12-30',
      originalUnit: 'Rs/kg',
      originalMinPrice: null,
      originalModalPrice: 34,
      originalMaxPrice: null,
      normalizedMinPerKg: null,
      normalizedModalPerKg: 34,
      normalizedMaxPerKg: null,
      fetchedAt: '2026-12-30T06:00:00.000Z',
      dataStatus: 'manual',
      errorReason: null,
    };
    const manualEgg = createEggPriceRecord({
      region: 'Bengaluru (Karnataka)',
      priceDate: '2026-12-30',
      sourceUnit: 'Rs/100_eggs',
      rawAdvisoryPrice: 550,
      actualPurchasePricePerEgg: 5.9,
      sourceName: 'vendor_invoice',
      notes: 'Canteen supplier invoice',
    });

    storage.setItem(
      STORAGE_KEY_MARKET_PRICES,
      JSON.stringify({
        records: [...legacySnapshot, manualCommodity],
        history: appendHistoryEntries([], [...legacySnapshot, manualCommodity]),
        eggRecords: [manualEgg],
      }),
    );

    const upgraded = loadMarketPriceStore(storage);
    // Legacy 11 snapshot records replaced cleanly: 382 DoCA + 1 manual = 383 records
    expect(upgraded.records).toHaveLength(383);
    expect(upgraded.records.filter((r) => r.id.startsWith('doca-pms-2026-12-29-'))).toHaveLength(0);
    expect(upgraded.records.filter((r) => r.source === 'doca_pms')).toHaveLength(382);
    expect(upgraded.records.find((r) => r.id === manualCommodity.id)?.normalizedModalPerKg).toBe(34);

    // 6 DoCA egg records + 1 manual egg record = 7 egg records
    expect(upgraded.eggRecords).toHaveLength(7);
    expect(upgraded.eggRecords.find((e) => e.id === manualEgg.id)?.actualPurchasePricePerEgg).toBe(5.9);

    // Repeated save + load cycle is idempotent (zero duplication)
    saveMarketPriceStore(upgraded, storage);
    const reloaded = loadMarketPriceStore(storage);
    expect(reloaded.records).toHaveLength(383);
    expect(reloaded.history).toHaveLength(383);
    expect(reloaded.eggRecords).toHaveLength(7);
  });

  it('normalizes milk, spice, grain, wholesale quintal, and dozen-egg DoCA units accurately and prioritizes wholesale over retail', () => {
    expect(normalizeWeightPriceToKg(5900.98, '100 Ltr').pricePerKg).toBeCloseTo(59.0098, 4);
    expect(normalizeWeightPriceToKg(62.63, '1 Ltr').pricePerKg).toBe(62.63);
    expect(normalizeWeightPriceToKg(56.38, '1 kg').pricePerKg).toBe(56.38);
    expect(normalizeWeightPriceToKg(89.91, '100 gm').pricePerKg).toBeCloseTo(899.1, 2);
    expect(normalizeWeightPriceToKg(46.27, '250 gm').pricePerKg).toBeCloseTo(185.08, 2);
    expect(normalizeWeightPriceToKg(17.1, '50 gm').pricePerKg).toBeCloseTo(342, 2);
    expect(normalizeEggPricePerEgg(87.23, 'Rs/dozen').pricePerEgg).toBeCloseTo(7.2692, 4);

    const store = createInitialMarketPriceStore();

    const milkWholesale = store.records.find(
      (r) => r.commodity === 'Milk (₹/100 ltr)' && r.priceClassification === 'wholesale' && r.priceDate === '2026-12-29',
    )!;
    expect(milkWholesale.originalUnit).toBe('100 Ltr');
    expect(milkWholesale.normalizedModalPerKg).toBeCloseTo(59.0098, 4);

    const turmeric = store.records.find(
      (r) => r.commodity === 'Turmeric (powder)' && r.priceDate === '2026-12-29',
    )!;
    expect(turmeric.originalUnit).toBe('50 gm');
    expect(turmeric.originalModalPrice).toBe(17.1);
    expect(turmeric.normalizedModalPerKg).toBe(342);

    const latestEgg = store.eggRecords.find((e) => e.priceDate === '2026-12-29')!;
    expect(latestEgg.sourceUnit).toBe('Rs/dozen');
    expect(latestEgg.rawAdvisoryPrice).toBe(87.23);
    expect(latestEgg.normalizedPricePerEgg).toBeCloseTo(7.2692, 4);

    // Wholesale reference must win over retail reference on the same date
    const toorMatch = matchLatestRecordForIngredient('Toor dal', store);
    expect(toorMatch?.record.priceClassification).toBe('wholesale');
    expect(toorMatch?.record.normalizedModalPerKg).toBeCloseTo(128.1751, 4);
  });

  it('strictly maps matching commodities only (blocks Moong Dal->Whole Moong, generic Rice->Sona Masoori, generic Tomato->Hybrid)', () => {
    const store = createInitialMarketPriceStore();

    // Matches exact culinary equivalents
    const toorRef = getOfficialWholesaleReferenceForIngredient('Toor dal', store);
    expect(toorRef).not.toBeNull();
    expect(toorRef!.pricePerKg).toBe(128.18);
    expect(toorRef!.referenceLabel).toBe(DOCA_OFFICIAL_REFERENCE_LABEL);

    const attaRef = getOfficialWholesaleReferenceForIngredient('Whole wheat flour (Atta)', store);
    expect(attaRef).not.toBeNull();
    expect(attaRef!.pricePerKg).toBe(33.98);

    // Strictly refuses mismatched or generic-to-specific variety mappings
    expect(getOfficialWholesaleReferenceForIngredient('Whole green moong', store)).toBeNull();
    expect(getOfficialWholesaleReferenceForIngredient('Sona Masoori rice', store)).toBeNull();
    expect(getOfficialWholesaleReferenceForIngredient('Tomato (hybrid)', store)).toBeNull();
    expect(getOfficialWholesaleReferenceForIngredient('Cooking oil (refined sunflower)', store)).toBeNull();
  });

  it('preserves canteen purchase prices and NEVER copies sample prices into previousPricePerKg', () => {
    const store = createInitialMarketPriceStore();
    const sampleIngs = createSampleIngredients().map((i) => {
      if (i.normalizedName === 'toor dal') {
        return {
          ...i,
          purchasePricePerKg: null,
          marketRefPricePerKg: 168,
          previousPricePerKg: 140,
          dataSource: 'sample' as const,
        };
      }
      return i;
    });

    const { updatedIngredients, syncedCount } = applyMarketRefToIngredients(sampleIngs, store);
    expect(syncedCount).toBe(1);
    const toor = updatedIngredients.find((i) => i.normalizedName === 'toor dal')!;
    expect(toor.marketRefPricePerKg).toBe(128.18);
    expect(toor.dataSource).toBe('cached');
    // Sample baseline MUST be cleared rather than reused as historical evidence
    expect(toor.previousPricePerKg).toBeNull();

    // Now test preserving an actual canteen purchase price
    const withPurchase = sampleIngs.map((i) =>
      i.normalizedName === 'toor dal'
        ? { ...i, purchasePricePerKg: 155, dataSource: 'manual' as const }
        : i,
    );
    const res2 = applyMarketRefToIngredients(withPurchase, store);
    const toor2 = res2.updatedIngredients.find((i) => i.normalizedName === 'toor dal')!;
    expect(toor2.purchasePricePerKg).toBe(155);
    expect(toor2.marketRefPricePerKg).toBe(128.18);
    expect(getEffectivePrice(toor2).basis).toBe('purchase');
  });

  it('integrates official DoCA references into recipe cost calculations without overwriting purchase prices', () => {
    const store = createInitialMarketPriceStore();
    const ingredients: IngredientRecord[] = createSampleIngredients().map((i) =>
      i.normalizedName === 'toor dal'
        ? { ...i, purchasePricePerKg: 150, dataSource: 'manual' as const }
        : i,
    );

    const costed = calculateCentralizedRecipeCostWithMarketRefs(
      [
        { normalizedName: 'toor dal', qtyPerServingKg: 0.05 },
        { normalizedName: 'whole wheat flour (atta)', qtyPerServingKg: 0.08 },
        { normalizedName: 'whole green moong', qtyPerServingKg: 0.05 },
      ],
      10,
      ingredients,
      100,
      store,
    );

    const toorLine = costed.lines.find((l) => l.normalizedName === 'toor dal')!;
    expect(toorLine.unitPricePerKg).toBe(150); // canteen purchase price preserved!
    expect(toorLine.priceBasis).toBe('purchase');
    expect(toorLine.officialReference?.pricePerKg).toBe(128.18);

    const attaLine = costed.lines.find((l) => l.normalizedName === 'whole wheat flour (atta)')!;
    expect(attaLine.unitPricePerKg).toBe(33.98); // filled from official DoCA snapshot!
    expect(attaLine.priceBasis).toBe('wholesale_ref');
    expect(attaLine.officialReference?.referenceLabel).toBe(DOCA_OFFICIAL_REFERENCE_LABEL);

    const moongLine = costed.lines.find((l) => l.normalizedName === 'whole green moong')!;
    expect(moongLine.officialReference).toBeNull(); // processed Moong Dal NOT mapped to Whole green moong!
  });
});

describe('Phase 9 Step 10: 3-tier priority, unit costs, Plan/Recipes/Substitutions recalculation & Demo isolation', () => {
  it('enforces canteen purchase > wholesale ref > retail ref priority and resolves kg, L, mL, g, and egg units accurately', () => {
    const store = createInitialMarketPriceStore();

    // 1) kg, L/mL, g, and egg calculation against DoCA 2026-12-29 store (no canteen purchases yet)
    const costed = calculateCentralizedRecipeCostWithMarketRefs(
      [
        { normalizedName: 'toor dal', qtyPerServingKg: 0.05, qtyUnit: 'kg', qtyInUnit: 0.05 }, // Rs 128.18/kg wholesale
        { normalizedName: 'milk', qtyPerServingKg: 0.2, qtyUnit: 'ml', qtyInUnit: 200 }, // 200 mL -> 0.2 L @ Rs 59.01/L wholesale
        { normalizedName: 'turmeric (powder)', qtyPerServingKg: 0.005, qtyUnit: 'g', qtyInUnit: 5 }, // 5g -> 0.005 kg @ Rs 342/kg retail (from 50gm Rs 17.10)
        { normalizedName: 'eggs', qtyPerServingKg: 2, qtyUnit: 'egg', qtyInUnit: 2 }, // 2 eggs @ Rs 7.2692/egg (from DoCA Rs 87.23/dozen)
      ],
      5,
      [],
      100,
      store,
    );

    const toorLine = costed.lines.find((l) => l.normalizedName === 'toor dal')!;
    expect(toorLine.priceBasis).toBe('wholesale_ref');
    expect(toorLine.unitPricePerKg).toBe(128.18);
    expect(toorLine.requiredQtyKg).toBe(5);
    expect(toorLine.lineCost).toBe(640.9);

    const milkLine = costed.lines.find((l) => l.normalizedName === 'milk')!;
    expect(milkLine.pricingUnit).toBe('ltr');
    expect(milkLine.priceBasis).toBe('wholesale_ref');
    expect(milkLine.unitPricePerKg).toBe(59.01);
    expect(milkLine.requiredQtyKg).toBe(20);
    expect(milkLine.lineCost).toBe(1180.2);

    const turmericLine = costed.lines.find((l) => l.normalizedName === 'turmeric (powder)')!;
    expect(turmericLine.pricingUnit).toBe('kg');
    expect(turmericLine.priceBasis).toBe('retail_ref');
    expect(turmericLine.unitPricePerKg).toBe(342);
    expect(turmericLine.requiredQtyKg).toBe(0.5);
    expect(turmericLine.lineCost).toBe(171);

    const eggLine = costed.lines.find((l) => l.normalizedName === 'eggs')!;
    expect(eggLine.pricingUnit).toBe('egg');
    expect(eggLine.priceBasis).toBe('retail_ref');
    expect(eggLine.unitPricePerKg).toBeCloseTo(7.2692, 4);
    expect(eggLine.requiredQtyKg).toBe(200);
    expect(eggLine.lineCost).toBeCloseTo(1453.84, 1);

    // 2) Retail fallback when wholesale records for Milk are removed
    const retailOnlyMilkStore = {
      ...store,
      records: store.records.filter((r) => !(r.commodity.toLowerCase().includes('milk') && r.priceClassification === 'wholesale')),
    };
    const milkRetailCost = calculateCentralizedRecipeCostWithMarketRefs(
      [{ normalizedName: 'milk', qtyPerServingKg: 1, qtyUnit: 'ltr', qtyInUnit: 1 }],
      0,
      [],
      10,
      retailOnlyMilkStore,
    );
    expect(milkRetailCost.lines[0].priceBasis).toBe('retail_ref');
    expect(milkRetailCost.lines[0].unitPricePerKg).toBe(62.63);
    expect(milkRetailCost.lines[0].lineCost).toBe(626.3);

    // 3) Canteen actual purchase overrides both wholesale and retail (for weight AND eggs)
    const withPurchase: IngredientRecord[] = createSampleIngredients().map((i) =>
      i.normalizedName === 'toor dal'
        ? { ...i, purchasePricePerKg: 145, dataSource: 'manual' as const }
        : i,
    );
    const storeWithEggPurchase = {
      ...store,
      eggRecords: [
        createEggPriceRecord({
          region: 'Bengaluru',
          priceDate: '2026-12-30',
          sourceUnit: 'Rs/dozen',
          rawAdvisoryPrice: 87.23,
          actualPurchasePricePerEgg: 6.5,
          sourceName: 'vendor_invoice',
        }),
        ...store.eggRecords,
      ],
    };
    const overrideCosted = calculateCentralizedRecipeCostWithMarketRefs(
      [
        { normalizedName: 'toor dal', qtyPerServingKg: 0.05 },
        { normalizedName: 'eggs', qtyPerServingKg: 2, qtyUnit: 'egg', qtyInUnit: 2 },
      ],
      0,
      withPurchase,
      100,
      storeWithEggPurchase,
    );
    expect(overrideCosted.lines[0].priceBasis).toBe('purchase');
    expect(overrideCosted.lines[0].unitPricePerKg).toBe(145);
    expect(overrideCosted.lines[0].lineCost).toBe(725);
    expect(overrideCosted.lines[1].priceBasis).toBe('purchase');
    expect(overrideCosted.lines[1].unitPricePerKg).toBe(6.5);
    expect(overrideCosted.lines[1].lineCost).toBe(1300);
  });

  it('rejects whole-grain-to-flour, oil-to-peanut, and pulse-variety mismatches while recalculating Smart Recipe Cards & Substitutions dynamically', () => {
    const store = createInitialMarketPriceStore();

    // Whole grains vs flour & groundnut oil vs peanuts must remain blocked/unresolved
    expect(getOfficialWholesaleReferenceForIngredient('Ragi flour (finger millet)', store)).toBeNull();
    expect(getOfficialWholesaleReferenceForIngredient('Jowar flour', store)).toBeNull();
    expect(getOfficialWholesaleReferenceForIngredient('Groundnut (Peanuts)', store)).toBeNull();
    expect(getOfficialWholesaleReferenceForIngredient('Chickpeas', store)).toBeNull();
    // Exact whole-grain retail references ARE permitted
    expect(matchLatestRecordForIngredient('Ragi (whole grain)', store)?.record.normalizedModalPerKg).toBe(56.38);
    expect(matchLatestRecordForIngredient('Jowar (whole grain)', store)?.record.normalizedModalPerKg).toBe(47.14);

    // Smart Recipe Cards dynamically recalculate cost when DoCA prices change
    const chapati = getSmartRecipes().find((r) => r.id === 'chapati')!;
    const chapatiBase = computeScaledRecipe({
      recipe: chapati,
      servings: 100,
      ingredients: createSampleIngredients().map((i) => ({
        ...i,
        purchasePricePerKg: null,
        marketRefPricePerKg: null,
      })),
      profile: 'mixed',
      weights: 'equal',
      marketStore: store,
    });
    // Whole wheat flour (Atta) gets 33.98/kg from DoCA; Whole green moong stays unlinked (Moong Dal blocked)
    const attaLine = chapatiBase.lines.find((l) => l.normalizedName === 'whole wheat flour (atta)')!;
    const moongLine = chapatiBase.lines.find((l) => l.normalizedName === 'whole green moong')!;
    expect(attaLine.unitPricePerKg).toBe(33.98);
    expect(moongLine.unitPricePerKg).toBeNull();

    // Smart Substitutions enforces strict > Score AND strictly < Cost using market prices
    const subStore = createInitialMetadataStore();
    const sambarRecipe = subStore.recipes.find((r) => r.id === 'recipe-sambar')!;
    subStore.nutrition['toor dal'] = {
      normalizedName: 'toor dal',
      proteinPer100g: 22,
      ironPer100g: 2.7,
      fibrePer100g: 15,
      complement: true,
      status: 'verified',
      sourceRef: 'Test fixture',
      verifiedAt: '2026-12-29',
    };
    subStore.nutrition['horse gram (hurali)'] = {
      normalizedName: 'horse gram (hurali)',
      proteinPer100g: 24,
      ironPer100g: 6.8,
      fibrePer100g: 16,
      complement: true,
      status: 'verified',
      sourceRef: 'Test fixture',
      verifiedAt: '2026-12-29',
    };
    subStore.compatibility['toor dal'] = {
      normalizedName: 'toor dal',
      compatibleRoles: ['sambar_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    };
    subStore.compatibility['horse gram (hurali)'] = {
      normalizedName: 'horse gram (hurali)',
      compatibleRoles: ['sambar_base'],
      dietaryTags: ['veg', 'vegan'],
      allergenStatus: 'verified',
      allergens: [],
    };
    sambarRecipe.otherNutritionPerServing = {
      protein: 4,
      iron: 1,
      fibre: 2,
      complement: false,
      sourceRef: 'Test fixture',
      status: 'verified',
      verifiedAt: '2026-12-29',
    };

    // Unset canteen & ref price on toor dal so DoCA wholesale 128.18/kg flows in
    const ingWithNoToorPurchase = createSampleIngredients().map((i) =>
      i.normalizedName === 'toor dal'
        ? { ...i, purchasePricePerKg: null, marketRefPricePerKg: null, stockKg: 500 }
        : { ...i, stockKg: 500 },
    );

    const evalWithMarket = evaluateSubstitutions({
      ingredients: ingWithNoToorPurchase,
      originalNormalizedName: 'toor dal',
      recipe: sambarRecipe,
      metadata: subStore,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 100,
      marketStore: store,
    })!;
    expect(evalWithMarket.originalIngredient.effectivePricePerKg).toBe(128.18);
    const huraliCand = evalWithMarket.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    // Sample horse gram is 95/kg < 128.18/kg and score improves -> eligible
    expect(huraliCand.eligible).toBe(true);
    expect(huraliCand.scoreDelta!).toBeGreaterThan(0);
    expect(huraliCand.costSavingsTotal!).toBeGreaterThan(0);

    // If horse gram canteen price exceeds DoCA toor dal (135 >= 128.18), it is strictly blocked!
    const costlyHurali = ingWithNoToorPurchase.map((i) =>
      i.normalizedName === 'horse gram (hurali)'
        ? { ...i, purchasePricePerKg: 135, dataSource: 'manual' as const }
        : i,
    );
    const evalRejected = evaluateSubstitutions({
      ingredients: costlyHurali,
      originalNormalizedName: 'toor dal',
      recipe: sambarRecipe,
      metadata: subStore,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 100,
      marketStore: store,
    })!;
    const blockedHurali = evalRejected.candidates.find((c) => c.ingredient.normalizedName === 'horse gram (hurali)')!;
    expect(blockedHurali.checks.higherPoshanScore).toBe(true);
    expect(blockedHurali.checks.strictlyLowerCost).toBe(false);
    expect(blockedHurali.eligible).toBe(false);
  });

  it('recalculates Plan dish costs cleanly while preserving Poshan Score v3 invariance and Demonstration Mode isolation', () => {
    const store = createInitialMarketPriceStore();
    const baseScore = menuScore(STARTING_MENU, 'mixed', 'equal');
    const baseAvgCost = avgOf(STARTING_MENU, 'cost');

    // Provide complete prices for sambar lines (rice 50, toor dal via DoCA 128.18, tomato 35)
    const completeIngredients: IngredientRecord[] = createSampleIngredients().map((i) => {
      if (i.normalizedName === 'toor dal') {
        return { ...i, purchasePricePerKg: null, marketRefPricePerKg: null }; // DoCA 128.18
      }
      if (i.normalizedName === 'sona masoori rice') {
        return { ...i, purchasePricePerKg: 52, dataSource: 'manual' as const };
      }
      if (i.normalizedName === 'tomato (hybrid)') {
        return { ...i, purchasePricePerKg: 35, dataSource: 'manual' as const };
      }
      return i;
    });

    const adjusted = recalculateMenuDishCosts(STARTING_MENU, completeIngredients, store);
    const sambarSummary = adjusted.find((s) => s.dish.id === 'sambar')!;
    expect(sambarSummary.costStatus).toBe('market_recalculated');
    expect(sambarSummary.dish.cost).not.toBe(sambarSummary.baselineCost);

    const adjustedMenu = adjusted.map((s) => s.dish);
    // Scores are mathematically invariant to market price changes!
    expect(menuScore(adjustedMenu, 'mixed', 'equal')).toBe(baseScore);
    for (let i = 0; i < STARTING_MENU.length; i++) {
      expect(scoreFull(adjustedMenu[i], 'mixed', 'equal').score).toBe(
        scoreFull(STARTING_MENU[i], 'mixed', 'equal').score,
      );
    }
    expect(avgOf(adjustedMenu, 'cost')).not.toBe(baseAvgCost);

    // Manual override respected by Plan
    const withOverride = recalculateMenuDishCosts(
      STARTING_MENU,
      completeIngredients,
      store,
      new Set(['sambar']),
    );
    expect(withOverride.find((s) => s.dish.id === 'sambar')?.costStatus).toBe('modelled_baseline');

    // Demonstration Mode remains completely isolated from DoCA market prices
    const demoRecipe = createDemoRecipes()[0];
    const simInv = buildSimulatedInventory(undefined, { 'toor dal': { pricePerKg: 170, stockKg: 10 } });
    const demoEval = evaluateDemoSubstitutions({
      simulatedIngredients: simInv,
      originalNormalizedName: 'toor dal',
      recipe: demoRecipe,
      profile: 'mixed',
      weights: 'equal',
      servingsScaled: 200,
    })!;
    expect(demoEval.originalIngredient.effectivePricePerKg).toBe(170);
  });
});

describe('Phase 9 Final UI Integration: comparable trends, egg series, unmatched list & full internal precision', () => {
  it('computes 6-date comparable trends & spike alerts strictly per matching commodity, original unit, and market classification', () => {
    const store = createInitialMarketPriceStore();
    const trends = getComparableCommodityTrends(store);
    expect(trends.length).toBeGreaterThan(20);

    // Tur/Arhar Dal must keep wholesale (100 Kg) and retail (1 Kg) strictly separated
    const toorWholesale = trends.find(
      (t) => t.commodity === 'Tur/Arhar Dal' && t.priceClassification === 'wholesale',
    )!;
    const toorRetail = trends.find(
      (t) => t.commodity === 'Tur/Arhar Dal' && t.priceClassification === 'retail',
    )!;
    expect(toorWholesale).toBeDefined();
    expect(toorRetail).toBeDefined();
    expect(toorWholesale.originalUnit).toBe('100 Kg');
    expect(toorRetail.originalUnit).toBe('1 Kg');
    expect(toorWholesale.points).toHaveLength(6);
    expect(toorRetail.points).toHaveLength(6);
    // Dated DoCA snapshots must never be marked as 'live'
    expect(toorWholesale.dataStatus).toBe('cached');
    expect(toorRetail.dataStatus).toBe('cached');

    // Milk must keep wholesale (100 Ltr) and retail (1 Ltr) strictly separated
    const milkWholesale = trends.find(
      (t) => t.commodity.toLowerCase().includes('milk') && t.priceClassification === 'wholesale',
    )!;
    const milkRetail = trends.find(
      (t) => t.commodity.toLowerCase().includes('milk') && t.priceClassification === 'retail',
    )!;
    expect(milkWholesale.originalUnit).toBe('100 Ltr');
    expect(milkRetail.originalUnit).toBe('1 Ltr');

    // computeRecordPriceChangeMetrics never mixes retail record history into wholesale comparison
    const latestWholesaleRec = store.records.find(
      (r) => r.commodity === 'Tur/Arhar Dal' && r.priceClassification === 'wholesale' && r.priceDate === '2026-12-29',
    )!;
    const latestRetailRec = store.records.find(
      (r) => r.commodity === 'Tur/Arhar Dal' && r.priceClassification === 'retail' && r.priceDate === '2026-12-29',
    )!;
    const wMetrics = computeRecordPriceChangeMetrics(store.history, latestWholesaleRec);
    const rMetrics = computeRecordPriceChangeMetrics(store.history, latestRetailRec);
    expect(wMetrics.previousPeriodDate).toBe('2026-12-22');
    expect(rMetrics.previousPeriodDate).toBe('2026-12-22');
    expect(wMetrics.previousPeriodPrice).not.toBe(rMetrics.previousPeriodPrice);

    // Egg trend series tracks all 6 dated DoCA egg records chronologically without duplication
    const eggSeries = getEggTrendSeries(store);
    expect(eggSeries).toHaveLength(6);
    expect(eggSeries.map((e) => e.priceDate)).toEqual([...DOCA_REPORTING_DATES].sort());

    // Comparable >=15% spike alerts never compare across units/classifications
    const spikes = getComparableSpikeAlerts(store, 15);
    for (const s of spikes) {
      expect(s.pctChange).toBeGreaterThanOrEqual(15);
      expect(['wholesale', 'retail']).toContain(s.priceClassification);
      expect(s.fromDate < s.toDate).toBe(true);
    }
  });

  it('lists unmatched ingredients for manual purchase rate entry instead of unsafe mappings', () => {
    const store = createInitialMarketPriceStore();
    const unmatched = getUnmatchedIngredientsList(createSampleIngredients(), store, [
      { normalizedName: 'rajma (kidney beans)', displayName: 'Rajma (Kidney beans)' },
      { normalizedName: 'brown rice', displayName: 'Brown rice' },
    ]);
    const norms = unmatched.map((u) => u.normalizedName);
    expect(norms).toContain('whole green moong');
    expect(norms).toContain('sona masoori rice');
    expect(norms).toContain('tomato (hybrid)');
    expect(norms).toContain('ragi flour (finger millet)');
    expect(norms).toContain('groundnut (peanuts)');
    expect(norms).toContain('rajma (kidney beans)');
    expect(norms).toContain('brown rice');
    // Exact matched items must NOT appear in unmatched list
    expect(norms).not.toContain('toor dal');
    expect(norms).not.toContain('whole wheat flour (atta)');
  });

  it('retains full floating-point precision internally and rounds only display outputs', () => {
    const store = createInitialMarketPriceStore();
    // Eggs DoCA 2026-12-29 is Rs 87.23 / dozen = 7.2691666... Rs/egg
    // 100 eggs -> 726.91666... Rs (exact), display lineCost rounded to 2 decimals
    const costed = calculateCentralizedRecipeCostWithMarketRefs(
      [{ normalizedName: 'eggs', qtyPerServingKg: 1, qtyUnit: 'egg', qtyInUnit: 1 }],
      0,
      [],
      100,
      store,
    );
    const eggLine = costed.lines[0];
    expect(eggLine.preciseLineCost).toBeCloseTo(726.92, 1);
    expect(eggLine.lineCost).toBe(Math.round((eggLine.preciseLineCost ?? 0) * 100) / 100);
    expect(costed.preciseTotalRecipeCost).toBe(eggLine.preciseLineCost);
    expect(costed.totalRecipeCost).toBe(Math.round((costed.preciseTotalRecipeCost ?? 0) * 100) / 100);
  });
});



