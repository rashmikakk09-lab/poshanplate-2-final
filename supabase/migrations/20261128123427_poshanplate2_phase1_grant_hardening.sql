/*
# Harden role grants — revoke anon privileges on admin-only tables

1. Summary
Supabase grants broad default privileges on new tables. Row Level Security
already blocks anonymous access (no anon policies exist on these tables),
but this migration also removes the table-level grants so the anon role
holds no privileges at all on administrator data — defence in depth.

2. Security changes
- REVOKE all privileges from `anon` on: admin_alerts, safety_flags,
  corrective_actions, pilot_measurements, app_settings.
- On `student_feedback`, anon keeps INSERT only (SELECT/UPDATE/DELETE
  revoked) — students submit feedback but can never read other students'
  responses or tamper with rows.
- On `published_meals`, anon keeps SELECT only (INSERT/UPDATE/DELETE
  revoked) — students read published menus but cannot modify them.
- `service_role` retains full access for server-side processing.
*/

REVOKE ALL ON admin_alerts FROM anon;
REVOKE ALL ON safety_flags FROM anon;
REVOKE ALL ON corrective_actions FROM anon;
REVOKE ALL ON pilot_measurements FROM anon;
REVOKE ALL ON app_settings FROM anon;

REVOKE SELECT, UPDATE, DELETE ON student_feedback FROM anon;

REVOKE INSERT, UPDATE, DELETE ON published_meals FROM anon;
