# Afterlog — GitHub Copilot instructions

## Project purpose
Afterlog is a private, personal media catalogue and activity journal. It is intended for one person's private use, but Firebase Authentication and per-user data isolation support separate accounts safely. Treat all journal entries, ratings, and screenshots as highly sensitive personal data.

## Stack and architecture
- Frontend: React 18, TypeScript, Vite.
- UI: CSS in `src/styles.css`; icons from `lucide-react`; charts from `recharts`.
- Backend/data: Firebase Authentication, Cloud Firestore, Firebase Storage.
- Server endpoint: Firebase HTTPS Function in `functions/src/index.ts` for optional screenshot analysis.
- Deployment: Firebase Hosting configured in `firebase.json`.
- Main frontend files: `src/App.tsx`, `src/services.ts`, `src/firebase.ts`, `src/types.ts`.
- Security policies: `firestore.rules`, `storage.rules`.

## Existing product capabilities
Preserve and improve these features rather than replacing them:
1. Email/password registration and login.
2. Scene catalogue with tags and performer/studio references.
3. Performer and studio directories.
4. Viewing/activity journal with optional personal tracking fields.
5. Scene ratings.
6. Dashboard and activity analytics.
7. Screenshot uploads to private Firebase Storage and optional server-side visual analysis.
8. JSON export and deletion controls.

## Non-negotiable security and privacy rules
- Every Firestore read/write must remain scoped to `users/{uid}/...`; never query or expose another user's records.
- Every Storage object must remain under `users/{uid}/screenshots/...` and private by default.
- Never weaken `firestore.rules` or `storage.rules` to make a feature work. If a feature needs a rule change, explain the exact access being granted and keep it UID-scoped.
- Never put service-account credentials, API keys, or `VISION_API_KEY` in frontend code, `.env` variables prefixed with `VITE_`, source control, or client-visible responses.
- Keep AI calls server-side. Verify Firebase ID tokens and validate ownership of the requested Storage object before processing it.
- Do not add public image URLs, public buckets, public database reads, analytics trackers, or third-party uploads without an explicit request and a clear privacy explanation.
- Do not identify people in images, infer age, infer sensitive traits, or estimate body measurements. Keep screenshot analysis to broad, non-explicit metadata.
- Do not add non-consensual image handling or features that facilitate sharing private imagery.
- Validate file type and size on both client and server. Do not trust client-supplied paths or MIME types alone.
- Make destructive actions explicit, confirm them in the UI, and handle partial failures (for example, Firestore record deleted but Storage object remains).
- Avoid logging journal content, screenshot contents, tokens, or personal data.

## Engineering conventions
- Use strict TypeScript. Avoid `any`; define/update types in `src/types.ts`.
- Keep Firebase access and data operations in `src/services.ts` or focused service modules, not scattered through UI components.
- Keep `src/App.tsx` focused on application composition and interaction. Extract reusable components/hooks when complexity grows.
- Use async/await with clear loading, empty, success, and error states.
- Validate and normalize user input before writing to Firestore.
- Use stable Firestore document IDs and server timestamps where appropriate.
- Keep responsive layouts usable on mobile and desktop, with accessible labels, keyboard focus, and sufficient contrast.
- Do not introduce a new dependency unless it materially helps; explain why before adding large dependencies.
- Preserve existing visual language unless the task explicitly requests a redesign.
- Never silently remove an existing feature or change the meaning of a personal tracking field.

## Required workflow for every code change
1. Inspect the relevant existing files before editing; do not assume a file's contents.
2. Explain the intended change briefly and identify any data-model or security-rule impact.
3. Make the smallest coherent implementation; do not replace the app wholesale.
4. Update TypeScript types, UI, services, and rules together when required.
5. Run `npm run build` from the project root. If `functions/` changed, run `npm run build` from `functions/` too.
6. Fix all build/type errors caused by the change. Do not claim tests passed unless they were actually run.
7. For Firestore/Storage rule changes, recommend or add Emulator Suite tests for both allowed and denied access, especially cross-user access.
8. Summarize changed files, behavior, commands run, test results, and any remaining manual Firebase Console steps.

## Data model
User-owned collections are nested below `/users/{uid}/`:
- `performers/{performerId}`
- `studios/{studioId}`
- `scenes/{sceneId}`
- `sessions/{sessionId}`
- `ratings/{ratingId}`
- `screenshots/{screenshotId}`
Screenshot files live at `users/{uid}/screenshots/{filename}`.
If changing this model, provide a migration plan and preserve compatibility with existing user data.

## Environment and deployment
- Frontend Firebase configuration is loaded from `.env` using `VITE_FIREBASE_*` variables. Firebase web config is not a secret; security must come from Authentication and deployed rules.
- Optional screenshot analysis uses the Firebase Secret `VISION_API_KEY`; it must stay in Secret Manager.
- Hosting rewrites and function region are defined in `firebase.json` and function source. Keep them consistent.
- Never deploy to a real Firebase project, change Firebase project aliases, or run destructive production commands unless the user explicitly asks.
- Do not overwrite `.env`, `.firebaserc`, or real credentials. `.env.example` and `.firebaserc.example` are templates only.

## How to respond to requests
- If a request is ambiguous, ask one focused clarification rather than guessing about sensitive data behavior.
- For implementation tasks, provide working code, not pseudocode or placeholder functions.
- State assumptions and trade-offs. Flag anything that sends private data to a third party or incurs Firebase/provider costs.
- Keep the user's data private by default.
