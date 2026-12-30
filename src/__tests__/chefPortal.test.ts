import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PUBLIC_CHEF_RECIPES,
  buildWhatsAppShareUrl,
  getPublicChefRecipe,
  loadChefVideoOverrides,
  parseChefHash,
  resolvePublicChefVideo,
  saveChefVideoOverrides,
  validateCookingVideoUrl,
  type ChefVideoOverridesMap,
  type StorageLike,
} from '@/lib/chefVideos';

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('Chef Video Portal — hash routing & recipe resolution', () => {
  it('parses valid chef hash routes and rejects non-chef routes', () => {
    expect(parseChefHash('#/chef/ragimudde')).toEqual({ isChefRoute: true, slug: 'ragimudde' });
    expect(parseChefHash('#/chef/RagiDosa')).toEqual({ isChefRoute: true, slug: 'ragidosa' });
    expect(parseChefHash('#/chef/ragi%20mudde')).toEqual({ isChefRoute: true, slug: 'ragi mudde' });
    expect(parseChefHash('#/chef/')).toEqual({ isChefRoute: true, slug: '' });
    expect(parseChefHash('#/chef')).toEqual({ isChefRoute: true, slug: '' });
    expect(parseChefHash('#chef?recipe=ragimudde')).toEqual({ isChefRoute: true, slug: 'ragimudde' });

    expect(parseChefHash('#/bank')).toEqual({ isChefRoute: false, slug: '' });
    expect(parseChefHash('#/feedback/demo-1')).toEqual({ isChefRoute: false, slug: '' });
    expect(parseChefHash('#/')).toEqual({ isChefRoute: false, slug: '' });
  });

  it('resolves valid published video, unavailable video, and invalid slugs safely', () => {
    const ragiMudde = getPublicChefRecipe('ragimudde', {});
    expect(ragiMudde).not.toBeNull();
    expect(ragiMudde!.name).toBe('Ragi mudde + horse gram saaru');
    expect(ragiMudde!.video?.url).toBe('https://www.youtube.com/shorts/a7iQ5pgFCxE');
    expect(ragiMudde!.video?.embedUrl).toBe('https://www.youtube-nocookie.com/embed/a7iQ5pgFCxE?rel=0&modestbranding=1');

    const ragiDosa = getPublicChefRecipe('ragidosa', {});
    expect(ragiDosa).not.toBeNull();
    expect(ragiDosa!.video).toBeNull();

    expect(getPublicChefRecipe('nonexistent-dish', {})).toBeNull();
    expect(getPublicChefRecipe('', {})).toBeNull();
    expect(getPublicChefRecipe('../../etc/passwd', {})).toBeNull();
  });
});

describe('Chef Video Portal — strict URL validation & provider allowlist', () => {
  it('accepts valid HTTPS YouTube and Vimeo links and normalizes embed URLs', () => {
    const ytShorts = validateCookingVideoUrl('https://www.youtube.com/shorts/a7iQ5pgFCxE');
    expect(ytShorts.valid).toBe(true);
    expect(ytShorts.provider).toBe('youtube');
    expect(ytShorts.embedUrl).toBe('https://www.youtube-nocookie.com/embed/a7iQ5pgFCxE?rel=0&modestbranding=1');

    const ytWatch = validateCookingVideoUrl('https://www.youtube.com/watch?v=HQz39q7zZNc');
    expect(ytWatch.valid).toBe(true);
    expect(ytWatch.canonicalUrl).toBe('https://www.youtube.com/watch?v=HQz39q7zZNc');

    const ytShortDomain = validateCookingVideoUrl('https://youtu.be/HQz39q7zZNc');
    expect(ytShortDomain.valid).toBe(true);
    expect(ytShortDomain.videoId).toBe('HQz39q7zZNc');

    const vimeo = validateCookingVideoUrl('https://vimeo.com/123456789');
    expect(vimeo.valid).toBe(true);
    expect(vimeo.provider).toBe('vimeo');
    expect(vimeo.embedUrl).toBe('https://player.vimeo.com/video/123456789');
  });

  it('rejects unsafe schemes, HTTP links, arbitrary hosts, and malformed IDs', () => {
    expect(validateCookingVideoUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateCookingVideoUrl('data:text/html,<script>alert(1)</script>').valid).toBe(false);
    expect(validateCookingVideoUrl('http://www.youtube.com/watch?v=HQz39q7zZNc').valid).toBe(false);
    expect(validateCookingVideoUrl('https://evil.example.com/embed/HQz39q7zZNc').valid).toBe(false);
    expect(validateCookingVideoUrl('https://www.youtube.com/watch?v=short').valid).toBe(false);
    expect(validateCookingVideoUrl('https://vimeo.com/not-a-number').valid).toBe(false);
    expect(validateCookingVideoUrl('').valid).toBe(false);
  });

  it('persists admin video overrides safely and drops tampered unsafe URLs', () => {
    const store = memoryStorage();
    const overrides: ChefVideoOverridesMap = {
      ragidosa: {
        url: 'https://youtu.be/HQz39q7zZNc',
        title: 'Test Kitchen Ragi Dosa',
        attribution: 'Kitchen Team',
        isReference: false,
        reviewedBy: 'Coordinator',
        updatedAt: '2026-12-30T00:00:00.000Z',
      },
      ragimudde: {
        // Explicit removal override clears built-in video
        url: '',
        title: '',
        attribution: '',
        isReference: true,
        reviewedBy: 'Coordinator',
        updatedAt: '2026-12-30T00:00:00.000Z',
      },
      chapati: {
        // Tampered unsafe URL must be ignored/nullified
        url: 'javascript:alert(1)',
        title: 'Bad',
        attribution: 'Bad',
        isReference: true,
        reviewedBy: 'Bad',
        updatedAt: '2026-12-30T00:00:00.000Z',
      },
    };
    saveChefVideoOverrides(overrides, store);
    const loaded = loadChefVideoOverrides(store);

    expect(resolvePublicChefVideo('ragidosa', loaded)?.title).toBe('Test Kitchen Ragi Dosa');
    expect(resolvePublicChefVideo('ragimudde', loaded)).toBeNull();
    expect(resolvePublicChefVideo('chapati', loaded)).toBeNull();
  });
});

describe('Chef Video Portal — sharing & strict restricted-data isolation', () => {
  it('builds encoded WhatsApp share links containing the dish name and chef portal URL', () => {
    const url = 'https://example.org/poshanplate/#/chef/ragimudde';
    const wa = buildWhatsAppShareUrl(url, 'Ragi mudde + horse gram saaru');
    expect(wa.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(wa)).toContain('Ragi mudde + horse gram saaru');
    expect(decodeURIComponent(wa)).toContain(url);
  });

  it('exposes ONLY slug and name in PUBLIC_CHEF_RECIPES (no prices, scores, inventory, or feedback)', () => {
    expect(PUBLIC_CHEF_RECIPES.length).toBeGreaterThanOrEqual(13);
    for (const r of PUBLIC_CHEF_RECIPES) {
      expect(Object.keys(r).sort()).toEqual(['name', 'slug']);
    }
  });

  it('prevents ChefPortal and chefVideos from importing any restricted admin, pricing, or Supabase modules', () => {
    const forbidden = [
      'supabase',
      'ingredients',
      'scoring',
      'substitutions',
      'smartRecipes',
      'AdminAuth',
      'AdminPortal',
      'PilotDashboard',
      'SwapsEngine',
      'IngredientsInventory',
      'StudentFeedback',
    ];
    for (const rel of ['src/lib/chefVideos.ts', 'src/pages/ChefPortal.tsx']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const importLines = content
        .split('\n')
        .filter((l) => /^\s*import\b/.test(l))
        .join('\n');
      for (const word of forbidden) {
        expect(importLines).not.toContain(word);
      }
    }
  });
});
