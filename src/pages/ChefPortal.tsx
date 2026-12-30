import { useMemo, useState } from 'react';
import { ExternalLink, PlayCircle, User, VideoOff, AlertCircle } from 'lucide-react';
import {
  getPublicChefRecipe,
  loadChefVideoOverrides,
  type ChefVideoOverridesMap,
} from '@/lib/chefVideos';

/**
 * Round 3 Module 4: Standalone, mobile-first public Chef Video Portal.
 *
 * SECURITY & ISOLATION:
 * - Rendered completely outside the admin Shell/layout in App.tsx.
 * - Does NOT import Supabase, IngredientRepository, scoring, substitutions,
 *   financial reports, student feedback, or admin auth state.
 * - Displays ONLY: PoshanPlate Kitchen branding, selected recipe name,
 *   validated cooking video (real provider embed + external fallback), and
 *   video source / cook credit.
 */
export function ChefPortal({
  slug,
  overridesOverride,
}: {
  slug: string;
  overridesOverride?: ChefVideoOverridesMap;
}) {
  const [embedBlocked, setEmbedBlocked] = useState(false);

  const recipe = useMemo(() => {
    const overrides = overridesOverride ?? loadChefVideoOverrides();
    return getPublicChefRecipe(slug, overrides);
  }, [slug, overridesOverride]);

  return (
    <div className="pp-wallpaper-mobile text-ink">
      <main className="max-w-[520px] mx-auto px-4 py-6 flex flex-col gap-5">
        {/* 1. PoshanPlate Kitchen Branding */}
        <header className="flex items-center gap-2.5 pb-3 border-b border-line/85">
          <span
            className="w-7 h-7 rounded-full shrink-0 ring-2 ring-white/80 shadow-sm"
            aria-hidden="true"
            style={{
              background:
                'radial-gradient(circle at 50% 50%, #fcf9f2 0 30%, #e0a21b 31% 55%, #2f6b3f 56%)',
            }}
          />
          <span className="font-display text-[22px] font-extrabold tracking-tight text-leaf-700">
            PoshanPlate Kitchen
          </span>
        </header>

        <a href="#/bank" className="pp-btn-ghost !min-h-[36px] text-xs self-start">← Back to recipes</a>

        {/* Invalid recipe link state */}
        {!recipe ? (
          <section
            aria-label="Invalid recipe link"
            className="pp-card p-6 text-center flex flex-col items-center gap-3"
          >
            <span className="w-14 h-14 rounded-full bg-clay-50 text-clay-500 grid place-items-center">
              <AlertCircle size={28} aria-hidden="true" />
            </span>
            <h1 className="text-xl font-extrabold text-ink">Recipe link not found</h1>
            <p className="pp-fine max-w-xs">
              This cooking video link is invalid or incomplete. Please scan the recipe QR code again or ask the kitchen coordinator for an updated link.
            </p>
          </section>
        ) : (
          <>
            {/* 2. Selected Recipe Name */}
            <section className="flex flex-col gap-1">
              <span className="pp-eyebrow">Selected Recipe</span>
              <h1 className="text-[28px] leading-tight font-extrabold tracking-tight text-ink">
                {recipe.name}
              </h1>
            </section>

            {/* 3. Cooking Video Player (real embed only when provider allows) */}
            <section
              aria-label="Cooking video player"
              className="bg-[#251f1a] text-white rounded-2xl overflow-hidden border border-line shadow-card flex flex-col"
            >
              {recipe.video ? (
                <>
                  {!embedBlocked ? (
                    <div className="relative w-full aspect-[16/10] sm:aspect-video bg-black">
                      <iframe
                        key={recipe.video.embedUrl}
                        src={recipe.video.embedUrl}
                        title={`${recipe.name} — ${recipe.video.title}`}
                        className="absolute inset-0 w-full h-full border-0"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                        allowFullScreen
                        referrerPolicy="strict-origin-when-cross-origin"
                        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
                        onError={() => setEmbedBlocked(true)}
                      />
                    </div>
                  ) : (
                    <div className="p-8 text-center flex flex-col items-center gap-3">
                      <span className="w-14 h-14 rounded-full bg-white/10 text-turm-400 grid place-items-center">
                        <PlayCircle size={30} aria-hidden="true" />
                      </span>
                      <p className="font-bold text-base">{recipe.video.title}</p>
                      <p className="text-xs text-[#cfc7b8] max-w-xs">
                        Embedded playback is unavailable on this device. Open the video directly below.
                      </p>
                    </div>
                  )}

                  {/* Accessible large external open control for kitchen staff */}
                  <div className="p-4 bg-[#1f2a22] flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-bold text-white truncate">
                        {recipe.video.title}
                      </p>
                      {recipe.video.duration && (
                        <span className="text-xs font-mono text-[#cfc7b8] shrink-0">
                          {recipe.video.duration}
                        </span>
                      )}
                    </div>
                    <a
                      href={recipe.video.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[48px] px-4 rounded-xl bg-leaf-600 hover:bg-leaf-700 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm transition-[background-color,transform] duration-150 active:scale-[0.985]"
                    >
                      <ExternalLink size={18} aria-hidden="true" />
                      <span>
                        Open video on {recipe.video.provider === 'youtube' ? 'YouTube' : 'Vimeo'}
                      </span>
                    </a>
                  </div>
                </>
              ) : (
                <div className="min-h-[280px] p-8 flex flex-col items-center justify-center text-center gap-3">
                  <span className="w-16 h-16 rounded-full bg-white/10 text-[#cfc7b8] grid place-items-center">
                    <VideoOff size={30} aria-hidden="true" />
                  </span>
                  <h2 className="text-lg font-extrabold text-white">
                    Cooking video not available.
                  </h2>
                  <p className="text-xs text-[#cfc7b8] max-w-xs leading-relaxed">
                    No cooking video link has been published for this dish yet.
                  </p>
                </div>
              )}
            </section>

            {/* 4. Video Source / Cook Credit */}
            {recipe.video && (
              <section className="pp-card p-4 flex items-center gap-3">
                <span className="w-10 h-10 rounded-full bg-leaf-100 text-leaf-700 grid place-items-center shrink-0">
                  <User size={18} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <span className="pp-eyebrow block">Video Source &amp; Cook Credit</span>
                  <p className="text-sm font-semibold text-ink break-words">
                    {recipe.video.attribution}
                  </p>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
