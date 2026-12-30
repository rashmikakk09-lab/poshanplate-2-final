import { describe, expect, it } from 'vitest';
import {
  buildSubstitutionContext,
  computeInventorySummary,
  createLocalIngredientRepository,
  createSampleIngredients,
  filterIngredients,
  getEffectivePrice,
  getPriceChangePct,
  getStockShortageKg,
  isLowStock,
  isPriceSpike,
  parseIngredientCsv,
  validateIngredientInput,
  type StorageLike,
} from '@/lib/ingredients';

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('Ingredient pricing, stock, and data honesty rules', () => {
  it('seeds 8 illustrative sample items with honest source/allergen/nutrition labels', () => {
    const sample = createSampleIngredients();
    expect(sample).toHaveLength(8);
    for (const item of sample) {
      expect(item.dataSource).toBe('sample');
      expect(item.nutritionStatus).toBe('pending_verification');
      expect(item.allergenInfo.toLowerCase()).not.toContain('free');
      expect(item.allergenInfo.toLowerCase()).not.toBe('none');
    }
    const groundnut = sample.find((s) => s.name.includes('Groundnut'));
    expect(groundnut?.allergenInfo).toBe('Peanuts');
  });

  it('prioritizes canteen actual purchase price over AGMARKNET wholesale reference', () => {
    const both = getEffectivePrice({ purchasePricePerKg: 145, marketRefPricePerKg: 120 });
    expect(both).toEqual({ pricePerKg: 145, basis: 'purchase' });

    const refOnly = getEffectivePrice({ purchasePricePerKg: null, marketRefPricePerKg: 120 });
    expect(refOnly).toEqual({ pricePerKg: 120, basis: 'wholesale_ref' });

    const neither = getEffectivePrice({ purchasePricePerKg: null, marketRefPricePerKg: null });
    expect(neither).toEqual({ pricePerKg: null, basis: null });
  });

  it('calculates percentage price change and spike flags dynamically', () => {
    expect(getPriceChangePct({ purchasePricePerKg: 168, marketRefPricePerKg: null, previousPricePerKg: 135 })).toBeCloseTo(24.44, 1);
    expect(getPriceChangePct({ purchasePricePerKg: 45, marketRefPricePerKg: null, previousPricePerKg: 48 })).toBeCloseTo(-6.25, 2);
    expect(getPriceChangePct({ purchasePricePerKg: 100, marketRefPricePerKg: null, previousPricePerKg: null })).toBeNull();
    expect(getPriceChangePct({ purchasePricePerKg: 100, marketRefPricePerKg: null, previousPricePerKg: 0 })).toBeNull();

    const sample = createSampleIngredients();
    const toor = sample.find((x) => x.name === 'Toor dal')!;
    const tomato = sample.find((x) => x.name === 'Tomato (Hybrid)')!;
    const ragi = sample.find((x) => x.name === 'Ragi flour (Finger millet)')!;

    expect(isPriceSpike(toor)).toBe(true);
    expect(isPriceSpike(tomato)).toBe(true);
    expect(isPriceSpike(ragi)).toBe(false);
  });

  it('calculates dynamic inventory shortages and summaries accurately', () => {
    const sample = createSampleIngredients();
    const summary = computeInventorySummary(sample);
    expect(summary.total).toBe(8);
    expect(summary.bySource.sample).toBe(8);
    expect(summary.bySource.live).toBe(0);
    expect(summary.priceSpikes.map((x) => x.name)).toEqual(['Toor dal', 'Tomato (Hybrid)']);
    expect(summary.lowStock.map((x) => x.name)).toEqual(['Toor dal', 'Groundnut (Peanuts)']);
    expect(summary.alertCount).toBe(3);
    expect(summary.totalShortageKg).toBe(17); // (18-6) + (8-3)

    const toor = sample[0];
    expect(isLowStock(toor)).toBe(true);
    expect(getStockShortageKg(toor)).toBe(12);
    expect(filterIngredients(sample, 'alert')).toHaveLength(3);
    expect(filterIngredients(sample, 'sample')).toHaveLength(8);
    expect(filterIngredients(sample, 'all', 'peanuts')).toHaveLength(1);
  });

  it('validates inputs and rejects negative values or missing prices', () => {
    expect(validateIngredientInput({ name: '', purchasePricePerKg: 50, stockKg: 1, weeklyRequiredKg: 1 }).valid).toBe(false);
    expect(validateIngredientInput({ name: 'Dal', purchasePricePerKg: null, marketRefPricePerKg: null, stockKg: 1, weeklyRequiredKg: 1 }).valid).toBe(false);
    expect(validateIngredientInput({ name: 'Dal', purchasePricePerKg: -10, stockKg: 1, weeklyRequiredKg: 1 }).valid).toBe(false);
    expect(validateIngredientInput({ name: 'Dal', purchasePricePerKg: 100, stockKg: -2, weeklyRequiredKg: 1 }).valid).toBe(false);
    expect(validateIngredientInput({ name: 'Dal', purchasePricePerKg: 100, stockKg: 2, weeklyRequiredKg: -1 }).valid).toBe(false);
    expect(validateIngredientInput({ name: 'Dal', purchasePricePerKg: 100, stockKg: 2, weeklyRequiredKg: 5 }).valid).toBe(true);
  });
});

describe('CSV parsing and validation', () => {
  it('parses valid quoted CSV rows, rejects negative/invalid rows, skips duplicates, and blocks live tags', () => {
    const csv = [
      'ingredient_name,category,purchase_price_per_kg,market_ref_price_per_kg,stock_kg,weekly_required_kg,allergen_info,data_source,notes',
      '"Chana dal, split",pulse,96,90,20,25,Pending verification,live,"Quoted, verified note"',
      'Bad negative,pulse,-5,80,10,10,,manual,',
      '"Chana dal, split",pulse,99,90,10,10,,manual,Duplicate inside CSV',
      'Jowar flour,grain,,52,30,20,,cached,Wholesale ref only',
    ].join('\n');

    const res = parseIngredientCsv(csv);
    expect(res.validRows).toHaveLength(2);
    expect(res.validRows[0].name).toBe('Chana dal, split');
    // Manual CSV import must never assign 'live'
    expect(res.validRows[0].dataSource).toBe('manual');
    expect(res.validRows[0].notes).toBe('Quoted, verified note');
    expect(res.validRows[1].purchasePricePerKg).toBeNull();
    expect(res.validRows[1].marketRefPricePerKg).toBe(52);
    expect(res.validRows[1].dataSource).toBe('cached');
    expect(res.issues).toHaveLength(2);
  });

  it('rejects CSV missing required headers', () => {
    const res = parseIngredientCsv('foo,bar\n1,2');
    expect(res.validRows).toHaveLength(0);
    expect(res.issues.length).toBeGreaterThan(0);
  });
});

describe('LocalIngredientRepository and substitution context', () => {
  it('supports create, duplicate guard, price history shift, stock updates, CSV import dedupe, and removal', async () => {
    const repo = createLocalIngredientRepository(memoryStorage());
    const initial = await repo.list();
    expect(initial).toHaveLength(8);

    // Duplicate check (case-insensitive)
    await expect(
      repo.create({
        name: '  toor DAL  ',
        purchasePricePerKg: 150,
        stockKg: 10,
        weeklyRequiredKg: 10,
      }),
    ).rejects.toThrow(/already exists/i);

    const added = await repo.create({
      name: 'Chana dal',
      category: 'pulse',
      purchasePricePerKg: 96,
      marketRefPricePerKg: 88,
      stockKg: 10,
      weeklyRequiredKg: 20,
      allergenInfo: 'Pending verification',
      dataSource: 'live', // must be downgraded to 'manual'
    });
    expect(added.dataSource).toBe('manual');

    const repriced = await repo.updatePrice(added.id, {
      purchasePricePerKg: 112,
      marketRefPricePerKg: 92,
      dataSource: 'manual',
    });
    expect(repriced.previousPricePerKg).toBe(96);
    expect(repriced.purchasePricePerKg).toBe(112);
    expect(getPriceChangePct(repriced)).toBeCloseTo(16.67, 1);

    const restocked = await repo.updateStock(added.id, {
      stockKg: 24,
      weeklyRequiredKg: 20,
    });
    expect(restocked.stockKg).toBe(24);
    expect(isLowStock(restocked)).toBe(false);

    await expect(repo.updateStock(added.id, { stockKg: -1, weeklyRequiredKg: 20 })).rejects.toThrow(/negative/i);

    const importRes = await repo.importMany([
      { name: 'Chana dal', purchasePricePerKg: 90, stockKg: 5, weeklyRequiredKg: 5 },
      { name: 'Jowar grain', purchasePricePerKg: 48, stockKg: 15, weeklyRequiredKg: 10 },
    ]);
    expect(importRes.added).toHaveLength(1);
    expect(importRes.skippedDuplicates).toHaveLength(1);

    const ctx = buildSubstitutionContext(await repo.list());
    const chanaCtx = ctx.find((c) => c.normalizedName === 'chana dal');
    expect(chanaCtx?.effectivePricePerKg).toBe(112);
    expect(chanaCtx?.priceBasis).toBe('purchase');
    expect(chanaCtx?.nutritionStatus).toBe('pending_verification');

    await repo.remove(added.id);
    const afterRemove = await repo.list();
    expect(afterRemove.some((x) => x.id === added.id)).toBe(false);
  });
});
