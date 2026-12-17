---
type: runbook
status: maintained
last_verified: 2026-10-16
source_paths:
  - .github/workflows/release.yml
  - .github/workflows/mobile-release.yml
  - .github/workflows/ios-release.yml
  - MOBILE_RELEASE.md
  - package.json
  - render.yaml
  - vercel.json
---

# Release and Deployment

## Desktop

- `.github/workflows/release.yml` builds Tauri bundles for Linux, macOS, and Windows on `main`, version tags, or manual dispatch.
- CI installs Node, Rust, and Linux WebKit dependencies, then runs `npm run build:tauri`.
- Artifacts are collected from `src-tauri/target/release/bundle/`; the workflow also normalizes the Windows installer, universal macOS DMG, and Linux AppImage to `Yorumi.exe`, `Yorumi.dmg`, and `Yorumi.AppImage` for website links. Version tags publish them to GitHub Releases.

## Android

- `.github/workflows/mobile-release.yml` uses Node 20 and Java 21.
- Signed builds require `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` secrets.
- With signing configured, CI runs `npm run android:build:release` and uploads `Yorumi.apk`.
- Without signing secrets, CI may use `release-assets/Yorumi.apk`, but first verifies its signature and requires its embedded `versionName` to match the root `package.json`; a stale bundled APK fails the workflow instead of being attached to a new release.
- Release details and manual procedures are in `MOBILE_RELEASE.md`.

## iOS

- `.github/workflows/ios-release.yml` builds an unsigned device IPA and a separate simulator artifact. Only tag builds attach `Yorumi.ipa` to Releases.
- After the tag build publishes, add its exact IPA byte size and version-specific download URL to `website/public/source.json`. Preserve old version links so a previous feed entry cannot fetch a newer binary.

## Hosted Services

- `render.yaml` deploys the backend from `backend/`, builds it, starts the production server, and checks `/`.
- `vercel.json` routes `/api/*` through the serverless entry and sends frontend routes to `index.html` with security headers.
- `firebase.json` points to `firestore.rules`.
- `website/` is a separate Vite marketing build.
- Website download buttons are pinned to the release tag declared by `RELEASE_VERSION` in `website/src/App.tsx`; every linked filename must match an asset attached to that GitHub release. Verify the pinned asset names against the Tauri release before publishing.

## Version Checklist

1. Update package versions consistently.
2. Update `RELEASE_VERSION` in `website/src/App.tsx`, which drives the website badge, release page, and direct download URLs.
3. Update release notes and workflow references if version-specific filenames change.
4. Validate desktop, backend, website, and Android as applicable.
5. Verify the signed fallback APK in `release-assets/` matches the previous certificate and the new version. Exclude other generated build artifacts.
6. Verify the five stable downloads on the version tag before updating the production website. Main pushes also build the apps, but only tags publish release assets.


## Update dialog release notes

Keep the introduction unheaded. Use the four level-two headings New Features, Improvements, Fixes and Under the hood with short bullets and bold labels. AppUpdateModal maps these headings to icons. Android version codes must increase beyond all prior builds, including same-version rebuilds.
