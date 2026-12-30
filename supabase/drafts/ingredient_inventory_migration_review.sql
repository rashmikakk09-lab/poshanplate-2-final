/*
 * DRAFT MIGRATION — FOR REVIEW ONLY.
 * DO NOT EXECUTE OR MOVE INTO supabase/migrations/ UNTIL APPROVED.
 *
 * Proposed shared Supabase schema for Round 3 Module 1:
 * Ingredient Prices & Inventory Management.
 *
 * Design decisions:
 * - Canteen actual purchase prices (purchase_price_per_kg) are stored separately
 *   from AGMARKNET wholesale reference prices (market_ref_price_per_kg).
 * - Nutritional values are intentionally omitted / marked pending_verification
 *   until audited lab/IFCT data is provided.
 * - Allergen info defaults to 'Pending verification' — no unverified allergen-free claims.
 * - Administrator-only access (authenticated role); anon has no privileges.
 */

CREATE TABLE IF NOT EXISTS ingredient_inventory (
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
  previous_price_per_kg numeric(10, 2) CHECK (previous_price_per_kg IS NULL OR previous_price_per_kg >= 0),
  stock_kg numeric(10, 2) NOT NULL DEFAULT 0 CHECK (stock_kg >= 0),
  weekly_required_kg numeric(10, 2) NOT NULL DEFAULT 0 CHECK (weekly_required_kg >= 0),
  allergen_info text NOT NULL DEFAULT 'Pending verification' CHECK (char_length(allergen_info) <= 120),
  data_source text NOT NULL DEFAULT 'manual' CHECK (data_source IN ('sample', 'manual', 'cached', 'live')),
  nutrition_status text NOT NULL DEFAULT 'pending_verification' CHECK (
    nutrition_status IN ('pending_verification', 'verified')
  ),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 300),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_at_least_one_price CHECK (
    purchase_price_per_kg IS NOT NULL OR market_ref_price_per_kg IS NOT NULL
  )
);

ALTER TABLE ingredient_inventory ENABLE ROW LEVEL SECURITY;

-- Defence in depth: revoke all anon access
REVOKE ALL ON ingredient_inventory FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ingredient_inventory TO authenticated;

DROP POLICY IF EXISTS "admins_select_ingredients" ON ingredient_inventory;
CREATE POLICY "admins_select_ingredients" ON ingredient_inventory
FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_insert_ingredients" ON ingredient_inventory;
CREATE POLICY "admins_insert_ingredients" ON ingredient_inventory
FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "admins_update_ingredients" ON ingredient_inventory;
CREATE POLICY "admins_update_ingredients" ON ingredient_inventory
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "admins_delete_ingredients" ON ingredient_inventory;
CREATE POLICY "admins_delete_ingredients" ON ingredient_inventory
FOR DELETE TO authenticated USING (true);

CREATE INDEX IF NOT EXISTS idx_ingredient_inventory_source ON ingredient_inventory (data_source);
CREATE INDEX IF NOT EXISTS idx_ingredient_inventory_category ON ingredient_inventory (category);
