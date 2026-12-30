/*
 * Poshan Score v3 — transcribed from the original PoshanPlate prototype.
 * Sub-score = min(nutrient / target, 1) x 100, with a 0.83 protein quality
 * factor when no complementary protein (legume, pulse, milk or egg) is present.
 * Score = 0.70 x weighted mean + 0.30 x lowest sub-score.
 * Confidence bands: A +-5%, B +-15%, C +-25% applied to nutrient amounts.
 */

export type Profile = 'mixed' | 'men' | 'women';
export type WeightSet = 'equal' | 'iron';
export type Confidence = 'A' | 'B' | 'C';
export type MealRole = 'tiffin' | 'meal';

export interface Dish {
  id: string;
  name: string;
  role: MealRole;
  protein: number;
  iron: number;
  fibre: number;
  cost: number;
  complement: boolean;
  tag: Confidence;
  bank: boolean;
  note?: string;
  draft?: boolean;
}

export const UNCERTAINTY: Record<Confidence, number> = { A: 0.05, B: 0.15, C: 0.25 };
export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  A: 'Audited',
  B: 'Recipe-based',
  C: 'Modelled',
};

export const PROFILES: Record<Profile, { label: string; protein: number; iron: number; fibre: number }> = {
  mixed: { label: 'Mixed hostel', protein: 16.6, iron: 8, fibre: 10 },
  men: { label: 'Men', protein: 18, iron: 6.3, fibre: 10 },
  women: { label: 'Women', protein: 15.2, iron: 9.7, fibre: 10 },
};

export const WEIGHTS: Record<WeightSet, { label: string; w: [number, number, number] }> = {
  equal: { label: 'Equal', w: [1 / 3, 1 / 3, 1 / 3] },
  iron: { label: 'Iron priority', w: [0.3, 0.45, 0.25] },
};

export function subscores(d: Dish, profile: Profile, weights: WeightSet, scale = 1): [number, number, number] {
  const t = PROFILES[profile];
  const protein = d.protein * (d.complement ? 1 : 0.83) * scale;
  return [
    Math.min(protein / t.protein, 1) * 100,
    Math.min((d.iron * scale) / t.iron, 1) * 100,
    Math.min((d.fibre * scale) / t.fibre, 1) * 100,
  ];
}

export function scoreOf(d: Dish, profile: Profile, weights: WeightSet, scale = 1): number {
  const s = subscores(d, profile, weights, scale);
  const w = WEIGHTS[weights].w;
  return 0.7 * (s[0] * w[0] + s[1] * w[1] + s[2] * w[2]) + 0.3 * Math.min(...s);
}

export interface Scored {
  score: number;
  subs: [number, number, number];
  low: number;
  high: number;
  value: number;
}

export function scoreFull(d: Dish, profile: Profile, weights: WeightSet): Scored {
  const u = UNCERTAINTY[d.tag];
  const score = scoreOf(d, profile, weights);
  return {
    score,
    subs: subscores(d, profile, weights),
    low: scoreOf(d, profile, weights, 1 - u),
    high: scoreOf(d, profile, weights, 1 + u),
    value: (d.cost > 0 ? score / d.cost : 0) * 10,
  };
}

export function menuScore(menu: Dish[], profile: Profile, weights: WeightSet): number {
  if (menu.length === 0) return 0;
  return menu.reduce((sum, d) => sum + scoreOf(d, profile, weights), 0) / menu.length;
}

export function avgOf(menu: Dish[], key: 'protein' | 'iron' | 'fibre' | 'cost'): number {
  if (menu.length === 0) return 0;
  return menu.reduce((sum, d) => sum + d[key], 0) / menu.length;
}

export function shareOfTarget(menu: Dish[], key: 'protein' | 'iron' | 'fibre', profile: Profile): number {
  return Math.min(avgOf(menu, key) / PROFILES[profile][key], 1) * 100;
}

/* --- 18-scenario sensitivity analysis: 3 profiles x 2 weight sets x 3 target scales --- */
export interface SensitivityRow {
  profile: Profile;
  weights: WeightSet;
  scale: number;
  before: number;
  after: number;
}

export function sensitivity(
  before: Dish[],
  after: Dish[],
): SensitivityRow[] {
  const rows: SensitivityRow[] = [];
  const profiles: Profile[] = ['mixed', 'men', 'women'];
  const weightSets: WeightSet[] = ['equal', 'iron'];
  const scales = [0.8, 1.0, 1.2];
  const scaled = (menu: Dish[], p: Profile, w: WeightSet, s: number) =>
    menu.length === 0 ? 0 : menu.reduce((sum, d) => sum + scoreOf(d, p, w, s), 0) / menu.length;
  for (const p of profiles) {
    for (const w of weightSets) {
      for (const s of scales) {
        rows.push({
          profile: p,
          weights: w,
          scale: s,
          before: scaled(before, p, w, s),
          after: scaled(after, p, w, s),
        });
      }
    }
  }
  return rows;
}

/* --- Menu optimiser: same role, each recipe used once, cost budget, max swaps --- */
export interface OptimiserResult {
  menu: Dish[];
  changes: [Dish, Dish][];
  score: number;
  avgCost: number;
}

export const MIN_OPTIMISER_GAIN = 3;

export function optimise(
  menu: Dish[],
  pool: Dish[],
  maxSwaps: number,
  extraCostPerPlate: number,
  profile: Profile,
  weights: WeightSet,
  minGain: number = MIN_OPTIMISER_GAIN,
): OptimiserResult {
  const baseCost = avgOf(menu, 'cost');
  const baseScore = menuScore(menu, profile, weights);
  let best: OptimiserResult = {
    menu,
    changes: [],
    score: baseScore,
    avgCost: baseCost,
  };

  const walk = (i: number, current: Dish[], used: Set<string>, changes: [Dish, Dish][]) => {
    if (i === menu.length) {
      const cost = avgOf(current, 'cost');
      if (cost - baseCost > extraCostPerPlate + 1e-9) return;
      const score = menuScore(current, profile, weights);
      if (
        score > best.score + 1e-9 ||
        (Math.abs(score - best.score) < 1e-9 && changes.length < best.changes.length)
      ) {
        best = { menu: [...current], changes: [...changes], score, avgCost: cost };
      }
      return;
    }
    walk(i + 1, current, used, changes);
    if (changes.length >= maxSwaps) return;
    for (const candidate of pool) {
      if (candidate.role !== menu[i].role || used.has(candidate.id)) continue;
      if (menu.some((m) => m.id === candidate.id)) continue;
      const next = [...current];
      next[i] = candidate;
      used.add(candidate.id);
      walk(i + 1, next, used, [...changes, [menu[i], candidate]]);
      used.delete(candidate.id);
    }
  };
  walk(0, [...menu], new Set(), []);
  if (best.changes.length > 0 && best.score - baseScore < minGain - 1e-9) {
    return {
      menu,
      changes: [],
      score: baseScore,
      avgCost: baseCost,
    };
  }
  return best;
}

/* --- Starting data, identical to the prototype --- */
export const STARTING_MENU: Dish[] = [
  { id: 'dosa', name: 'Plain dosa + chutney', role: 'tiffin', protein: 4.5, iron: 1.2, fibre: 1.5, cost: 35, complement: true, tag: 'C', bank: false },
  { id: 'friedrice', name: 'Veg fried rice', role: 'meal', protein: 6, iron: 1.6, fibre: 2, cost: 50, complement: false, tag: 'C', bank: false },
  { id: 'puri', name: 'Puri + aloo bhaji', role: 'tiffin', protein: 7, iron: 2.4, fibre: 3.2, cost: 40, complement: false, tag: 'C', bank: false },
  { id: 'curdrice', name: 'Curd rice', role: 'meal', protein: 5.5, iron: 0.9, fibre: 0.8, cost: 35, complement: true, tag: 'C', bank: false },
  { id: 'sambar', name: 'Rice + sambar meals', role: 'meal', protein: 11, iron: 2.8, fibre: 4.5, cost: 55, complement: true, tag: 'C', bank: false },
];

/* Recipe bank: first three from the team's report, rest are draft additions. */
export const REPORT_RECIPES: Dish[] = [
  { id: 'ragidosa', name: 'Ragi dosa + peanut chutney', role: 'tiffin', protein: 7.5, iron: 3.2, fibre: 4, cost: 35, complement: true, tag: 'C', bank: true, note: 'Millet + groundnut' },
  { id: 'ragimudde', name: 'Ragi mudde + horse gram saaru', role: 'meal', protein: 14, iron: 5.5, fibre: 7.9, cost: 45, complement: true, tag: 'C', bank: true, note: 'Millet + legume' },
  { id: 'chapati', name: 'Chapati + sprouted moong usal', role: 'tiffin', protein: 13, iron: 4, fibre: 7, cost: 40, complement: true, tag: 'C', bank: true, note: 'Wheat + sprouted pulse' },
];

export const DRAFT_RECIPES: Dish[] = [
  { id: 'ragiidli', name: 'Ragi idli + sambar', role: 'tiffin', protein: 7, iron: 2.8, fibre: 4.5, cost: 30, complement: true, tag: 'C', bank: true, note: 'Millet + lentil', draft: true },
  { id: 'pesarattu', name: 'Pesarattu + ginger chutney', role: 'tiffin', protein: 11, iron: 3, fibre: 4.5, cost: 38, complement: true, tag: 'C', bank: true, note: 'Green gram', draft: true },
  { id: 'jowar', name: 'Jowar roti + dal palya', role: 'meal', protein: 12, iron: 3.8, fibre: 6, cost: 48, complement: true, tag: 'C', bank: true, note: 'Millet + lentil', draft: true },
  { id: 'rajma', name: 'Rajma + brown rice', role: 'meal', protein: 13.5, iron: 4.2, fibre: 7.5, cost: 58, complement: true, tag: 'C', bank: true, note: 'Kidney beans', draft: true },
  { id: 'sundal', name: 'Sprouted chickpea sundal bowl', role: 'tiffin', protein: 12, iron: 3.5, fibre: 7, cost: 36, complement: true, tag: 'C', bank: true, note: 'Chickpea', draft: true },
];

export const ALL_RECIPES = [...REPORT_RECIPES, ...DRAFT_RECIPES];

export function scoreBand(t: number): 'good' | 'mid' | 'low' {
  return t >= 60 ? 'good' : t >= 35 ? 'mid' : 'low';
}

export const fmt1 = (t: number) => t.toFixed(1);
export const rupees = (t: number) => 'Rs ' + Math.round(t).toLocaleString('en-IN');

/** Formats a decimal weight (e.g. 1/3 -> "33.3%", 0.45 -> "45%") as a readable percentage. */
export function formatWeightPct(w: number, maxDecimals = 1): string {
  if (!Number.isFinite(w)) return '0%';
  const pct = w * 100;
  const factor = Math.pow(10, maxDecimals);
  const rounded = Math.round(pct * factor) / factor;
  if (Number.isInteger(rounded)) return `${rounded}%`;
  return `${rounded.toFixed(maxDecimals).replace(/\.?0+$/, '')}%`;
}

