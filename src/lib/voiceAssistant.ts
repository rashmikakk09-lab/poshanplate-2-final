/*
 * Round 3 Module 7: PoshanPlate Voice Assistant ("Poshan Assistant").
 *
 * Distinct from PoshanVoice (the existing student QR feedback system).
 *
 * Guarantees:
 * - Deterministic local intent detection, synonym matching, and entity
 *   extraction — ZERO paid API calls or LLM dependencies.
 * - Never fabricates scores, nutrients, prices, stock levels, waste, or savings.
 * - Labels every response with its data classification (`measured`, `modelled`,
 *   `sample`, `mixed`, `missing`, or `system`).
 * - Respects administrator authentication: never leaks restricted ingredient
 *   prices, inventory, substitution admin, waste logs, or monthly reports when
 *   unauthenticated.
 * - Enforces confirmation preview before modifying menu dishes, applying swap
 *   plans, or saving scaled servings to Recipe Cards.
 * - Never stores microphone recordings or transcripts by default.
 */

import {
  getEffectivePrice,
  getPriceChangePct,
  getStockShortageKg,
  isLowStock,
  isPriceSpike,
  round2,
  type IngredientRecord,
} from '@/lib/ingredients';
import {
  ALL_RECIPES,
  avgOf,
  fmt1,
  menuScore,
  optimise,
  REPORT_RECIPES,
  scoreOf,
  STARTING_MENU,
  type Dish,
  type Profile,
  type WeightSet,
} from '@/lib/scoring';
import { computeScaledRecipe, fmtRupeesExact, getSmartRecipes } from '@/lib/smartRecipes';
import type { ApprovedWeeklySubstitution } from '@/lib/substitutions';
import type { ApprovedForecastPlan, WasteDemandLog } from '@/lib/wasteDemand';
import { computeMonthlyReportSnapshot } from '@/lib/wasteDemand';
import {
  computeNutritionDatasetSummary,
  isRecordAuthorisedForCalculation,
  resolveMappedNutritionRecord,
  type NutritionDatasetStore,
} from '@/lib/nutritionDataset';
import { recalculateMenuDishCosts, recalculateMenuDishNutrition } from '@/lib/nutritionCostService';
import {
  computeMarketPriceSummary,
  getComparableCommodityTrends,
  getComparableSpikeAlerts,
  getEggTrendSeries,
  getLatestEggReference,
  getMarketReferencesForIngredient,
  type MarketPriceStore,
} from '@/lib/marketPrices';

export type AssistantLang = 'en-IN' | 'kn-IN' | 'hi-IN';
export type AssistantTabTarget = 'plan' | 'swaps' | 'ingredients' | 'bank' | 'voice' | 'pilot' | 'report' | 'about';
export type AssistantDataLabel = 'Measured' | 'Modelled' | 'Sample' | 'Mixed' | 'Missing' | 'System';

export type AssistantIntent =
  | 'get_score'
  | 'get_nutrients'
  | 'get_meal_cost'
  | 'add_dish'
  | 'remove_dish'
  | 'suggest_swap'
  | 'expensive_ingredients'
  | 'low_stock'
  | 'ingredient_price'
  | 'market_trend'
  | 'prepare_servings'
  | 'waste_summary'
  | 'monthly_report'
  | 'navigate'
  | 'help'
  | 'unknown';

export type PendingAssistantAction =
  | {
      type: 'add_dish';
      title: string;
      summary: string;
      details: string[];
      confirmLabel: string;
      dish: Dish;
    }
  | {
      type: 'remove_dish';
      title: string;
      summary: string;
      details: string[];
      confirmLabel: string;
      dishIndex: number;
      dishName: string;
    }
  | {
      type: 'apply_menu_plan';
      title: string;
      summary: string;
      details: string[];
      confirmLabel: string;
      nextMenu: Dish[];
      nextScore: number;
    }
  | {
      type: 'save_recipe_servings';
      title: string;
      summary: string;
      details: string[];
      confirmLabel: string;
      recipeId: string;
      recipeName: string;
      servings: number;
    };

export interface AssistantContext {
  menu: Dish[];
  profile: Profile;
  weights: WeightSet;
  isAuthenticated: boolean;
  ingredients: IngredientRecord[];
  approvals: ApprovedWeeklySubstitution[];
  wasteLogs: WasteDemandLog[];
  forecastPlans: ApprovedForecastPlan[];
  nutritionStore?: NutritionDatasetStore | null;
  marketStore?: MarketPriceStore | null;
  lang: AssistantLang;
}

export interface AssistantResponse {
  intent: AssistantIntent;
  text: string;
  speechText: string;
  dataLabel: AssistantDataLabel;
  restricted: boolean;
  navigateTo?: AssistantTabTarget;
  pendingAction?: PendingAssistantAction;
  bullets?: string[];
}

export interface LanguageOption {
  code: AssistantLang;
  label: string;
  shortLabel: string;
  placeholder: string;
  examples: string[];
}

export const ASSISTANT_LANGUAGES: LanguageOption[] = [
  {
    code: 'en-IN',
    label: 'English (India)',
    shortLabel: 'EN',
    placeholder: 'Type a command (e.g. Show my current Poshan Score)',
    examples: [
      'Show my current Poshan Score',
      'Show protein, iron and fibre',
      'What is the cost of this meal?',
      'Add ragi dosa to the menu',
      'Suggest a healthier alternative',
      'What is the price of toor dal?',
      'Show market price trends',
      'Prepare food for 200 students',
      'Which ingredients are low in stock?',
      'Open recipes',
    ],
  },
  {
    code: 'kn-IN',
    label: 'ಕನ್ನಡ (Kannada)',
    shortLabel: 'KN',
    placeholder: 'ಆದೇಶ ಟೈಪ್ ಮಾಡಿ (ಉದಾ: ಪೋಷಣ್ ಸ್ಕೋರ್ ತೋರಿಸಿ)',
    examples: [
      'ಪೋಷಣ್ ಸ್ಕೋರ್ ತೋರಿಸಿ',
      'ಪ್ರೋಟೀನ್ ಮತ್ತು ಐರನ್ ತೋರಿಸಿ',
      'ಊಟದ ಬೆಲೆ ಎಷ್ಟು?',
      'ರೆಸಿಪಿ ತೆರೆಯಿರಿ',
      'Show expensive ingredients',
      'Prepare food for 200 students',
    ],
  },
  {
    code: 'hi-IN',
    label: 'हिन्दी (Hindi)',
    shortLabel: 'HI',
    placeholder: 'कमांड लिखें (उदा: मेरा पोषण स्कोर दिखाओ)',
    examples: [
      'मेरा पोषण स्कोर दिखाओ',
      'प्रोटीन और आयरन दिखाओ',
      'खाने की कीमत कितनी है?',
      'रेसिपी खोलो',
      'Which ingredients are low in stock?',
      'Prepare food for 200 students',
    ],
  },
];

/* --- Dish catalog for add/remove entity extraction --- */

const KNOWN_DISHES: Dish[] = [...STARTING_MENU, ...ALL_RECIPES];

function cleanQuery(raw: string): string {
  return raw.trim().toLowerCase().replace(/[?!.,।]+$/g, '').replace(/\s+/g, ' ');
}

function findMatchingDish(text: string, pool: Dish[]): Dish | null {
  const q = cleanQuery(text);
  // First exact or substring match on full dish name
  const direct = pool.find((d) => q.includes(d.name.toLowerCase()));
  if (direct) return direct;

  // Common voice synonyms / short names
  const synonyms: Array<[RegExp, string]> = [
    [/\bragi\s*dosa\b/i, 'ragidosa'],
    [/\bragi\s*mudde\b|\bmudde\b|\bhorse\s*gram\b/i, 'ragimudde'],
    [/\bfried\s*rice\b|\bveg\s*fried\s*rice\b/i, 'friedrice'],
    [/\bplain\s*dosa\b|\bdosa\b/i, 'dosa'],
    [/\bcurd\s*rice\b/i, 'curdrice'],
    [/\bsambar\b|\brice\s*sambar\b/i, 'sambar'],
    [/\bchapati\b|\bmoong\s*usal\b|\busal\b/i, 'chapati'],
    [/\bidli\b/i, 'idli'],
    [/\bupma\b/i, 'upma'],
    [/\bkhichdi\b/i, 'khichdi'],
    [/\bpoha\b/i, 'poha'],
    [/\begg\b/i, 'egg'],
    [/\bpuliyogare\b|\btamarind\s*rice\b/i, 'puliyogare'],
    [/\bchana\b/i, 'chana'],
  ];

  for (const [re, idHint] of synonyms) {
    if (re.test(q)) {
      const hit = pool.find((d) => d.id.toLowerCase().includes(idHint) || d.name.toLowerCase().includes(idHint));
      if (hit) return hit;
    }
  }

  // Token overlap fallback (>= 1 meaningful word)
  const words = q
    .replace(/\b(add|remove|delete|drop|to|from|the|menu|plate|dish|meal|please|show|open)\b/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  if (words.length === 0) return null;

  let best: { dish: Dish; score: number } | null = null;
  for (const d of pool) {
    const hay = d.name.toLowerCase();
    const hits = words.filter((w) => hay.includes(w)).length;
    if (hits > 0 && (!best || hits > best.score)) {
      best = { dish: d, score: hits };
    }
  }
  return best?.dish ?? null;
}

function containsWholeTerm(haystack: string, term: string): boolean {
  const cleaned = term.trim().toLowerCase();
  if (!cleaned) return false;
  const escaped = cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, 'i').test(haystack);
}

function findMatchingIngredient(text: string, ingredients: IngredientRecord[]): IngredientRecord | null {
  const q = cleanQuery(text);
  // Sort longest names first to match specific entries before partial tokens
  const sorted = [...ingredients].sort((a, b) => b.name.length - a.name.length);
  for (const ing of sorted) {
    const norm = ing.normalizedName;
    if (containsWholeTerm(q, norm)) return ing;
    const base = norm.replace(/\s*\(.*?\)\s*/g, '').trim();
    if (base.length >= 3 && containsWholeTerm(q, base)) return ing;
  }

  // Friendly aliases (word-boundary guarded so 'price' never matches 'rice')
  const aliases: Record<string, string> = {
    peanuts: 'groundnut',
    peanut: 'groundnut',
    ragi: 'ragi flour',
    'finger millet': 'ragi flour',
    'pigeon pea': 'toor dal',
    tur: 'toor dal',
    rice: 'sona masoori rice',
    tomato: 'tomato (hybrid)',
    onion: 'onion',
  };
  for (const [alias, target] of Object.entries(aliases)) {
    if (containsWholeTerm(q, alias)) {
      const hit = ingredients.find((i) => i.normalizedName.includes(target));
      if (hit) return hit;
    }
  }
  return null;
}

function extractServingsCount(text: string): number | null {
  const m = text.match(/\b(\d{1,4})\s*(students?|servings?|plates?|people|meals?|persons?|pax)?\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 && n <= 5000 ? Math.round(n) : null;
}

/* --- Intent Detection (English + Kannada + Hindi keywords & synonyms) --- */

export function detectIntent(rawInput: string): AssistantIntent {
  const q = cleanQuery(rawInput);
  if (!q) return 'unknown';

  // Help
  if (/\b(help|commands?|what can you|options)\b/i.test(q) || q.includes('ಸಹಾಯ') || q.includes('मदद')) return 'help';

  // Navigation (check explicit open/go/show tab requests across English, Kannada & Hindi)
  const wantsOpen =
    /\b(open|go to|navigate|take me to)\b/i.test(q) ||
    q.includes('ತೆರೆಯಿರಿ') ||
    q.includes('खोलो') ||
    q.includes('खोलें');
  if (wantsOpen) {
    if (/\b(recipe|recipes|bank|dish bank)\b/i.test(q) || q.includes('ರೆಸಿಪಿ') || q.includes('रेसिपी')) return 'navigate';
    if (/\b(swap|swaps|substitut)/i.test(q) || q.includes('ಬದಲಾವಣೆ') || q.includes('स्वैप') || q.includes('बदल')) return 'navigate';
    if (/\b(ingredient|inventory|stock)\b/i.test(q) || q.includes('ಸಾಮಗ್ರಿ') || q.includes('सामग्री')) return 'navigate';
    if (/\b(report|monthly|impact)\b/i.test(q) || q.includes('ವರದಿ') || q.includes('रिपोर्ट')) return 'navigate';
    if (/\b(waste|demand|pilot)\b/i.test(q) || q.includes('ತ್ಯಾಜ್ಯ') || q.includes('अपशिष्ट') || q.includes('वेस्ट')) return 'navigate';
    if (/\b(poshanvoice|feedback|qr)\b/i.test(q) || q.includes('ಪ್ರತಿಕ್ರಿಯೆ') || q.includes('फीडबैक')) return 'navigate';
    if (/\b(about)\b/i.test(q) || q.includes('ಅಬೌಟ್') || q.includes('परिचय')) return 'navigate';
    if (/\b(plan|home|score engine)\b/i.test(q) || q.includes('ಪ್ಲಾನ್') || q.includes('प्लान')) return 'navigate';
  }

  // Monthly report & waste tracker (also match direct "show ...")
  if (
    /\b(monthly report|impact report|show report)\b/i.test(q) ||
    q.includes('ಮಾಹಿತಿಯ ವರದಿ') ||
    q.includes('मासिक रिपोर्ट') ||
    q.includes('रिपोर्ट दिखाओ')
  ) {
    return 'monthly_report';
  }
  if (
    /\b(waste|demand tracker|leftover|discarded|food waste|forecast)\b/i.test(q) ||
    q.includes('ತ್ಯಾಜ್ಯ') ||
    q.includes('वेस्ट') ||
    q.includes('अपशिष्ट')
  ) {
    return 'waste_summary';
  }

  // Add / Remove menu dish
  if (/^\s*(add|include|put|insert)\b|\badd\b.+\b(to menu|to the menu|dish)\b/i.test(q)) {
    return 'add_dish';
  }
  if (/^\s*(remove|delete|drop|take off)\b|\bremove\b.+\b(from menu|from the menu)\b/i.test(q)) {
    return 'remove_dish';
  }

  // Prepare / scale servings
  if (/\b(prepare|scale|cook|make|need)\b.+\b(\d{1,4})\b|\bfor\s+(\d{1,4})\s*(students?|servings?|plates?|people|meals?)\b/i.test(q)) {
    return 'prepare_servings';
  }

  // Healthier alternative / swap suggestion
  if (
    /\b(suggest|healthier|better|alternative|improve|optimi[sz]e|recommend swap|best swap|swap suggestion)\b/i.test(q) ||
    q.includes('ಪರ್ಯಾಯ') ||
    q.includes('बेहतर विकल्प') ||
    q.includes('सुझाव')
  ) {
    return 'suggest_swap';
  }

  // Admin inventory queries
  if (
    /\b(expensive|costly|price spike|spike|price increase|high price)\b/i.test(q) ||
    q.includes('ದುಬಾರಿ') ||
    q.includes('महंगा') ||
    q.includes('महंगी')
  ) {
    return 'expensive_ingredients';
  }
  if (
    /\b(low\s*in\s*stock|low\s*stock|shortage|out\s*of\s*stock|running\s*low|running\s*out)\b/i.test(q) ||
    q.includes('ಕಡಿಮೆ ಸ್ಟಾಕ್') ||
    q.includes('कम स्टॉक') ||
    q.includes('स्टॉक कम')
  ) {
    return 'low_stock';
  }
  if (
    /\b(price of|rate of|cost of)\b/i.test(q) &&
    !/\b(this meal|my meal|menu|plate|current meal|average meal)\b/i.test(q) &&
    !q.includes('ಊಟದ ಬೆಲೆ') &&
    !q.includes('खाने की कीमत')
  ) {
    return 'ingredient_price';
  }
  if (
    /\b(market\s*(trend|trends|price|prices|history|summary|report|rate|rates)|price\s*trend|historical\s*(price|prices|trend)|doca|wholesale\s*(vs|and|or)\s*retail|retail\s*(vs|and|or)\s*wholesale|egg\s*(trend|rates?|market))\b/i.test(q) ||
    q.includes('ಮಾರುಕಟ್ಟೆ ಬೆಲೆ') ||
    q.includes('बाजार भाव')
  ) {
    return 'market_trend';
  }

  // Current Poshan Score
  if (
    /\b(poshan\s*score|my\s*score|current\s*score|menu\s*score|score)\b/i.test(q) ||
    q.includes('ಪೋಷಣ್') ||
    q.includes('ಸ್ಕೋರ್') ||
    q.includes('पोषण स्कोर') ||
    q.includes('स्कोर')
  ) {
    return 'get_score';
  }

  // Nutrients
  if (
    /\b(protein|iron|fibre|fiber|nutrient|nutrition)\b/i.test(q) ||
    q.includes('ಪ್ರೋಟೀನ್') ||
    q.includes('ಐರನ್') ||
    q.includes('ನಾರು') ||
    q.includes('प्रोटीन') ||
    q.includes('आयरन') ||
    q.includes('फाइबर') ||
    q.includes('पोषण')
  ) {
    return 'get_nutrients';
  }

  // Cost of current meal / plate
  if (
    /\b(cost|price|rupees?|how much|rate)\b/i.test(q) ||
    q.includes('ಊಟದ ಬೆಲೆ') ||
    q.includes('ಬೆಲೆ') ||
    q.includes('कीमत') ||
    q.includes('लागत') ||
    q.includes('खर्च')
  ) {
    return 'get_meal_cost';
  }

  return 'unknown';
}

function detectNavigationTarget(raw: string): AssistantTabTarget {
  const q = cleanQuery(raw);
  if (/\b(recipe|recipes|bank)\b/i.test(q) || q.includes('ರೆಸಿಪಿ') || q.includes('रेसिपी')) return 'bank';
  if (/\b(swap|swaps|substitut)/i.test(q) || q.includes('ಬದಲಾವಣೆ') || q.includes('स्वैप') || q.includes('बदल')) return 'swaps';
  if (/\b(ingredient|inventory|stock)\b/i.test(q) || q.includes('ಸಾಮಗ್ರಿ') || q.includes('सामग्री')) return 'ingredients';
  if (/\b(report|monthly|impact)\b/i.test(q) || q.includes('ವರದಿ') || q.includes('रिपोर्ट')) return 'report';
  if (/\b(waste|demand|pilot)\b/i.test(q) || q.includes('ತ್ಯಾಜ್ಯ') || q.includes('अपशिष्ट') || q.includes('वेस्ट')) return 'pilot';
  if (/\b(poshanvoice|feedback|qr)\b/i.test(q) || q.includes('ಪ್ರತಿಕ್ರಿಯೆ') || q.includes('फीडबैक')) return 'voice';
  if (/\b(about)\b/i.test(q) || q.includes('ಅಬೌಟ್') || q.includes('परिचय')) return 'about';
  return 'plan';
}

const ADMIN_INTENTS = new Set<AssistantIntent>([
  'expensive_ingredients',
  'low_stock',
  'ingredient_price',
  'market_trend',
  'waste_summary',
  'monthly_report',
]);

const RESTRICTED_MSG =
  'Administrator sign-in is required to view ingredient prices, inventory stock, waste logs, or monthly impact figures. Please sign in under PoshanVoice, Swaps, Ingredients, Pilot, or Report first.';

function summarizeIngredientLabel(items: IngredientRecord[]): AssistantDataLabel {
  if (items.length === 0) return 'Missing';
  const sources = new Set(items.map((i) => i.dataSource));
  if (sources.size === 1) {
    const only = items[0].dataSource;
    return only === 'sample' ? 'Sample' : only === 'live' ? 'Measured' : 'Modelled';
  }
  return 'Mixed';
}

/* --- Command Executor (read-only retrieval + confirmation previews) --- */

export function processAssistantCommand(rawInput: string, ctx: AssistantContext): AssistantResponse {
  const input = rawInput.trim();
  const intent = detectIntent(input);
  const { menu, profile, weights, isAuthenticated, ingredients } = ctx;

  if (intent === 'help') {
    return {
      intent,
      dataLabel: 'System',
      restricted: false,
      text: 'You can ask about your Poshan Score, nutrients, meal cost, healthier swaps, adding or removing dishes, scaling servings, or opening tabs. Administrators can also ask about expensive ingredients, shortages, ingredient prices, waste logs, and the monthly report.',
      speechText: 'You can ask for your Poshan Score, protein and iron levels, meal cost, healthier alternatives, or scaling servings. Signed-in administrators can also check inventory prices, shortages, waste, and reports.',
      bullets: ASSISTANT_LANGUAGES[0].examples.slice(0, 6),
    };
  }

  if (intent === 'navigate') {
    const target = detectNavigationTarget(input);
    const names: Record<AssistantTabTarget, string> = {
      plan: 'Plan (Score Engine)',
      swaps: 'Swaps Engine (admin login required)',
      ingredients: 'Ingredients & Inventory (admin login required)',
      bank: 'Smart Recipe Cards',
      voice: 'PoshanVoice Feedback (admin login required)',
      pilot: 'Pilot & Waste Tracker (admin login required)',
      report: 'Monthly Impact Report (admin login required)',
      about: 'About PoshanPlate',
    };
    return {
      intent,
      dataLabel: 'System',
      restricted: false,
      navigateTo: target,
      text: `Opening ${names[target]}.`,
      speechText: `Opening ${names[target]}.`,
    };
  }

  if (intent === 'get_score') {
    if (menu.length === 0) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'Your menu currently has no dishes. Add a dish first to calculate a Poshan Score.',
        speechText: 'Your menu has no dishes yet.',
      };
    }
    const score = menuScore(menu, profile, weights);
    const startScore = menuScore(STARTING_MENU, profile, weights);
    const diff = round2(score - startScore);
    const diffTxt = diff > 0 ? ` (+${fmt1(diff)} vs starting menu)` : diff < 0 ? ` (${fmt1(diff)} vs starting menu)` : ' (same as starting menu)';
    return {
      intent,
      dataLabel: 'Modelled',
      restricted: false,
      text: `Your current modelled Menu Poshan Score v3 is ${fmt1(score)} / 100 across ${menu.length} dishes${diffTxt}.`,
      speechText: `Your current modelled Poshan Score is ${Math.round(score)} out of 100 across ${menu.length} dishes.`,
      bullets: [`Profile: ${profile}`, `Weights: ${weights}`, 'Source: Modelled recipe values (not measured pilot data)'],
    };
  }

  if (intent === 'get_nutrients') {
    if (menu.length === 0) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'No dishes are currently on the menu to summarize protein, iron, and fibre.',
        speechText: 'No dishes are currently on the menu.',
      };
    }
    const activeNutritionStore = isAuthenticated ? (ctx.nutritionStore ?? null) : null;
    const nutrSummaries = recalculateMenuDishNutrition(menu, activeNutritionStore, profile, weights);
    const adjustedDishes = nutrSummaries.map((s) => s.dish);
    const protein = avgOf(adjustedDishes, 'protein');
    const iron = avgOf(adjustedDishes, 'iron');
    const fibre = avgOf(adjustedDishes, 'fibre');
    const verifiedCount = nutrSummaries.filter((s) => s.nutritionStatus === 'verified').length;
    const bullets = [
      `Protein: ${fmt1(protein)} g/plate`,
      `Iron: ${fmt1(iron)} mg/plate`,
      `Fibre: ${fmt1(fibre)} g/plate`,
    ];
    let datasetNote = 'Nutrition dataset: modelled menu estimates only (sign in as admin for dataset mapping status).';
    if (isAuthenticated && ctx.nutritionStore) {
      const ds = computeNutritionDatasetSummary(ctx.nutritionStore);
      datasetNote =
        ds.totalRecords === 0
          ? 'Nutrition dataset: 0 records loaded (modelled values only).'
          : `Nutrition dataset: ${ds.authorisedAndVerified} authorised & verified, ${ds.pendingPermission} pending permission · ${verifiedCount}/${menu.length} menu dishes dynamically calculated.`;
    }
    bullets.push(datasetNote);
    for (const s of nutrSummaries) {
      if (s.nutritionStatus === 'verified') {
        bullets.push(
          `${s.dish.name}: Calculated (Dataset verified [${s.nutritionCalc?.foodCodes.join(', ') ?? ''}]) — ${s.dish.protein} g P, ${s.dish.iron} mg Fe, ${s.dish.fibre} g Fib`,
        );
      } else if (s.nutritionStatus === 'permission_pending') {
        bullets.push(`${s.dish.name}: Modelled baseline (dataset permission pending)`);
      }
    }
    const dataLabel: AssistantDataLabel =
      verifiedCount === menu.length ? 'Measured' : verifiedCount > 0 ? 'Mixed' : 'Modelled';
    const prefix =
      verifiedCount === menu.length
        ? 'Dataset-calculated average per plate'
        : verifiedCount > 0
          ? `Mixed (dataset-calculated + modelled) average per plate`
          : 'Modelled average per plate';
    return {
      intent,
      dataLabel,
      restricted: false,
      text: `${prefix} across ${menu.length} dishes: Protein ${fmt1(protein)} g, Iron ${fmt1(iron)} mg, and Fibre ${fmt1(fibre)} g. ${datasetNote}`,
      speechText: `${prefix} is ${fmt1(protein)} grams of protein, ${fmt1(iron)} milligrams of iron, and ${fmt1(fibre)} grams of fibre.`,
      bullets,
    };
  }

  if (intent === 'get_meal_cost') {
    if (menu.length === 0) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'No dishes are currently on the menu to calculate cost.',
        speechText: 'No dishes are currently on the menu.',
      };
    }
    const score = menuScore(menu, profile, weights);
    if (isAuthenticated && (ingredients.length > 0 || ctx.marketStore)) {
      const summaries = recalculateMenuDishCosts(menu, ingredients, ctx.marketStore ?? null);
      const adjustedDishes = summaries.map((s) => s.dish);
      const adjCost = avgOf(adjustedDishes, 'cost');
      const ptsPer10 = (score / Math.max(1, adjCost)) * 10;
      const anyMarket = summaries.some((s) => s.costStatus !== 'modelled_baseline');
      return {
        intent,
        dataLabel: anyMarket ? 'Mixed' : 'Modelled',
        restricted: false,
        text: `${anyMarket ? 'Market & canteen-recalculated' : 'Modelled'} average cost per plate is ${fmtRupeesExact(adjCost)} (${fmtRupeesExact(adjCost * 100)} per 100 plates) across ${menu.length} dishes (${fmt1(ptsPer10)} Poshan points per Rs 10). Priority: Canteen purchase > Govt wholesale > Govt retail > baseline.`,
        speechText: `Average cost per plate is ${fmtRupeesExact(adjCost)} across ${menu.length} dishes.`,
        bullets: summaries.map(
          (s) =>
            `${s.dish.name}: ${fmtRupeesExact(s.dish.cost)}/plate (${s.costStatus === 'market_recalculated' ? 'canteen / market ref' : s.costStatus === 'partial_reference' ? 'partial market + baseline' : 'modelled baseline'})`,
        ),
      };
    }
    const cost = avgOf(menu, 'cost');
    const ptsPer10 = (score / Math.max(1, cost)) * 10;
    return {
      intent,
      dataLabel: 'Modelled',
      restricted: false,
      text: `Modelled average cost per plate is ${fmtRupeesExact(cost)} across ${menu.length} dishes (${fmt1(ptsPer10)} Poshan points per Rs 10).`,
      speechText: `Modelled average cost per plate is ${Math.round(cost)} rupees.`,
      bullets: menu.map((d) => `${d.name}: Rs ${d.cost}`),
    };
  }

  if (intent === 'add_dish') {
    const match = findMatchingDish(input, ALL_RECIPES) ?? findMatchingDish(input, KNOWN_DISHES);
    if (!match) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'I could not match that dish in the PoshanPlate recipe catalog. Try saying e.g. "Add ragi dosa to the menu" or "Add ragi mudde".',
        speechText: 'I could not find that dish in the recipe catalog.',
      };
    }
    if (menu.some((d) => d.id === match.id)) {
      return {
        intent,
        dataLabel: 'System',
        restricted: false,
        text: `${match.name} is already on your menu.`,
        speechText: `${match.name} is already on your menu.`,
      };
    }
    const dishScore = scoreOf(match, profile, weights);
    return {
      intent,
      dataLabel: 'Modelled',
      restricted: false,
      text: `Ready to add "${match.name}" to your menu. Please confirm below before applying the change.`,
      speechText: `Please confirm if you want to add ${match.name} to the menu.`,
      pendingAction: {
        type: 'add_dish',
        title: `Add "${match.name}" to menu`,
        summary: `Modelled Poshan Score: ${fmt1(dishScore)} / 100 · Rs ${match.cost}/plate`,
        details: [
          `Protein ${match.protein} g · Iron ${match.iron} mg · Fibre ${match.fibre} g`,
          `Role: ${match.role}`,
          'Does not modify live database records.',
        ],
        confirmLabel: 'Confirm Add Dish',
        dish: match,
      },
    };
  }

  if (intent === 'remove_dish') {
    const match = findMatchingDish(input, menu);
    if (!match) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'I could not find that dish on your current menu. Check the dish name and try again.',
        speechText: 'I could not find that dish on your current menu.',
        bullets: menu.map((d) => d.name),
      };
    }
    if (menu.length <= 1) {
      return {
        intent,
        dataLabel: 'System',
        restricted: false,
        text: `Cannot remove "${match.name}" because at least one dish must remain on the menu.`,
        speechText: 'At least one dish must stay on the menu.',
      };
    }
    const idx = menu.findIndex((d) => d.id === match.id);
    return {
      intent,
      dataLabel: 'Modelled',
      restricted: false,
      text: `Ready to remove "${match.name}" from your menu. Please confirm below.`,
      speechText: `Please confirm removing ${match.name} from the menu.`,
      pendingAction: {
        type: 'remove_dish',
        title: `Remove "${match.name}"`,
        summary: `Menu will decrease from ${menu.length} to ${menu.length - 1} dishes.`,
        details: ['You can always re-add the dish later or reset to the starting menu.'],
        confirmLabel: 'Confirm Remove',
        dishIndex: idx,
        dishName: match.name,
      },
    };
  }

  if (intent === 'suggest_swap') {
    const pool = [...REPORT_RECIPES, ...ALL_RECIPES].filter((r, i, arr) => arr.findIndex((x) => x.id === r.id) === i && !menu.some((m) => m.id === r.id));
    const currentScore = menuScore(menu, profile, weights);
    const result = optimise(menu, pool, 2, 0, profile, weights);

    if (result.changes.length === 0) {
      return {
        intent,
        dataLabel: 'Modelled',
        restricted: false,
        text: `No menu swap improves your modelled Poshan Score (${fmt1(currentScore)}) by at least 3.0 points without raising cost per plate. For verified ingredient-level swaps (higher score, strictly lower cost, sufficient stock, verified nutrition & allergen safety), open the Swaps tab after signing in.`,
        speechText: 'No cost-neutral swap improves your Poshan Score by at least 3 points. Administrators can review ingredient substitutions in the Swaps tab.',
      };
    }

    const changeLines = result.changes.map(
      ([from, to]) => `${from.name} → ${to.name} (${fmt1(scoreOf(from, profile, weights))} → ${fmt1(scoreOf(to, profile, weights))}, Rs ${from.cost} → Rs ${to.cost})`,
    );
    return {
      intent,
      dataLabel: 'Modelled',
      restricted: false,
      text: `Found a healthier modelled swap raising your menu score from ${fmt1(currentScore)} to ${fmt1(result.score)} (avg plate ${fmtRupeesExact(result.avgCost)}). Review and confirm to apply.`,
      speechText: `Found a healthier modelled swap raising your Poshan Score from ${Math.round(currentScore)} to ${Math.round(result.score)}. Please confirm to apply.`,
      bullets: changeLines,
      pendingAction: {
        type: 'apply_menu_plan',
        title: 'Apply Healthier Menu Swap',
        summary: `Modelled score ${fmt1(currentScore)} → ${fmt1(result.score)} · avg plate ${fmtRupeesExact(result.avgCost)}`,
        details: [
          ...changeLines,
          'Follows the 3-point minimum improvement rule.',
          'Ingredient-level substitutions require verified nutrition, allergen safety & stock checks in Swaps.',
        ],
        confirmLabel: 'Confirm Swap Plan',
        nextMenu: result.menu,
        nextScore: result.score,
      },
    };
  }

  if (intent === 'prepare_servings') {
    const servings = extractServingsCount(input);
    if (!servings) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'Please specify a serving count between 1 and 5000, e.g. "Prepare food for 200 students" or "Prepare ragi mudde for 150 students".',
        speechText: 'Please specify how many students or servings to prepare for.',
      };
    }
    const smartRecipes = getSmartRecipes();
    const dishHint = findMatchingDish(input, smartRecipes.map((r) => r.dish));
    const recipe = dishHint
      ? smartRecipes.find((r) => r.dish.id === dishHint.id) ?? smartRecipes[0]
      : smartRecipes[0];
    const scaled = computeScaledRecipe({
      recipe,
      servings,
      ingredients: isAuthenticated ? ingredients : [],
      marketStore: isAuthenticated ? ctx.marketStore ?? null : null,
      profile,
      weights,
      applyApprovedSwap: false,
    });

    const formatQty = (qty: number, unit: 'kg' | 'ltr' | 'egg' = 'kg') =>
      unit === 'egg' ? `${Math.round(qty)} eggs` : unit === 'ltr' ? `${qty.toFixed(2)} L` : `${qty.toFixed(2)} kg`;

    const details = isAuthenticated
      ? scaled.lines.map((l) => {
          const mRef = l.marketPriceRef;
          const costTag = l.lineCost !== null ? ` · ${fmtRupeesExact(l.lineCost)}` : '';
          const srcTag =
            mRef?.source === 'canteen_purchase'
              ? ' [Canteen purchase]'
              : mRef?.isDatedGovtRef && mRef.classification
                ? ` [${mRef.classification} Dated Govt Ref]`
                : '';
          return `${l.displayName}: ${formatQty(l.requiredQtyKg, l.pricingUnit ?? 'kg')}${costTag}${srcTag}${l.stockKg !== null ? ` (stock ${l.stockKg.toFixed(2)} kg)` : ''}`;
        })
      : scaled.lines.map((l) => `${l.displayName}: ${formatQty(l.requiredQtyKg, l.pricingUnit ?? 'kg')}`);

    const costSummaryText =
      isAuthenticated && scaled.totalRecipeCost !== null
        ? ` Estimated batch cost: ${fmtRupeesExact(scaled.totalRecipeCost)} (${fmtRupeesExact(scaled.costPerServing)}/plate; ${scaled.priceSourceLabel}).`
        : isAuthenticated && scaled.knownIngredientCostTotal > 0
          ? ` Priced ingredients subtotal: ${fmtRupeesExact(scaled.knownIngredientCostTotal)} (${scaled.missingPriceCount} unmatched line(s) require manual rate).`
          : '';

    return {
      intent,
      dataLabel: isAuthenticated ? (scaled.costBasis === 'repository_complete' && ingredients.length === 0 ? 'Modelled' : summarizeIngredientLabel(ingredients)) : 'Modelled',
      restricted: false,
      text: `Calculated quantities for ${servings} servings of "${recipe.dish.name}".${costSummaryText} Confirm to save this serving target into Smart Recipe Cards.${isAuthenticated ? '' : ' Sign in as admin to view ingredient stock & purchase prices.'}`,
      speechText: `Calculated ingredient quantities for ${servings} servings of ${recipe.dish.name}.${isAuthenticated && scaled.totalRecipeCost !== null ? ` Estimated batch total is ${fmtRupeesExact(scaled.totalRecipeCost)}.` : ''} Confirm to apply this count in Recipe Cards.`,
      bullets: details.slice(0, 6),
      pendingAction: {
        type: 'save_recipe_servings',
        title: `Set ${servings} servings for ${recipe.dish.name}`,
        summary: `Updates the serving calculator in Smart Recipe Cards (#/bank).${isAuthenticated && scaled.totalRecipeCost !== null ? ` Batch: ${fmtRupeesExact(scaled.totalRecipeCost)} (${fmtRupeesExact(scaled.costPerServing)}/plate)` : ''}`,
        details: [
          ...details.slice(0, 5),
          'Does not deduct inventory stock automatically.',
        ],
        confirmLabel: 'Save Serving Target',
        recipeId: recipe.id,
        recipeName: recipe.dish.name,
        servings,
      },
    };
  }

  /* --- Administrator-restricted intents --- */

  if (ADMIN_INTENTS.has(intent) && !isAuthenticated) {
    return {
      intent,
      dataLabel: 'System',
      restricted: true,
      text: RESTRICTED_MSG,
      speechText: 'Administrator sign-in is required for that information.',
    };
  }

  if (intent === 'expensive_ingredients') {
    if (ingredients.length === 0) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'No ingredients are recorded yet in the Ingredients inventory.',
        speechText: 'No ingredients are recorded in inventory yet.',
      };
    }
    const spikes = ingredients.filter((i) => isPriceSpike(i));
    const list = spikes.length > 0 ? spikes : [...ingredients].sort((a, b) => (getEffectivePrice(b).pricePerKg ?? 0) - (getEffectivePrice(a).pricePerKg ?? 0)).slice(0, 5);
    const label = summarizeIngredientLabel(list);
    const lines = list.map((i) => {
      const eff = getEffectivePrice(i);
      const pct = getPriceChangePct(i);
      return `${i.name}: ${eff.pricePerKg !== null ? `Rs ${eff.pricePerKg}/kg` : 'missing price'}${pct !== null ? ` (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)` : ''} [${i.dataSource}]`;
    });
    const marketNote = ctx.marketStore
      ? (() => {
          const ms = computeMarketPriceSummary(ctx.marketStore);
          const compSpikes = getComparableSpikeAlerts(ctx.marketStore).filter((a) => a.isLatestPeriod);
          const spikeSummary =
            compSpikes.length > 0
              ? ` Comparable >=15% govt market spikes: ${compSpikes
                  .slice(0, 3)
                  .map((a) => `${a.commodity} (${a.priceClassification}, ${a.originalUnit}): +${a.pctChange.toFixed(1)}%`)
                  .join('; ')}.`
              : '';
          const eggNote =
            ms.latestEggAdvisoryPerEgg !== null
              ? ` Egg ref: Rs ${ms.latestEggAdvisoryPerEgg.toFixed(2)}/egg (${ms.latestEggSource ?? 'DoCA/NECC'}, ${ms.latestEggDate ?? 'latest'}).`
              : '';
          return ` Market feed: ${ms.wholesaleRecordCount} wholesale, ${ms.retailRecordCount} retail across ${ms.reportingDatesCount} dates (${ms.byStatus.live} live, ${ms.byStatus.cached} dated/cached).${spikeSummary}${eggNote}`;
        })()
      : '';
    return {
      intent,
      dataLabel: label,
      restricted: false,
      text: spikes.length > 0
        ? `Found ${spikes.length} ingredient(s) with significant price spikes (${label} data):${marketNote}`
        : `No active price spikes found. Highest-priced ingredients currently catalogued (${label} data):${marketNote}`,
      speechText: spikes.length > 0
        ? `Found ${spikes.length} ingredients with price spikes, starting with ${spikes[0].name}.`
        : `No price spikes found. Highest priced item is ${list[0].name}.`,
      bullets: lines,
    };
  }

  if (intent === 'low_stock') {
    if (ingredients.length === 0) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'No ingredients are recorded yet in the Ingredients inventory.',
        speechText: 'No ingredients are recorded in inventory yet.',
      };
    }
    const low = ingredients.filter((i) => isLowStock(i));
    const label = summarizeIngredientLabel(low.length > 0 ? low : ingredients);
    if (low.length === 0) {
      return {
        intent,
        dataLabel: label,
        restricted: false,
        text: `All ${ingredients.length} catalogued ingredients meet their weekly stock requirement (${label} data).`,
        speechText: 'All catalogued ingredients currently meet their weekly stock requirement.',
      };
    }
    const lines = low.map((i) => `${i.name}: ${i.stockKg} kg on hand / ${i.weeklyRequiredKg} kg needed (shortage ${getStockShortageKg(i)} kg) [${i.dataSource}]`);
    return {
      intent,
      dataLabel: label,
      restricted: false,
      text: `${low.length} ingredient(s) are low in stock (${label} data):`,
      speechText: `${low.length} ingredients are low in stock, including ${low.slice(0, 2).map((x) => x.name).join(' and ')}.`,
      bullets: lines,
    };
  }

  if (intent === 'ingredient_price') {
    const q = cleanQuery(input);
    const match = findMatchingIngredient(input, ingredients);

    // Check egg price query directly against marketStore
    if (!match && /\b(egg|eggs|hen egg)\b/i.test(q)) {
      const latestEgg = ctx.marketStore ? getLatestEggReference(ctx.marketStore) : null;
      const eggSeries = ctx.marketStore ? getEggTrendSeries(ctx.marketStore) : [];
      if (!latestEgg) {
        return {
          intent,
          dataLabel: 'Missing',
          restricted: false,
          text: 'No egg reference price is loaded yet. Check Market & Egg Prices under Ingredients.',
          speechText: 'No egg reference price is loaded yet.',
        };
      }
      const purchaseTxt =
        latestEgg.priceBasis === 'purchase'
          ? `Canteen purchase: Rs ${latestEgg.pricePerEgg.toFixed(2)}/egg (priority). `
          : '';
      const latestAdvisoryPt = eggSeries.length > 0 ? eggSeries[eggSeries.length - 1] : null;
      const advisoryRate = latestAdvisoryPt?.normalizedPricePerEgg ?? latestEgg.pricePerEgg;
      const advisoryOrig = latestAdvisoryPt
        ? `${latestAdvisoryPt.rawAdvisoryPrice}/${latestAdvisoryPt.sourceUnit}`
        : `${latestEgg.originalPrice}/${latestEgg.originalUnit}`;
      const advisoryDate = latestAdvisoryPt?.priceDate ?? latestEgg.priceDate;
      const trendPts = eggSeries.slice(-2);
      const stepPct =
        trendPts.length === 2 && trendPts[1].pctChangeFromPrev !== null
          ? ` Recent comparable step: ${trendPts[1].pctChangeFromPrev >= 0 ? '+' : ''}${trendPts[1].pctChangeFromPrev.toFixed(1)}% (${trendPts[0].priceDate} -> ${trendPts[1].priceDate}).`
          : '';
      const isLive = latestEgg.dataStatus === 'live';
      return {
        intent,
        dataLabel: isLive ? 'Measured' : 'Modelled',
        restricted: false,
        text: `Egg rate: ${purchaseTxt}Govt/advisory reference is Rs ${advisoryRate.toFixed(2)}/egg (${advisoryOrig}, ${latestEgg.sourceName}, date ${advisoryDate}, ${isLive ? 'Live API' : 'Dated Govt Ref — not live'}).${stepPct}`,
        speechText: `Egg reference rate is ${latestEgg.pricePerEgg.toFixed(2)} rupees per egg from ${latestEgg.priceDate}.`,
        bullets: eggSeries.map(
          (p) =>
            `${p.priceDate}: Rs ${p.normalizedPricePerEgg.toFixed(2)}/egg (${p.rawAdvisoryPrice}/${p.sourceUnit})${p.pctChangeFromPrev !== null ? ` [${p.pctChangeFromPrev >= 0 ? '+' : ''}${p.pctChangeFromPrev.toFixed(1)}%]` : ''}`,
        ),
      };
    }

    if (!match) {
      // Fallback: check comparable DoCA / market commodities directly (e.g., Onion, Potato, Milk, Atta)
      const cleanedQuery = q
        .replace(/^(what is the|what's the|show|check|tell me the)\s+/i, '')
        .replace(/\b(price of|rate of|cost of|market|wholesale|retail|today)\b/gi, '')
        .trim();
      const refs = ctx.marketStore && cleanedQuery ? getMarketReferencesForIngredient(cleanedQuery, ctx.marketStore) : { wholesale: null, retail: null };
      const trends = ctx.marketStore && cleanedQuery
        ? getComparableCommodityTrends(ctx.marketStore).filter(
            (t) =>
              t.commodity.toLowerCase().includes(cleanedQuery) ||
              cleanedQuery.includes(t.commodity.toLowerCase().replace(/\s*\(.*?\)/g, '').trim()),
          )
        : [];
      const refBullets: string[] = [];
      if (refs.wholesale) {
        refBullets.push(
          `Wholesale ref: Rs ${refs.wholesale.pricePerKg.toFixed(2)}/kg (${refs.wholesale.originalPrice}/${refs.wholesale.originalUnit}, ${refs.wholesale.priceDate}, ${refs.wholesale.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS' : refs.wholesale.sourceName})`,
        );
      }
      if (refs.retail) {
        refBullets.push(
          `Retail ref: Rs ${refs.retail.pricePerKg.toFixed(2)}/kg (${refs.retail.originalPrice}/${refs.retail.originalUnit}, ${refs.retail.priceDate}, ${refs.retail.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS' : refs.retail.sourceName})`,
        );
      }
      for (const tr of trends.slice(0, 4)) {
        const spanTxt = tr.spanChangePct !== null ? `${tr.spanChangePct >= 0 ? '+' : ''}${tr.spanChangePct.toFixed(1)}% (${tr.earliestDate} -> ${tr.latestDate})` : 'single date';
        if (refBullets.length === 0) {
          refBullets.push(
            `${tr.commodity} (${tr.priceClassification}, ${tr.originalUnit}): Rs ${tr.latestNormalizedPerKg.toFixed(2)}/kg on ${tr.latestDate} — ${tr.source === 'doca_pms' ? 'Dated Govt Ref (DoCA PMS)' : tr.sourceName}`,
          );
        } else {
          refBullets.push(`Trend (${tr.commodity}, ${tr.priceClassification}, ${tr.originalUnit}): ${spanTxt}`);
        }
      }
      if (refBullets.length > 0) {
        const primary = refs.wholesale ?? refs.retail;
        return {
          intent,
          dataLabel: primary?.dataStatus === 'live' ? 'Measured' : 'Modelled',
          restricted: false,
          text: `${primary ? primary.commodity : trends[0].commodity} reference prices (${primary?.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS, not live' : primary?.sourceName ?? 'Market ref'}). Not in your canteen inventory list yet — add a manual canteen purchase rate in Ingredients if needed.`,
          speechText: `${primary ? primary.commodity : trends[0].commodity} is ${primary ? primary.pricePerKg.toFixed(2) : trends[0].latestNormalizedPerKg.toFixed(2)} rupees per unit on the ${primary ? primary.priceDate : trends[0].latestDate} government reference.`,
          bullets: refBullets,
        };
      }

      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: 'I could not find that ingredient in your inventory catalog or verified DoCA market commodities. Add a manual canteen purchase price under Ingredients.',
        speechText: 'I could not find that ingredient in your inventory or market reference catalog.',
      };
    }

    const eff = getEffectivePrice(match);
    const label: AssistantDataLabel = match.dataSource === 'sample' ? 'Sample' : match.dataSource === 'live' ? 'Measured' : 'Modelled';
    if (eff.pricePerKg === null) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        text: `${match.name} has no recorded price yet in your inventory (and no automatic govt match — enter a manual canteen purchase rate in Ingredients).`,
        speechText: `${match.name} has no recorded price yet.`,
      };
    }
    const basisTxt =
      eff.basis === 'purchase'
        ? 'canteen purchase price'
        : eff.basis === 'retail_ref'
          ? 'retail reference price'
          : 'wholesale reference price';
    const nutRec = ctx.nutritionStore ? resolveMappedNutritionRecord(match.normalizedName, ctx.nutritionStore) : null;
    const nutStatus = nutRec
      ? isRecordAuthorisedForCalculation(nutRec)
        ? `Nutrition dataset: authorised & verified (${nutRec.foodCode}).`
        : `Nutrition dataset: mapped (${nutRec.foodCode}) — ${nutRec.sourcePermission === 'pending_permission' ? 'permission pending' : 'not yet verified'}.`
      : 'Nutrition dataset: not yet mapped.';

    const refs = ctx.marketStore ? getMarketReferencesForIngredient(match.name, ctx.marketStore) : { wholesale: null, retail: null };
    const govtBullets: string[] = [];
    if (refs.wholesale) {
      govtBullets.push(
        `Govt Wholesale Ref: Rs ${refs.wholesale.pricePerKg.toFixed(2)}/kg (${refs.wholesale.originalPrice}/${refs.wholesale.originalUnit}, ${refs.wholesale.priceDate}, ${refs.wholesale.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS' : refs.wholesale.sourceName})`,
      );
    }
    if (refs.retail) {
      govtBullets.push(
        `Govt Retail Ref: Rs ${refs.retail.pricePerKg.toFixed(2)}/kg (${refs.retail.originalPrice}/${refs.retail.originalUnit}, ${refs.retail.priceDate}, ${refs.retail.source === 'doca_pms' ? 'Dated Govt Ref — DoCA PMS' : refs.retail.sourceName})`,
      );
    }
    if (ctx.marketStore && (refs.wholesale || refs.retail)) {
      const refName = (refs.wholesale ?? refs.retail)!.commodity;
      const matchedTrends = getComparableCommodityTrends(ctx.marketStore).filter((t) => t.commodity === refName);
      for (const t of matchedTrends) {
        if (t.spanChangePct !== null) {
          govtBullets.push(
            `Comparable ${t.priceClassification} trend (${t.originalUnit}, ${t.earliestDate} -> ${t.latestDate}): ${t.spanChangePct >= 0 ? '+' : ''}${t.spanChangePct.toFixed(1)}%${t.hasLatestSpike ? ' [>=15% SPIKE]' : ''}`,
          );
        }
      }
    } else if (ctx.marketStore) {
      govtBullets.push('Govt Market Match: None (strict variety/form check — manual canteen purchase rate recommended).');
    }

    const marketStatus = ctx.marketStore
      ? (() => {
          const ms = computeMarketPriceSummary(ctx.marketStore);
          return ` Market feed: ${ms.wholesaleRecordCount} wholesale, ${ms.retailRecordCount} retail across ${ms.reportingDatesCount} dates (${ms.byStatus.live} live).`;
        })()
      : '';
    return {
      intent,
      dataLabel: label,
      restricted: false,
      text: `${match.name} is Rs ${eff.pricePerKg}/kg (${basisTxt}, source: ${match.dataSource}, updated ${match.lastUpdated}). Stock: ${match.stockKg} kg / ${match.weeklyRequiredKg} kg weekly. ${nutStatus}${marketStatus}`,
      speechText: `${match.name} is ${eff.pricePerKg} rupees per kilogram based on ${match.dataSource} data.`,
      bullets: govtBullets.length > 0 ? govtBullets : undefined,
    };
  }

  if (intent === 'market_trend') {
    if (!ctx.marketStore) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        navigateTo: 'ingredients',
        text: 'Market price repository is not loaded. Open Ingredients → Market & Egg Prices to inspect DoCA snapshots or fetch live feeds.',
        speechText: 'Market price repository is not loaded yet.',
      };
    }
    const ms = computeMarketPriceSummary(ctx.marketStore);
    const spikes = getComparableSpikeAlerts(ctx.marketStore);
    const latestSpikes = spikes.filter((s) => s.isLatestPeriod);
    const trends = getComparableCommodityTrends(ctx.marketStore);
    const egg = getLatestEggReference(ctx.marketStore);
    const purchaseCount = ingredients.filter((i) => i.purchasePricePerKg !== null).length;

    const bullets: string[] = [
      `Sources: ${ms.wholesaleRecordCount} wholesale + ${ms.retailRecordCount} retail records across ${ms.reportingDatesCount} dates (${ms.earliestPriceDate ?? 'N/A'} to ${ms.latestDate ?? 'N/A'}); ${ms.byStatus.live} live API, ${ms.byStatus.cached} Dated Govt Ref (DoCA PMS).`,
      `Priority rule: ${purchaseCount} canteen purchase price(s) in inventory take priority over govt wholesale/retail refs.`,
    ];
    if (egg) {
      bullets.push(
        `Eggs: ${egg.priceBasis === 'purchase' ? `Canteen purchase Rs ${egg.pricePerEgg.toFixed(2)}/egg (priority)` : `Govt/advisory ref Rs ${egg.pricePerEgg.toFixed(2)}/egg`} (${egg.originalPrice}/${egg.originalUnit}, ${egg.sourceName}, ${egg.priceDate}).`,
      );
    }
    for (const s of (latestSpikes.length > 0 ? latestSpikes : spikes).slice(0, 4)) {
      bullets.push(
        `Comparable spike [${s.priceClassification}, ${s.originalUnit}]: ${s.commodity} +${s.pctChange.toFixed(1)}% (Rs ${s.fromPricePerKg.toFixed(2)} on ${s.fromDate} -> Rs ${s.toPricePerKg.toFixed(2)} on ${s.toDate}).`,
      );
    }
    if (spikes.length === 0 && trends.length > 0) {
      bullets.push('No comparable >=15% single-step price spikes across matching commodity/unit/classification series.');
    }

    return {
      intent,
      dataLabel: ms.byStatus.live > 0 ? 'Mixed' : 'Modelled',
      restricted: false,
      navigateTo: 'ingredients',
      text: `Market overview (${ms.byStatus.live > 0 ? 'Live API + Dated Govt Ref' : 'Dated Govt Ref — DoCA PMS, not live'}): ${ms.wholesaleRecordCount} wholesale and ${ms.retailRecordCount} retail items across ${ms.reportingDatesCount} reporting dates, plus ${ms.eggRecordCount} egg reference(s) and ${spikes.length} comparable >=15% spike alert(s). Opening Ingredients.`,
      speechText: `Loaded ${ms.wholesaleRecordCount} wholesale and ${ms.retailRecordCount} retail references across ${ms.reportingDatesCount} dates, with ${spikes.length} comparable price spike alerts.`,
      bullets,
    };
  }

  if (intent === 'waste_summary') {
    const actualLogs = ctx.wasteLogs.filter((l) => l.source === 'actual');
    if (actualLogs.length === 0) {
      const sampleCount = ctx.wasteLogs.filter((l) => l.source === 'sample').length;
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        navigateTo: 'pilot',
        text: `No actual pilot waste logs are recorded yet${sampleCount > 0 ? ` (${sampleCount} isolated sample log(s) exist in Pilot)` : ''}. Opening Waste & Demand Tracker.`,
        speechText: 'No actual waste logs are recorded yet. Opening the Waste and Demand Tracker.',
      };
    }
    const totalKg = round2(actualLogs.reduce((s, l) => s + l.discardedFoodKg, 0));
    const totalPrep = actualLogs.reduce((s, l) => s + l.servingsPrepared, 0);
    const totalCons = actualLogs.reduce((s, l) => s + l.servingsConsumed, 0);
    return {
      intent,
      dataLabel: 'Measured',
      restricted: false,
      navigateTo: 'pilot',
      text: `Across ${actualLogs.length} actual meal log(s): ${totalCons} consumed of ${totalPrep} prepared, and ${totalKg} kg actual discarded food weighed. Opening Pilot.`,
      speechText: `Across ${actualLogs.length} actual logs, total weighed food waste is ${totalKg} kilograms.`,
    };
  }

  if (intent === 'monthly_report') {
    const monthKey = new Date().toISOString().slice(0, 7);
    const snap = computeMonthlyReportSnapshot(monthKey, ctx.wasteLogs, ctx.forecastPlans, 'actual');
    if (snap.recordCount === 0) {
      return {
        intent,
        dataLabel: 'Missing',
        restricted: false,
        navigateTo: 'report',
        text: `Insufficient measured data for ${monthKey} in actual waste & demand logs. Opening Monthly Impact Report.`,
        speechText: 'There is insufficient measured data for this month. Opening the Monthly Impact Report.',
      };
    }
    return {
      intent,
      dataLabel: 'Measured',
      restricted: false,
      navigateTo: 'report',
      text: `Actual snapshot for ${monthKey}: ${snap.recordCount} meal logs, ${snap.discardedFoodKg} kg discarded food (${snap.avgWastePerServingG} g/srv), ${snap.unservedRatePct}% unserved. Opening Monthly Impact Report.`,
      speechText: `For this month, ${snap.discardedFoodKg} kilograms of food waste were weighed across ${snap.recordCount} logs. Opening the Monthly Impact Report.`,
    };
  }

  return {
    intent: 'unknown',
    dataLabel: 'System',
    restricted: false,
    text: `I did not understand "${input}". Try asking for your Poshan Score, protein and iron, meal cost, healthier swaps, or type "help" to see supported commands.`,
    speechText: 'Sorry, I did not understand that command. Try asking for your Poshan Score or say help.',
    bullets: ASSISTANT_LANGUAGES[0].examples.slice(0, 5),
  };
}

/* --- Browser Web Speech API capability detection --- */

export interface SpeechSupportInfo {
  recognitionSupported: boolean;
  synthesisSupported: boolean;
}

export function detectSpeechSupport(): SpeechSupportInfo {
  if (typeof window === 'undefined') {
    return { recognitionSupported: false, synthesisSupported: false };
  }
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return {
    recognitionSupported: Boolean(w.SpeechRecognition || w.webkitSpeechRecognition),
    synthesisSupported: typeof window.speechSynthesis !== 'undefined',
  };
}

export function mapSpeechError(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Enable microphone access in your browser settings, or use the typed command box below.';
    case 'no-speech':
      return 'No speech was detected. Please tap the microphone and speak clearly, or type your command.';
    case 'audio-capture':
      return 'No microphone was found on this device. Please use the typed command box below.';
    case 'network':
      return 'Speech recognition could not reach the browser speech service. Check your connection or type your command.';
    case 'aborted':
      return 'Listening stopped.';
    default:
      return 'Could not recognise speech clearly. Please try again or type your command.';
  }
}

/* --- Speech output quality helpers (no React dependency) --- */

export const DEFAULT_SPEECH_RATE = 0.95;
export const DEFAULT_SPEECH_PITCH = 1.0;
export const DEFAULT_SPEECH_VOLUME = 1.0;

export interface VoiceLike {
  name: string;
  lang: string;
  voiceURI: string;
  localService?: boolean;
  default?: boolean;
}

const NATURAL_VOICE_HINTS =
  /\b(natural|neural|online|enhanced|premium|google|microsoft|rishi|veena|lekha|heera|neerja|prabhat|samantha|karen|moira|tessa|daniel|serena|aria|jenny|sonia)\b/i;

const ROBOTIC_VOICE_HINTS =
  /\b(espeak|festival|compact|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|pipe organ|trinoids|whisper|zarvox|albert|fred|junior|kathy|princess|ralph)\b/i;

export function clampSpeechRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_SPEECH_RATE;
  return Math.max(0.7, Math.min(1.3, Math.round(rate * 20) / 20));
}

export function scoreVoiceQuality(voice: VoiceLike, targetLang: AssistantLang): number {
  const vLang = (voice.lang || '').toLowerCase().replace('_', '-');
  const tLang = targetLang.toLowerCase();
  const tPrefix = tLang.split('-')[0];
  let score = 0;

  if (vLang === tLang) score += 100;
  else if (vLang.startsWith(`${tPrefix}-`) || vLang === tPrefix) score += 70;
  else if (tPrefix !== 'en' && vLang === 'en-in') score += 45;
  else if (vLang === 'en-in') score += 90;
  else if (vLang.startsWith('en-')) score += 35;
  else return -1000;

  if (NATURAL_VOICE_HINTS.test(voice.name)) score += 30;
  if (/\b(natural|neural|online)\b/i.test(voice.name)) score += 15;
  if (ROBOTIC_VOICE_HINTS.test(voice.name)) score -= 60;
  if (voice.localService === false) score += 6; // cloud voices are typically smoother
  if (voice.default) score += 4;

  return score;
}

/**
 * Selects the clearest natural voice for the active language.
 * Falls back cleanly to a suitable English voice when no exact regional voice exists.
 */
export function selectBestVoice<T extends VoiceLike>(
  voices: T[],
  targetLang: AssistantLang,
  preferredVoiceURI?: string | null,
): T | null {
  if (voices.length === 0) return null;
  if (preferredVoiceURI) {
    const exact = voices.find((v) => v.voiceURI === preferredVoiceURI);
    if (exact) return exact;
  }
  let best: { voice: T; score: number } | null = null;
  for (const voice of voices) {
    const score = scoreVoiceQuality(voice, targetLang);
    if (score <= -1000) continue;
    if (!best || score > best.score) {
      best = { voice, score };
    }
  }
  return best?.voice ?? voices[0];
}

export function getVoicePreviewText(lang: AssistantLang): string {
  if (lang === 'kn-IN') return 'ನಮಸ್ಕಾರ, ಇದು ಪೋಷಣ್ ಅಸಿಸ್ಟೆಂಟ್ ಧ್ವನಿ ಪೂರ್ವವೀಕ್ಷಣೆ.';
  if (lang === 'hi-IN') return 'नमस्ते, यह पोषण असिस्टेंट की आवाज़ का पूर्वावलोकन है।';
  return 'Hello, I am your Poshan Assistant. Ready to help with your menu, nutrition, and canteen plans.';
}

