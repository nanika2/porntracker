# Afterlog

A private personal media catalogue, performer metadata archive, viewing journal, and session-weighted analytics app built with **React 18**, **TypeScript**, **Vite**, **Supabase Auth + Postgres + Private Storage**, **Vercel**, and a standalone **Python metadata scraper**.

## Architecture Overview

- **Frontend (`src/`)**: React 18, TypeScript (strict), Vite, Recharts, Lucide icons, and lazy-loaded Three.js + React Three Fiber + Drei for the lightweight parametric 3D mannequin.
- **Database & Auth (`supabase/migrations/`)**: Supabase Postgres with strict per-user Row Level Security (`user_id = auth.uid()`), private screenshot bucket (`afterlog-screenshots`), and alias-aware deduplication RPCs.
- **Serverless upload (`api/screenshots.ts`)**: Vercel function verifying the caller's Supabase JWT, scene ownership, 800 KiB limit, and JPEG signature.
- **Python Metadata Scraper (`backend/scraper/`)**: Stdlib-only module (Python ≥ 3.10) retrieving non-explicit public text metadata from Babepedia (no photos/videos), respecting `robots.txt` and rate limits, with a local TF-IDF cosine-similarity text search index fallback and loopback HTTP bridge (`127.0.0.1:4175`).

## Features

- Email/password authentication with per-user data isolation.
- **Canonical performer profiles** with aliases, normalized match keys, height, weight, bust/waist/hips, cup size (non-numeric category + optional natural/enhanced note), hair colour, eye colour, nationality, ethnicity, limited male-performer subset (`name`, `ethnicity`, `nationality`, explicitly published length), tags, field-level source attribution, manual override locking, and missing-field tracking (plus schema-only `ai_suggestions` hooks for future use).
- **Alias-aware deduplication**: matching by normalized profile URL, canonical name, or alias overlap prevents duplicate performer records and merges new null fields without overwriting manual edits.
- **Babepedia scraper + local TF-IDF fallback**:
  - Direct public text scraping (no image/video downloads, no bypassing CAPTCHAs/rate limits/`robots.txt`).
  - Local `PerformerCache` JSON store so scraped performers are reused immediately on repeat sightings.
  - Persistent `LocalTextSearchIndex` (TF-IDF + character n-grams) for retrieving structured metadata from indexed text snippets when direct fetching is unavailable.
  - Full offline paste parser & `cli.py` JSON importer directly inside the Performer editor.
- **Manual editing & safe deletions**: Edit modals for performers, scenes, and journal entries (with custom `viewedAt` datetime picker and notes). Confirmations on destructive deletes with reference cleanup.
- **Session-weighted analytics (`src/analyticsUtils.ts`, `src/Analytics.tsx`)**:
  - Every viewing session counts **+1 watched** on both the scene and every unique credited performer; `masturbated: true` counts **+1 logged activity** on both.
  - Strictly separates **session-weighted appearances** from **unique observed performers**.
  - Keeps categorical traits (cup size, breast type, size category, hair/eye colour, nationality, ethnicity) non-numeric with counts, percentages, and missing-data %.
  - Computes mean, median, min, max, histogram distribution, and missing-data % for published numeric measurements (female body metrics exclude male profiles; male length is scoped to male profiles).
- **Lightweight 3D aggregate mannequin (`src/BodyModel3D.tsx`)**:
  - Lazy-loaded and off by default (**Load 3D mannequin** button).
  - On-demand rendering (`frameloop="demand"`), `dpr={[1, 1.5]}`, low-poly standardized `LatheGeometry`, no shadows/post-processing.
  - Displays contributing appearances, unique performers, measured vs. neutral placeholder status, and missing-data coverage — never fabricating missing values.
- **Private screenshots & JSON backup/export**: Client-side JPEG compression (≤ 800 KiB), private storage, and full JSON export/import preserving all new structured performer columns (recommended as regular backups on Supabase's free tier).

## Deploy on Supabase + Vercel

### 1. Set up Supabase (Free tier, no billing account required)
1. Create a Supabase project and enable Email/Password sign-in under **Authentication → Providers**.
2. Open **SQL Editor** and run these two migrations in order:
   1. [`supabase/migrations/20260501000000_initial_schema.sql`](./supabase/migrations/20260501000000_initial_schema.sql)
   2. [`supabase/migrations/20261227000000_performer_profiles_and_dedup.sql`](./supabase/migrations/20261227000000_performer_profiles_and_dedup.sql)
3. Under **Authentication → URL Configuration**, add your local (`http://localhost:5173`) and deployed Vercel URLs to allowed redirect URLs.

> **Free-tier tip:** Supabase pauses free projects after 7 days of inactivity (with an email warning and one-click resume). Use **Export data** periodically for backups.

### 2. Deploy to Vercel
1. Import this repository in Vercel with framework **Vite** (`npm run build`, output `dist`).
2. Add environment variables (see [`.env.example`](./.env.example)):
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (**server-only** — never prefix with `VITE_`)
3. Deploy. [`vercel.json`](./vercel.json) configures SPA routing and security headers; `/api/screenshots` runs as a Vercel serverless function.

## Local Development & Python Scraper

### Frontend
```bash
npm install
npm run dev
npm run build
```

### Python Babepedia Scraper & Local TF-IDF Bridge
Requires only Python ≥ 3.10 standard library (zero pip packages needed):

```bash
# Run unit tests (27 tests, offline fixtures)
python3 -m unittest discover -s backend/scraper/tests -t . -v

# Scrape or look up from cache (JSON output)
python3 -m backend.scraper.cli --name "Performer Name" --type female --cache backend/data/performers.json
python3 -m backend.scraper.cli --url "https://www.babepedia.com/babe/Example_Name" --type female

# Safe offline fallback (copied profile text / saved HTML / scene tags)
python3 -m backend.scraper.cli --paste-file profile.txt --type female
python3 -m backend.scraper.cli --scene-paste-file scene.txt

# Start optional local bridge for the React Performer Editor (127.0.0.1:4175)
python3 -m backend.scraper.api_server
```

Copy the bearer token printed by `api_server.py` into the Performer Editor's **Optional local Python scraper & search index bridge** panel to scrape, index pasted text, or search your local TF-IDF index directly from the UI.

## Useful Commands

```bash
npm run dev            # Start Vite dev server
npm run build          # Type-check & production build
npm run test:scraper   # Run legacy Node local-importer tests
python3 -m unittest discover -s backend/scraper/tests -t . -v
```

## Privacy & Security

- Every Postgres table enforces `user_id = auth.uid()` via RLS.
- Never place `SUPABASE_SERVICE_ROLE_KEY` in `VITE_*` variables or browser code.
- The scraper never downloads adult images/videos, never fabricates missing data, and never bypasses `robots.txt`, authentication, CAPTCHAs, or rate limits.
- Legacy Firebase files (`firebase.json`, `firestore.rules`, `functions/`, `afterlog-copilot-kit/`) remain in the repo for reference only and are not used by the active Supabase + Vercel app.
