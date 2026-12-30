-- =============================================================================
-- DRAFT MIGRATION — FOR REVIEW ONLY. DO NOT EXECUTE WITHOUT APPROVAL.
-- Location: supabase/drafts/market_prices_migration_review.sql
-- (Placed outside supabase/migrations/ so it will NOT auto-run.)
--
-- Phase 9: Market & Egg Price Integration schema (AGMARKNET + NECC advisory)
-- Official sources:
--   - AGMARKNET / data.gov.in resource: 9ef84268-d588-465a-a308-a864a43d0070
--   - NECC advisory egg reference: https://e2necc.com/home/eggprice
--
-- Zero fabricated seed rows are inserted.
-- Actual canteen purchase prices remain in the ingredients table and MUST NEVER
-- be overwritten by wholesale mandi or advisory egg reference tables.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.market_price_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('agmarknet', 'manual', 'csv_import')),
  source_resource_id text NOT NULL DEFAULT '9ef84268-d588-465a-a308-a864a43d0070',
  state text NOT NULL DEFAULT 'Karnataka',
  district text NOT NULL DEFAULT '',
  market text NOT NULL,
  commodity text NOT NULL,
  variety text NOT NULL DEFAULT '',
  grade text NOT NULL DEFAULT '',
  commodity_form text NOT NULL CHECK (
    commodity_form IN (
      'whole_pulse',
      'processed_dal',
      'whole_grain',
      'flour',
      'vegetable',
      'nut_seed',
      'oil',
      'egg',
      'other'
    )
  ),
  price_date date NOT NULL,
  original_unit text NOT NULL CHECK (
    original_unit IN ('Rs/Quintal', 'Rs/100kg', 'Rs/50kg', 'Rs/kg', 'Rs/Ton')
  ),
  original_min_price numeric(12, 2) CHECK (original_min_price IS NULL OR original_min_price >= 0),
  original_modal_price numeric(12, 2) NOT NULL CHECK (original_modal_price >= 0),
  original_max_price numeric(12, 2) CHECK (original_max_price IS NULL OR original_max_price >= 0),
  normalized_min_per_kg numeric(12, 4) CHECK (normalized_min_per_kg IS NULL OR normalized_min_per_kg >= 0),
  normalized_modal_per_kg numeric(12, 4) NOT NULL CHECK (normalized_modal_per_kg >= 0),
  normalized_max_per_kg numeric(12, 4) CHECK (normalized_max_per_kg IS NULL OR normalized_max_per_kg >= 0),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  data_status text NOT NULL CHECK (
    data_status IN ('live', 'cached', 'manual', 'sample', 'stale', 'unavailable')
  ),
  error_reason text,
  created_by uuid REFERENCES auth.users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (commodity, variety, market, price_date)
);

CREATE TABLE IF NOT EXISTS public.market_price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_key text NOT NULL,
  commodity text NOT NULL,
  variety text NOT NULL DEFAULT '',
  market text NOT NULL,
  price_date date NOT NULL,
  normalized_modal_per_kg numeric(12, 4) NOT NULL CHECK (normalized_modal_per_kg >= 0),
  source text NOT NULL CHECK (source IN ('agmarknet', 'manual', 'csv_import')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (record_key, price_date)
);

CREATE TABLE IF NOT EXISTS public.egg_price_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region text NOT NULL,
  price_date date NOT NULL,
  source_unit text NOT NULL CHECK (
    source_unit IN ('Rs/100_eggs', 'Rs/tray_30', 'Rs/dozen', 'Rs/egg')
  ),
  raw_advisory_price numeric(12, 2) NOT NULL CHECK (raw_advisory_price >= 0),
  normalized_price_per_egg numeric(10, 4) NOT NULL CHECK (normalized_price_per_egg >= 0),
  actual_purchase_price_per_egg numeric(10, 4) CHECK (
    actual_purchase_price_per_egg IS NULL OR actual_purchase_price_per_egg >= 0
  ),
  source_name text NOT NULL CHECK (source_name IN ('necc_manual', 'necc_csv', 'vendor_invoice')),
  source_clarification text NOT NULL DEFAULT
    'NECC egg rates are advisory reference prices only, not mandatory purchase prices.',
  data_status text NOT NULL CHECK (
    data_status IN ('live', 'cached', 'manual', 'sample', 'stale', 'unavailable')
  ),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (region, price_date)
);

CREATE TABLE IF NOT EXISTS public.commodity_ingredient_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_normalized_name text NOT NULL UNIQUE,
  ingredient_display_name text NOT NULL,
  ingredient_form text NOT NULL,
  commodity_name text NOT NULL,
  variety text NOT NULL DEFAULT '',
  commodity_form text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  blocked_commodities text[] NOT NULL DEFAULT '{}',
  notes text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES auth.users (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Prevent conflating raw whole pulses with processed split dal
  CONSTRAINT chk_pulse_dal_separate CHECK (
    NOT (
      (ingredient_form = 'whole_pulse' AND commodity_form = 'processed_dal')
      OR (ingredient_form = 'processed_dal' AND commodity_form = 'whole_pulse')
    )
  ),
  CONSTRAINT chk_grain_flour_separate CHECK (
    NOT (
      (ingredient_form = 'whole_grain' AND commodity_form = 'flour')
      OR (ingredient_form = 'flour' AND commodity_form = 'whole_grain')
    )
  )
);

-- Strict Row-Level Security: revoke anonymous access, require authenticated admins
ALTER TABLE public.market_price_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.egg_price_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commodity_ingredient_mappings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.market_price_records FROM anon;
REVOKE ALL ON public.market_price_history FROM anon;
REVOKE ALL ON public.egg_price_records FROM anon;
REVOKE ALL ON public.commodity_ingredient_mappings FROM anon;

CREATE POLICY "Authenticated read market_price_records"
  ON public.market_price_records FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write market_price_records"
  ON public.market_price_records FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read market_price_history"
  ON public.market_price_history FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write market_price_history"
  ON public.market_price_history FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read egg_price_records"
  ON public.egg_price_records FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write egg_price_records"
  ON public.egg_price_records FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read commodity_ingredient_mappings"
  ON public.commodity_ingredient_mappings FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write commodity_ingredient_mappings"
  ON public.commodity_ingredient_mappings FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE INDEX IF NOT EXISTS idx_market_price_records_lookup
  ON public.market_price_records (state, district, market, commodity, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_market_price_history_key_date
  ON public.market_price_history (record_key, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_egg_price_records_date
  ON public.egg_price_records (region, price_date DESC);

-- =============================================================================
-- OPTIONAL DAILY AUTOMATIC REFRESH DRAFT (INACTIVE — COMMENTED OUT!)
-- Do NOT enable until pg_cron + pg_net extensions are approved, the Edge
-- Function is deployed, and DATA_GOV_IN_API_KEY is stored in server secrets.
-- =============================================================================
-- SELECT cron.schedule(
--   'poshanplate-daily-agmarknet-refresh',
--   '30 2 * * *', -- 08:00 IST (02:30 UTC) daily
--   $$
--   SELECT net.http_get(
--     url := 'https://<PROJECT_REF>.supabase.co/functions/v1/refresh-market-prices?state=Karnataka&district=Bangalore',
--     headers := jsonb_build_object(
--       'Authorization', 'Bearer ' || current_setting('app.settings.service_jwt', true)
--     )
--   );
--   $$
-- );
