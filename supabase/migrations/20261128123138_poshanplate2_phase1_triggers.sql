/*
# PoshanVoice — duplicate protection, rate limiting, auto alerts and safety flags

1. Summary
Server-side guarantees for the student feedback flow, so no client can
bypass the rules by calling the database directly.

2. Changes
- Unique index on `student_feedback (meal_id, device_hash)`: one response
  per device per meal, enforced by the database itself.
- BEFORE INSERT trigger `enforce_feedback_rate`: rejects a second submit
  from the same device within 30 seconds (rate limiting).
- AFTER INSERT trigger `handle_feedback_created`:
  - Inserts a `safety_flags` row immediately when `safety_concern` is true,
    for human review (the system does not verify food safety itself).
  - Otherwise evaluates the alert thresholds from `app_settings`
    ('alert_thresholds': min_responses, dissatisfied_pct). A respondent is
    dissatisfied when the mean of the four category ratings is below 3.
    When BOTH thresholds are met and no unresolved alert exists for the
    meal, one `admin_alerts` row is created. The unresolved-check prevents
    duplicate alerts for the same ongoing issue.

3. Security
- Both functions are SECURITY DEFINER with a fixed search_path so they can
  aggregate across feedback rows the anon role cannot read.
- EXECUTE is revoked from PUBLIC and anon; the functions are only reachable
  through the triggers.
*/

CREATE UNIQUE INDEX IF NOT EXISTS idx_feedback_device_unique
ON student_feedback (meal_id, device_hash);

CREATE OR REPLACE FUNCTION enforce_feedback_rate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  window_seconds int := 30;
BEGIN
  IF EXISTS (
    SELECT 1 FROM student_feedback
    WHERE meal_id = NEW.meal_id
      AND device_hash = NEW.device_hash
      AND created_at > now() - make_interval(secs => window_seconds)
  ) THEN
    RAISE EXCEPTION 'rate_limited: one response per device per meal every % seconds', window_seconds
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION handle_feedback_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  min_responses int;
  min_pct numeric;
  total int;
  dissatisfied int;
  pct numeric;
  is_demo_row boolean;
BEGIN
  SELECT pm.is_demo INTO is_demo_row FROM published_meals pm WHERE pm.id = NEW.meal_id;

  -- serious food safety complaints: immediate human review, no thresholds
  IF NEW.safety_concern THEN
    INSERT INTO safety_flags (meal_id, feedback_id, note, is_demo)
    VALUES (NEW.meal_id, NEW.id, COALESCE(NULLIF(NEW.suggestion, ''), 'Serious food safety concern reported by a student.'), COALESCE(is_demo_row, false));
  END IF;

  SELECT (value->>'min_responses')::int, (value->>'dissatisfied_pct')::numeric
  INTO min_responses, min_pct
  FROM app_settings WHERE key = 'alert_thresholds';
  IF min_responses IS NULL THEN
    min_responses := 20;
    min_pct := 30;
  END IF;

  SELECT count(*), count(*) FILTER (WHERE (taste + food_quality + quantity + variety) < 12.0)
  INTO total, dissatisfied
  FROM student_feedback
  WHERE meal_id = NEW.meal_id;

  IF total = 0 THEN
    RETURN NEW;
  END IF;
  pct := dissatisfied * 100.0 / total;

  IF total >= min_responses AND pct >= min_pct THEN
    IF NOT EXISTS (
      SELECT 1 FROM admin_alerts
      WHERE meal_id = NEW.meal_id AND resolved = false
    ) THEN
      INSERT INTO admin_alerts (meal_id, total_responses, dissatisfied_count, dissatisfied_pct, threshold_snapshot, is_demo)
      VALUES (NEW.meal_id, total, dissatisfied, pct,
              jsonb_build_object('min_responses', min_responses, 'dissatisfied_pct', min_pct),
              COALESCE(is_demo_row, false));
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_feedback_rate ON student_feedback;
CREATE TRIGGER trg_feedback_rate
BEFORE INSERT ON student_feedback
FOR EACH ROW EXECUTE FUNCTION enforce_feedback_rate();

DROP TRIGGER IF EXISTS trg_feedback_created ON student_feedback;
CREATE TRIGGER trg_feedback_created
AFTER INSERT ON student_feedback
FOR EACH ROW EXECUTE FUNCTION handle_feedback_created();

REVOKE EXECUTE ON FUNCTION enforce_feedback_rate() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION handle_feedback_created() FROM PUBLIC, anon, authenticated;
