/*
=============================================================================
PoshanPlate 2.0 — Phase 9 Final Consolidated Migration (Transactional & Hardened)
REVIEW CANDIDATE ONLY. Run against a tested staging database first. Bootstrap the first administrator separately.

Covers:
1. Transaction wrapper (BEGIN / COMMIT) for atomicity and safe re-runnability.
2. Hardened administrator authorization (`admin_users`, `is_admin()`, `is_super_admin()` with search_path = public, pg_temp).
3. Ingredient inventory & pricing modules.
4. Market prices & egg price reference records (DoCA / NECC / Agmarknet).
5. Unified nutrition dataset records & ingredient mappings (IFCT 2017 aligned).
6. Recipe-level Poshan-score substitution approvals.
7. Chef video overrides.
8. Restricted kitchen-facing recipe shares (`kitchen_recipe_shares`) for cook links.
9. Waste logs and demand forecast plans.
10. Strict Row Level Security (RLS), explicit revokes from `anon`, and secure policies.
=============================================================================
*/

BEGIN;
-- The reviewed baseline is Phase 1 only. IF NOT EXISTS cannot repair a drifted
-- table schema; a deployed earlier Phase 9 draft needs a separate upgrade audit.

-- 0. Administrator Authorization Table & Hardened Functions
CREATE TABLE IF NOT EXISTS public.admin_users (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  role text NOT NULL DEFAULT 'canteen_admin' CHECK (role IN ('canteen_admin', 'super_admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS boolean AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.admin_users WHERE id = auth.uid()
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

CREATE OR REPLACE FUNCTION private.is_super_admin()
RETURNS boolean AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.admin_users WHERE id = auth.uid() AND role = 'super_admin'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION private.is_admin(), private.is_super_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_admin(), private.is_super_admin() TO authenticated;

-- Invoker wrapper for the browser's own membership check. No data is returned.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$ SELECT private.is_admin() $$;
REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- 1. Ingredient Inventory & Pricing
CREATE TABLE IF NOT EXISTS public.ingredient_inventory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  normalized_name text NOT NULL UNIQUE,
  category text NOT NULL DEFAULT 'other' CHECK (
    category IN ('grain', 'pulse', 'vegetable', 'oil', 'nut_seed', 'dairy', 'spice', 'other')
  ),
  unit text NOT NULL DEFAULT 'kg' CHECK (unit IN ('kg')),
  purchase_price_per_kg numeric(10, 2) CHECK (purchase_price_per_kg IS NULL OR purchase_price_per_kg >= 0),
  market_ref_price_per_kg numeric(10, 2) CHECK (market_ref_price_per_kg IS NULL OR market_ref_price_per_kg >= 0),
  market_ref_date date,
  retail_ref_price_per_kg numeric(12, 4) CHECK (retail_ref_price_per_kg IS NULL OR retail_ref_price_per_kg >= 0),
  retail_ref_date date,
  previous_price_per_kg numeric(10, 2) CHECK (previous_price_per_kg IS NULL OR previous_price_per_kg >= 0),
  stock_kg numeric(10, 2) NOT NULL DEFAULT 0 CHECK (stock_kg >= 0),
  weekly_required_kg numeric(10, 2) NOT NULL DEFAULT 0 CHECK (weekly_required_kg >= 0),
  allergen_info text NOT NULL DEFAULT 'Pending verification' CHECK (char_length(allergen_info) <= 120),
  data_source text NOT NULL DEFAULT 'manual' CHECK (data_source IN ('manual', 'cached', 'live')),
  nutrition_status text NOT NULL DEFAULT 'pending_verification' CHECK (
    nutrition_status IN ('pending_verification', 'verified')
  ),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 300),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_at_least_one_price CHECK (
    purchase_price_per_kg IS NOT NULL OR market_ref_price_per_kg IS NOT NULL OR retail_ref_price_per_kg IS NOT NULL
  )
);

-- 2. Market Prices & Egg Reference
CREATE TABLE IF NOT EXISTS public.market_price_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('agmarknet', 'manual', 'csv_import', 'doca_pms')),
  source_resource_id text NOT NULL DEFAULT 'doca_pms_snapshot',
  state text NOT NULL DEFAULT 'All India',
  district text NOT NULL DEFAULT '',
  market text NOT NULL DEFAULT 'Wholesale Reference',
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
      'dairy',
      'spice',
      'other'
    )
  ),
  price_date date NOT NULL,
  price_classification text CHECK (price_classification IN ('wholesale', 'retail')),
  original_unit text NOT NULL,
  original_min_price numeric(12, 2) CHECK (original_min_price IS NULL OR original_min_price >= 0),
  original_modal_price numeric(12, 2) NOT NULL CHECK (original_modal_price >= 0),
  original_max_price numeric(12, 2) CHECK (original_max_price IS NULL OR original_max_price >= 0),
  normalized_min_per_kg numeric(12, 4) CHECK (normalized_min_per_kg IS NULL OR normalized_min_per_kg >= 0),
  normalized_modal_per_kg numeric(12, 4) NOT NULL CHECK (normalized_modal_per_kg >= 0),
  normalized_max_per_kg numeric(12, 4) CHECK (normalized_max_per_kg IS NULL OR normalized_max_per_kg >= 0),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  data_status text NOT NULL CHECK (
    data_status IN ('live', 'cached', 'manual', 'stale', 'unavailable')
  ),
  error_reason text,
  created_by uuid REFERENCES auth.users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, commodity, variety, market, price_date, price_classification)
);

CREATE TABLE IF NOT EXISTS public.market_price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_key text NOT NULL,
  commodity text NOT NULL,
  variety text NOT NULL DEFAULT '',
  market text NOT NULL,
  price_date date NOT NULL,
  normalized_modal_per_kg numeric(12, 4) NOT NULL CHECK (normalized_modal_per_kg >= 0),
  source text NOT NULL CHECK (source IN ('agmarknet', 'manual', 'csv_import', 'doca_pms')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (record_key, price_date)
);

CREATE TABLE IF NOT EXISTS public.egg_price_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region text NOT NULL DEFAULT 'All India',
  price_date date NOT NULL,
  source_unit text NOT NULL,
  raw_advisory_price numeric(12, 2) NOT NULL CHECK (raw_advisory_price >= 0),
  normalized_price_per_egg numeric(10, 4) NOT NULL CHECK (normalized_price_per_egg >= 0),
  actual_purchase_price_per_egg numeric(10, 4) CHECK (
    actual_purchase_price_per_egg IS NULL OR actual_purchase_price_per_egg >= 0
  ),
  source_name text NOT NULL CHECK (source_name IN ('necc_manual', 'necc_csv', 'vendor_invoice', 'doca_pms')),
  source_clarification text NOT NULL DEFAULT
    'NECC and DoCA egg rates are advisory reference prices only, not mandatory purchase prices.',
  data_status text NOT NULL CHECK (
    data_status IN ('live', 'cached', 'manual', 'stale', 'unavailable')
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

-- 3. Unified Nutrition Dataset Records & Mappings
CREATE TABLE IF NOT EXISTS public.nutrition_dataset_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  food_code text NOT NULL CHECK (char_length(trim(food_code)) BETWEEN 1 AND 40),
  normalized_food_code text GENERATED ALWAYS AS (upper(regexp_replace(trim(food_code), '\s+', '', 'g'))) STORED,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  normalized_name text NOT NULL CHECK (char_length(trim(normalized_name)) BETWEEN 1 AND 120),
  alternative_names text[] NOT NULL DEFAULT '{}',
  local_names text[] NOT NULL DEFAULT '{}',
  category text NOT NULL CHECK (
    category IN (
      'vegetable',
      'grain',
      'millet',
      'pulse',
      'dairy',
      'egg',
      'meat',
      'fish',
      'oil_fat',
      'nut_seed',
      'spice_condiment',
      'other'
    )
  ),
  state text NOT NULL CHECK (state IN ('raw', 'cooked')),
  edible_portion_basis numeric(5, 4) CHECK (
    edible_portion_basis IS NULL OR (edible_portion_basis > 0 AND edible_portion_basis <= 1)
  ),
  yield_factor_to_cooked numeric(6, 3) CHECK (
    yield_factor_to_cooked IS NULL OR (yield_factor_to_cooked > 0 AND yield_factor_to_cooked <= 20)
  ),
  protein_per_100g numeric(7, 3) CHECK (protein_per_100g IS NULL OR (protein_per_100g >= 0 AND protein_per_100g <= 100)),
  iron_per_100g numeric(7, 3) CHECK (iron_per_100g IS NULL OR (iron_per_100g >= 0 AND iron_per_100g <= 500)),
  fibre_per_100g numeric(7, 3) CHECK (fibre_per_100g IS NULL OR (fibre_per_100g >= 0 AND fibre_per_100g <= 100)),
  energy_kcal_per_100g numeric(7, 2) CHECK (energy_kcal_per_100g IS NULL OR (energy_kcal_per_100g >= 0 AND energy_kcal_per_100g <= 1000)),
  is_complementary_protein boolean NOT NULL DEFAULT false,
  source_citation text NOT NULL DEFAULT '' CHECK (char_length(source_citation) <= 240),
  source_permission text NOT NULL DEFAULT 'pending_permission' CHECK (
    source_permission IN ('pending_permission', 'authorised', 'restricted', 'internal_lab')
  ),
  verification_status text NOT NULL DEFAULT 'pending_review' CHECK (
    verification_status IN ('pending_review', 'verified', 'rejected')
  ),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 400),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_nutrition_food_code UNIQUE (normalized_food_code),
  CONSTRAINT uq_nutrition_name_state UNIQUE (normalized_name, state),
  CONSTRAINT chk_verified_requires_authorised_complete CHECK (
    verification_status <> 'verified' OR (
      source_permission IN ('authorised', 'internal_lab')
      AND char_length(trim(source_citation)) > 0
      AND edible_portion_basis IS NOT NULL
      AND protein_per_100g IS NOT NULL
      AND iron_per_100g IS NOT NULL
      AND fibre_per_100g IS NOT NULL
    )
  )
);

CREATE TABLE IF NOT EXISTS public.ingredient_nutrition_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_normalized_name text NOT NULL CHECK (char_length(trim(ingredient_normalized_name)) BETWEEN 1 AND 120),
  nutrition_record_id uuid NOT NULL REFERENCES nutrition_dataset_records(id) ON DELETE CASCADE,
  preferred_state text NOT NULL DEFAULT 'raw' CHECK (preferred_state IN ('raw', 'cooked')),
  mapped_by text NOT NULL DEFAULT 'manual' CHECK (mapped_by IN ('auto', 'manual')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  mapped_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_nutrition_mapping UNIQUE (ingredient_normalized_name)
);

-- 4. Approved Weekly Substitutions
CREATE TABLE IF NOT EXISTS public.substitution_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id text NOT NULL,
  dish_name text NOT NULL,
  original_normalized_name text NOT NULL,
  original_name text NOT NULL,
  replacement_normalized_name text NOT NULL,
  replacement_name text NOT NULL,
  original_poshan_score_snapshot numeric(6, 2) NOT NULL CHECK (original_poshan_score_snapshot BETWEEN 0 AND 100),
  alternative_poshan_score_snapshot numeric(6, 2) NOT NULL CHECK (alternative_poshan_score_snapshot BETWEEN 0 AND 100 AND alternative_poshan_score_snapshot > original_poshan_score_snapshot),
  score_delta_snapshot numeric(6, 2) NOT NULL CHECK (score_delta_snapshot > 0),
  cost_savings_pct_snapshot numeric(6, 2) NOT NULL CHECK (cost_savings_pct_snapshot > 0 AND cost_savings_pct_snapshot <= 100),
  estimated_weekly_savings_snapshot numeric(10, 2) NOT NULL CHECK (estimated_weekly_savings_snapshot > 0),
  valid_from date NOT NULL,
  valid_until date NOT NULL CHECK (valid_until >= valid_from),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reevaluation', 'superseded')),
  reevaluation_issues text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Chef Video Overrides
CREATE TABLE IF NOT EXISTS public.chef_video_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id text NOT NULL UNIQUE,
  url text NOT NULL,
  title text NOT NULL,
  attribution text NOT NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5.1 Kitchen Recipe Shares (Restricted cook-link access)
CREATE TABLE IF NOT EXISTS public.kitchen_recipe_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id text NOT NULL,
  recipe_name text NOT NULL,
  share_token text NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
  servings integer NOT NULL CHECK (servings BETWEEN 1 AND 100000),
  kitchen_ingredients jsonb NOT NULL CHECK (jsonb_typeof(kitchen_ingredients) = 'array'),
  kitchen_instructions jsonb NOT NULL CHECK (jsonb_typeof(kitchen_instructions) = 'object'),
  kitchen_video jsonb CHECK (kitchen_video IS NULL OR jsonb_typeof(kitchen_video) = 'object'),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Waste & Demand Forecasts
CREATE TABLE IF NOT EXISTS public.waste_demand_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_date date NOT NULL,
  meal_type text NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner')),
  recipe_id text NOT NULL,
  recipe_name text NOT NULL,
  servings_prepared integer not null check (servings_prepared >= 0),
  servings_consumed integer not null check (servings_consumed >= 0 and servings_consumed <= servings_prepared),
  discarded_food_kg numeric(8, 2) not null check (discarded_food_kg >= 0),
  estimated_cost_per_serving numeric(10, 2) check (estimated_cost_per_serving is null or estimated_cost_per_serving >= 0),
  attendance_count integer check (attendance_count is null or attendance_count >= 0),
  event_note text not null default '',
  notes text not null default '',
  record_source text not null default 'actual' check (record_source = 'actual'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (meal_date, meal_type, recipe_id, record_source)
);

CREATE TABLE IF NOT EXISTS public.demand_forecast_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_date date not null,
  meal_type text not null check (meal_type in ('breakfast', 'lunch', 'dinner')),
  recipe_id text not null,
  recipe_name text not null,
  predicted_consumption numeric(8, 2),
  recommended_servings integer,
  approved_servings integer not null check (approved_servings >= 1),
  buffer_pct numeric(5, 2) not null check (buffer_pct >= 0 and buffer_pct <= 30),
  expected_attendance integer check (expected_attendance is null or expected_attendance >= 0),
  historical_count integer not null default 0,
  confidence text not null check (confidence in ('insufficient', 'low', 'medium', 'high')),
  record_source text not null default 'actual' check (record_source = 'actual'),
  notes text not null default '',
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz not null default now()
);

-- Enable RLS on all Phase 9 tables
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_price_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.egg_price_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commodity_ingredient_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nutrition_dataset_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_nutrition_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.substitution_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chef_video_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitchen_recipe_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waste_demand_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.demand_forecast_plans ENABLE ROW LEVEL SECURITY;

-- Revoke anon access (defense in depth for admin tables)
REVOKE ALL ON public.admin_users FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ingredient_inventory FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.market_price_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.market_price_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.egg_price_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.commodity_ingredient_mappings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.nutrition_dataset_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ingredient_nutrition_mappings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.substitution_approvals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chef_video_overrides FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.waste_demand_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.demand_forecast_plans FROM PUBLIC, anon, authenticated;

-- Kitchen read access is exclusively through a token-specific RPC below.
REVOKE ALL ON public.kitchen_recipe_shares FROM PUBLIC, anon, authenticated;

-- Grant authenticated admin privileges
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_users TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ingredient_inventory TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.market_price_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.market_price_history TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.egg_price_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commodity_ingredient_mappings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.nutrition_dataset_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ingredient_nutrition_mappings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.substitution_approvals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.chef_video_overrides TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_recipe_shares TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.waste_demand_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.demand_forecast_plans TO authenticated;

-- RLS Policies enforcing explicit administrator membership via is_admin() / is_super_admin()
DROP POLICY IF EXISTS "Admins view own membership" ON public.admin_users;
CREATE POLICY "Admins view own membership" ON public.admin_users FOR SELECT TO authenticated USING (id = (SELECT auth.uid()) OR (SELECT private.is_super_admin()));
DROP POLICY IF EXISTS "Admins manage admin_users" ON public.admin_users;
CREATE POLICY "Admins manage admin_users" ON public.admin_users FOR ALL TO authenticated USING ((SELECT private.is_super_admin())) WITH CHECK ((SELECT private.is_super_admin()));
DROP POLICY IF EXISTS "Admins manage ingredient_inventory" ON public.ingredient_inventory;
CREATE POLICY "Admins manage ingredient_inventory" ON public.ingredient_inventory FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage market_price_records" ON public.market_price_records;
CREATE POLICY "Admins manage market_price_records" ON public.market_price_records FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage market_price_history" ON public.market_price_history;
CREATE POLICY "Admins manage market_price_history" ON public.market_price_history FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage egg_price_records" ON public.egg_price_records;
CREATE POLICY "Admins manage egg_price_records" ON public.egg_price_records FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage commodity_ingredient_mappings" ON public.commodity_ingredient_mappings;
CREATE POLICY "Admins manage commodity_ingredient_mappings" ON public.commodity_ingredient_mappings FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage nutrition_dataset_records" ON public.nutrition_dataset_records;
CREATE POLICY "Admins manage nutrition_dataset_records" ON public.nutrition_dataset_records FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage ingredient_nutrition_mappings" ON public.ingredient_nutrition_mappings;
CREATE POLICY "Admins manage ingredient_nutrition_mappings" ON public.ingredient_nutrition_mappings FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage substitution_approvals" ON public.substitution_approvals;
CREATE POLICY "Admins manage substitution_approvals" ON public.substitution_approvals FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage chef_video_overrides" ON public.chef_video_overrides;
CREATE POLICY "Admins manage chef_video_overrides" ON public.chef_video_overrides FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage waste_demand_logs" ON public.waste_demand_logs;
CREATE POLICY "Admins manage waste_demand_logs" ON public.waste_demand_logs FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Admins manage demand_forecast_plans" ON public.demand_forecast_plans;
CREATE POLICY "Admins manage demand_forecast_plans" ON public.demand_forecast_plans FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));

-- Kitchen Recipe Shares policy: Admins can manage, cooks/public with active unexpired token can read
DROP POLICY IF EXISTS "Admins manage kitchen_recipe_shares" ON public.kitchen_recipe_shares;
CREATE POLICY "Admins manage kitchen_recipe_shares" ON public.kitchen_recipe_shares FOR ALL TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "Public read active kitchen shares" ON public.kitchen_recipe_shares;
CREATE OR REPLACE FUNCTION public.get_kitchen_recipe_share(p_token text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'recipeName', s.recipe_name, 'servings', s.servings,
    'ingredients', s.kitchen_ingredients, 'instructions', s.kitchen_instructions,
    'video', s.kitchen_video, 'expiresAt', s.expires_at
  )
  FROM public.kitchen_recipe_shares s
  WHERE s.share_token = p_token AND s.is_active AND s.expires_at > now()
$$;
REVOKE EXECUTE ON FUNCTION public.get_kitchen_recipe_share(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_kitchen_recipe_share(text) TO anon, authenticated;

-- Existing Phase 1 tables: preserve published menu discovery and student INSERT;
-- replace the old authenticated-is-admin policies. No table or row is deleted.
REVOKE ALL ON public.published_meals, public.student_feedback, public.admin_alerts,
 public.safety_flags, public.corrective_actions, public.pilot_measurements, public.app_settings
 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.published_meals TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.published_meals TO authenticated;
GRANT INSERT ON public.student_feedback TO anon, authenticated;
GRANT SELECT ON public.student_feedback TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_alerts, public.safety_flags, public.corrective_actions, public.pilot_measurements TO authenticated;
GRANT SELECT, UPDATE ON public.app_settings TO authenticated;
DROP POLICY IF EXISTS "admins_insert_meals" ON public.published_meals;
CREATE POLICY "admins_insert_meals" ON public.published_meals FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_admin()) AND auth.uid() = created_by);
DROP POLICY IF EXISTS "admins_update_meals" ON public.published_meals;
CREATE POLICY "admins_update_meals" ON public.published_meals FOR UPDATE TO authenticated USING ((SELECT private.is_admin()) AND auth.uid() = created_by)
WITH CHECK ((SELECT private.is_admin()) AND auth.uid() = created_by);
DROP POLICY IF EXISTS "admins_delete_meals" ON public.published_meals;
CREATE POLICY "admins_delete_meals" ON public.published_meals FOR DELETE TO authenticated USING ((SELECT private.is_admin()) AND auth.uid() = created_by);
DROP POLICY IF EXISTS "admins_read_feedback" ON public.student_feedback;
CREATE POLICY "admins_read_feedback" ON public.student_feedback FOR SELECT TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_select_alerts" ON public.admin_alerts;
CREATE POLICY "admins_select_alerts" ON public.admin_alerts FOR SELECT TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_insert_alerts" ON public.admin_alerts;
CREATE POLICY "admins_insert_alerts" ON public.admin_alerts FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_update_alerts" ON public.admin_alerts;
CREATE POLICY "admins_update_alerts" ON public.admin_alerts FOR UPDATE TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_delete_alerts" ON public.admin_alerts;
CREATE POLICY "admins_delete_alerts" ON public.admin_alerts FOR DELETE TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_select_flags" ON public.safety_flags;
CREATE POLICY "admins_select_flags" ON public.safety_flags FOR SELECT TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_insert_flags" ON public.safety_flags;
CREATE POLICY "admins_insert_flags" ON public.safety_flags FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_update_flags" ON public.safety_flags;
CREATE POLICY "admins_update_flags" ON public.safety_flags FOR UPDATE TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_delete_flags" ON public.safety_flags;
CREATE POLICY "admins_delete_flags" ON public.safety_flags FOR DELETE TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_select_actions" ON public.corrective_actions;
CREATE POLICY "admins_select_actions" ON public.corrective_actions FOR SELECT TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_insert_actions" ON public.corrective_actions;
CREATE POLICY "admins_insert_actions" ON public.corrective_actions FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_update_actions" ON public.corrective_actions;
CREATE POLICY "admins_update_actions" ON public.corrective_actions FOR UPDATE TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_delete_actions" ON public.corrective_actions;
CREATE POLICY "admins_delete_actions" ON public.corrective_actions FOR DELETE TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_select_measurements" ON public.pilot_measurements;
CREATE POLICY "admins_select_measurements" ON public.pilot_measurements FOR SELECT TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_insert_measurements" ON public.pilot_measurements;
CREATE POLICY "admins_insert_measurements" ON public.pilot_measurements FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_update_measurements" ON public.pilot_measurements;
CREATE POLICY "admins_update_measurements" ON public.pilot_measurements FOR UPDATE TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_delete_measurements" ON public.pilot_measurements;
CREATE POLICY "admins_delete_measurements" ON public.pilot_measurements FOR DELETE TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_select_settings" ON public.app_settings;
CREATE POLICY "admins_select_settings" ON public.app_settings FOR SELECT TO authenticated USING ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "admins_update_settings" ON public.app_settings;
CREATE POLICY "admins_update_settings" ON public.app_settings FOR UPDATE TO authenticated USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
DROP POLICY IF EXISTS "students_submit_feedback" ON public.student_feedback;
CREATE POLICY "students_submit_feedback" ON public.student_feedback
FOR INSERT TO anon, authenticated WITH CHECK (
 NOT is_demo
 AND meal_id IN (SELECT id FROM public.published_meals WHERE is_open AND NOT is_demo)
 AND taste BETWEEN 1 AND 5 AND food_quality BETWEEN 1 AND 5 AND quantity BETWEEN 1 AND 5 AND variety BETWEEN 1 AND 5
 AND char_length(suggestion) <= 1000 AND device_hash <> ''
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_ingredient_inventory_norm ON public.ingredient_inventory (normalized_name);
CREATE INDEX IF NOT EXISTS idx_market_price_records_lookup ON public.market_price_records (state, district, market, commodity, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_market_price_history_key_date ON public.market_price_history (record_key, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_egg_price_records_date ON public.egg_price_records (region, price_date DESC);
CREATE INDEX IF NOT EXISTS idx_nutrition_records_category ON public.nutrition_dataset_records (category, state);
CREATE INDEX IF NOT EXISTS idx_substitution_approvals_recipe ON public.substitution_approvals (recipe_id, status);
CREATE INDEX IF NOT EXISTS idx_waste_demand_logs_date ON public.waste_demand_logs (meal_date, meal_type);
CREATE INDEX IF NOT EXISTS idx_kitchen_recipe_shares_token ON public.kitchen_recipe_shares (share_token);

COMMIT;
