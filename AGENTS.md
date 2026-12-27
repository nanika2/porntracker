# Afterlog — Agent & Contributor Instructions

## Project purpose
Afterlog is a private personal media catalogue, canonical performer metadata archive, viewing journal, and session-weighted analytics app. Every record and screenshot is scoped to the authenticated user.

## Active stack and architecture
- **Frontend**: React 18, TypeScript (strict), Vite, Recharts, Lucide icons, lazy-loaded Three.js + React Three Fiber (`@react-three/fiber` v8) + Drei (`@react-three/drei` v9).
- **Backend / data**: **Supabase Auth, Postgres (with RLS), and private Supabase Storage** (`src/supabase.ts`, `src/services.ts`, `supabase/migrations/`).
- **Serverless endpoint**: Vercel function `api/screenshots.ts` for authenticated private JPEG screenshot uploads.
- **Metadata scraper**: Standalone stdlib-only Python module in `backend/scraper/` (`schemas.py`, `normalizer.py`, `parser.py`, `performer_matcher.py`, `search_index.py`, `babepedia.py`, `api_server.py`, `cli.py`, `tests/`).
- **Legacy files**: `firebase.json`, `firestore.rules`, `storage.rules`, `functions/`, and `afterlog-copilot-kit/` are leftover Firebase artifacts not used by the active app. Do not wire new features to them.

## Key product & data rules
- Keep all Postgres queries and mutations protected by RLS (`user_id = auth.uid()`) and `security invoker` RPCs.
- Never put `SUPABASE_SERVICE_ROLE_KEY` or other secrets in frontend code, `VITE_*` variables, or source control.
- **Counting model**: Counts are **per viewing session**. Each session linked to a scene adds +1 watched count to the scene and every unique credited performer; `masturbated: true` adds +1 logged activity to both. Keep appearance-weighted and unique-performer statistics strictly separate.
- **Performer metadata**: Store explicitly published non-explicit text metadata only (no adult photos/videos). Male profiles use the concise subset (`name`, `ethnicity`, `nationality`, explicitly published length). Missing values remain `null`; never fabricate or impute values.
- **Manual overrides**: User edits must be recorded in `manual_overrides` / `field_sources` (`method: "manual"`) so future scrapes never overwrite corrections.
- **Categorical vs. numerical**: Never convert categorical labels (`Small`/`Medium`/`Large`, cup letters) into arbitrary numbers for averages.
- **Scraper ethics & security**: Respect `robots.txt`, rate limits, and HTTPS/public-DNS SSRF checks. Never bypass auth, CAPTCHAs, paywalls, or bot protections; fall back to local TF-IDF text index or pasted text.
- **3D model**: Keep `BodyModel3D.tsx` lazy-loaded, on-demand (`frameloop="demand"`), low-poly, and honest about measured vs. neutral placeholder dimensions.
- **AI hooks**: `ai_suggestions` is schema-only in MVP. Do not estimate body measurements from images or invent missing values.

## Verification commands
- `npm run build` (root)
- `python3 -m unittest discover -s backend/scraper/tests -t . -v`
- Confirm destructive actions in the UI and handle partial failures gracefully.
