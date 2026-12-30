/*
 * DRAFT SUPABASE EDGE FUNCTION — FOR REVIEW ONLY.
 * DO NOT DEPLOY until approved and DATA_GOV_IN_API_KEY is configured in server secrets.
 *
 * Location note: Stored under supabase/drafts/functions/ (outside supabase/functions/)
 * so it will not be auto-deployed.
 *
 * Security controls:
 * - Reads DATA_GOV_IN_API_KEY exclusively from server-side Deno.env (never client/VITE_).
 * - Requires a valid authenticated Supabase user JWT in Authorization: Bearer <token>.
 * - Enforces an explicit origin allowlist for CORS (no wildcard '*' on authenticated route).
 * - Calls ONLY the fixed official host https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070.
 * - Validates and bounds query parameters before forwarding.
 * - Does NOT invent an NECC egg API or bypass third-party access restrictions.
 *
 * Setup when approved:
 *   1. Move to supabase/functions/refresh-market-prices/index.ts
 *   2. supabase secrets set DATA_GOV_IN_API_KEY=<your-data-gov-in-key>
 *   3. supabase secrets set ALLOWED_APP_ORIGIN=https://<your-app-origin>
 *   4. supabase functions deploy refresh-market-prices
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';

const AGMARKNET_RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';
const AGMARKNET_BASE_URL = `https://api.data.gov.in/resource/${AGMARKNET_RESOURCE_ID}`;
const MAX_PARAM_LEN = 80;
const MAX_RECORDS = 100;

function safeParam(raw: string | null): string {
  if (!raw) return '';
  return raw.trim().slice(0, MAX_PARAM_LEN).replace(/[^\w\s()\-&/]/g, '');
}

function corsHeaders(req: Request): Record<string, string> {
  const allowedOrigin = Deno.env.get('ALLOWED_APP_ORIGIN') ?? '';
  const reqOrigin = req.headers.get('Origin') ?? '';
  const origin = allowedOrigin && reqOrigin === allowedOrigin ? reqOrigin : allowedOrigin || 'null';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin',
  };
}

function jsonResponse(body: unknown, status: number, req: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(req),
    },
  });
}

function normalizeArrivalDate(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return raw.trim();
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, req);
  }

  // Verify authenticated Supabase administrator JWT
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Missing Authorization Bearer token.' }, 401, req);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: 'Supabase server environment is not configured.' }, 500, req);
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await authClient.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: 'Invalid or expired session token.' }, 401, req);
  }

  // Server-only government API key — NEVER exposed to client
  const apiKey = Deno.env.get('DATA_GOV_IN_API_KEY') ?? '';
  if (!apiKey) {
    return jsonResponse(
      { error: 'DATA_GOV_IN_API_KEY secret is not configured on the server.' },
      503,
      req,
    );
  }

  const reqUrl = new URL(req.url);
  const state = safeParam(reqUrl.searchParams.get('state')) || 'Karnataka';
  const district = safeParam(reqUrl.searchParams.get('district'));
  const market = safeParam(reqUrl.searchParams.get('market'));
  const commodity = safeParam(reqUrl.searchParams.get('commodity'));
  const variety = safeParam(reqUrl.searchParams.get('variety'));

  const upstream = new URL(AGMARKNET_BASE_URL);
  upstream.searchParams.set('api-key', apiKey);
  upstream.searchParams.set('format', 'json');
  upstream.searchParams.set('limit', String(MAX_RECORDS));
  if (state) upstream.searchParams.set('filters[state]', state);
  if (district) upstream.searchParams.set('filters[district]', district);
  if (market) upstream.searchParams.set('filters[market]', market);
  if (commodity) upstream.searchParams.set('filters[commodity]', commodity);
  if (variety) upstream.searchParams.set('filters[variety]', variety);

  try {
    const upstreamRes = await fetch(upstream.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (!upstreamRes.ok) {
      return jsonResponse(
        { error: `AGMARKNET upstream returned HTTP ${upstreamRes.status}.` },
        502,
        req,
      );
    }

    const payload = await upstreamRes.json();
    const rawRecords = Array.isArray(payload?.records) ? payload.records : [];
    const fetchedAt = new Date().toISOString();

    const records = rawRecords
      .map((r: Record<string, unknown>) => {
        const modal = Number(r.modal_price);
        const min = r.min_price !== undefined && r.min_price !== '' ? Number(r.min_price) : null;
        const max = r.max_price !== undefined && r.max_price !== '' ? Number(r.max_price) : null;
        const priceDate = normalizeArrivalDate(String(r.arrival_date ?? ''));
        if (!priceDate || !Number.isFinite(modal) || modal < 0) return null;
        return {
          state: String(r.state ?? state),
          district: String(r.district ?? district),
          market: String(r.market ?? ''),
          commodity: String(r.commodity ?? ''),
          variety: String(r.variety ?? ''),
          grade: String(r.grade ?? ''),
          priceDate,
          unit: 'Rs/Quintal',
          minPrice: min !== null && Number.isFinite(min) && min >= 0 ? min : null,
          modalPrice: modal,
          maxPrice: max !== null && Number.isFinite(max) && max >= 0 ? max : null,
        };
      })
      .filter(Boolean);

    return jsonResponse(
      {
        source: 'agmarknet',
        resourceId: AGMARKNET_RESOURCE_ID,
        status: 'live',
        fetchedAt,
        count: records.length,
        records,
      },
      200,
      req,
    );
  } catch {
    return jsonResponse({ error: 'Unable to reach official AGMARKNET API endpoint.' }, 502, req);
  }
});
