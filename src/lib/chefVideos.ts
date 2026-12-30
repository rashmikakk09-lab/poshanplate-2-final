/*
 * Round 3 Module 4: Public Chef Video Portal metadata, strict video URL
 * validation, provider allowlist, sharing helpers, and isolated public store.
 *
 * SECURITY & DATA ISOLATION CONTRACT:
 * - This module MUST NOT import supabase, ingredientRepository, scoring,
 *   substitutions, or any administrator state/financial/feedback module.
 * - Exposes ONLY public recipe identity (`slug`, `name`) and published
 *   cooking-video metadata.
 * - Embeds videos ONLY from strictly validated YouTube or Vimeo URLs.
 *   Never allows javascript:, data:, http://, or arbitrary embed hosts.
 */

export type VideoProvider = 'youtube' | 'vimeo';

export interface PublicCookingVideo {
  url: string;
  provider: VideoProvider;
  videoId: string;
  embedUrl: string;
  title: string;
  attribution: string;
  isReference: boolean;
  duration?: string;
  reviewedBy?: string;
  updatedAt?: string;
}

export interface PublicChefRecipe {
  slug: string;
  name: string;
  video: PublicCookingVideo | null;
}

export interface VideoValidationResult {
  valid: boolean;
  error?: string;
  provider?: VideoProvider;
  videoId?: string;
  canonicalUrl?: string;
  embedUrl?: string;
}

export interface VideoOverrideRecord {
  url: string;
  title: string;
  attribution: string;
  isReference: boolean;
  duration?: string;
  reviewedBy: string;
  updatedAt: string;
}

export type ChefVideoOverridesMap = Record<string, VideoOverrideRecord>;

export const STORAGE_KEY_CHEF_VIDEOS = 'poshanplate2.chefVideos.v1';

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID_RE = /^\d{5,12}$/;

/**
 * Strictly validates a cooking video URL against the supported provider
 * allowlist (YouTube and Vimeo over HTTPS only). Rejects unsafe schemes,
 * malformed IDs, and arbitrary embed domains.
 */
export function validateCookingVideoUrl(raw: string): VideoValidationResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Enter a valid HTTPS YouTube or Vimeo URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'URL format is invalid.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only HTTPS video URLs are permitted.' };
  }

  const host = parsed.hostname.toLowerCase();

  // YouTube (watch, shorts, embed, live, youtu.be)
  if (
    host === 'youtu.be' ||
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'www.youtube-nocookie.com'
  ) {
    let id = '';
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be') {
      id = segments[0] ?? '';
    } else if (segments[0] === 'watch') {
      id = parsed.searchParams.get('v') ?? '';
    } else if (
      (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live') &&
      segments[1]
    ) {
      id = segments[1];
    }

    if (!YOUTUBE_ID_RE.test(id)) {
      return { valid: false, error: 'Could not find a valid 11-character YouTube video ID.' };
    }

    const isShorts = segments[0] === 'shorts';
    return {
      valid: true,
      provider: 'youtube',
      videoId: id,
      canonicalUrl: isShorts
        ? `https://www.youtube.com/shorts/${id}`
        : `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1`,
    };
  }

  // Vimeo (vimeo.com/<id>, player.vimeo.com/video/<id>)
  if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    let id = '';
    if (host === 'player.vimeo.com' && segments[0] === 'video' && segments[1]) {
      id = segments[1];
    } else if (segments.length >= 1) {
      id = segments[segments.length - 1];
    }

    if (!VIMEO_ID_RE.test(id)) {
      return { valid: false, error: 'Could not find a valid numeric Vimeo video ID.' };
    }

    return {
      valid: true,
      provider: 'vimeo',
      videoId: id,
      canonicalUrl: `https://vimeo.com/${id}`,
      embedUrl: `https://player.vimeo.com/video/${id}`,
    };
  }

  return {
    valid: false,
    error: 'Unsupported video provider. Only YouTube and Vimeo HTTPS links are allowed.',
  };
}

/**
 * Built-in public recipe identity list (NO prices, scores, inventory,
 * allergens, student feedback, or admin metadata).
 */
export const PUBLIC_CHEF_RECIPES: ReadonlyArray<Omit<PublicChefRecipe, 'video'>> = [
  { slug: 'ragidosa', name: 'Ragi dosa + peanut chutney' },
  { slug: 'ragimudde', name: 'Ragi mudde + horse gram saaru' },
  { slug: 'chapati', name: 'Chapati + sprouted moong usal' },
  { slug: 'ragiidli', name: 'Ragi idli + sambar' },
  { slug: 'pesarattu', name: 'Pesarattu + ginger chutney' },
  { slug: 'jowar', name: 'Jowar roti + dal palya' },
  { slug: 'rajma', name: 'Rajma + brown rice' },
  { slug: 'sundal', name: 'Sprouted chickpea sundal bowl' },
  { slug: 'dosa', name: 'Plain dosa + chutney' },
  { slug: 'friedrice', name: 'Veg fried rice' },
  { slug: 'puri', name: 'Puri + aloo bhaji' },
  { slug: 'curdrice', name: 'Curd rice' },
  { slug: 'sambar', name: 'Rice + sambar meals' },
];

/**
 * Built-in verified cooking video reference from the staged reference file.
 * All other recipes intentionally stay `null` ("Cooking video not available.").
 */
const DEFAULT_PUBLIC_VIDEOS: Record<string, PublicCookingVideo> = {
  ragimudde: {
    url: 'https://www.youtube.com/shorts/a7iQ5pgFCxE',
    provider: 'youtube',
    videoId: 'a7iQ5pgFCxE',
    embedUrl: 'https://www.youtube-nocookie.com/embed/a7iQ5pgFCxE?rel=0&modestbranding=1',
    title: 'Traditional Bassaru Ragi Mudde',
    attribution: 'Reference video, not ours · @todaysrecipe4442',
    isReference: true,
    duration: '0:58',
  },
};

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

export function loadChefVideoOverrides(
  storage: StorageLike | null = defaultStorage(),
): ChefVideoOverridesMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(STORAGE_KEY_CHEF_VIDEOS);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as ChefVideoOverridesMap;
  } catch {
    return {};
  }
}

export function saveChefVideoOverrides(
  overrides: ChefVideoOverridesMap,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY_CHEF_VIDEOS, JSON.stringify(overrides));
  } catch {
    /* ignore storage quota errors */
  }
}

export function resolvePublicChefVideo(
  slug: string,
  overrides: ChefVideoOverridesMap = loadChefVideoOverrides(),
): PublicCookingVideo | null {
  const norm = slug.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(overrides, norm)) {
    const ov = overrides[norm];
    if (!ov || !ov.url) return null;
    const check = validateCookingVideoUrl(ov.url);
    if (!check.valid || !check.provider || !check.videoId || !check.canonicalUrl || !check.embedUrl) {
      return null;
    }
    return {
      url: check.canonicalUrl,
      provider: check.provider,
      videoId: check.videoId,
      embedUrl: check.embedUrl,
      title: ov.title.trim() || 'Cooking video guide',
      attribution: ov.attribution.trim() || (ov.isReference ? 'Reference video' : 'Kitchen cooking guide'),
      isReference: Boolean(ov.isReference),
      duration: ov.duration?.trim() || undefined,
      reviewedBy: ov.reviewedBy.trim() || undefined,
      updatedAt: ov.updatedAt,
    };
  }
  return DEFAULT_PUBLIC_VIDEOS[norm] ?? null;
}

export function getPublicChefRecipe(
  slug: string,
  overrides: ChefVideoOverridesMap = loadChefVideoOverrides(),
): PublicChefRecipe | null {
  const norm = (slug ?? '').trim().toLowerCase();
  if (!norm) return null;
  const entry = PUBLIC_CHEF_RECIPES.find((r) => r.slug === norm);
  if (!entry) return null;
  return {
    slug: entry.slug,
    name: entry.name,
    video: resolvePublicChefVideo(entry.slug, overrides),
  };
}

/**
 * Parses a chef portal hash route. Supports:
 *   #/chef/<recipeSlug>
 *   #chef?recipe=<recipeSlug>
 * Returns null if the hash is not a chef route.
 */
export function parseChefHash(hash: string): { isChefRoute: boolean; slug: string } {
  const h = hash ?? '';
  const pathMatch = h.match(/^#\/chef(?:\/([^?#]*))?(?:[?#].*)?$/i);
  if (pathMatch) {
    let raw = '';
    try {
      raw = decodeURIComponent(pathMatch[1] ?? '').trim().toLowerCase();
    } catch {
      raw = '';
    }
    return { isChefRoute: true, slug: raw };
  }
  const queryMatch = h.match(/^#\/?chef\?(.*)$/i);
  if (queryMatch) {
    const params = new URLSearchParams(queryMatch[1]);
    return { isChefRoute: true, slug: (params.get('recipe') ?? '').trim().toLowerCase() };
  }
  return { isChefRoute: false, slug: '' };
}

export function buildWhatsAppShareUrl(chefUrl: string, recipeName: string): string {
  const msg = `PoshanPlate Kitchen cooking guide for ${recipeName}: ${chefUrl}`;
  return `https://wa.me/?text=${encodeURIComponent(msg)}`;
}
