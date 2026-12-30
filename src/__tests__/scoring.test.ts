import { describe, expect, it } from 'vitest';
import {
  MIN_OPTIMISER_GAIN,
  REPORT_RECIPES,
  STARTING_MENU,
  avgOf,
  menuScore,
  optimise,
  scoreFull,
  scoreOf,
  sensitivity,
  subscores,
  type Dish,
} from '@/lib/scoring';

describe('Poshan Score v3', () => {
  it('applies the 0.83 protein complementarity factor when complement is false', () => {
    const base: Dish = {
      id: 't1',
      name: 'Test rice',
      role: 'meal',
      protein: 10,
      iron: 4,
      fibre: 5,
      cost: 40,
      complement: true,
      tag: 'A',
      bank: false,
    };
    const withComp = subscores(base, 'mixed', 'equal');
    const withoutComp = subscores({ ...base, complement: false }, 'mixed', 'equal');

    expect(withComp[0]).toBeCloseTo((10 / 16.6) * 100, 5);
    expect(withoutComp[0]).toBeCloseTo(((10 * 0.83) / 16.6) * 100, 5);
    expect(withoutComp[1]).toBeCloseTo(withComp[1], 5);
    expect(withoutComp[2]).toBeCloseTo(withComp[2], 5);
  });

  it('caps sub-scores at 100 and weights 0.70 mean + 0.30 weakest nutrient', () => {
    const high: Dish = {
      id: 't2',
      name: 'High protein',
      role: 'meal',
      protein: 40,
      iron: 4,
      fibre: 10,
      cost: 50,
      complement: true,
      tag: 'B',
      bank: false,
    };
    const subs = subscores(high, 'mixed', 'equal');
    expect(subs).toEqual([100, 50, 100]);
    const expected = 0.7 * ((100 + 50 + 100) / 3) + 0.3 * 50;
    expect(scoreOf(high, 'mixed', 'equal')).toBeCloseTo(expected, 5);
  });

  it('computes A/B/C uncertainty bands correctly', () => {
    const base: Dish = {
      id: 't3',
      name: 'Band test',
      role: 'tiffin',
      protein: 8,
      iron: 3,
      fibre: 4,
      cost: 30,
      complement: true,
      tag: 'A',
      bank: false,
    };
    const a = scoreFull({ ...base, tag: 'A' }, 'mixed', 'equal');
    const b = scoreFull({ ...base, tag: 'B' }, 'mixed', 'equal');
    const c = scoreFull({ ...base, tag: 'C' }, 'mixed', 'equal');

    expect(a.high - a.low).toBeLessThan(b.high - b.low);
    expect(b.high - b.low).toBeLessThan(c.high - c.low);
    expect(a.low).toBeCloseTo(scoreOf(base, 'mixed', 'equal', 0.95), 5);
    expect(c.high).toBeCloseTo(scoreOf(base, 'mixed', 'equal', 1.25), 5);
  });

  it('produces 18 scenarios in sensitivity analysis', () => {
    const rows = sensitivity(STARTING_MENU, STARTING_MENU);
    expect(rows).toHaveLength(18);
    for (const r of rows) {
      expect(r.before).toBeCloseTo(r.after, 5);
    }
  });
});

describe('Menu optimiser', () => {
  it('enforces the minimum 3-point improvement rule', () => {
    const baseMenu: Dish[] = [
      { id: 'm1', name: 'Base meal', role: 'meal', protein: 10, iron: 3, fibre: 4, cost: 40, complement: true, tag: 'C', bank: false },
    ];
    // Produces a small positive gain (< 3 points)
    const smallGainPool: Dish[] = [
      { id: 'm2', name: 'Tiny upgrade', role: 'meal', protein: 10.3, iron: 3.1, fibre: 4.1, cost: 40, complement: true, tag: 'C', bank: true },
    ];
    const baseScore = menuScore(baseMenu, 'mixed', 'equal');
    const candidateScore = menuScore(smallGainPool, 'mixed', 'equal');
    expect(candidateScore - baseScore).toBeGreaterThan(0);
    expect(candidateScore - baseScore).toBeLessThan(MIN_OPTIMISER_GAIN);

    const rejected = optimise(baseMenu, smallGainPool, 1, 0, 'mixed', 'equal');
    expect(rejected.changes).toHaveLength(0);
    expect(rejected.score).toBeCloseTo(baseScore, 5);
    expect(rejected.menu).toEqual(baseMenu);
  });

  it('accepts swaps when improvement is at least 3 points within constraints', () => {
    const baseScore = menuScore(STARTING_MENU, 'mixed', 'equal');
    const baseCost = avgOf(STARTING_MENU, 'cost');

    const res = optimise(STARTING_MENU, REPORT_RECIPES, 2, 0, 'mixed', 'equal');
    expect(res.changes.length).toBeGreaterThan(0);
    expect(res.changes.length).toBeLessThanOrEqual(2);
    expect(res.score - baseScore).toBeGreaterThanOrEqual(MIN_OPTIMISER_GAIN);
    expect(res.avgCost).toBeLessThanOrEqual(baseCost + 1e-9);

    // Same meal role and each recipe used at most once
    const usedIds = new Set<string>();
    for (const [from, to] of res.changes) {
      expect(from.role).toBe(to.role);
      expect(usedIds.has(to.id)).toBe(false);
      usedIds.add(to.id);
    }
  });

  it('respects maxSwaps = 0 and never mutates the input menu', () => {
    const snapshot = JSON.stringify(STARTING_MENU);
    const res = optimise(STARTING_MENU, REPORT_RECIPES, 0, 5, 'mixed', 'equal');
    expect(res.changes).toHaveLength(0);
    expect(JSON.stringify(STARTING_MENU)).toBe(snapshot);
  });
});
