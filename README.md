# Afterlog

A private personal media catalogue and activity journal built with React, TypeScript, Supabase Auth, Postgres, private Supabase Storage, and Vercel.

## Features

- Email/password registration and sign-in.
- Per-account scenes, performers, studios, journal entries, ratings, and analytics.
- Site-specific search links and browser-side paste parsing for scene and performer metadata, including source-supported scene categories.
- Private screenshot storage, JSON export, and a Firebase-export import flow.

Metadata search opens Google only when you click a search link. Pasted text is parsed in the browser. The app does not fetch search results, send pasted page text to a provider, or scrape behind a login.

## Configure Supabase

1. Create a Supabase project and enable email/password sign-in under **Authentication → Providers**.
2. In **SQL Editor**, run [`supabase/migrations/20260501000000_initial_schema.sql`](./supabase/migrations/20260501000000_initial_schema.sql). It creates the app tables, per-user row-level security policies, a private screenshot bucket, and the scene metadata insert function.
3. In **Authentication → URL Configuration**, add the local and deployed app URLs to the allowed redirect URLs. Set email confirmation according to your preference; with confirmation enabled, new users must confirm their email before signing in.
4. Copy `.env.example` to `.env` only if `.env` does not already exist, then set the values from **Project Settings → API**. Do not overwrite existing local credentials.

The browser uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (a Supabase publishable/anon key). These are public client configuration values; security comes from Auth and row-level security. Never put a secret/service-role key in a `VITE_` variable or browser code.

## Deploy to Vercel

1. Import this repository in Vercel and select **Vite**. Use `npm run build` as the build command and `dist` as the output directory.
2. Add these project environment variables in Vercel:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` — server-side only; required by the screenshot upload function.
3. Deploy from Vercel. [`vercel.json`](./vercel.json) provides SPA routing and security headers. The `/api/screenshots` function verifies the Supabase access token, checks the selected scene belongs to that user, limits upload size, verifies the JPEG signature, and writes into that user's private Storage folder.

Do not expose `SUPABASE_SERVICE_ROLE_KEY` in client code, `VITE_` variables, source control, or browser responses. The upload endpoint uses it only after verifying the user's token. Direct client uploads are not permitted by the Storage policies.

For local UI development, `npm run dev` serves Vite. The screenshot endpoint is a Vercel function; use `vercel dev` with the server environment variables configured to test screenshot upload locally.

## Move existing Firebase data

Firebase accounts and passwords cannot be transferred. Before switching deployments, sign in to the old Firebase version and download **Export data**. Then create/sign in to your Supabase account in the new version and choose **Import Firebase export**. The importer preserves record IDs, skips existing IDs, and can be retried after a partial import.

The import confirmation warns that the export may contain private journal data and screenshot images. JPEGs included in the export are uploaded to your private Supabase bucket. Old Firebase screenshots without exported image bytes remain read-only metadata; their original Firebase objects are not modified or deleted. Imported screenshot analysis fields are cleared; screenshot analysis remains disabled.

## Privacy and data model

All records have a `user_id` enforced by Postgres row-level security against `auth.uid()`. Screenshot objects are private and stored under `{auth.uid()}/...`; Storage policies allow users to read/delete only their own objects. No service-role credential is sent to the browser.

The relational tables are:

- `performers`
- `studios`
- `scenes`
- `sessions`
- `ratings`
- `screenshots`

Structured columns and Postgres arrays keep the fields used by analytics queryable. Avoid storing body measurements, sensitive personal traits, or inferred attributes. The app does not create anatomical or body-measurement analytics. Keep exports private; they may include personal journal entries and screenshots.

Scene categories are a controlled list (`vaginal`, `anal`, `double-penetration`, `oral`, `solo`, `threesome`, `gangbang`, `group-scene`, and `pregnancy-roleplay`). They describe the scene, not an individual performer. Cast-size analytics count only performers linked to a scene; they do not infer activity from cast size. Category values are checked by the database constraint.

Screenshot files are accepted as JPEG only by the server endpoint, capped at 800 KiB, and stored in a private bucket. The browser converts supported image files to JPEG first. Images are fetched only when you choose to view or export them. No image is sent to an analysis provider.

## Metadata workflow

Scene search opens a Google query restricted to NaughtyBlog; performer search opens a query restricted to Babepedia. Search terms are sent to Google only when you click the link. Copy the page text into the form; supported labeled fields are parsed locally and remain editable before saving. Scene fields include title, studio, performer credits, release date, duration, tags, and categories. Paste `Categories:` with comma-separated values from the controlled list to preselect them. Performer fields include stage name, aliases, and public profile URL.

Use source pages only when publicly accessible and respect their terms and access restrictions. Do not use alternate sources or wording to disguise content to bypass moderation.

## Useful commands

```bash
npm install
npm run dev
npm run build
npm run test:scraper
```

`npm run test:rules` and the Firebase emulator files remain for the legacy Firebase configuration; they do not validate Supabase policies. Test cross-user access in a Supabase test project before production use. Never deploy schema changes to a production database without reviewing the migration and confirming the target project.
