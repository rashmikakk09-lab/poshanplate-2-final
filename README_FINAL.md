# PoshanPlate 2.0 — Final reviewed source

This archive is a feature-frozen, reviewed candidate based on the latest exported AI Studio project. The original design, Poshan Score v3 formula, recipes, and demonstration scenarios were retained.

## Run locally

1. Install Node.js 22 (or a compatible recent Node.js version).
2. Extract the archive. Run `npm ci`.
3. For an offline/local demonstration, leave Supabase variables unset and run `npm run dev`.
4. For the existing deployed Supabase project, configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the hosting environment or a private `.env.local`. Never place a service-role key or data.gov.in API key in client-side VITE variables.
5. For a production build, run `npm run build`. Deploy the generated `dist/` directory with your existing hosting configuration.

## Existing Supabase project

The owner's Phase 9 migration was already executed. Do not rerun historical drafts or reset the database. SQL files under supabase/drafts are reference/review material, not deployment instructions. The personalized apply SQL was removed from public assets. No live database actions or deployments were performed during this review.

## What was corrected

- Type checking and explicit administrator membership checks using the existing public.is_admin() RPC. No administrative network call is awaited inside the Supabase auth callback.
- Ingredient inventory remote persistence and demo-write rejection.
- Shared market price reads across administrative views; explicit DoCA import in Ingredients → Market & Egg Prices. The write payloads match the deployed UUID schema; the import preserves existing rows, including purchased egg rates. 382 commodity records + 6 egg records, with matching commodity history. Bundled historical reference prices remain available when the shared table is empty. Import is idempotent, but writes to different tables are separate requests, not one transaction; retry if a request fails.
- Kitchen recipe links with expiring tokens, exposing only the shared recipe, quantities, instructions and reference video. Administrators can publish from the recipe sharing dialog; anonymous cooks must use the published link. Original public video-only links remain available. Substituted recipe instructions need review before a full kitchen share can be published.
- Market write errors surfaced instead of silently falling back to local storage, and correction of DoCA egg source attribution.

## Verification

TypeScript: pass; Vitest: 124/124 tests, 14 files; production build: pass; lint: 0 errors, one pre-existing React Fast Refresh warning. The build also reports a large JavaScript chunk warning. New regression tests exercise schema-aligned writes, idempotent import intent, no unrelated bulk uploads, and error propagation using a simulated Supabase client.

## Important limitations / final live smoke test

- Real browser verification remains required: sign in with authorized admin, verify an unauthorized account cannot open administration, sync DoCA records once and again (no duplicates), edit a test purchase rate and reload, publish a kitchen recipe and open it in a private window, test QR feedback, and check English microphone capture/audio response. No live Supabase or physical microphone tests were run in the review environment.
- DoCA prices are dated official references, not a live feed. Optional server-side market proxy requires configuration. No automatic market refresh is enabled.
- IFCT 2017 data permission remains pending; no verified IFCT records are embedded. Modelled nutrition values are labelled accordingly.
- Nutrition dataset/mappings, substitution approvals, video overrides and waste/demand records still use browser-local storage. Existing PoshanVoice data and the two newly wired repositories use Supabase when configured. Shared operation beyond those two repositories is not claimed. Custom commodity aliases are not columns in the deployed mapping schema; built-in aliases are restored by exact mapping on read.
- Measured pilot results remain absent. Demo records must not be presented as real measurements.
