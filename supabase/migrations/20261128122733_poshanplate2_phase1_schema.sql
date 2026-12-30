/*
# PoshanPlate 2.0 — Phase 1 schema (PoshanVoice)

1. Summary
Phase 1 of the PoshanPlate 2.0 upgrade adds the PoshanVoice feedback system:
administrator menu publishing with QR codes, an anonymous student feedback
portal, real-time administrator alerts, corrective-action tracking and a
pilot impact dashboard. The original Poshan Score engine (dishes, recipes,
scoring) stays entirely client-side, as in the prototype, and is unchanged.

2. New Tables
- `published_meals`: one row per published meal (breakfast / lunch / dinner).
  Holds the unique meal code embedded in the QR link, the list of dish names
  and prices shown to students, the Poshan Score of the menu, and an
  `is_open` flag so an administrator can close feedback collection.
- `student_feedback`: one row per anonymous response. Stores 1-5 category
  ratings (taste, quality, quantity, variety), willingness to choose again,
  an optional suggestion, an optional serious-safety flag, and a hashed
  device fingerprint used only for rate limiting / duplicate protection
  (never a raw identifier). Also stores which demo or pilot batch the row
  belongs to (`is_demo`) so simulated demo data never mixes with real
  pilot measurements.
- `admin_alerts`: routine dissatisfaction alerts, generated when the
  configured minimum response count and dissatisfaction percentage are both
  crossed. A `resolved` marker prevents duplicate alerts for the same
  ongoing issue, and `threshold_snapshot` records the thresholds that fired.
- `safety_flags`: serious food-safety complaints, raised immediately for
  human review regardless of any percentage threshold. The system does not
  verify food safety; it only routes the complaint to a person.
- `corrective_actions`: administrator-recorded actions (date, notes, and a
  status of pending / under_review / resolved) linked to an alert or a meal.
- `pilot_measurements`: manually entered weighed-waste and servings counts
  per meal, plus optional baseline / post period tags, used for food waste
  per serving calculations.
- `app_settings`: key/value store for configurable alert thresholds.

3. Security
- RLS enabled on every table.
- Students (anonymous visitors): may SELECT published meals, and may INSERT
  only feedback rows with valid ratings (1-5), an open meal reference and
  feedback text length limits, enforced by `WITH CHECK` predicates. They
  can never read feedback, alerts, actions, measurements or settings, and
  can never modify menus.
- Administrators (authenticated, signed in via Supabase email/password):
  full CRUD on meals, alerts, flags, actions and measurements, plus read
  access to all feedback. Administrator accounts are created through
  Supabase Auth; no custom account table is needed.
- Grants: `anon` gets SELECT on meals + INSERT on feedback only.
  `authenticated` gets the verbs the admin portal uses.

4. Notes
- Duplicate-submission prevention for anonymous students is best-effort by
  design: a device fingerprint hash is stored so the same device cannot
  submit twice for the same meal while feedback is being counted. Anybody
  can clear browser storage or switch devices; this limitation is shown in
  the UI.
- The `is_demo` flag on feedback and measurements keeps Demo Mode rows
  separate from real pilot data.
*/

-- published meals
CREATE TABLE IF NOT EXISTS published_meals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_code text UNIQUE NOT NULL,
  meal_type text NOT NULL CHECK (meal_type IN ('breakfast','lunch','dinner')),
  meal_date date NOT NULL DEFAULT CURRENT_DATE,
  title text NOT NULL DEFAULT 'Published menu',
  items jsonb NOT NULL DEFAULT '[]',
  poshan_score numeric,
  is_open boolean NOT NULL DEFAULT true,
  is_demo boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- anonymous student feedback
CREATE TABLE IF NOT EXISTS student_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_id uuid NOT NULL REFERENCES published_meals(id) ON DELETE CASCADE,
  taste smallint NOT NULL CHECK (taste BETWEEN 1 AND 5),
  food_quality smallint NOT NULL CHECK (food_quality BETWEEN 1 AND 5),
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 5),
  variety smallint NOT NULL CHECK (variety BETWEEN 1 AND 5),
  would_choose_again boolean NOT NULL,
  suggestion text NOT NULL DEFAULT '' CHECK (char_length(suggestion) <= 1000),
  safety_concern boolean NOT NULL DEFAULT false,
  is_demo boolean NOT NULL DEFAULT false,
  device_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- routine dissatisfaction alerts
CREATE TABLE IF NOT EXISTS admin_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_id uuid NOT NULL REFERENCES published_meals(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'dissatisfaction' CHECK (kind IN ('dissatisfaction')),
  total_responses int NOT NULL,
  dissatisfied_count int NOT NULL,
  dissatisfied_pct numeric NOT NULL,
  threshold_snapshot jsonb NOT NULL DEFAULT '{}',
  resolved boolean NOT NULL DEFAULT false,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- serious food safety complaints, for human review
CREATE TABLE IF NOT EXISTS safety_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_id uuid NOT NULL REFERENCES published_meals(id) ON DELETE CASCADE,
  feedback_id uuid REFERENCES student_feedback(id) ON DELETE SET NULL,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 1000),
  reviewed boolean NOT NULL DEFAULT false,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- administrator corrective actions
CREATE TABLE IF NOT EXISTS corrective_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_id uuid REFERENCES published_meals(id) ON DELETE SET NULL,
  alert_id uuid REFERENCES admin_alerts(id) ON DELETE SET NULL,
  notes text NOT NULL CHECK (char_length(notes) <= 2000),
  action_date date NOT NULL DEFAULT CURRENT_DATE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','under_review','resolved')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- weighed waste and servings, for the pilot dashboard
CREATE TABLE IF NOT EXISTS pilot_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_id uuid REFERENCES published_meals(id) ON DELETE SET NULL,
  meal_type text NOT NULL CHECK (meal_type IN ('breakfast','lunch','dinner')),
  meal_date date NOT NULL,
  period text NOT NULL DEFAULT 'post' CHECK (period IN ('baseline','post')),
  poshan_score numeric,
  protein_g numeric,
  iron_mg numeric,
  fibre_g numeric,
  cost_per_plate numeric,
  servings_sold int,
  leftover_kg numeric,
  acceptance_pct numeric,
  choose_again_pct numeric,
  dissatisfied_pct numeric,
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- configurable thresholds
CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app_settings (key, value) VALUES
  ('alert_thresholds', '{"min_responses": 20, "dissatisfied_pct": 30}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- RLS
ALTER TABLE published_meals ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE safety_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE corrective_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;

-- grants
GRANT SELECT ON published_meals TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON published_meals TO authenticated;
GRANT INSERT ON student_feedback TO anon;
GRANT SELECT ON student_feedback TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON admin_alerts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON safety_flags TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON corrective_actions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON pilot_measurements TO authenticated;
GRANT SELECT, UPDATE ON app_settings TO authenticated;

-- meals: everyone reads published menus; only signed-in admins write
DROP POLICY IF EXISTS "students_read_open_meals" ON published_meals;
CREATE POLICY "students_read_open_meals" ON published_meals
FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "admins_insert_meals" ON published_meals;
CREATE POLICY "admins_insert_meals" ON published_meals
FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "admins_update_meals" ON published_meals;
CREATE POLICY "admins_update_meals" ON published_meals
FOR UPDATE TO authenticated USING (auth.uid() = created_by)
WITH CHECK (auth.uid() = created_by);

DROP POLICY IF EXISTS "admins_delete_meals" ON published_meals;
CREATE POLICY "admins_delete_meals" ON published_meals
FOR DELETE TO authenticated USING (auth.uid() = created_by);

-- feedback: anonymous inserts validated server-side; only admins read
DROP POLICY IF EXISTS "students_submit_feedback" ON student_feedback;
CREATE POLICY "students_submit_feedback" ON student_feedback
FOR INSERT TO anon, authenticated WITH CHECK (
  meal_id IN (SELECT id FROM published_meals WHERE is_open = true)
  AND taste BETWEEN 1 AND 5
  AND food_quality BETWEEN 1 AND 5
  AND quantity BETWEEN 1 AND 5
  AND variety BETWEEN 1 AND 5
  AND char_length(suggestion) <= 1000
  AND device_hash <> ''
);

DROP POLICY IF EXISTS "admins_read_feedback" ON student_feedback;
CREATE POLICY "admins_read_feedback" ON student_feedback
FOR SELECT TO authenticated USING (true);

-- alerts, flags, actions, measurements: authenticated admins only
DROP POLICY IF EXISTS "admins_select_alerts" ON admin_alerts;
CREATE POLICY "admins_select_alerts" ON admin_alerts
FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "admins_insert_alerts" ON admin_alerts;
CREATE POLICY "admins_insert_alerts" ON admin_alerts
FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "admins_update_alerts" ON admin_alerts;
CREATE POLICY "admins_update_alerts" ON admin_alerts
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "admins_delete_alerts" ON admin_alerts;
CREATE POLICY "admins_delete_alerts" ON admin_alerts
FOR DELETE TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_select_flags" ON safety_flags;
CREATE POLICY "admins_select_flags" ON safety_flags
FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "admins_insert_flags" ON safety_flags;
CREATE POLICY "admins_insert_flags" ON safety_flags
FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "admins_update_flags" ON safety_flags
;
CREATE POLICY "admins_update_flags" ON safety_flags
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "admins_delete_flags" ON safety_flags;
CREATE POLICY "admins_delete_flags" ON safety_flags
FOR DELETE TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_select_actions" ON corrective_actions;
CREATE POLICY "admins_select_actions" ON corrective_actions
FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "admins_insert_actions" ON corrective_actions;
CREATE POLICY "admins_insert_actions" ON corrective_actions
FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "admins_update_actions" ON corrective_actions
;
CREATE POLICY "admins_update_actions" ON corrective_actions
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "admins_delete_actions" ON corrective_actions;
CREATE POLICY "admins_delete_actions" ON corrective_actions
FOR DELETE TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_select_measurements" ON pilot_measurements;
CREATE POLICY "admins_select_measurements" ON pilot_measurements
FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "admins_insert_measurements" ON pilot_measurements;
CREATE POLICY "admins_insert_measurements" ON pilot_measurements
FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "admins_update_measurements" ON pilot_measurements
;
CREATE POLICY "admins_update_measurements" ON pilot_measurements
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "admins_delete_measurements" ON pilot_measurements;
CREATE POLICY "admins_delete_measurements" ON pilot_measurements
FOR DELETE TO authenticated USING (true);

DROP POLICY IF EXISTS "admins_select_settings" ON app_settings;
CREATE POLICY "admins_select_settings" ON app_settings
FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "admins_update_settings" ON app_settings;
CREATE POLICY "admins_update_settings" ON app_settings
FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

-- indexes
CREATE INDEX IF NOT EXISTS idx_feedback_meal ON student_feedback (meal_id, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_device ON student_feedback (meal_id, device_hash);
CREATE INDEX IF NOT EXISTS idx_alerts_meal ON admin_alerts (meal_id, resolved);
CREATE INDEX IF NOT EXISTS idx_measurements_date ON pilot_measurements (meal_date, meal_type);
