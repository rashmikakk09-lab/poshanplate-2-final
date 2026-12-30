# PoshanPlate 2.0 — Making Every Canteen Plate Count

Team ThinkMates · Alliance University · Built for PROTATVA-26 at RV Institute of Technology and Management.

PoshanPlate 2.0 upgrades the original prototype into a full institutional nutrition management app:

1. **Poshan Score Engine** (preserved from the prototype, Poshan Score v3) — protein/iron/fibre scoring, uncertainty ranges, cost-conscious swaps, menu optimiser, 18-scenario sensitivity analysis.
2. **Community Recipe Bank** — regional alternatives with costs, scores, preparation steps; cook credits and videos added only with real consent.
3. **PoshanVoice** — QR-based anonymous student feedback, live admin dashboard, threshold alerts, safety flags, Nutrition–Acceptance Matrix, corrective actions.
4. **Pilot impact dashboard** — manual baseline vs post-improvement measurements, waste per serving, CSV export.

## One-time setup

1. **Create the administrator account.** Open your Supabase project dashboard → Authentication → Users → "Add user". Use email/password with email confirmation off. There is deliberately no public sign-up: only accounts created here can open the PoshanVoice portal.
2. **Deploy the app.** Use Bolt hosting (Publish). The QR codes embed the deployed URL automatically, so they are scannable from any phone once published.

## Demo mode

Press the **Demo** button in the header. It publishes a demo lunch meal (`demo-lunch-001`) and seeds 19 simulated responses (5 dissatisfied). Scan the demo QR with a phone and submit a dissatisfied response — totals become 20 responses / 6 dissatisfied = 30%, and the alert fires automatically. **Reset demo responses** clears the simulated feedback.

## Technical notes for judges

- **Poshan Score v3** is transcribed exactly from the prototype: sub-score = min(nutrient ÷ target, 1) × 100; protein × 0.83 when no complementary protein; Score = 0.70 × weighted mean + 0.30 × lowest. Confidence A/B/C gives ±5/15/25% uncertainty; a swap is "confirmed" only when the replacement's Low exceeds the original's High; the optimiser respects max swaps, cost budget, same meal role, one use per recipe, and does not recommend gains under 3 points.
- **Database** (Supabase): `published_meals`, `student_feedback`, `admin_alerts`, `safety_flags`, `corrective_actions`, `pilot_measurements`, `app_settings`. All under RLS.
- **Server-side integrity**: a unique index enforces one response per device per meal; a trigger enforces a 30-second rate limit; a trigger creates safety flags immediately on serious complaints and fires dissatisfaction alerts only when both configured thresholds are met and no unresolved alert exists. Students (anon role) can only insert validated feedback and read published menus — all admin tables are authenticated-only.
- **Real-time**: the admin dashboard subscribes to database changes, so feedback from any phone updates it automatically. Anonymous duplicate prevention is best-effort per device (clearing storage or switching devices bypasses it) — this limitation is shown in the UI.

## What is modelled vs measured

All dish nutrition values, costs and climate indices are modelled estimates, not measurements. The 4–6 week pilot has not been conducted; the pilot dashboard starts empty by design.
