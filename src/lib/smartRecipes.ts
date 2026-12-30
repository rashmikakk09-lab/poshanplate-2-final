/*
 * Round 3 Module 3: Smart Recipe Cards — domain model, scaling calculator,
 * IngredientRepository pricing & stock lookup, Module 2 approved weekly
 * substitution overlay, multilingual instructions, printable/downloadable
 * sheet generator, and future-ready dataset hooks (ICMR-NIN IFCT, AGMARKNET,
 * NECC egg market prices).
 *
 * Honesty & safety rules:
 * - Preserves all 8 existing Recipe Bank dishes (3 report + 5 draft) and
 *   optional linked Canteen Menu recipes (for Module 2 active swaps).
 * - Never fabricates nutritional values, ICMR-NIN codes, dietitian approvals,
 *   allergen-free claims, live market prices, or cooking video links.
 * - Never permanently modifies original recipes when applying an approved
 *   weekly substitution from Module 2.
 * - Enforces nutrition-first rule: never overlays an approved substitution
 *   whose score delta is <= 0 or whose status is not 'active'.
 */

import {
  getEffectivePrice,
  normalizeIngredientName,
  round2,
  type IngredientRecord,
  type PriceBasis,
  type PriceDataSource,
} from '@/lib/ingredients';
import {
  ALL_RECIPES,
  STARTING_MENU,
  scoreFull,
  type Dish,
  type Profile,
  type WeightSet,
} from '@/lib/scoring';
import {
  isBaseNutritionVerified,
  reevaluateApprovals,
  type ApprovedWeeklySubstitution,
  type SubstitutionMetadataStore,
} from '@/lib/substitutions';
import {
  CANONICAL_BANK_SPECS,
  CANONICAL_MENU_SPECS,
  calculateCentralizedRecipeCostWithMarketRefs,
  calculateRecipeNutrition,
  type OfficialRefCostedLine,
  type RecipeNutritionCalculation,
  type RecipeQuantityUnit,
} from '@/lib/nutritionCostService';
import {
  applyMarketRefToIngredients,
  type MarketPriceStore,
} from '@/lib/marketPrices';
import type { FoodPhysicalState, NutritionDatasetStore } from '@/lib/nutritionDataset';

export type RecipeLang = 'en' | 'kn' | 'hi';
export type RecipeGroup = 'report' | 'draft' | 'menu';
export type TranslationReviewStatus = 'preserved_original' | 'cook_reviewed' | 'unreviewed_draft';

/** Future-ready hook for ICMR-NIN IFCT 2017 / lab-tested nutrition datasets. */
export interface NutritionDataRef {
  dataset: 'modelled_report' | 'icmr_nin_ifct' | 'lab_tested' | 'pending';
  /** Optional dataset entry code (left undefined until linked to verified records). */
  ifctCode?: string;
  sourceRef: string;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
}

/** Future-ready hook for canteen purchase, AGMARKNET wholesale, or egg market prices. */
export interface MarketPriceRef {
  source: 'canteen_purchase' | 'agmarknet' | 'necc_egg_ref' | 'doca_pms' | 'cached' | 'sample' | 'missing';
  commodityCode?: string;
  fetchedAt?: string | null;
  classification?: 'wholesale' | 'retail';
  sourceName?: string;
  originalPrice?: number;
  originalUnit?: string;
  referenceLabel?: string;
  isDatedGovtRef?: boolean;
  /** Official government reference rate shown separately even when canteen purchase price takes priority. */
  officialRefSummary?: {
    pricePerKg: number;
    classification: 'wholesale' | 'retail';
    originalPrice: number;
    originalUnit: string;
    priceDate: string;
    sourceName: string;
    referenceLabel: string;
    isDatedGovtRef: boolean;
  } | null;
}

export interface IngredientLineSpec {
  /** Normalized name matching Module 1 IngredientRecord.normalizedName when linked. */
  normalizedName: string;
  displayName: string;
  qtyPerServingKg: number;
  qtyUnit?: RecipeQuantityUnit;
  qtyInUnit?: number;
  /** Physical state in which qtyPerServingKg is measured (raw vs cooked kept strictly separate). */
  weightState?: FoodPhysicalState;
  roleTag: string;
  /** Optional note for composite/unlinked kitchen items (e.g., spices & greens). */
  note?: string;
}

export interface LocalizedInstructionSet {
  steps: string[];
  reviewStatus: TranslationReviewStatus;
  reviewNote: string;
}

export interface RecipeVideoRef {
  url: string;
  title: string;
  attribution: string;
  isReference: boolean;
  duration?: string;
}

export interface SmartRecipeDefinition {
  id: string;
  dish: Dish;
  group: RecipeGroup;
  defaultServings: number;
  /** Illustrative other/utility cost per serving not itemized as an ingredient line. */
  otherCostPerServing: number;
  /** Ingredient breakdown per single serving. */
  ingredients: IngredientLineSpec[];
  /** Multilingual instructions (English, Kannada, Hindi). */
  instructions: Record<RecipeLang, LocalizedInstructionSet>;
  /** Verified cooking video URL or null if none is available yet. */
  video: RecipeVideoRef | null;
  /** Dataset metadata prepared for ICMR-NIN integration. */
  nutritionRef: NutritionDataRef;
  /** Optional explicit cook credit (only when consent is given). */
  cookCredit: string | null;
  /** Recipe-specific slug used for Module 4 Chef Video Portal share links. */
  chefSlug: string;
}

export type StockAvailability = 'sufficient' | 'low' | 'out_of_stock' | 'unlinked';

export interface ScaledIngredientLine {
  normalizedName: string;
  displayName: string;
  originalDisplayName?: string;
  isSubstituted: boolean;
  roleTag: string;
  qtyPerServingKg: number;
  requiredQtyKg: number;
  pricingUnit?: 'kg' | 'ltr' | 'egg';
  stockKg: number | null;
  shortageKg: number | null;
  stockStatus: StockAvailability;
  unitPricePerKg: number | null;
  priceBasis: PriceBasis | null;
  priceSource: PriceDataSource | 'missing';
  marketPriceRef: MarketPriceRef;
  lineCost: number | null;
  allergenInfo: string;
}

export interface AppliedSubstitutionSummary {
  approvalId: string;
  originalName: string;
  replacementName: string;
  originalPoshanScore: number;
  improvedPoshanScore: number;
  scoreDelta: number;
  costSavingsPct: number;
  costSavingsForBatch: number | null;
  estimatedWeeklySavings: number;
  validFrom: string;
  validUntil: string;
  status: 'active' | 'needs_reevaluation';
  reevaluationIssues: string[];
}

export interface ScaledRecipeResult {
  recipe: SmartRecipeDefinition;
  servings: number;
  baseScore: number;
  baseScoreLow: number;
  baseScoreHigh: number;
  /** Set when verified Module 2 data + an active, valid, nutrition-improving swap exists. */
  effectiveScore: number;
  lines: ScaledIngredientLine[];
  linkedIngredientCount: number;
  unlinkedIngredientCount: number;
  missingPriceCount: number;
  shortageCount: number;
  outOfStockCount: number;
  ingredientCostTotal: number | null;
  /** Sum of available priced lines even when some ingredients are missing prices. */
  knownIngredientCostTotal: number;
  hasCompleteIngredientPricing: boolean;
  otherCostTotal: number;
  /** Full scaled total = ingredientCostTotal + otherCostTotal when all ingredients are priced, else null. */
  totalRecipeCost: number | null;
  /** Per-serving cost calculated from repository prices + additional costs when complete, else modelled plate cost. */
  costPerServing: number;
  costBasis: 'repository_complete' | 'partial_estimate' | 'modelled_plate';
  /** Aggregate source label across priced ingredients — never mislabels sample data as live. */
  priceSourceSummary: PriceDataSource | 'mixed' | 'missing';
  priceSourceLabel: string;
  allergenTags: string[];
  allergenPending: boolean;
  verificationBadge: 'verified' | 'partial' | 'modelled' | 'draft';
  verificationLabel: string;
  /** Centralized Phase 8A nutrition dataset calculation for the active lines. */
  recipeNutrition: RecipeNutritionCalculation;
  activeSubstitution: AppliedSubstitutionSummary | null;
  substitutionApplied: boolean;
}

export const PRICE_SOURCE_LABEL: Record<PriceDataSource | 'mixed' | 'missing', string> = {
  sample: 'Sample',
  manual: 'Manual',
  cached: 'Cached',
  live: 'Live market',
  mixed: 'Mixed sources',
  missing: 'Missing',
};

export function fmtRupeesExact(value: number): string {
  const rounded = round2(value);
  const isWhole = Math.abs(rounded - Math.round(rounded)) < 1e-6;
  return `Rs ${rounded.toLocaleString('en-IN', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  })}`;
}

export interface RecipeSheetPreferences {
  customServingsByRecipe: Record<string, number>;
  preferredLang: RecipeLang;
}

export const STORAGE_KEY_RECIPE_PREFS = 'poshanplate2.smartRecipes.v1';
export const SERVING_PRESETS = [50, 100, 200, 500] as const;

/**
 * Validated cooking video references from the staged reference only.
 * Never invent video URLs or simulate playback.
 */
const VERIFIED_REFERENCE_VIDEOS: Record<string, RecipeVideoRef> = {
  ragimudde: {
    url: 'https://www.youtube.com/shorts/a7iQ5pgFCxE',
    title: 'Traditional Bassaru Ragi Mudde',
    attribution: 'Reference video, not ours · @todaysrecipe4442',
    isReference: true,
    duration: '0:58',
  },
};

const DRAFT_INSTRUCTIONS: Record<string, Record<RecipeLang, LocalizedInstructionSet>> = {
  ragidosa: {
    en: {
      steps: [
        'Soak ragi flour with rice flour, curd and water overnight.',
        'Ferment 8 hours, add chopped onion, curry leaves and green chilli.',
        'Pour thin dosa on a hot tawa, cook 2 minutes each side.',
        'Serve with roasted peanut chutney.',
      ],
      reviewStatus: 'preserved_original',
      reviewNote: 'Preserved from existing Recipe Bank (awaiting formal cook sign-off).',
    },
    kn: {
      steps: [
        'ರಾಗಿ ಹಿಟ್ಟನ್ನು ಅಕ್ಕಿ ಹಿಟ್ಟು, ಮೊಸರು ಮತ್ತು ನೀರಿನೊಂದಿಗೆ ರಾತ್ರಿಯಿಡೀ ನೆನೆಸಿ.',
        '8 ಗಂಟೆಗಳ ಕಾಲ ಹುದುಗಲು ಬಿಡಿ; ಹೆಚ್ಚಿದ ಈರುಳ್ಳಿ, ಕರಿಬೇವು ಮತ್ತು ಹಸಿಮೆಣಸಿನಕಾಯಿ ಸೇರಿಸಿ.',
        'ಬಿಸಿ ತವಾದ ಮೇಲೆ ತೆಳುವಾದ ದೋಸೆ ಹಾಕಿ ಎರಡೂ ಬದಿ 2 ನಿಮಿಷ ಬೇಯಿಸಿ.',
        'ಹುರಿದ ಶೇಂಗಾ ಚಟ್ನಿಯೊಂದಿಗೆ ಬಡಿಸಿ.',
      ],
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify wording with the mess cook before kitchen use.',
    },
    hi: {
      steps: [
        'रागी के आटे को चावल के आटे, दही और पानी के साथ रात भर भिगोएँ।',
        '8 घंटे किण्वन होने दें, फिर कटा प्याज, करी पत्ता और हरी मिर्च मिलाएँ।',
        'गरम तवे पर पतला डोसा फैलाएँ और दोनों तरफ से 2 मिनट सेकें।',
        'भुनी मूंगफली की चटनी के साथ परोसें।',
      ],
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify wording with the mess cook before kitchen use.',
    },
  },
  ragimudde: {
    en: {
      steps: [
        'Boil water, add ragi flour gradually while stirring to avoid lumps.',
        'Knead into a soft ball (mudde) with a wooden ladle.',
        'Simmer horse gram with garlic, tamarind and sambar powder for saaru.',
        'Serve mudde hot with saaru.',
      ],
      reviewStatus: 'preserved_original',
      reviewNote: 'Preserved from existing Recipe Bank (awaiting formal cook sign-off).',
    },
    kn: {
      steps: [
        'ನೀರನ್ನು ಕುದಿಸಿ, ಗಂಟಾಗದಂತೆ ಕಲಕುತ್ತಾ ರಾಗಿ ಹಿಟ್ಟನ್ನು ನಿಧಾನವಾಗಿ ಸೇರಿಸಿ.',
        'ಮರದ ಕೋಲಿನಿಂದ ಮೃದುವಾದ ಮುದ್ದೆಯಾಗಿ ಕಟ್ಟಿ.',
        'ಹುರುಳಿ ಕಾಳನ್ನು ಬೆಳ್ಳುಳ್ಳಿ, ಹುಣಸೆಹುಳಿ ಮತ್ತು ಸಾಂಬಾರ್ ಪುಡಿಯೊಂದಿಗೆ ಸಾರಿಗೆ ಕುದಿಸಿ.',
        'ಬಿಸಿ ಮುದ್ದೆಯನ್ನು ಸಾರಿನೊಂದಿಗೆ ಬಡಿಸಿ.',
      ],
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify wording with the mess cook before kitchen use.',
    },
    hi: {
      steps: [
        'पानी उबालें और गुठलियों से बचाने के लिए चलाते हुए धीरे-धीरे रागी का आटा डालें।',
        'लकड़ी की कलछी से नरम गोल लड्डू (मुद्दे) के आकार में बाँध लें।',
        'सारू के लिए कुलथी (हॉर्स ग्राम) को लहसुन, इमली और सांबर पाउडर के साथ धीमी आँच पर पकाएँ।',
        'गरम मुद्दे को सारू के साथ परोसें।',
      ],
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify wording with the mess cook before kitchen use.',
    },
  },
  chapati: {
    en: {
      steps: [
        'Knead whole-wheat dough, rest 30 minutes.',
        'Roll and cook chapati on a hot tawa.',
        'Sprout moong overnight, steam lightly.',
        'Toss sprouts with onion, tomato, lemon and mild spice for usal.',
      ],
      reviewStatus: 'preserved_original',
      reviewNote: 'Preserved from existing Recipe Bank (awaiting formal cook sign-off).',
    },
    kn: {
      steps: [
        'ಗೋಧಿ ಹಿಟ್ಟನ್ನು ನಾದಿ 30 ನಿಮಿಷಗಳ ಕಾಲ ನೆನೆಯಲು ಬಿಡಿ.',
        'ಚಪಾತಿ ಲಟ್ಟಿಸಿ ಬಿಸಿ ತವಾದ ಮೇಲೆ ಬೇಯಿಸಿ.',
        'ಹೆಸರು ಕಾಳನ್ನು ರಾತ್ರಿ ಮೊಳಕೆಯೊಡೆದು ಹಗುರವಾಗಿ ಆವಿಯಲ್ಲಿ ಬೇಯಿಸಿ.',
        'ಉಸಳಿಗಾಗಿ ಮೊಳಕೆ ಕಾಳನ್ನು ಈರುಳ್ಳಿ, ಟೊಮೇಟೊ, ನಿಂಬೆರಸ ಮತ್ತು ಸೌಮ್ಯ ಮಸಾಲೆಯೊಂದಿಗೆ ಕಲಸಿ.',
      ],
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify wording with the mess cook before kitchen use.',
    },
    hi: {
      steps: [
        'गेहूँ के आटे को गूँथकर 30 मिनट के लिए ढककर रखें।',
        'चपाती बेलकर गरम तवे पर दोनों ओर सेक लें।',
        'मूँग को रात भर अंकुरित करें और हल्का भाप में पकाएँ।',
        'उसळ के लिए अंकुरित मूँग को प्याज, टमाटर, नींबू और हल्के मसालों के साथ मिलाएँ।',
      ],
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify wording with the mess cook before kitchen use.',
    },
  },
};

function makeDraftInstructions(enSteps: string[], knSteps: string[], hiSteps: string[]): Record<RecipeLang, LocalizedInstructionSet> {
  return {
    en: {
      steps: enSteps,
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Draft outline — awaiting mess cook sign-off.',
    },
    kn: {
      steps: knSteps,
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify with the mess cook before kitchen use.',
    },
    hi: {
      steps: hiSteps,
      reviewStatus: 'unreviewed_draft',
      reviewNote: 'Unreviewed translation — verify with the mess cook before kitchen use.',
    },
  };
}

const OTHER_INSTRUCTIONS: Record<string, Record<RecipeLang, LocalizedInstructionSet>> = {
  ragiidli: makeDraftInstructions(
    [
      'Prepare idli batter combining ragi flour and soaked lentil base; ferment overnight.',
      'Steam batter in greased idli moulds for 10–12 minutes until cooked through.',
      'Serve warm with vegetable toor dal sambar.',
    ],
    [
      'ರಾಗಿ ಹಿಟ್ಟು ಮತ್ತು ನೆನೆಸಿದ ಬೇಳೆಯ ಮಿಶ್ರಣದಿಂದ ಇಡ್ಲಿ ಹಿಟ್ಟು ತಯಾರಿಸಿ ರಾತ್ರಿ ಹುದುಗಲು ಬಿಡಿ.',
      'ಎಣ್ಣೆ ಹಚ್ಚಿದ ಇಡ್ಲಿ ತಟ್ಟೆಗಳಲ್ಲಿ ಹಿಟ್ಟು ಸುರಿದು 10–12 ನಿಮಿಷ ಆವಿಯಲ್ಲಿ ಬೇಯಿಸಿ.',
      'ತರಕಾರಿ ತೊಗರಿಬೇಳೆ ಸಾಂಬಾರ್‌ನೊಂದಿಗೆ ಬಿಸಿಯಾಗಿ ಬಡಿಸಿ.',
    ],
    [
      'रागी के आटे और भिगोई हुई दाल के मिश्रण से इडली बैटर बनाकर रात भर किण्वित करें।',
      'चिकने इडली साँचों में 10–12 मिनट तक भाप में पकाएँ।',
      'सब्जी वाली तूर दाल सांबर के साथ गरमा-गरम परोसें।',
    ],
  ),
  pesarattu: makeDraftInstructions(
    [
      'Soak whole green moong overnight and grind smooth with green chilli and ginger.',
      'Spread batter thinly on a hot tawa, drizzle minimal oil and cook until crisp.',
      'Serve hot with freshly ground ginger chutney.',
    ],
    [
      'ಹಸಿರು ಹೆಸರು ಕಾಳನ್ನು ರಾತ್ರಿಯಿಡೀ ನೆನೆಸಿ ಹಸಿಮೆಣಸಿನಕಾಯಿ ಮತ್ತು ಶುಂಠಿಯೊಂದಿಗೆ ನುಣ್ಣಗೆ ರುಬ್ಬಿ.',
      'ಬಿಸಿ ತವಾದ ಮೇಲೆ ತೆಳುವಾಗಿ ಹರಡಿ ಸ್ವಲ್ಪ ಎಣ್ಣೆ ಹಾಕಿ ಗರಿಗರಿಯಾಗುವವರೆಗೆ ಬೇಯಿಸಿ.',
      'ತಾಜಾ ಶುಂಠಿ ಚಟ್ನಿಯೊಂದಿಗೆ ಬಿಸಿಯಾಗಿ ಬಡಿಸಿ.',
    ],
    [
      'साबुत हरे मूँग को रात भर भिगोकर हरी मिर्च और अदरक के साथ बारीक पीस लें।',
      'गरम तवे पर पतला फैलाएँ, थोड़ा तेल डालकर सुनहरा व कुरकुरा होने तक सेकें।',
      'ताज़ी अदरक चटनी के साथ गरम परोसें।',
    ],
  ),
  jowar: makeDraftInstructions(
    [
      'Mix jowar flour with hot water to form a pliable dough; flatten into rotis.',
      'Cook each roti on a hot tawa, finishing briefly over flame or with a damp cloth press.',
      'Serve with cooked lentil and leafy vegetable palya.',
    ],
    [
      'ಜೋಳದ ಹಿಟ್ಟನ್ನು ಬಿಸಿ ನೀರಿನೊಂದಿಗೆ ನಾದಿ ತೆಳುವಾದ ರೊಟ್ಟಿ ತಟ್ಟಿ.',
      'ಬಿಸಿ ತವಾದ ಮೇಲೆ ಎರಡೂ ಬದಿ ಬೇಯಿಸಿ ತಯಾರಿಸಿ.',
      'ಬೇಳೆ ಮತ್ತು ಸೊಪ್ಪಿನ ಪಲ್ಯದೊಂದಿಗೆ ಬಡಿಸಿ.',
    ],
    [
      'ज्वार के आटे को गरम पानी से गूँथकर मुलायम आटा तैयार करें और रोटी बना लें।',
      'गरम तवे पर दोनों ओर से अच्छी तरह सेकें।',
      'दाल और हरी सब्ज़ी के पल्या के साथ परोसें।',
    ],
  ),
  rajma: makeDraftInstructions(
    [
      'Soak kidney beans overnight and pressure-cook until soft.',
      'Simmer beans in cooked onion-tomato gravy with mild whole spices.',
      'Serve hot over steamed brown rice.',
    ],
    [
      'ರಾಜ್ಮಾ ಕಾಳನ್ನು ರಾತ್ರಿ ನೆನೆಸಿ ಮೃದುವಾಗುವವರೆಗೆ ಕುಕ್ಕರ್‌ನಲ್ಲಿ ಬೇಯಿಸಿ.',
      'ಈರುಳ್ಳಿ-ಟೊಮೇಟೊ ಒಗ್ಗರಣೆ ಮತ್ತು ಸೌಮ್ಯ ಮಸಾಲೆಯೊಂದಿಗೆ ಕುದಿಸಿ.',
      'ಬೇಯಿಸಿದ ಬ್ರೌನ್ ರೈಸ್‌ನೊಂದಿಗೆ ಬಿಸಿಯಾಗಿ ಬಡಿಸಿ.',
    ],
    [
      'राजमा को रात भर भिगोकर प्रेशर कुकर में नरम होने तक पकाएँ।',
      'प्याज-टमाटर की ग्रेवी और हल्के मसालों के साथ धीमी आँच पर उबालें।',
      'उबले हुए ब्राउन राइस के साथ गरम परोसें।',
    ],
  ),
  sundal: makeDraftInstructions(
    [
      'Soak and sprout chickpeas; steam or boil until tender.',
      'Temper mustard seeds and curry leaves in minimal oil.',
      'Toss chickpeas with grated coconut, chopped tomato, lemon juice and seasoning.',
    ],
    [
      'ಕಡಲೆಕಾಳನ್ನು ನೆನೆಸಿ ಮೊಳಕೆಯೊಡೆದು ಮೃದುವಾಗುವವರೆಗೆ ಬೇಯಿಸಿ.',
      'ಸ್ವಲ್ಪ ಎಣ್ಣೆಯಲ್ಲಿ ಸಾಸಿವೆ ಮತ್ತು ಕರಿಬೇವು ಒಗ್ಗರಣೆ ಮಾಡಿ.',
      'ತುರಿದ ತೆಂಗಿನಕಾಯಿ, ಟೊಮೇಟೊ, ನಿಂಬೆರಸ ಮತ್ತು ಉಪ್ಪಿನೊಂದಿಗೆ ಕಲಸಿ ಬಡಿಸಿ.',
    ],
    [
      'चने को भिगोकर अंकुरित करें और नरम होने तक उबालें या भाप में पकाएँ।',
      'थोड़े तेल में राई और करी पत्ते का तड़का लगाएँ।',
      'कद्दूकस किए नारियल, टमाटर, नींबू के रस और नमक के साथ मिलाकर परोसें।',
    ],
  ),
  sambar: makeDraftInstructions(
    [
      'Cook toor dal with turmeric until soft and mash lightly.',
      'Simmer with tomato, seasonal vegetables, tamarind water and sambar powder.',
      'Serve hot with steamed sona masoori rice.',
    ],
    [
      'ತೊಗರಿಬೇಳೆಯನ್ನು ಅರಿಶಿನದೊಂದಿಗೆ ಮೃದುವಾಗಿ ಬೇಯಿಸಿ.',
      'ಟೊಮೇಟೊ, ತರಕಾರಿ, ಹುಣಸೆ ನೀರು ಮತ್ತು ಸಾಂಬಾರ್ ಪುಡಿಯೊಂದಿಗೆ ಕುದಿಸಿ.',
      'ಬಿಸಿ ಅನ್ನದೊಂದಿಗೆ ಬಡಿಸಿ.',
    ],
    [
      'तूर दाल को हल्दी के साथ नरम होने तक पकाएँ।',
      'टमाटर, मौसमी सब्जियों, इमली के पानी और सांबर पाउडर के साथ उबालें।',
      'उबले हुए सोना मसूरी चावल के साथ गरम परोसें।',
    ],
  ),
  dosa: makeDraftInstructions(
    [
      'Spread fermented rice-lentil batter thinly on a hot greased tawa.',
      'Cook until crisp and golden.',
      'Serve with freshly ground peanut chutney.',
    ],
    [
      'ಹುದುಗಿಸಿದ ಅಕ್ಕಿ-ಉದ್ದಿನ ಹಿಟ್ಟನ್ನು ಬಿಸಿ ತವಾದ ಮೇಲೆ ತೆಳುವಾಗಿ ಹರಡಿ.',
      'ಗರಿಗರಿಯಾಗಿ ಹೊಂಬಣ್ಣ ಬರುವವರೆಗೆ ಬೇಯಿಸಿ.',
      'ಶೇಂಗಾ ಚಟ್ನಿಯೊಂದಿಗೆ ಬಡಿಸಿ.',
    ],
    [
      'किण्वित चावल-दाल बैटर को गरम तवे पर पतला फैलाएँ।',
      'सुनहरा और कुरकुरा होने तक पकाएँ।',
      'मूंगफली की चटनी के साथ परोसें।',
    ],
  ),
  friedrice: makeDraftInstructions(
    [
      'Cook sona masoori rice and cool briefly so grains stay separate.',
      'Stir-fry chopped mixed vegetables on high heat in refined oil.',
      'Toss rice with vegetables and mild seasoning; serve hot.',
    ],
    [
      'ಸೋನಾ ಮಸೂರಿ ಅನ್ನವನ್ನು ಉದುರುದುರಾಗಿ ಬೇಯಿಸಿ ಸ್ವಲ್ಪ ಆರಲು ಬಿಡಿ.',
      'ಎಣ್ಣೆಯಲ್ಲಿ ಹೆಚ್ಚಿದ ತರಕಾರಿಗಳನ್ನು ಹುರಿಯಿರಿ.',
      'ಅನ್ನ ಮತ್ತು ಸೌಮ್ಯ ಮಸಾಲೆ ಸೇರಿಸಿ ಕಲಸಿ ಬಿಸಿಯಾಗಿ ಬಡಿಸಿ.',
    ],
    [
      'सोना मसूरी चावल को खिला-खिला पकाकर हल्का ठंडा कर लें।',
      'कटी सब्जियों को तेल में तेज़ आँच पर भूनें।',
      'चावल और हल्के मसालों के साथ मिलाकर गरमा-गरम परोसें।',
    ],
  ),
};

export function getSmartRecipes(): SmartRecipeDefinition[] {
  const bankDefs: SmartRecipeDefinition[] = ALL_RECIPES.map((dish) => {
    const spec = CANONICAL_BANK_SPECS[dish.id] ?? { otherCostPerServing: dish.cost, lines: [] };
    return {
      id: dish.id,
      dish,
      group: dish.draft ? 'draft' : 'report',
      defaultServings: 100,
      otherCostPerServing: spec.otherCostPerServing,
      ingredients: spec.lines.map((l) => ({
        normalizedName: l.normalizedName,
        displayName: l.displayName,
        qtyPerServingKg: l.qtyPerServingKg,
        qtyUnit: l.qtyUnit,
        qtyInUnit: l.qtyInUnit,
        weightState: l.weightState,
        roleTag: l.roleTag,
        note: l.note,
      })),
      instructions: DRAFT_INSTRUCTIONS[dish.id] ?? OTHER_INSTRUCTIONS[dish.id],
      video: VERIFIED_REFERENCE_VIDEOS[dish.id] ?? null,
      nutritionRef: {
        dataset: dish.draft ? 'pending' : 'modelled_report',
        sourceRef: dish.draft
          ? 'Draft illustrative estimate — awaiting authorised nutrition dataset mapping & recipe sheet.'
          : "Modelled estimates from Team ThinkMates' report (not lab-measured).",
        verifiedBy: null,
        verifiedAt: null,
      },
      cookCredit: null,
      chefSlug: dish.id,
    };
  });

  const menuDefs: SmartRecipeDefinition[] = STARTING_MENU.map((dish) => {
    const spec = CANONICAL_MENU_SPECS[dish.id] ?? { otherCostPerServing: dish.cost, lines: [] };
    return {
      id: `menu-${dish.id}`,
      dish,
      group: 'menu',
      defaultServings: dish.id === 'sambar' ? 200 : 180,
      otherCostPerServing: spec.otherCostPerServing,
      ingredients: spec.lines.map((l) => ({
        normalizedName: l.normalizedName,
        displayName: l.displayName,
        qtyPerServingKg: l.qtyPerServingKg,
        qtyUnit: l.qtyUnit,
        qtyInUnit: l.qtyInUnit,
        weightState: l.weightState,
        roleTag: l.roleTag,
        note: l.note,
      })),
      instructions: OTHER_INSTRUCTIONS[dish.id] ?? makeDraftInstructions(
        ['Prepare dish per standard canteen kitchen procedure.'],
        ['ಪ್ರಮಾಣಿತ ಕ್ಯಾಂಟೀನ್ ವಿಧಾನದಂತೆ ತಯಾರಿಸಿ.'],
        ['मानक कैंटीन विधि के अनुसार तैयार करें।'],
      ),
      video: null,
      nutritionRef: {
        dataset: 'modelled_report',
        sourceRef: "Baseline canteen menu estimate from Team ThinkMates' report.",
        verifiedBy: null,
        verifiedAt: null,
      },
      cookCredit: null,
      chefSlug: dish.id,
    };
  });

  return [...bankDefs, ...menuDefs];
}

export function buildChefShareUrl(recipe: SmartRecipeDefinition, baseUrl?: string): string {
  const origin =
    baseUrl ??
    (typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://amruthak-bot.github.io/poshanplate-voice/');
  const cleanOrigin = origin.split('#')[0];
  return `${cleanOrigin}#/chef/${encodeURIComponent(recipe.chefSlug)}`;
}

export function clampServings(raw: number, fallback = 100): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(5000, Math.round(raw)));
}

function mapPriceRef(
  record: IngredientRecord | undefined,
  costedLine: OfficialRefCostedLine,
): MarketPriceRef {
  const ref = costedLine.officialReference;
  const officialRefSummary = ref
    ? {
        pricePerKg: ref.pricePerKg,
        classification: ref.classification,
        originalPrice: ref.originalPrice,
        originalUnit: ref.originalUnit,
        priceDate: ref.priceDate,
        sourceName: ref.sourceName,
        referenceLabel: ref.referenceLabel,
        isDatedGovtRef: ref.source === 'doca_pms' || ref.dataStatus === 'cached',
      }
    : null;

  if (costedLine.priceBasis === 'purchase' && record) {
    return {
      source: record.dataSource === 'sample' ? 'sample' : 'canteen_purchase',
      fetchedAt: record.lastUpdated,
      sourceName: record.dataSource === 'sample' ? 'Sample baseline' : 'Canteen purchase price',
      officialRefSummary,
    };
  }
  if (ref) {
    if (costedLine.pricingUnit === 'egg' && ref.source !== 'doca_pms') {
      return {
        source: 'necc_egg_ref',
        commodityCode: ref.commodity,
        fetchedAt: ref.priceDate,
        classification: 'retail',
        sourceName: ref.sourceName,
        originalPrice: ref.originalPrice,
        originalUnit: ref.originalUnit,
        referenceLabel: ref.referenceLabel,
        isDatedGovtRef: ref.dataStatus !== 'live',
        officialRefSummary,
      };
    }
    return {
      source:
        costedLine.priceSource === 'live'
          ? 'agmarknet'
          : ref.source === 'doca_pms'
            ? 'doca_pms'
            : costedLine.priceSource === 'sample'
              ? 'sample'
              : 'cached',
      commodityCode: ref.commodity,
      fetchedAt: ref.priceDate,
      classification: ref.classification,
      sourceName: ref.sourceName,
      originalPrice: ref.originalPrice,
      originalUnit: ref.originalUnit,
      referenceLabel: ref.referenceLabel,
      isDatedGovtRef: ref.source === 'doca_pms' || costedLine.priceSource === 'cached',
      officialRefSummary,
    };
  }
  if (!record || !costedLine.priceBasis) {
    return { source: 'missing', fetchedAt: null, officialRefSummary: null };
  }
  return {
    source: record.dataSource === 'live' ? 'agmarknet' : record.dataSource === 'cached' ? 'cached' : 'sample',
    fetchedAt:
      costedLine.priceBasis === 'retail_ref'
        ? (record.retailRefDate ?? record.lastUpdated)
        : (record.marketRefDate ?? record.lastUpdated),
    classification: costedLine.priceBasis === 'retail_ref' ? 'retail' : 'wholesale',
    isDatedGovtRef: record.dataSource === 'cached',
    officialRefSummary,
  };
}

/**
 * Finds the best active Module 2 weekly approval matching a recipe without
 * modifying the original recipe. Rejects any swap that is not strictly
 * nutrition-improving (nutrition-first rule).
 */
export function findMatchingApproval(
  recipe: SmartRecipeDefinition,
  approvals: ApprovedWeeklySubstitution[],
): ApprovedWeeklySubstitution | null {
  const normDish = normalizeIngredientName(recipe.dish.name);
  const candidates = approvals.filter((a) => {
    if (a.status === 'undone') return false;
    // Nutrition-first enforcement: never overlay equal/inferior substitutions
    if (!(a.scoreDeltaSnapshot > 0 && a.alternativePoshanScoreSnapshot > a.originalPoshanScoreSnapshot)) {
      return false;
    }
    const idMatch =
      a.recipeId === recipe.id ||
      a.recipeId === `recipe-${recipe.dish.id}` ||
      a.recipeId === recipe.dish.id;
    const nameMatch = normalizeIngredientName(a.dishName) === normDish;
    return idMatch || nameMatch;
  });
  // Prefer active approvals over needs_reevaluation
  candidates.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    return b.scoreDeltaSnapshot - a.scoreDeltaSnapshot;
  });
  return candidates[0] ?? null;
}

export interface ScaleRecipeOptions {
  recipe: SmartRecipeDefinition;
  servings: number;
  ingredients: IngredientRecord[];
  metadata?: SubstitutionMetadataStore | null;
  nutritionStore?: NutritionDatasetStore | null;
  marketStore?: MarketPriceStore | null;
  profile: Profile;
  weights: WeightSet;
  applyApprovedSwap?: boolean;
  now?: Date;
}

/**
 * Calculates scaled ingredient quantities, live repository & official market
 * reference costs, stock availability, allergen flags, verification state,
 * and optional non-destructive Module 2 approved weekly substitution overlay.
 */
export function computeScaledRecipe(opts: ScaleRecipeOptions): ScaledRecipeResult {
  const {
    recipe,
    ingredients,
    metadata = null,
    nutritionStore = null,
    marketStore = null,
    profile,
    weights,
    applyApprovedSwap = true,
    now = new Date(),
  } = opts;
  const safeServings = clampServings(opts.servings, recipe.defaultServings);
  const effectiveIngredients = marketStore
    ? applyMarketRefToIngredients(ingredients, marketStore).updatedIngredients
    : ingredients;
  const byName = new Map(effectiveIngredients.map((i) => [i.normalizedName, i]));

  const scored = scoreFull(recipe.dish, profile, weights);

  // Re-evaluate approvals against current inventory & market prices so stale/invalid swaps are flagged
  const reevaluatedApprovals =
    metadata && metadata.approvals.length > 0
      ? reevaluateApprovals(metadata.approvals, effectiveIngredients, metadata, profile, weights, now, marketStore)
      : [];
  const matchedApproval = findMatchingApproval(recipe, reevaluatedApprovals);
  const canApplySwap = Boolean(
    applyApprovedSwap &&
      matchedApproval &&
      matchedApproval.status === 'active' &&
      matchedApproval.scoreDeltaSnapshot > 0,
  );

  // Build active (possibly swapped) line inputs first so cost service prices every line once
  const activeSpecs = recipe.ingredients.map((spec) => {
    const swapMatchesLine =
      canApplySwap &&
      matchedApproval &&
      spec.normalizedName === matchedApproval.originalNormalizedName;
    return {
      spec,
      swapMatchesLine: Boolean(swapMatchesLine),
      effectiveNorm: swapMatchesLine ? matchedApproval!.replacementNormalizedName : spec.normalizedName,
      effectiveDisplay: swapMatchesLine ? matchedApproval!.replacementName : spec.displayName,
    };
  });

  // Centralized cost calculation over the active (possibly swapped) lines
  const centralCost = calculateCentralizedRecipeCostWithMarketRefs(
    activeSpecs.map(({ spec, effectiveNorm }) => ({
      normalizedName: effectiveNorm,
      qtyPerServingKg: spec.qtyPerServingKg,
      qtyUnit: spec.qtyUnit,
      qtyInUnit: spec.qtyInUnit,
    })),
    recipe.otherCostPerServing,
    effectiveIngredients,
    safeServings,
    marketStore,
  );

  const lines: ScaledIngredientLine[] = activeSpecs.map(({ spec, swapMatchesLine, effectiveNorm, effectiveDisplay }, idx) => {
    const costedLine = centralCost.lines[idx];
    const record = byName.get(effectiveNorm);
    const requiredQtyKg = costedLine.requiredQtyKg;

    if (!record) {
      return {
        normalizedName: effectiveNorm,
        displayName: effectiveDisplay,
        originalDisplayName: swapMatchesLine ? spec.displayName : undefined,
        isSubstituted: swapMatchesLine,
        roleTag: spec.roleTag,
        qtyPerServingKg: costedLine.qtyPerServingKg,
        requiredQtyKg,
        pricingUnit: costedLine.pricingUnit,
        stockKg: null,
        shortageKg: null,
        stockStatus: 'unlinked',
        unitPricePerKg: costedLine.unitPricePerKg,
        priceBasis: costedLine.priceBasis,
        priceSource: costedLine.priceSource,
        marketPriceRef: mapPriceRef(undefined, costedLine),
        lineCost: costedLine.lineCost,
        allergenInfo: 'Pending verification',
      };
    }

    const stockStatus: StockAvailability =
      record.stockKg <= 0
        ? 'out_of_stock'
        : record.stockKg < requiredQtyKg
          ? 'low'
          : 'sufficient';
    const shortageKg = stockStatus === 'sufficient' ? 0 : round2(Math.max(0, requiredQtyKg - record.stockKg));

    const compat = metadata?.compatibility[effectiveNorm];
    const allergenInfo =
      compat?.allergenStatus === 'verified'
        ? compat.allergens.length > 0
          ? compat.allergens.join(', ')
          : 'None declared (verified)'
        : record.allergenInfo || 'Pending verification';

    return {
      normalizedName: effectiveNorm,
      displayName: effectiveDisplay,
      originalDisplayName: swapMatchesLine ? spec.displayName : undefined,
      isSubstituted: swapMatchesLine,
      roleTag: spec.roleTag,
      qtyPerServingKg: costedLine.qtyPerServingKg,
      requiredQtyKg,
      pricingUnit: costedLine.pricingUnit,
      stockKg: record.stockKg,
      shortageKg,
      stockStatus,
      unitPricePerKg: costedLine.unitPricePerKg,
      priceBasis: costedLine.priceBasis,
      priceSource: costedLine.priceSource,
      marketPriceRef: mapPriceRef(record, costedLine),
      lineCost: costedLine.lineCost,
      allergenInfo,
    };
  });

  const linkedIngredientCount = lines.filter((l) => l.stockStatus !== 'unlinked').length;
  const unlinkedIngredientCount = lines.filter((l) => l.stockStatus === 'unlinked').length;
  const shortageCount = lines.filter((l) => l.stockStatus === 'low').length;
  const outOfStockCount = lines.filter((l) => l.stockStatus === 'out_of_stock').length;

  const missingPriceCount = centralCost.missingPriceCount;
  const priceSourceSummary = centralCost.priceSourceSummary;
  const priceSourceLabel = PRICE_SOURCE_LABEL[priceSourceSummary];
  const knownIngredientCostTotal = centralCost.knownIngredientCostTotal;
  const hasCompleteIngredientPricing = centralCost.hasCompletePricing;
  const ingredientCostTotal = centralCost.ingredientCostTotal;
  const otherCostTotal = centralCost.otherCostTotal;
  const totalRecipeCost = centralCost.totalRecipeCost;

  let costPerServing: number;
  let costBasis: ScaledRecipeResult['costBasis'];
  if (centralCost.costPerServing !== null && totalRecipeCost !== null) {
    costPerServing = centralCost.costPerServing;
    costBasis = 'repository_complete';
  } else if (knownIngredientCostTotal > 0) {
    costPerServing = round2(recipe.dish.cost);
    costBasis = 'partial_estimate';
  } else {
    costPerServing = round2(recipe.dish.cost);
    costBasis = 'modelled_plate';
  }

  // Centralized nutrition calculation strictly gated by authorisation & raw/cooked state
  const recipeNutrition = calculateRecipeNutrition(
    lines.map((l, idx) => ({
      normalizedName: l.normalizedName,
      qtyPerServingKg: l.qtyPerServingKg,
      weightState: recipe.ingredients[idx]?.weightState ?? 'raw',
    })),
    nutritionStore,
    {
      id: recipe.dish.id,
      name: recipe.dish.name,
      role: recipe.dish.role,
      cost: costPerServing,
      profile,
      weights,
    },
    safeServings,
  );

  // Honest allergen aggregation — never fabricate "allergen-free"
  const knownAllergens = new Set<string>();
  let allergenPending = lines.length === 0;
  for (const line of lines) {
    const lower = line.allergenInfo.trim().toLowerCase();
    if (!lower || lower.includes('pending') || lower.includes('unknown')) {
      allergenPending = true;
    } else if (!lower.startsWith('none declared')) {
      for (const part of line.allergenInfo.split(',')) {
        const t = part.trim();
        if (t) knownAllergens.add(t.charAt(0).toUpperCase() + t.slice(1));
      }
    }
  }

  // Honest verification badge (never claim Verified unless authorised dataset or verified base exists)
  const linkedRecipe = metadata?.recipes.find(
    (r) => r.id === recipe.id || r.id === `recipe-${recipe.dish.id}`,
  );
  const hasVerifiedBase = isBaseNutritionVerified(linkedRecipe?.otherNutritionPerServing ?? null);
  let verificationBadge: ScaledRecipeResult['verificationBadge'];
  let verificationLabel: string;
  if (recipeNutrition.status === 'verified') {
    verificationBadge = 'verified';
    verificationLabel = 'Verified dataset nutrition';
  } else if (recipeNutrition.status === 'permission_pending') {
    verificationBadge = recipe.group === 'draft' ? 'draft' : 'partial';
    verificationLabel = 'Source permission pending';
  } else if (recipe.group === 'draft') {
    verificationBadge = 'draft';
    verificationLabel = 'Draft — verify with recipe sheet';
  } else if (hasVerifiedBase) {
    verificationBadge = 'verified';
    verificationLabel = 'Verified nutrition linked';
  } else if (linkedIngredientCount > 0 && unlinkedIngredientCount === 0) {
    verificationBadge = 'partial';
    verificationLabel = `Modelled nutrition · ${priceSourceLabel} prices`;
  } else {
    verificationBadge = 'modelled';
    verificationLabel = 'Modelled estimate (not lab-measured)';
  }

  // Compute batch savings for matched substitution using latest market-resolved prices
  let activeSubstitution: AppliedSubstitutionSummary | null = null;
  if (matchedApproval) {
    const matchedLine = recipe.ingredients.find(
      (l) => l.normalizedName === matchedApproval.originalNormalizedName,
    );
    const origCostLookup = matchedLine
      ? calculateCentralizedRecipeCostWithMarketRefs(
          [
            {
              normalizedName: matchedLine.normalizedName,
              qtyPerServingKg: matchedLine.qtyPerServingKg,
              qtyUnit: matchedLine.qtyUnit,
              qtyInUnit: matchedLine.qtyInUnit,
            },
          ],
          0,
          effectiveIngredients,
          safeServings,
          marketStore,
        ).lines[0]
      : null;
    const replCostLookup = matchedLine
      ? calculateCentralizedRecipeCostWithMarketRefs(
          [
            {
              normalizedName: matchedApproval.replacementNormalizedName,
              qtyPerServingKg: matchedLine.qtyPerServingKg,
              qtyUnit: matchedLine.qtyUnit,
              qtyInUnit: matchedLine.qtyInUnit,
            },
          ],
          0,
          effectiveIngredients,
          safeServings,
          marketStore,
        ).lines[0]
      : null;
    const origRec = byName.get(matchedApproval.originalNormalizedName);
    const replRec = byName.get(matchedApproval.replacementNormalizedName);
    const origPrice = origCostLookup?.unitPricePerKg ?? (origRec ? getEffectivePrice(origRec).pricePerKg : null);
    const replPrice = replCostLookup?.unitPricePerKg ?? (replRec ? getEffectivePrice(replRec).pricePerKg : null);
    const costSavingsForBatch =
      origCostLookup?.preciseLineCost !== null &&
      origCostLookup?.preciseLineCost !== undefined &&
      replCostLookup?.preciseLineCost !== null &&
      replCostLookup?.preciseLineCost !== undefined
        ? round2(origCostLookup.preciseLineCost - replCostLookup.preciseLineCost)
        : origCostLookup?.lineCost !== null &&
            origCostLookup?.lineCost !== undefined &&
            replCostLookup?.lineCost !== null &&
            replCostLookup?.lineCost !== undefined
          ? round2(origCostLookup.lineCost - replCostLookup.lineCost)
          : matchedLine && origPrice !== null && replPrice !== null
            ? round2((origPrice - replPrice) * matchedLine.qtyPerServingKg * safeServings)
            : null;

    activeSubstitution = {
      approvalId: matchedApproval.id,
      originalName: matchedApproval.originalName,
      replacementName: matchedApproval.replacementName,
      originalPoshanScore: matchedApproval.originalPoshanScoreSnapshot,
      improvedPoshanScore: matchedApproval.alternativePoshanScoreSnapshot,
      scoreDelta: matchedApproval.scoreDeltaSnapshot,
      costSavingsPct: matchedApproval.costSavingsPctSnapshot,
      costSavingsForBatch,
      estimatedWeeklySavings: matchedApproval.estimatedWeeklySavingsSnapshot,
      validFrom: matchedApproval.validFrom,
      validUntil: matchedApproval.validUntil,
      status: matchedApproval.status === 'active' ? 'active' : 'needs_reevaluation',
      reevaluationIssues: matchedApproval.reevaluationIssues,
    };
  }

  return {
    recipe,
    servings: safeServings,
    baseScore: scored.score,
    baseScoreLow: scored.low,
    baseScoreHigh: scored.high,
    effectiveScore:
      canApplySwap && activeSubstitution
        ? activeSubstitution.improvedPoshanScore
        : recipeNutrition.status === 'verified' && recipeNutrition.verifiedScoreV3 !== null
          ? recipeNutrition.verifiedScoreV3
          : scored.score,
    lines,
    linkedIngredientCount,
    unlinkedIngredientCount,
    missingPriceCount,
    shortageCount,
    outOfStockCount,
    ingredientCostTotal,
    knownIngredientCostTotal,
    hasCompleteIngredientPricing,
    otherCostTotal,
    totalRecipeCost,
    costPerServing,
    costBasis,
    priceSourceSummary,
    priceSourceLabel,
    allergenTags: Array.from(knownAllergens),
    allergenPending,
    verificationBadge,
    verificationLabel,
    recipeNutrition,
    activeSubstitution,
    substitutionApplied: canApplySwap && Boolean(activeSubstitution),
  };
}

/* --- HTML-escaped downloadable printable recipe sheet --- */

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildDownloadableRecipeSheetHtml(
  scaled: ScaledRecipeResult,
  chefUrl: string,
  resolvedVideo?: { url: string; title: string; attribution: string } | null,
): string {
  const { recipe } = scaled;
  const video = resolvedVideo !== undefined ? resolvedVideo : recipe.video;
  const rowsHtml = scaled.lines
    .map((l) => {
      const mRef = l.marketPriceRef;
      const clsTag = mRef?.classification ? ` [${mRef.classification}]` : '';
      const unitSuffix = l.pricingUnit === 'egg' ? '/egg' : l.pricingUnit === 'ltr' ? '/L' : '/kg';
      const refDetail =
        mRef && mRef.source !== 'canteen_purchase' && mRef.source !== 'sample' && mRef.source !== 'missing'
          ? ` — ${mRef.isDatedGovtRef ? 'Dated Govt Ref' : mRef.sourceName ?? 'Live API'}${mRef.fetchedAt ? `, ${mRef.fetchedAt}` : ''}${mRef.originalPrice !== undefined && mRef.originalUnit ? ` (${mRef.originalPrice}/${mRef.originalUnit})` : ''}`
          : mRef?.officialRefSummary
            ? ` | Govt ${mRef.officialRefSummary.classification} ref: Rs ${mRef.officialRefSummary.pricePerKg.toFixed(2)}/kg (${mRef.officialRefSummary.originalPrice}/${mRef.officialRefSummary.originalUnit}, ${mRef.officialRefSummary.priceDate})`
            : '';
      const priceText =
        l.unitPricePerKg !== null
          ? `Rs ${l.unitPricePerKg.toFixed(2)}${unitSuffix} (${PRICE_SOURCE_LABEL[l.priceSource]}${clsTag}${refDetail})`
          : 'Unmatched / manual rate needed';
      const qtyText =
        l.pricingUnit === 'egg'
          ? `${Math.round(l.requiredQtyKg)} eggs`
          : l.pricingUnit === 'ltr'
            ? `${l.requiredQtyKg.toFixed(2)} L`
            : `${l.requiredQtyKg.toFixed(2)} kg`;
      const costText = l.lineCost !== null ? fmtRupeesExact(l.lineCost) : '—';
      const stockText =
        l.stockStatus === 'sufficient'
          ? `In stock (${l.stockKg} kg)`
          : l.stockStatus === 'low'
            ? `Low stock (${l.stockKg} kg, short ${l.shortageKg} kg)`
            : l.stockStatus === 'out_of_stock'
              ? 'Out of stock (0 kg)'
              : 'Not linked to inventory';
      const nameText = l.isSubstituted
        ? `${escHtml(l.displayName)} (replaces ${escHtml(l.originalDisplayName ?? '')})`
        : escHtml(l.displayName);
      return `<tr><td>${nameText}</td><td style="text-align:right">${qtyText}</td><td style="text-align:right">${escHtml(priceText)}</td><td style="text-align:right">${escHtml(costText)}</td><td>${escHtml(stockText)}</td></tr>`;
    })
    .join('\n');

  const langSection = (label: string, lang: RecipeLang) => {
    const info = recipe.instructions[lang];
    const items = info.steps.map((st) => `<li>${escHtml(st)}</li>`).join('');
    return `<section><h3>${escHtml(label)}</h3><p class="note">${escHtml(info.reviewNote)}</p><ol>${items}</ol></section>`;
  };

  const swapBlock = scaled.activeSubstitution
    ? `<div class="swap"><strong>Approved Weekly Substitution (${escHtml(scaled.activeSubstitution.status)}):</strong> ${escHtml(scaled.activeSubstitution.originalName)} → ${escHtml(scaled.activeSubstitution.replacementName)} · Poshan Score ${scaled.activeSubstitution.originalPoshanScore.toFixed(1)} → ${scaled.activeSubstitution.improvedPoshanScore.toFixed(1)} (+${scaled.activeSubstitution.scoreDelta.toFixed(1)} pts) · Valid ${escHtml(scaled.activeSubstitution.validFrom)} to ${escHtml(scaled.activeSubstitution.validUntil)}</div>`
    : '';

  const allergens =
    scaled.allergenTags.length > 0
      ? `${scaled.allergenTags.join(', ')}${scaled.allergenPending ? ' (additional verification pending)' : ''}`
      : 'Allergen verification pending — do not assume allergen-free.';

  const isDatasetVerified = scaled.recipeNutrition.status === 'verified';
  const displayProtein = isDatasetVerified && scaled.recipeNutrition.proteinG !== null ? scaled.recipeNutrition.proteinG : recipe.dish.protein;
  const displayIron = isDatasetVerified && scaled.recipeNutrition.ironMg !== null ? scaled.recipeNutrition.ironMg : recipe.dish.iron;
  const displayFibre = isDatasetVerified && scaled.recipeNutrition.fibreG !== null ? scaled.recipeNutrition.fibreG : recipe.dish.fibre;
  const nutritionNoteText = isDatasetVerified
    ? `Calculated from verified dataset (${scaled.recipeNutrition.foodCodes.join(', ')}) — ${scaled.recipeNutrition.sourceCitations.join('; ')}${scaled.recipeNutrition.energyKcal !== null ? ` · ${scaled.recipeNutrition.energyKcal} kcal/plate` : ''}${scaled.recipeNutrition.batchProteinG !== null ? ` · Batch (${scaled.servings} srv): ${scaled.recipeNutrition.batchProteinG}g P, ${scaled.recipeNutrition.batchIronMg}mg Fe, ${scaled.recipeNutrition.batchFibreG}g Fib` : ''}`
    : scaled.recipeNutrition.status === 'permission_pending'
      ? `Source permission pending (${scaled.recipeNutrition.foodCodes.join(', ')}) — showing modelled baseline estimate.`
      : recipe.nutritionRef.sourceRef;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(recipe.dish.name)} — PoshanPlate Recipe Sheet (${scaled.servings} servings)</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;max-width:860px;margin:24px auto;padding:0 16px;color:#1f2a22;background:#fbf7ee;line-height:1.5}
  .card{background:#fff;border:1px solid #e6dfce;border-radius:16px;padding:24px}
  h1{margin:0 0 6px;color:#2f6b3f;font-size:24px}
  h2{margin:18px 0 8px;font-size:16px;border-bottom:1px solid #e6dfce;padding-bottom:4px}
  h3{margin:12px 0 4px;font-size:14px}
  .meta,.note{color:#5b665e;font-size:12px;margin:4px 0}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:14px 0}
  .kpi{background:#faf6ea;border-radius:10px;padding:10px;text-align:center}
  .kpi b{display:block;font-size:18px;color:#2f6b3f}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{border-bottom:1px solid #e6dfce;padding:7px 6px;text-align:left}
  .swap{background:#e4efe3;border:1px solid #2f6b3f;border-radius:10px;padding:10px;font-size:13px;margin:12px 0}
  .warn{background:#fbefcf;border:1px solid #e0a21b;border-radius:10px;padding:10px;font-size:12px;margin:12px 0}
  @media print{body{background:#fff;margin:0;padding:0}.card{border:none}}
</style></head><body><div class="card">
  <p class="meta">PoshanPlate 2.0 · Team ThinkMates · Smart Recipe Sheet</p>
  <h1>${escHtml(recipe.dish.name)}</h1>
  <p class="meta">${escHtml(recipe.dish.role === 'tiffin' ? 'Tiffin' : 'Meal')} · ${scaled.servings} servings · Verification: ${escHtml(scaled.verificationLabel)}</p>
  <div class="kpis">
    <div class="kpi"><b>${scaled.effectiveScore.toFixed(1)}</b><span>Poshan Score v3</span></div>
    <div class="kpi"><b>${displayProtein} g</b><span>Protein / plate (${isDatasetVerified ? 'Calculated' : 'Modelled'})</span></div>
    <div class="kpi"><b>${displayIron} mg</b><span>Iron / plate (${isDatasetVerified ? 'Calculated' : 'Modelled'})</span></div>
    <div class="kpi"><b>${displayFibre} g</b><span>Fibre / plate (${isDatasetVerified ? 'Calculated' : 'Modelled'})</span></div>
  </div>
  ${swapBlock}
  <div class="warn"><strong>Allergens:</strong> ${escHtml(allergens)}<br><strong>Data note:</strong> ${escHtml(nutritionNoteText)}</div>
  <h2>Scaled Ingredients (${scaled.servings} servings)</h2>
  <table>
    <thead><tr><th>Ingredient</th><th style="text-align:right">Qty</th><th style="text-align:right">Rate &amp; Source</th><th style="text-align:right">Est. Cost</th><th>Inventory</th></tr></thead>
    <tbody>
      ${rowsHtml}
      <tr style="background:#faf6ea;font-weight:600"><td colspan="3">Ingredients subtotal${scaled.hasCompleteIngredientPricing ? '' : ' (priced items only)'}</td><td style="text-align:right">${escHtml(fmtRupeesExact(scaled.knownIngredientCostTotal))}</td><td>${escHtml(scaled.priceSourceLabel)}</td></tr>
      <tr style="background:#faf6ea"><td colspan="3">Additional costs — spices, greens, fuel &amp; labour (modelled @ ${escHtml(fmtRupeesExact(recipe.otherCostPerServing))}/plate)</td><td style="text-align:right">${escHtml(fmtRupeesExact(scaled.otherCostTotal))}</td><td>Modelled</td></tr>
      <tr style="background:#e4efe3;font-weight:700"><td colspan="3">${scaled.totalRecipeCost !== null ? 'Estimated batch total (reconciled)' : 'Modelled baseline batch estimate (missing ingredient prices)'}</td><td style="text-align:right">${escHtml(fmtRupeesExact(scaled.totalRecipeCost !== null ? scaled.totalRecipeCost : recipe.dish.cost * scaled.servings))}</td><td>${scaled.totalRecipeCost !== null ? escHtml(`${fmtRupeesExact(scaled.costPerServing)}/plate`) : escHtml(`Rs ${recipe.dish.cost}/plate`)}</td></tr>
    </tbody>
  </table>
  <h2>Preparation Instructions</h2>
  ${langSection('English', 'en')}
  ${langSection('ಕನ್ನಡ (Kannada)', 'kn')}
  ${langSection('हिन्दी (Hindi)', 'hi')}
  <p class="meta" style="margin-top:16px">Chef Video Portal link (Module 4): ${escHtml(chefUrl)}</p>
  <p class="meta">Cooking video: ${video ? `${escHtml(video.title)} (${escHtml(video.url)} — ${escHtml(video.attribution)})` : 'Cooking video not available.'}</p>
</div></body></html>`;
}

/* --- Local storage for UI preferences (servings & language) --- */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadRecipePreferences(storage: StorageLike | null = defaultStorage()): RecipeSheetPreferences {
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY_RECIPE_PREFS);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RecipeSheetPreferences>;
        return {
          customServingsByRecipe:
            parsed.customServingsByRecipe && typeof parsed.customServingsByRecipe === 'object'
              ? parsed.customServingsByRecipe
              : {},
          preferredLang:
            parsed.preferredLang === 'kn' || parsed.preferredLang === 'hi' ? parsed.preferredLang : 'en',
        };
      }
    } catch {
      /* ignore corrupt storage */
    }
  }
  return { customServingsByRecipe: {}, preferredLang: 'en' };
}

export function saveRecipePreferences(
  prefs: RecipeSheetPreferences,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY_RECIPE_PREFS, JSON.stringify(prefs));
  } catch {
    /* ignore storage quota errors */
  }
}
