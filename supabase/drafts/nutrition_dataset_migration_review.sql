/*
 * DRAFT MIGRATION — FOR REVIEW ONLY.
 * DO NOT EXECUTE OR MOVE INTO supabase/migrations/ UNTIL APPROVED.
 *
 * Proposed shared Supabase schema for Phase 8A:
 * Unified Nutrition Dataset Infrastructure.
 *
 * Design & honesty decisions:
 * - Zero embedded ICMR-NIN IFCT 2017 records (product-use permission pending).
 * - Ships with NO seed INSERT statements.
 * - Missing nutrient values remain SQL NULL — never coerced to 0.
 * - Raw and cooked composition states are strictly separated via `state`
 *   with a UNIQUE (normalized_name, state) constraint and optional documented
 *   `yield_factor_to_cooked` (> 0).
 * - Licensing (`source_permission`) and verification (`verification_status`)
 *   are stored separately and enforced via CHECK constraint so no record can
 *   be marked `verified` while permission is pending/restricted or while
 *   citation / edible portion / core nutrients are missing.
 * - Allergen verification and culinary compatibility remain strictly separate
 *   from this table.
 * - Administrator-only access (`authenticated` role); `anon` has no privileges.
 */

CREATE TABLE IF NOT EXISTS nutrition_dataset_records (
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

CREATE TABLE IF NOT EXISTS ingredient_nutrition_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_normalized_name text NOT NULL CHECK (char_length(trim(ingredient_normalized_name)) BETWEEN 1 AND 120),
  nutrition_record_id uuid NOT NULL REFERENCES nutrition_dataset_records(id) ON DELETE CASCADE,
  preferred_state text NOT NULL DEFAULT 'raw' CHECK (preferred_state IN ('raw', 'cooked')),
  mapped_by text NOT NULL DEFAULT 'manual' CHECK (mapped_by IN ('auto', 'manual')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  mapped_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_nutrition_mapping UNIQUE (ingredient_normalized_name)
);

ALTER TABLE nutrition_dataset_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingredient_nutrition_mappings ENABLE ROW LEVEL SECURITY;

-- Defence in depth: revoke all anon access
REVOKE ALL ON nutrition_dataset_records FROM anon;
REVOKE ALL ON ingredient_nutrition_mappings FROM anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON nutrition_dataset_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ingredient_nutrition_mappings TO authenticated;

-- nutrition_dataset_records policies
DROP POLICY IF EXISTS "admins_select_nutrition_records" ON nutrition_dataset_records;
CREATE POLICY "admins_select_nutrition_records" ON nutrition_dataset_records
FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_insert_nutrition_records" ON nutrition_dataset_records;
CREATE POLICY "admins_insert_nutrition_records" ON nutrition_dataset_records
FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "admins_update_nutrition_records" ON nutrition_dataset_records;
CREATE POLICY "admins_update_nutrition_records" ON nutrition_dataset_records
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "admins_delete_nutrition_records" ON nutrition_dataset_records;
CREATE POLICY "admins_delete_nutrition_records" ON nutrition_dataset_records
FOR DELETE TO authenticated USING (true);

-- ingredient_nutrition_mappings policies
DROP POLICY IF EXISTS "admins_select_nutrition_mappings" ON ingredient_nutrition_mappings;
CREATE POLICY "admins_select_nutrition_mappings" ON ingredient_nutrition_mappings
FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_insert_nutrition_mappings" ON ingredient_nutrition_mappings;
CREATE POLICY "admins_insert_nutrition_mappings" ON ingredient_nutrition_mappings
FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "admins_update_nutrition_mappings" ON ingredient_nutrition_mappings;
CREATE POLICY "admins_update_nutrition_mappings" ON ingredient_nutrition_mappings
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "admins_delete_nutrition_mappings" ON ingredient_nutrition_mappings;
CREATE POLICY "admins_delete_nutrition_mappings" ON ingredient_nutrition_mappings
FOR DELETE TO authenticated USING (true);

CREATE INDEX IF NOT EXISTS idx_nutrition_records_category ON nutrition_dataset_records (category);
CREATE INDEX IF NOT EXISTS idx_nutrition_records_state ON nutrition_dataset_records (state);
CREATE INDEX IF NOT EXISTS idx_nutrition_records_permission_status
  ON nutrition_dataset_records (source_permission, verification_status);
CREATE INDEX IF NOT EXISTS idx_nutrition_mappings_record_id
  ON ingredient_nutrition_mappings (nutrition_record_id);
