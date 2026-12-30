-- DRAFT FOR REVIEW ONLY — DO NOT EXECUTE AUTOMATICALLY
-- Module 5: Smart Waste & Demand Tracker shared storage proposal.
-- Stored outside supabase/migrations/ so it is never applied until reviewed.

create table if not exists public.waste_demand_logs (
  id uuid primary key default gen_random_uuid(),
  meal_date date not null,
  meal_type text not null check (meal_type in ('breakfast', 'lunch', 'dinner')),
  recipe_id text not null,
  recipe_name text not null,
  servings_prepared integer not null check (servings_prepared >= 0),
  servings_consumed integer not null check (servings_consumed >= 0 and servings_consumed <= servings_prepared),
  discarded_food_kg numeric(8, 2) not null check (discarded_food_kg >= 0),
  estimated_cost_per_serving numeric(10, 2) check (estimated_cost_per_serving is null or estimated_cost_per_serving >= 0),
  attendance_count integer check (attendance_count is null or attendance_count >= 0),
  event_note text not null default '',
  notes text not null default '',
  record_source text not null default 'actual' check (record_source in ('actual', 'sample')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (meal_date, meal_type, recipe_id, record_source)
);

create table if not exists public.demand_forecast_plans (
  id uuid primary key default gen_random_uuid(),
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
  record_source text not null default 'actual' check (record_source in ('actual', 'sample')),
  notes text not null default '',
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz not null default now()
);

alter table public.waste_demand_logs enable row level security;
alter table public.demand_forecast_plans enable row level security;

-- Admin-only access matching existing PoshanPlate admin authentication model.
create policy "Admins manage waste_demand_logs"
  on public.waste_demand_logs
  for all
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy "Admins manage demand_forecast_plans"
  on public.demand_forecast_plans
  for all
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');
