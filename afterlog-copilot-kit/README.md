# Afterlog — Firebase edition

A private, responsive personal media catalogue and activity journal built with React, TypeScript, Firebase Authentication, Cloud Firestore, Firebase Storage, Firebase Hosting and a Firebase HTTPS Function for optional screenshot analysis.

## Included
- Email/password account registration and sign-in.
- User-scoped Firestore collections and Storage paths.
- Scene catalogue with performer/studio links and tags.
- Performer and studio directories.
- Viewing journal with optional masturbation, ejaculation, satisfaction and intentionality fields.
- Scene ratings.
- Dashboard and basic activity analytics.
- Screenshot upload to Firebase Storage and optional cloud vision analysis through a server-side Firebase Function.
- JSON export and deletion controls.
- Firestore and Storage security rules, indexes, Hosting rewrites and deployment configuration.

## Requirements
- Node.js 20 or newer
- npm
- Firebase CLI: `npm install -g firebase-tools`
- A Firebase project with billing enabled for Cloud Functions and the selected storage/AI services. Check current Firebase pricing and quotas before enabling them.

## 1. Create and configure Firebase project
1. Create a project in the Firebase Console.
2. Add a Web App and copy its Firebase config.
3. Enable **Authentication → Sign-in method → Email/Password**.
4. Create a **Cloud Firestore** database.
5. Enable **Storage**.
6. In Authentication settings, configure authorised domains for your deployed site.
7. Select the `asia-south1` region for the Cloud Function. Keep Firestore and Storage location choices consistent with your data-residency requirements; region selection can be difficult or impossible to change later.

## 2. Configure local environment
```bash
cp .env.example .env
```
Fill in all `VITE_FIREBASE_*` values from Firebase Console → Project settings → Your apps.
The Firebase web configuration is not a server secret; access control is enforced by Auth, Firestore Rules and Storage Rules.

Create the project alias:
```bash
cp .firebaserc.example .firebaserc
```
Replace `YOUR_FIREBASE_PROJECT_ID` with your actual project ID.

## 3. Install dependencies
From the project root:
```bash
npm install
cd functions && npm install && cd ..
```

## 4. Configure vision AI (optional)
The app's catalogue and journal work without AI. For screenshot analysis, the Cloud Function calls an OpenAI-compatible vision endpoint. The API key is stored as a Firebase Secret and is never exposed to the browser.

```bash
firebase functions:secrets:set VISION_API_KEY
```
Paste the API key when prompted. The current function uses `gpt-4o-mini`; change the model in `functions/src/index.ts` if needed and confirm provider availability/pricing. Uploaded screenshots are sent to the configured vision provider when you request analysis. Do not enable this if you do not want images sent to a third party.

## 5. Deploy security rules, indexes, functions and hosting
Login and select your project:
```bash
firebase login
firebase use YOUR_FIREBASE_PROJECT_ID
```
Build the frontend and function:
```bash
npm run build
cd functions && npm run build && cd ..
```
Deploy:
```bash
firebase deploy
```
Or deploy parts:
```bash
firebase deploy --only firestore:rules,firestore:indexes,storage
firebase deploy --only functions
firebase deploy --only hosting
```
Open the Hosting URL shown by Firebase CLI.

## 6. Local development
```bash
npm run dev
```
The dev server is local-only unless you intentionally expose it. The screenshot analysis endpoint rewrite is configured for Firebase Hosting, so the AI analysis route is expected to work after deployment. You can still develop the rest of the app locally.

## Data model
All user records are nested below `/users/{uid}/...`:
- `performers/{performerId}`
- `studios/{studioId}`
- `scenes/{sceneId}`
- `sessions/{sessionId}`
- `ratings/{ratingId}`
- `screenshots/{screenshotId}`

Screenshot files are stored at `users/{uid}/screenshots/{filename}`.

## Privacy and security
- Firestore Rules require the authenticated UID to match the user path.
- Storage Rules require the authenticated UID to match the upload path and enforce a 12 MB image limit and image MIME type.
- The analysis function verifies Firebase ID tokens and validates that the Storage path belongs to the caller.
- Keep the VISION_API_KEY in Secret Manager; never add it to `.env` or any `VITE_` variable.
- Use a strong account password, enable MFA in Firebase Authentication if available for your project, and secure the Google account that owns the Firebase project.
- Do not expose private screenshots or export files through public links.
- Exported JSON includes sensitive personal data. Store it securely.
- Delete screenshots in the app to remove both the Firestore record and Storage object. If deletion of the Storage object fails, manually inspect Storage.
- Use only images you have the right to store and process. Do not upload non-consensual private imagery.

## Important MVP limitations / before production
1. This is a single-user-friendly MVP, not a multi-tenant public product launch. Firebase Auth supports multiple accounts, and rules isolate each account, but add rate limits, abuse monitoring, account deletion workflow, tested backups and operational alerts before opening registration broadly.
2. User-facing delete operations are provided for scenes, performers, studios, sessions and screenshots. Deleting a performer or studio does not currently clean its IDs from existing scenes; edit those scenes or remove stale references.
3. The screenshot AI provides only broad non-explicit visual metadata and an approximate visible-person count. It does not identify people, estimate body measurements or infer age.
4. Current client list queries load a user's collection into the browser. This is suitable for a personal archive; add pagination and query limits as the dataset grows.
5. Scene ratings are stored as separate records and averaged in the browser.
6. Firebase web config is intentionally public. Security depends on correct deployed rules. Test rules with the Firebase Emulator Suite before storing real data.
7. This project source has not been deployed against your Firebase project. You must supply project credentials/config and run the deployment steps.

## Useful commands
```bash
npm run build
firebase emulators:start
firebase deploy
```
