import { watchAdminAuthorization } from '@/lib/adminAuthorization';
import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Languages,
  Lock,
  MessageCircle,
  PlayCircle,
  Printer,
  QrCode,
  Search,
  Trash2,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { ingredientRepository, type IngredientRecord, type PriceDataSource } from '@/lib/ingredients';
import { isLiveMode, supabase } from '@/lib/supabase';
import { fmt1, type Profile, type WeightSet } from '@/lib/scoring';
import { loadSubstitutionStore, type SubstitutionMetadataStore } from '@/lib/substitutions';
import { formatPercentValue, loadNutritionDatasetStore, type NutritionDatasetStore } from '@/lib/nutritionDataset';
import {
  computeMarketPriceSummary,
  loadMarketPriceStore,
  loadMarketPriceStoreFromSupabase,
  type MarketPriceStore,
  type MarketPriceSummary,
} from '@/lib/marketPrices';
import {
  buildWhatsAppShareUrl,
  loadChefVideoOverrides,
  resolvePublicChefVideo,
  saveChefVideoOverrides,
  validateCookingVideoUrl,
  type ChefVideoOverridesMap,
  type PublicCookingVideo,
} from '@/lib/chefVideos';
import {
  PRICE_SOURCE_LABEL,
  SERVING_PRESETS,
  buildChefShareUrl,
  buildDownloadableRecipeSheetHtml,
  clampServings,
  computeScaledRecipe,
  fmtRupeesExact,
  getSmartRecipes,
  loadRecipePreferences,
  saveRecipePreferences,
  type RecipeGroup,
  type RecipeLang,
  type ScaledRecipeResult,
  type SmartRecipeDefinition,
} from '@/lib/smartRecipes';
import { Banner, Modal, ScoreDial, Toast, useToast } from '@/components/ui';

import imgRagiMudde from '@/assets/images/recipe_ragi_mudde_1798617788993.jpg';
import imgRagiDosa from '@/assets/images/recipe_ragi_dosa_1798617789382.jpg';
import imgChapati from '@/assets/images/recipe_chapati_usal_1798617790197.jpg';
import imgRagiIdli from '@/assets/images/recipe_ragi_idli_1798617789823.jpg';
import imgPesarattu from '@/assets/images/recipe_pesarattu_1798617811325.jpg';
import imgJowar from '@/assets/images/recipe_jowar_roti_1798617808608.jpg';
import imgRajma from '@/assets/images/recipe_rajma_rice_1798617811180.jpg';
import imgSundal from '@/assets/images/recipe_sundal_bowl_1798617809021.jpg';
import imgSambar from '@/assets/images/recipe_rice_sambar_1798617828082.jpg';
import imgDosa from '@/assets/images/recipe_plain_dosa_1798617828501.jpg';
import imgFriedRice from '@/assets/images/recipe_veg_fried_rice_1798617868227.jpg';
import imgPuri from '@/assets/images/recipe_puri_bhaji_1798617885431.jpg';
import imgCurdRice from '@/assets/images/recipe_curd_rice_1798617888587.jpg';

const RECIPE_IMAGES: Record<string, string> = {
  ragimudde: imgRagiMudde,
  ragidosa: imgRagiDosa,
  chapati: imgChapati,
  ragiidli: imgRagiIdli,
  pesarattu: imgPesarattu,
  jowar: imgJowar,
  rajma: imgRajma,
  sundal: imgSundal,
  'menu-sambar': imgSambar,
  'menu-dosa': imgDosa,
  'menu-friedrice': imgFriedRice,
  'menu-puri': imgPuri,
  'menu-curdrice': imgCurdRice,
};

const LANG_LABELS: Record<RecipeLang, string> = {
  en: 'English',
  kn: 'ಕನ್ನಡ',
  hi: 'हिन्दी',
};

type ViewFilter = 'all_bank' | 'report' | 'draft' | 'menu' | 'active_swap';

export function RecipeBank({ profile, weights }: { profile: Profile; weights: WeightSet }) {
  const [filter, setFilter] = useState<ViewFilter>('all_bank');
  const [query, setQuery] = useState('');
  const [prefs, setPrefs] = useState(() => loadRecipePreferences());
  const [openInstructions, setOpenInstructions] = useState<Record<string, boolean>>({});
  const [swapPreviewOff, setSwapPreviewOff] = useState<Record<string, boolean>>({});
  const [ingredients, setIngredients] = useState<IngredientRecord[]>([]);
  const [subMeta, setSubMeta] = useState<SubstitutionMetadataStore | null>(null);
  const [nutritionStore, setNutritionStore] = useState<NutritionDatasetStore | null>(null);
  const [marketStore, setMarketStore] = useState<MarketPriceStore | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [marketSummary, setMarketSummary] = useState<MarketPriceSummary | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [shareTarget, setShareTarget] = useState<ScaledRecipeResult | null>(null);
  const [printTarget, setPrintTarget] = useState<ScaledRecipeResult | null>(null);
  const [videoOverrides, setVideoOverrides] = useState<ChefVideoOverridesMap>(() => loadChefVideoOverrides());
  const [videoEditTarget, setVideoEditTarget] = useState<SmartRecipeDefinition | null>(null);
  const { toast, show } = useToast();

  const updateVideoOverrides = (next: ChefVideoOverridesMap) => {
    setVideoOverrides(next);
    saveChefVideoOverrides(next);
  };

  // Check administrator authentication state to protect purchase prices & inventory views
  useEffect(() => watchAdminAuthorization(state => setIsAdmin(Boolean(state.session))), []);

  // Load Module 1 IngredientRepository, Module 2 approved weekly substitutions, MarketPriceStore & Phase 8A Nutrition Dataset when admin is signed in
  useEffect(() => {
    if (!isAdmin) {
      setIngredients([]);
      setSubMeta(null);
      setNutritionStore(null);
      setMarketStore(null);
      setMarketSummary(null);
      return;
    }
    let alive = true;
    setMarketError(null);
    ingredientRepository
      .list()
      .then((list) => {
        if (alive) setIngredients(list);
      })
      .catch(() => {
        if (alive) setIngredients([]);
      });
    setSubMeta(loadSubstitutionStore());
    setNutritionStore(loadNutritionDatasetStore());
    (isLiveMode ? loadMarketPriceStoreFromSupabase() : Promise.resolve(loadMarketPriceStore()))
      .then(loadedMarket => { if (alive) { setMarketStore(loadedMarket); setMarketSummary(computeMarketPriceSummary(loadedMarket)); } })
      .catch((err: unknown) => { if (alive) { setMarketStore(null); setMarketSummary(null); setMarketError(err instanceof Error ? err.message : 'Shared market prices unavailable.'); } });
    return () => {
      alive = false;
    };
  }, [isAdmin]);

  useEffect(() => {
    saveRecipePreferences(prefs);
  }, [prefs]);

  const allDefs = useMemo(() => getSmartRecipes(), []);

  const scaledAll = useMemo(() => {
    return allDefs.map((recipe) => {
      const servings = prefs.customServingsByRecipe[recipe.id] ?? recipe.defaultServings;
      const applySwap = isAdmin && !swapPreviewOff[recipe.id];
      return computeScaledRecipe({
        recipe,
        servings,
        ingredients: isAdmin ? ingredients : [],
        metadata: isAdmin ? subMeta : null,
        nutritionStore: isAdmin ? nutritionStore : null,
        marketStore: isAdmin ? marketStore : null,
        profile,
        weights,
        applyApprovedSwap: applySwap,
      });
    });
  }, [allDefs, prefs.customServingsByRecipe, isAdmin, swapPreviewOff, ingredients, subMeta, nutritionStore, marketStore, profile, weights]);

  const counts = useMemo(() => {
    const byGroup = (g: RecipeGroup) => allDefs.filter((r) => r.group === g).length;
    return {
      bank: byGroup('report') + byGroup('draft'),
      report: byGroup('report'),
      draft: byGroup('draft'),
      menu: byGroup('menu'),
      activeSwap: scaledAll.filter((s) => s.activeSubstitution !== null).length,
    };
  }, [allDefs, scaledAll]);

  const visibleCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scaledAll.filter((s) => {
      if (filter === 'all_bank' && s.recipe.group === 'menu') return false;
      if (filter === 'report' && s.recipe.group !== 'report') return false;
      if (filter === 'draft' && s.recipe.group !== 'draft') return false;
      if (filter === 'menu' && s.recipe.group !== 'menu') return false;
      if (filter === 'active_swap' && !s.activeSubstitution) return false;
      if (!q) return true;
      return (
        s.recipe.dish.name.toLowerCase().includes(q) ||
        (s.recipe.dish.note ?? '').toLowerCase().includes(q) ||
        s.lines.some((l) => l.displayName.toLowerCase().includes(q))
      );
    });
  }, [scaledAll, filter, query]);

  const setServings = (recipeId: string, nextVal: number) => {
    const safe = clampServings(nextVal, 100);
    setPrefs((prev) => ({
      ...prev,
      customServingsByRecipe: { ...prev.customServingsByRecipe, [recipeId]: safe },
    }));
  };

  const setGlobalLang = (lang: RecipeLang) => {
    setPrefs((prev) => ({ ...prev, preferredLang: lang }));
  };

  const downloadSheet = (scaled: ScaledRecipeResult) => {
    const chefUrl = buildChefShareUrl(scaled.recipe);
    const resolvedVideo = resolvePublicChefVideo(scaled.recipe.chefSlug, videoOverrides);
    const html = buildDownloadableRecipeSheetHtml(scaled, chefUrl, resolvedVideo);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `poshanplate-${scaled.recipe.chefSlug}-${scaled.servings}srv.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    show(`Downloaded recipe sheet for ${scaled.recipe.dish.name}.`, 'ok');
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Header & controls */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <span className="pp-eyebrow">Community Recipe Bank · Smart Recipe Cards</span>
            <h2 className="text-2xl font-extrabold tracking-tight text-ink mt-0.5">Smart Recipe Cards</h2>
            <p className="pp-fine mt-1 max-w-2xl">
              Preserves all 3 report recipes, 5 draft recipes, and 5 canteen menu dishes. Scale batches, inspect verification &amp; allergen status, switch preparation languages, or share a cooking video link with the kitchen.
            </p>
          </div>
          <div className="flex items-center gap-1.5 bg-sand p-1 rounded-xl" role="tablist" aria-label="Instruction language">
            <Languages size={14} className="ml-2 text-ink-soft" />
            {(['en', 'kn', 'hi'] as RecipeLang[]).map((code) => (
              <button
                key={code}
                type="button"
                role="tab"
                aria-selected={prefs.preferredLang === code}
                onClick={() => setGlobalLang(code)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  prefs.preferredLang === code ? 'bg-white text-leaf-600 shadow-card' : 'text-ink-soft hover:text-ink'
                }`}
              >
                {LANG_LABELS[code]}
              </button>
            ))}
          </div>
        </div>

        {isAdmin && marketError && <Banner tone="warn">Shared market prices unavailable: {marketError}</Banner>}
        {!isAdmin ? (
          <Banner tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <Lock size={15} className="text-turm-700 shrink-0" />
                <span>
                  <b>Public recipe view.</b> Ingredient purchase prices, stock levels, video management, and approved weekly substitutions are hidden until an administrator signs in.
                </span>
              </span>
              <a href="#/ingredients" className="text-xs font-bold text-leaf-700 underline whitespace-nowrap">
                Admin sign in →
              </a>
            </div>
          </Banner>
        ) : (
          <Banner>
            <b>{isLiveMode ? "Shared inventory and dated price references." : "Local development data linked."}</b> Prices &amp; stock are read from Module 1 (<code>IngredientRepository</code>) and the DoCA / market price repository with priority <b>Canteen purchase &gt; Wholesale ref &gt; Retail ref</b> — dated government snapshots are labelled <b>Dated Govt Ref</b> (never <i>Live</i>).
            {marketSummary && (
              <>
                {' '}Market refs: <b>{marketSummary.wholesaleRecordCount}</b> wholesale · <b>{marketSummary.retailRecordCount}</b> retail · <b>{marketSummary.byStatus.live}</b> live · <b>{marketSummary.reportingDatesCount}</b> reporting dates
                {marketSummary.latestEggAdvisoryPerEgg !== null
                  ? ` · Egg ref: ₹${marketSummary.latestEggAdvisoryPerEgg.toFixed(2)}/egg (${marketSummary.latestEggDate ?? 'DoCA/NECC'})`
                  : ''}.
              </>
            )}
          </Banner>
        )}

        {/* Filter chips + search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`pp-chip !min-h-[38px] !px-3.5 text-xs ${filter === 'all_bank' ? 'pp-chip-on' : ''}`} onClick={() => setFilter('all_bank')}>
              Recipe bank ({counts.bank})
            </button>
            <button type="button" className={`pp-chip !min-h-[38px] !px-3.5 text-xs ${filter === 'report' ? 'pp-chip-on' : ''}`} onClick={() => setFilter('report')}>
              Report ({counts.report})
            </button>
            <button type="button" className={`pp-chip !min-h-[38px] !px-3.5 text-xs ${filter === 'draft' ? 'pp-chip-on' : ''}`} onClick={() => setFilter('draft')}>
              Draft ({counts.draft})
            </button>
            <button type="button" className={`pp-chip !min-h-[38px] !px-3.5 text-xs ${filter === 'menu' ? 'pp-chip-on' : ''}`} onClick={() => setFilter('menu')}>
              Canteen menu ({counts.menu})
            </button>
            {isAdmin && (
              <button type="button" className={`pp-chip !min-h-[38px] !px-3.5 text-xs ${filter === 'active_swap' ? 'pp-chip-on' : ''}`} onClick={() => setFilter('active_swap')}>
                With approved swap ({counts.activeSwap})
              </button>
            )}
          </div>
          <label className="relative flex-1 min-w-[210px] max-w-xs">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search dish or ingredient…"
              className="pp-input !min-h-[40px] !pl-9 text-sm"
            />
          </label>
        </div>
      </div>

      {/* Cards grid */}
      {visibleCards.length === 0 ? (
        <div className="pp-card p-8 text-center">
          <p className="font-bold text-ink">No matching recipes found.</p>
          <p className="pp-fine mt-1">
            {filter === 'active_swap'
              ? 'Approve a verified, nutrition-improving substitution in the Swaps tab to see it overlaid here.'
              : 'Try clearing the search query or switching filter tabs.'}
          </p>
        </div>
      ) : (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          {visibleCards.map((scaled) => (
            <SmartRecipeCard
              key={scaled.recipe.id}
              scaled={scaled}
              isAdmin={isAdmin}
              lang={prefs.preferredLang}
              onSelectLang={setGlobalLang}
              expanded={Boolean(openInstructions[scaled.recipe.id])}
              onToggleExpand={() =>
                setOpenInstructions((prev) => ({ ...prev, [scaled.recipe.id]: !prev[scaled.recipe.id] }))
              }
              swapEnabled={!swapPreviewOff[scaled.recipe.id]}
              onToggleSwap={() =>
                setSwapPreviewOff((prev) => ({ ...prev, [scaled.recipe.id]: !prev[scaled.recipe.id] }))
              }
              onChangeServings={(n) => setServings(scaled.recipe.id, n)}
              onShareChef={() => setShareTarget(scaled)}
              onPrint={() => setPrintTarget(scaled)}
              onDownload={() => downloadSheet(scaled)}
              resolvedVideo={resolvePublicChefVideo(scaled.recipe.chefSlug, videoOverrides)}
              onManageVideo={() => setVideoEditTarget(scaled.recipe)}
            />
          ))}
        </section>
      )}

      {shareTarget && (
        <ChefShareModal
          recipe={shareTarget.recipe}
          scaled={shareTarget}
          isAdmin={isAdmin}
          resolvedVideo={resolvePublicChefVideo(shareTarget.recipe.chefSlug, videoOverrides)}
          onClose={() => setShareTarget(null)}
          onCopied={() => show('Chef Video Portal link copied.', 'ok')}
        />
      )}

      {printTarget && (
        <PrintSheetModal
          scaled={printTarget}
          isAdmin={isAdmin}
          onClose={() => setPrintTarget(null)}
          onDownload={() => downloadSheet(printTarget)}
        />
      )}

      {isAdmin && videoEditTarget && (
        <ManageVideoModal
          recipe={videoEditTarget}
          currentVideo={resolvePublicChefVideo(videoEditTarget.chefSlug, videoOverrides)}
          overrides={videoOverrides}
          onSave={(next) => {
            updateVideoOverrides(next);
            setVideoEditTarget(null);
            show(`Updated cooking video link for ${videoEditTarget.dish.name}.`, 'ok');
          }}
          onClose={() => setVideoEditTarget(null)}
        />
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

function SmartRecipeCard({
  scaled,
  isAdmin,
  lang,
  onSelectLang,
  expanded,
  onToggleExpand,
  swapEnabled,
  onToggleSwap,
  onChangeServings,
  onShareChef,
  onPrint,
  onDownload,
  resolvedVideo,
  onManageVideo,
}: {
  scaled: ScaledRecipeResult;
  isAdmin: boolean;
  lang: RecipeLang;
  onSelectLang: (l: RecipeLang) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  swapEnabled: boolean;
  onToggleSwap: () => void;
  onChangeServings: (n: number) => void;
  onShareChef: () => void;
  onPrint: () => void;
  onDownload: () => void;
  resolvedVideo: PublicCookingVideo | null;
  onManageVideo: () => void;
}) {
  const { recipe } = scaled;
  const imgSrc = RECIPE_IMAGES[recipe.id];
  const inst = recipe.instructions[lang];

  const badgeTone =
    scaled.verificationBadge === 'verified'
      ? 'bg-leaf-100 text-leaf-700'
      : scaled.verificationBadge === 'partial'
        ? 'bg-turm-100 text-turm-700'
        : scaled.verificationBadge === 'draft'
          ? 'bg-blue-50 text-blue-800'
          : 'bg-sand text-ink-soft';

  const stockAlerts = scaled.shortageCount + scaled.outOfStockCount;

  return (
    <article className="pp-card-interactive group overflow-hidden flex flex-col">
      {/* 16:9 dish image */}
      <div className="relative aspect-[16/9] bg-sand border-b border-line/80 overflow-hidden">
        {imgSrc && (
          <img
            src={imgSrc}
            alt={recipe.dish.name}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            loading="lazy"
          />
        )}
        <span className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-white/95 text-leaf-700 text-[11px] font-bold shadow-card">
          {recipe.dish.role === 'tiffin' ? 'Tiffin' : 'Meal'}
          {recipe.dish.note ? ` · ${recipe.dish.note}` : recipe.group === 'menu' ? ' · Current menu' : ''}
        </span>
        {scaled.activeSubstitution && (
          <span
            className={`absolute top-3 right-3 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-card ${
              scaled.activeSubstitution.status === 'active'
                ? 'bg-leaf-600 text-white'
                : 'bg-turm-400 text-ink'
            }`}
          >
            {scaled.activeSubstitution.status === 'active' ? 'Approved weekly swap' : 'Swap needs review'}
          </span>
        )}
      </div>

      <div className="p-4 flex flex-col gap-3.5">
        {/* Title + Score dial */}
        <div className="flex items-start gap-3">
          <ScoreDial value={scaled.effectiveScore} size={62} />
          <div className="min-w-0 flex-1">
            <h3 className="font-extrabold text-[17px] leading-snug text-ink">{recipe.dish.name}</h3>
            <p className="pp-fine tabular-nums mt-0.5">
              {isAdmin && scaled.costBasis === 'repository_complete' ? (
                <>
                  <b className="text-leaf-700">{fmtRupeesExact(scaled.costPerServing)}/plate</b>
                  <span className="text-ink-soft"> ({scaled.priceSourceLabel} + modelled extras)</span>
                </>
              ) : (
                <>
                  Rs {recipe.dish.cost} per plate <span className="text-ink-soft">(modelled)</span>
                </>
              )}
              {' · '}range {fmt1(scaled.baseScoreLow)}–{fmt1(scaled.baseScoreHigh)}
            </p>
            {scaled.substitutionApplied && scaled.activeSubstitution && (
              <p className="text-xs font-bold text-leaf-600 mt-0.5 tabular-nums">
                Score improved: {fmt1(scaled.activeSubstitution.originalPoshanScore)} → {fmt1(scaled.activeSubstitution.improvedPoshanScore)} (+{fmt1(scaled.activeSubstitution.scoreDelta)} pts)
              </p>
            )}
          </div>
        </div>

        {/* Honest verification & allergen badges */}
        <div className="flex flex-wrap gap-1.5">
          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold ${badgeTone}`}>
            <CheckCircle2 size={12} />
            {scaled.verificationLabel}
          </span>
          {scaled.allergenTags.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-clay-50 text-clay-500 border border-clay-200">
              <AlertTriangle size={12} />
              Allergen: {scaled.allergenTags.join(', ')}
            </span>
          )}
          {scaled.allergenPending && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-turm-50 text-turm-700 border border-turm-200">
              Allergen verification pending
            </span>
          )}
        </div>

        {/* Nutrition 3-up */}
        {(() => {
          const isVerifiedDataset = isAdmin && scaled.recipeNutrition.status === 'verified';
          const proteinShown =
            isVerifiedDataset && scaled.recipeNutrition.proteinG !== null
              ? scaled.recipeNutrition.proteinG
              : recipe.dish.protein;
          const ironShown =
            isVerifiedDataset && scaled.recipeNutrition.ironMg !== null
              ? scaled.recipeNutrition.ironMg
              : recipe.dish.iron;
          const fibreShown =
            isVerifiedDataset && scaled.recipeNutrition.fibreG !== null
              ? scaled.recipeNutrition.fibreG
              : recipe.dish.fibre;
          return (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-[#faf6ea] border border-line/70 rounded-xl p-2 text-center">
                  <b className="block text-[16px] text-leaf-600 tabular-nums">{proteinShown} g</b>
                  <span className="text-[11px] text-ink-soft">protein ({isVerifiedDataset ? 'calc' : 'est'})</span>
                </div>
                <div className="bg-[#faf6ea] border border-line/70 rounded-xl p-2 text-center">
                  <b className="block text-[16px] text-leaf-600 tabular-nums">{ironShown} mg</b>
                  <span className="text-[11px] text-ink-soft">iron ({isVerifiedDataset ? 'calc' : 'est'})</span>
                </div>
                <div className="bg-[#faf6ea] border border-line/70 rounded-xl p-2 text-center">
                  <b className="block text-[16px] text-leaf-600 tabular-nums">{fibreShown} g</b>
                  <span className="text-[11px] text-ink-soft">fibre ({isVerifiedDataset ? 'calc' : 'est'})</span>
                </div>
              </div>
              <p className="text-[11px] text-ink-soft -mt-1.5">
                {isVerifiedDataset ? (
                  <>
                    Calculated · Dataset verified ({scaled.recipeNutrition.foodCodes.join(', ')}) · {scaled.recipeNutrition.sourceCitations.join('; ')}
                    {scaled.recipeNutrition.energyKcal !== null ? ` · ${scaled.recipeNutrition.energyKcal} kcal/plate` : ''}
                    {scaled.recipeNutrition.batchProteinG !== null
                      ? ` · Batch (${scaled.servings} srv): ${scaled.recipeNutrition.batchProteinG}g P, ${scaled.recipeNutrition.batchIronMg}mg Fe, ${scaled.recipeNutrition.batchFibreG}g Fib`
                      : ''}
                  </>
                ) : isAdmin && scaled.recipeNutrition.status === 'permission_pending' ? (
                  <>Dataset record(s) linked ({scaled.recipeNutrition.foodCodes.join(', ')}) — source permission pending; showing modelled baseline.</>
                ) : isAdmin && scaled.recipeNutrition.status === 'partial' ? (
                  <>Partial dataset coverage ({scaled.recipeNutrition.authorisedCount}/{scaled.recipeNutrition.lineResults.length} lines verified) — showing modelled baseline until all ingredients are mapped.</>
                ) : (
                  <>
                    {recipe.nutritionRef.sourceRef}
                    {recipe.nutritionRef.ifctCode ? ` · IFCT ${recipe.nutritionRef.ifctCode}` : ''}
                  </>
                )}
              </p>
            </>
          );
        })()}

        {/* Approved Weekly Substitution Banner (Module 2 integration — non-destructive) */}
        {isAdmin && scaled.activeSubstitution && (
          <div
            className={`rounded-xl border p-3 text-xs flex flex-col gap-1.5 ${
              scaled.activeSubstitution.status === 'active'
                ? 'bg-leaf-50 border-leaf-200 text-ink'
                : 'bg-turm-50 border-turm-200 text-ink'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold flex items-center gap-1.5 text-leaf-700">
                <ArrowLeftRight size={14} />
                {scaled.activeSubstitution.originalName} → {scaled.activeSubstitution.replacementName}
              </span>
              {scaled.activeSubstitution.status === 'active' && (
                <button
                  type="button"
                  onClick={onToggleSwap}
                  className="text-[11px] font-bold underline text-leaf-700 cursor-pointer"
                >
                  {swapEnabled ? 'View original' : 'Apply approved swap'}
                </button>
              )}
            </div>
            <p className="tabular-nums">
              Poshan Score v3: <b>{fmt1(scaled.activeSubstitution.originalPoshanScore)} → {fmt1(scaled.activeSubstitution.improvedPoshanScore)}</b> (+{fmt1(scaled.activeSubstitution.scoreDelta)} pts)
              {' · '}<b>{scaled.activeSubstitution.costSavingsPct.toFixed(1)}%</b> lower ingredient cost
              {scaled.activeSubstitution.costSavingsForBatch !== null && (
                <> · Batch savings: <b>{fmtRupeesExact(scaled.activeSubstitution.costSavingsForBatch)}</b> ({fmtRupeesExact(scaled.activeSubstitution.costSavingsForBatch / Math.max(1, scaled.servings))}/plate)</>
              )}
            </p>
            <p className="text-[11px] text-ink-soft">
              Valid {scaled.activeSubstitution.validFrom} to {scaled.activeSubstitution.validUntil} · Original recipe is not overwritten.
              {scaled.activeSubstitution.status === 'needs_reevaluation' && scaled.activeSubstitution.reevaluationIssues.length > 0 && (
                <span className="block text-clay-500 font-semibold mt-0.5">
                  Re-evaluation required: {scaled.activeSubstitution.reevaluationIssues[0]}
                </span>
              )}
            </p>
          </div>
        )}

        {/* Serving-count calculator & scaled ingredient table */}
        <div className="bg-[#faf6ea] border border-line rounded-xl p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-ink">Servings calculator</span>
            <div className="flex items-center gap-1 flex-wrap">
              {SERVING_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => onChangeServings(n)}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold border transition ${
                    scaled.servings === n
                      ? 'bg-leaf-600 text-white border-leaf-600'
                      : 'bg-white text-ink-soft border-line hover:border-leaf-300'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Decrease servings by 25"
                onClick={() => onChangeServings(scaled.servings - 25)}
                className="w-8 h-8 rounded-lg bg-white border border-line font-bold text-sm hover:bg-sand"
              >
                −
              </button>
              <input
                type="number"
                min={1}
                max={5000}
                value={scaled.servings}
                aria-label={`Custom serving count for ${recipe.dish.name}`}
                onChange={(e) => onChangeServings(Number(e.target.value))}
                className="w-20 h-8 text-center rounded-lg border border-line bg-white text-sm font-bold tabular-nums focus:outline-none focus:border-leaf-500"
              />
              <button
                type="button"
                aria-label="Increase servings by 25"
                onClick={() => onChangeServings(scaled.servings + 25)}
                className="w-8 h-8 rounded-lg bg-white border border-line font-bold text-sm hover:bg-sand"
              >
                +
              </button>
            </div>
            {isAdmin && stockAlerts > 0 && (
              <span className="text-[11px] font-bold text-clay-500">
                {stockAlerts} stock alert{stockAlerts === 1 ? '' : 's'}
              </span>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-line text-ink-soft">
                  <th className="py-1 font-bold">Ingredient</th>
                  <th className="py-1 font-bold text-right">Qty</th>
                  {isAdmin && <th className="py-1 font-bold text-right">Est. Cost</th>}
                  {isAdmin && <th className="py-1 font-bold text-right pl-2">Stock</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {scaled.lines.map((line, lineIdx) => {
                  const nutrLine = scaled.recipeNutrition.lineResults[lineIdx];
                  return (
                  <tr key={`${recipe.id}-${line.normalizedName}-${line.isSubstituted ? 'sw' : 'or'}`}>
                    <td className="py-1.5 pr-2">
                      <span className="font-medium text-ink">{line.displayName}</span>
                      {isAdmin && (
                        <PriceSourceTag
                          source={line.priceSource}
                          marketRef={line.marketPriceRef}
                        />
                      )}
                      {isAdmin && nutrLine && (
                        <span className="block text-[10px] text-ink-soft">
                          {nutrLine.status === 'calculated'
                            ? `Nutrition [${nutrLine.foodCode}] · ${nutrLine.weightState} · EP ${nutrLine.ediblePortionBasis !== null ? formatPercentValue(nutrLine.ediblePortionBasis) : '100%'} · ${nutrLine.proteinG}g P, ${nutrLine.ironMg}mg Fe/srv`
                            : nutrLine.status === 'permission_pending'
                              ? `Nutrition [${nutrLine.foodCode}] · Permission pending`
                              : nutrLine.status === 'state_mismatch'
                                ? `Nutrition [${nutrLine.foodCode}] · State mismatch (${nutrLine.reason})`
                                : nutrLine.status === 'unverified'
                                  ? `Nutrition [${nutrLine.foodCode}] · Unverified`
                                  : 'Nutrition: Missing / Unmapped'}
                        </span>
                      )}
                      {isAdmin && line.marketPriceRef?.officialRefSummary && (
                        <span className="block text-[10px] text-ink-soft">
                          Govt {line.marketPriceRef.officialRefSummary.classification} ref: ₹{line.marketPriceRef.officialRefSummary.pricePerKg.toFixed(2)}/kg ({line.marketPriceRef.officialRefSummary.originalPrice}/{line.marketPriceRef.officialRefSummary.originalUnit} · {line.marketPriceRef.officialRefSummary.priceDate})
                        </span>
                      )}
                      {isAdmin &&
                        line.marketPriceRef &&
                        line.marketPriceRef.source !== 'canteen_purchase' &&
                        line.marketPriceRef.source !== 'sample' &&
                        line.marketPriceRef.source !== 'missing' && (
                          <span className="block text-[10px] text-ink-soft">
                            {line.marketPriceRef.originalPrice !== undefined && line.marketPriceRef.originalUnit
                              ? `${line.marketPriceRef.originalPrice}/${line.marketPriceRef.originalUnit} · `
                              : ''}
                            {line.marketPriceRef.fetchedAt ?? ''}
                            {line.marketPriceRef.isDatedGovtRef ? ' · Dated Govt Ref (DoCA PMS)' : line.marketPriceRef.sourceName ? ` · ${line.marketPriceRef.sourceName}` : ''}
                          </span>
                        )}
                      {line.isSubstituted && (
                        <span className="block text-[10px] font-bold text-leaf-700">
                          Swapped from {line.originalDisplayName}
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 text-right tabular-nums whitespace-nowrap font-semibold">
                      {line.pricingUnit === 'egg'
                        ? `${Math.round(line.requiredQtyKg)} eggs`
                        : line.pricingUnit === 'ltr'
                          ? `${line.requiredQtyKg.toFixed(2)} L`
                          : `${line.requiredQtyKg.toFixed(2)} kg`}
                    </td>
                    {isAdmin && (
                      <td className="py-1.5 text-right tabular-nums whitespace-nowrap">
                        {line.lineCost !== null ? fmtRupeesExact(line.lineCost) : <span className="text-ink-soft">—</span>}
                      </td>
                    )}
                    {isAdmin && (
                      <td className="py-1.5 text-right pl-2 whitespace-nowrap">
                        {line.stockStatus === 'sufficient' && (
                          <span className="text-leaf-700 font-bold">{line.stockKg} kg</span>
                        )}
                        {line.stockStatus === 'low' && (
                          <span className="text-clay-500 font-bold">Short {line.shortageKg} kg</span>
                        )}
                        {line.stockStatus === 'out_of_stock' && (
                          <span className="text-clay-500 font-bold">0 kg</span>
                        )}
                        {line.stockStatus === 'unlinked' && (
                          <span className="text-ink-soft">Unlinked</span>
                        )}
                      </td>
                    )}
                  </tr>
                  );
                })}
                {isAdmin && (
                  <>
                    <tr className="bg-white/60">
                      <td className="py-1.5 pr-2 font-semibold text-ink-soft" colSpan={2}>
                        Ingredients subtotal{scaled.hasCompleteIngredientPricing ? '' : ' (priced lines only)'}
                      </td>
                      <td className="py-1.5 text-right tabular-nums font-semibold text-ink">
                        {fmtRupeesExact(scaled.knownIngredientCostTotal)}
                      </td>
                      <td className="py-1.5 text-right pl-2 text-[10px] text-ink-soft">
                        {scaled.priceSourceLabel}
                      </td>
                    </tr>
                    <tr className="bg-white/60">
                      <td className="py-1.5 pr-2 text-ink-soft" colSpan={2}>
                        Additional: spices, greens, fuel &amp; labour ({fmtRupeesExact(recipe.otherCostPerServing)}/plate)
                      </td>
                      <td className="py-1.5 text-right tabular-nums text-ink-soft">
                        {fmtRupeesExact(scaled.otherCostTotal)}
                      </td>
                      <td className="py-1.5 text-right pl-2 text-[10px] text-ink-soft">Modelled</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>

          <div className="pt-1.5 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-ink">
              {isAdmin && scaled.totalRecipeCost !== null
                ? 'Estimated batch total (reconciled)'
                : 'Modelled batch estimate'}
            </span>
            <span className="font-extrabold text-leaf-700 tabular-nums">
              {isAdmin && scaled.totalRecipeCost !== null ? (
                <>{fmtRupeesExact(scaled.totalRecipeCost)} ({fmtRupeesExact(scaled.costPerServing)}/plate)</>
              ) : isAdmin && scaled.knownIngredientCostTotal > 0 ? (
                <>Baseline Rs {Math.round(recipe.dish.cost * scaled.servings).toLocaleString('en-IN')} · {scaled.missingPriceCount} unlinked</>
              ) : (
                <>Rs {Math.round(recipe.dish.cost * scaled.servings).toLocaleString('en-IN')} (Rs {recipe.dish.cost}/plate)</>
              )}
            </span>
          </div>
        </div>

        {/* Multilingual instructions */}
        <div className="border border-line rounded-xl p-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="pp-eyebrow">Preparation Instructions</span>
            <div className="inline-flex bg-sand p-0.5 rounded-lg gap-0.5" role="tablist">
              {(['en', 'kn', 'hi'] as RecipeLang[]).map((code) => (
                <button
                  key={code}
                  type="button"
                  role="tab"
                  aria-selected={lang === code}
                  onClick={() => onSelectLang(code)}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold transition ${
                    lang === code ? 'bg-white text-leaf-600 shadow-sm' : 'text-ink-soft'
                  }`}
                >
                  {LANG_LABELS[code]}
                </button>
              ))}
            </div>
          </div>

          {expanded ? (
            <>
              <ol className="list-decimal pl-5 text-xs space-y-1.5 text-ink leading-relaxed">
                {inst.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
              <p className="text-[11px] text-turm-700 bg-turm-50 border border-turm-200 rounded-lg px-2.5 py-1.5 mt-1">
                {inst.reviewStatus === 'preserved_original'
                  ? `Original text: ${inst.reviewNote}`
                  : `Unreviewed: ${inst.reviewNote}`}
              </p>
            </>
          ) : (
            <p className="pp-fine">
              {inst.steps[0]}{' '}
              {inst.reviewStatus === 'unreviewed_draft' && (
                <span className="text-turm-700 font-semibold">(Unreviewed translation)</span>
              )}
            </p>
          )}

          <button
            type="button"
            onClick={onToggleExpand}
            aria-expanded={expanded}
            className="text-xs font-bold text-leaf-600 hover:text-leaf-700 self-start"
          >
            {expanded ? 'Hide steps' : `Show all ${inst.steps.length} steps`}
          </button>
        </div>

        {/* Cooking video bar — opens standalone #/chef/<slug> portal */}
        {resolvedVideo ? (
          <a
            href={`#/chef/${encodeURIComponent(recipe.chefSlug)}`}
            className="flex items-center gap-3 bg-[#251f1a] text-white rounded-xl p-3 hover:opacity-95 transition"
          >
            <PlayCircle size={32} className="text-turm-400 shrink-0" />
            <div className="min-w-0 flex-1">
              <b className="block text-sm truncate">Watch Cooking Video — {resolvedVideo.title}</b>
              <p className="text-[11px] text-[#cfc7b8] truncate">
                {resolvedVideo.duration ? `${resolvedVideo.duration} · ` : ''}
                {resolvedVideo.attribution}
              </p>
            </div>
            <ExternalLink size={16} className="text-[#cfc7b8] shrink-0" />
          </a>
        ) : (
          <div className="flex items-center gap-3 bg-[#251f1a] text-white rounded-xl p-3">
            <VideoOff size={26} className="text-[#a59c8d] shrink-0" />
            <div className="min-w-0 flex-1">
              <b className="block text-sm">Cooking video not available.</b>
              <p className="text-[11px] text-[#cfc7b8]">No verified cooking video has been published yet.</p>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-wrap gap-2 pt-0.5">
          <button type="button" onClick={onShareChef} className="pp-btn flex-1 min-w-[140px] !min-h-[40px] text-xs">
            <QrCode size={15} /> Share with Chef
          </button>
          {isAdmin && (
            <button type="button" onClick={onManageVideo} className="pp-btn-ghost !min-h-[40px] !px-3 text-xs" title="Manage cooking video link">
              <Video size={15} /> Video
            </button>
          )}
          <button type="button" onClick={onPrint} className="pp-btn-ghost !min-h-[40px] !px-3 text-xs" title="Print recipe sheet">
            <Printer size={15} /> Print
          </button>
          <button type="button" onClick={onDownload} className="pp-btn-ghost !min-h-[40px] !px-3 text-xs" title="Download printable HTML recipe sheet">
            <Download size={15} /> Sheet
          </button>
        </div>
      </div>
    </article>
  );
}

function PriceSourceTag({
  source,
  marketRef,
}: {
  source: PriceDataSource | 'missing';
  marketRef?: ScaledRecipeResult['lines'][number]['marketPriceRef'];
}) {
  if (source === 'missing') {
    return (
      <span className="ml-1.5 inline-block text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-turm-50 text-turm-700 border border-turm-200">
        Manual rate needed
      </span>
    );
  }
  const styles: Record<PriceDataSource, string> = {
    sample: 'bg-turm-100 text-turm-700',
    manual: 'bg-blue-50 text-blue-800',
    cached: 'bg-sand text-ink-soft',
    live: 'bg-leaf-100 text-leaf-700',
  };
  const clsBadge = marketRef?.classification ? (
    <span
      className={`ml-1 inline-block text-[10px] font-bold px-1.5 py-0.5 rounded-full uppercase ${
        marketRef.classification === 'wholesale' ? 'bg-leaf-100 text-leaf-700' : 'bg-blue-50 text-blue-800'
      }`}
    >
      {marketRef.classification}
    </span>
  ) : null;
  const label =
    marketRef?.source === 'canteen_purchase'
      ? 'Canteen purchase'
      : marketRef?.isDatedGovtRef
        ? 'Dated Govt Ref'
        : PRICE_SOURCE_LABEL[source];
  return (
    <>
      {clsBadge}
      <span className={`ml-1.5 inline-block text-[10px] font-bold px-1.5 py-0.5 rounded-full ${styles[source]}`}>
        {label}
      </span>
    </>
  );
}

function ChefShareModal({
  recipe, scaled, isAdmin,
  resolvedVideo,
  onClose,
  onCopied,
}: {
  recipe: SmartRecipeDefinition;
  scaled: ScaledRecipeResult;
  isAdmin: boolean;
  resolvedVideo: PublicCookingVideo | null;
  onClose: () => void;
  onCopied: () => void;
}) {
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [publishStatus, setPublishStatus] = useState('');
  const [publishing, setPublishing] = useState(false);
  const url = publishedUrl ?? buildChefShareUrl(recipe);
  const publish = async () => {
    if (!isAdmin || !isLiveMode || scaled.substitutionApplied) return;
    setPublishing(true); setPublishStatus('');
    try {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) throw new Error('Sign in as administrator first.');
      const { data, error } = await supabase.from('kitchen_recipe_shares').insert({
        recipe_id: recipe.id, recipe_name: recipe.dish.name, servings: scaled.servings,
        kitchen_ingredients: scaled.lines.map(line => ({ name: line.displayName,
          quantity: line.requiredQtyKg, unit: line.pricingUnit ?? 'kg', allergen: line.allergenInfo })),
        kitchen_instructions: recipe.instructions,
        kitchen_video: resolvedVideo ? { url: resolvedVideo.url, title: resolvedVideo.title, attribution: resolvedVideo.attribution } : null,
        created_by: auth.user.id,
      }).select('share_token').single();
      if (error || !data?.share_token) throw new Error(error?.message ?? 'Share could not be created.');
      const link = new URL(window.location.href);
      link.hash = '/chef-share/' + data.share_token;
      setPublishedUrl(link.toString());
      setPublishStatus('Kitchen link published. Anyone who receives it can view this batch for seven days.');
    } catch (e) { setPublishStatus(e instanceof Error ? e.message : 'Unable to publish kitchen link.'); }
    finally { setPublishing(false); }
  };
  const whatsappUrl = useMemo(() => buildWhatsAppShareUrl(url, recipe.dish.name), [url, recipe.dish.name]);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { width: 220, margin: 1, color: { dark: '#1f2a22', light: '#ffffff' } })
      .then((d) => {
        if (alive) setQrDataUrl(d);
      })
      .catch(() => {
        if (alive) setQrDataUrl('');
      });
    return () => {
      alive = false;
    };
  }, [url]);

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(url);
      onCopied();
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <Modal title={`Share with Chef — ${recipe.dish.name}`} onClose={onClose}>
      <div className="flex flex-col gap-4 items-center text-center">
        <div className="bg-leaf-50 border border-leaf-200 rounded-xl p-3 text-xs text-ink text-left w-full">
          <b className="text-leaf-700 block mb-1">Dedicated Chef Video Portal link</b>
          Opens the isolated <b>PoshanPlate Kitchen</b> page showing only the dish name and cooking video — no admin tabs, prices, scores, inventory, or student feedback.
        </div>

        {isAdmin && isLiveMode && <div className="w-full text-left">
          <button className="pp-btn w-full" disabled={publishing || scaled.substitutionApplied || Boolean(publishedUrl)} onClick={() => void publish()}>
            {publishing ? 'Publishing…' : publishedUrl ? 'Kitchen recipe published' : 'Publish kitchen recipe link (7 days)'}
          </button>
          {scaled.substitutionApplied && <p className="pp-fine">Publish the original recipe only; swapped cooking instructions require manager review first.</p>}
          {publishStatus && <p className="pp-fine mt-2" role="status">{publishStatus}</p>}
        </div>}
        {qrDataUrl ? (
          <img src={qrDataUrl} alt={`QR code for ${recipe.dish.name} chef portal`} className="w-44 h-44 rounded-xl border border-line bg-white p-2" />
        ) : (
          <div className="w-44 h-44 rounded-xl border border-line bg-sand grid place-items-center text-xs text-ink-soft">
            Generating QR…
          </div>
        )}

        <div className="w-full flex items-center gap-2 bg-[#faf6ea] border border-line rounded-xl px-3 py-2">
          <code className="text-xs text-ink break-all text-left flex-1">{url}</code>
          <button type="button" onClick={copyUrl} className="pp-btn-ghost !min-h-[34px] !px-2.5 text-xs shrink-0">
            <Copy size={14} /> Copy
          </button>
        </div>

        <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2">
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="pp-btn !min-h-[42px] text-xs"
          >
            <MessageCircle size={15} /> Share on WhatsApp
          </a>
          <a
            href={url}
            onClick={onClose}
            className="pp-btn-ghost !min-h-[42px] text-xs"
          >
            <ExternalLink size={15} /> Open Chef Portal
          </a>
        </div>

        <p className="pp-fine">
          {resolvedVideo
            ? `Linked video: ${resolvedVideo.title} (${resolvedVideo.attribution}).`
            : 'Cooking video not available. Add a reviewed YouTube or Vimeo link via the Video button.'}
        </p>

        <button type="button" onClick={onClose} className="pp-btn-ghost w-full">Close</button>
      </div>
    </Modal>
  );
}

function PrintSheetModal({
  scaled,
  isAdmin,
  onClose,
  onDownload,
}: {
  scaled: ScaledRecipeResult;
  isAdmin: boolean;
  onClose: () => void;
  onDownload: () => void;
}) {
  const { recipe } = scaled;

  const triggerPrint = () => {
    document.body.classList.add('pp-printing-sheet');
    const cleanup = () => {
      document.body.classList.remove('pp-printing-sheet');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`Print sheet for ${recipe.dish.name}`}>
      <div className="absolute inset-0 bg-ink/50 pp-no-print" onClick={onClose} />
      <div id="pp-print-sheet" className="relative bg-white w-full max-w-2xl rounded-2xl shadow-pop max-h-[90vh] overflow-y-auto p-6 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
          <div>
            <span className="pp-eyebrow">PoshanPlate 2.0 · Printable Recipe Sheet</span>
            <h3 className="text-xl font-extrabold text-leaf-700 mt-0.5">{recipe.dish.name}</h3>
            <p className="pp-fine">
              {recipe.dish.role === 'tiffin' ? 'Tiffin' : 'Meal'} · {scaled.servings} servings · {scaled.verificationLabel}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg text-ink-soft hover:bg-sand pp-no-print">
            <X size={18} />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-2 text-center">
          <div className="bg-[#faf6ea] rounded-xl p-2"><b className="block text-lg text-leaf-700">{fmt1(scaled.effectiveScore)}</b><span className="text-[11px] text-ink-soft">Score v3</span></div>
          <div className="bg-[#faf6ea] rounded-xl p-2"><b className="block text-lg text-leaf-700">{isAdmin && scaled.recipeNutrition.status === 'verified' && scaled.recipeNutrition.proteinG !== null ? scaled.recipeNutrition.proteinG : recipe.dish.protein} g</b><span className="text-[11px] text-ink-soft">Protein</span></div>
          <div className="bg-[#faf6ea] rounded-xl p-2"><b className="block text-lg text-leaf-700">{isAdmin && scaled.recipeNutrition.status === 'verified' && scaled.recipeNutrition.ironMg !== null ? scaled.recipeNutrition.ironMg : recipe.dish.iron} mg</b><span className="text-[11px] text-ink-soft">Iron</span></div>
          <div className="bg-[#faf6ea] rounded-xl p-2"><b className="block text-lg text-leaf-700">{isAdmin && scaled.recipeNutrition.status === 'verified' && scaled.recipeNutrition.fibreG !== null ? scaled.recipeNutrition.fibreG : recipe.dish.fibre} g</b><span className="text-[11px] text-ink-soft">Fibre</span></div>
        </div>

        {isAdmin && scaled.activeSubstitution && (
          <div className="rounded-xl bg-leaf-50 border border-leaf-200 p-3 text-xs">
            <b>Approved Weekly Substitution ({scaled.activeSubstitution.status}):</b>{' '}
            {scaled.activeSubstitution.originalName} → {scaled.activeSubstitution.replacementName} · Poshan Score {fmt1(scaled.activeSubstitution.originalPoshanScore)} → {fmt1(scaled.activeSubstitution.improvedPoshanScore)} (+{fmt1(scaled.activeSubstitution.scoreDelta)} pts) · Valid {scaled.activeSubstitution.validFrom} to {scaled.activeSubstitution.validUntil}
          </div>
        )}

        <div className="text-xs bg-turm-50 border border-turm-200 rounded-xl p-2.5">
          <b>Allergens:</b>{' '}
          {scaled.allergenTags.length > 0
            ? `${scaled.allergenTags.join(', ')}${scaled.allergenPending ? ' (additional verification pending)' : ''}`
            : 'Allergen verification pending — do not assume allergen-free.'}
        </div>

        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-line text-ink-soft">
              <th className="py-1.5 font-bold">Ingredient</th>
              <th className="py-1.5 font-bold text-right">Qty ({scaled.servings} srv)</th>
              {isAdmin && <th className="py-1.5 font-bold text-right">Est. Cost</th>}
              {isAdmin && <th className="py-1.5 font-bold text-right pl-2">Stock</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {scaled.lines.map((l) => (
              <tr key={l.normalizedName}>
                <td className="py-1.5">
                  {l.displayName}
                  {l.isSubstituted ? ` (replaces ${l.originalDisplayName})` : ''}
                  {isAdmin && l.priceSource !== 'missing' && (
                    <PriceSourceTag source={l.priceSource} />
                  )}
                </td>
                <td className="py-1.5 text-right tabular-nums font-semibold">
                  {l.pricingUnit === 'egg'
                    ? `${Math.round(l.requiredQtyKg)} eggs`
                    : l.pricingUnit === 'ltr'
                      ? `${l.requiredQtyKg.toFixed(2)} L`
                      : `${l.requiredQtyKg.toFixed(2)} kg`}
                </td>
                {isAdmin && <td className="py-1.5 text-right tabular-nums">{l.lineCost !== null ? fmtRupeesExact(l.lineCost) : '—'}</td>}
                {isAdmin && <td className="py-1.5 text-right pl-2">{l.stockStatus === 'unlinked' ? 'Unlinked' : `${l.stockKg} kg`}</td>}
              </tr>
            ))}
            {isAdmin && (
              <>
                <tr className="bg-[#faf6ea] font-semibold">
                  <td className="py-1.5" colSpan={2}>Ingredients subtotal{scaled.hasCompleteIngredientPricing ? '' : ' (priced lines only)'}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmtRupeesExact(scaled.knownIngredientCostTotal)}</td>
                  <td className="py-1.5 text-right pl-2 text-[10px] text-ink-soft">{scaled.priceSourceLabel}</td>
                </tr>
                <tr className="bg-[#faf6ea]">
                  <td className="py-1.5" colSpan={2}>Additional: spices, greens, fuel &amp; labour ({fmtRupeesExact(recipe.otherCostPerServing)}/plate)</td>
                  <td className="py-1.5 text-right tabular-nums">{fmtRupeesExact(scaled.otherCostTotal)}</td>
                  <td className="py-1.5 text-right pl-2 text-[10px] text-ink-soft">Modelled</td>
                </tr>
                <tr className="bg-leaf-50 font-bold">
                  <td className="py-1.5" colSpan={2}>{scaled.totalRecipeCost !== null ? 'Estimated batch total (reconciled)' : 'Modelled baseline batch estimate'}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmtRupeesExact(scaled.totalRecipeCost !== null ? scaled.totalRecipeCost : recipe.dish.cost * scaled.servings)}</td>
                  <td className="py-1.5 text-right pl-2 text-[10px] text-leaf-700">{scaled.totalRecipeCost !== null ? `${fmtRupeesExact(scaled.costPerServing)}/plate` : `Rs ${recipe.dish.cost}/plate`}</td>
                </tr>
              </>
            )}
          </tbody>
        </table>

        {(['en', 'kn', 'hi'] as RecipeLang[]).map((code) => (
          <div key={code} className="text-xs">
            <h4 className="font-bold text-ink mb-1">{LANG_LABELS[code]}</h4>
            <p className="text-[11px] text-ink-soft mb-1">{recipe.instructions[code].reviewNote}</p>
            <ol className="list-decimal pl-5 space-y-1">
              {recipe.instructions[code].steps.map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          </div>
        ))}

        <div className="flex flex-wrap gap-2 justify-end pt-2 border-t border-line pp-no-print">
          <button type="button" onClick={onDownload} className="pp-btn-ghost text-xs">
            <Download size={15} /> Download HTML sheet
          </button>
          <button type="button" onClick={triggerPrint} className="pp-btn text-xs">
            <Printer size={15} /> Print now
          </button>
        </div>
      </div>
    </div>
  );
}

function ManageVideoModal({
  recipe,
  currentVideo,
  overrides,
  onSave,
  onClose,
}: {
  recipe: SmartRecipeDefinition;
  currentVideo: PublicCookingVideo | null;
  overrides: ChefVideoOverridesMap;
  onSave: (next: ChefVideoOverridesMap) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(currentVideo?.url ?? '');
  const [title, setTitle] = useState(currentVideo?.title ?? '');
  const [attribution, setAttribution] = useState(currentVideo?.attribution ?? '');
  const [duration, setDuration] = useState(currentVideo?.duration ?? '');
  const [isReference, setIsReference] = useState(currentVideo?.isReference ?? true);
  const [reviewedBy, setReviewedBy] = useState(currentVideo?.reviewedBy ?? '');
  const [error, setError] = useState<string | null>(null);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateCookingVideoUrl(url);
    if (!check.valid || !check.canonicalUrl) {
      setError(check.error ?? 'Invalid video URL.');
      return;
    }
    if (!title.trim()) {
      setError('Enter a short title for the cooking video.');
      return;
    }
    setError(null);
    const next: ChefVideoOverridesMap = {
      ...overrides,
      [recipe.chefSlug]: {
        url: check.canonicalUrl,
        title: title.trim(),
        attribution: attribution.trim() || (isReference ? 'Reference video' : 'Kitchen cooking guide'),
        isReference,
        duration: duration.trim() || undefined,
        reviewedBy: reviewedBy.trim() || 'Administrator',
        updatedAt: new Date().toISOString(),
      },
    };
    onSave(next);
  };

  const handleRemove = () => {
    const next: ChefVideoOverridesMap = {
      ...overrides,
      [recipe.chefSlug]: {
        url: '',
        title: '',
        attribution: '',
        isReference: true,
        reviewedBy: reviewedBy.trim() || 'Administrator',
        updatedAt: new Date().toISOString(),
      },
    };
    onSave(next);
  };

  return (
    <Modal title={`Manage Cooking Video — ${recipe.dish.name}`} onClose={onClose}>
      <form onSubmit={handleSave} className="flex flex-col gap-3">
        <div className="bg-turm-50 border border-turm-200 rounded-xl p-3 text-xs text-ink">
          Only HTTPS <b>YouTube</b> or <b>Vimeo</b> links are permitted. Changes are stored in this browser (local dev storage) until shared Supabase video storage is enabled — built-in published videos work across devices automatically.
        </div>

        <div>
          <label htmlFor="vid-url" className="pp-label">Video URL (YouTube or Vimeo, HTTPS only)</label>
          <input
            id="vid-url"
            type="url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
            placeholder="https://www.youtube.com/watch?v=..."
            className="pp-input text-sm"
          />
        </div>

        <div>
          <label htmlFor="vid-title" className="pp-label">Video title</label>
          <input
            id="vid-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Ragi Mudde kitchen guide"
            className="pp-input text-sm"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="vid-attr" className="pp-label">Source / cook credit</label>
            <input
              id="vid-attr"
              type="text"
              value={attribution}
              onChange={(e) => setAttribution(e.target.value)}
              placeholder="@channel or Cook name"
              className="pp-input text-sm"
            />
          </div>
          <div>
            <label htmlFor="vid-dur" className="pp-label">Duration (optional)</label>
            <input
              id="vid-dur"
              type="text"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              placeholder="e.g. 0:58"
              className="pp-input text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
          <div>
            <label htmlFor="vid-rev" className="pp-label">Reviewed by</label>
            <input
              id="vid-rev"
              type="text"
              value={reviewedBy}
              onChange={(e) => setReviewedBy(e.target.value)}
              placeholder="Coordinator / Dietitian"
              className="pp-input text-sm"
            />
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-ink mt-4 cursor-pointer">
            <input
              type="checkbox"
              checked={isReference}
              onChange={(e) => setIsReference(e.target.checked)}
              className="rounded border-line text-leaf-600 focus:ring-leaf-500"
            />
            External reference video (not ours)
          </label>
        </div>

        {error && (
          <p className="text-xs font-bold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex flex-wrap gap-2 justify-between pt-2 border-t border-line">
          {currentVideo ? (
            <button type="button" onClick={handleRemove} className="pp-btn-danger !min-h-[40px] text-xs">
              <Trash2 size={14} /> Remove video
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="pp-btn-ghost !min-h-[40px] text-xs">
              Cancel
            </button>
            <button type="submit" className="pp-btn !min-h-[40px] text-xs">
              Save video link
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
