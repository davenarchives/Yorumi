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

Use the Ubuntu runner’s preinstalled command-line tools to install the pinned NDK, platform and Build Tools. The legacy SDK package named `tools` is unavailable.

- `.github/workflows/mobile-release.yml` uses Node 22, Java 21, Rust and the Android NDK.
- Signed builds require `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` secrets.
- With signing configured, CI runs `npm run android:build:release` and uploads `Yorumi.apk`.
- On a fresh disposable Android 14 emulator, run `tests/android-upgrade/check.ps1 -Serial $serial -OldApk $previous -NewApk $candidate -KeyStore $path -KeyAlias $alias` in PowerShell 7.3+ after boot. Requires ANDROID_HOME, SDK platform 34, Build Tools 36.0.0, adb, JDK 21, ffmpeg and signing environment variables KEYSTORE_PASSWORD and KEY_PASSWORD. This disables emulator networking and checks a signed upgrade twice with synthetic data. Never distribute the instrumentation APK. After the script passes, open each fixture from Library offline. Expect a two-second teal video, a red manga page and the text “Saved novel chapter”.
- A tag requires signing. CI compares the new certificate to the previous APK. Untagged builds may emit unsigned artifacts.
- Release details and manual procedures are in `MOBILE_RELEASE.md`.

For the Android upgrade check, use the separate instrumentation project in `tests/android-upgrade/` on a disposable emulator. Check both APK signers, version codes and package names before installing. Verify the old baseline, upgrade without uninstalling and repeat verification after a cold launch. Never upload the test instrumentation APK.

## iOS

- `.github/workflows/ios-release.yml` builds an unsigned device IPA and a separate simulator artifact. Only a tag matching IOS_RELEASE_APPROVED_TAG can attach the IPA to Releases. Keep v5.1.1 on hold for iOS pending a signed in-place test on an iPhone. Leave the feed unchanged until release approval.
- After the tag build publishes, add its exact IPA byte size and version-specific download URL to `website/public/source.json`. Preserve old version links so a previous feed entry cannot fetch a newer binary.

## Hosted Services

- `render.yaml` deploys the backend from `backend/`, builds it, starts the production server, and checks `/`.
- `vercel.json` routes `/api/*` through the serverless entry and sends frontend routes to `index.html` with security headers.
- `firebase.json` points to `firestore.rules`.
- `website/` is a separate Vite marketing build.
- Website download buttons are pinned to the release tag declared by `DOWNLOAD_TAG` in `website/src/App.tsx`; every linked filename must match an asset attached to that GitHub release. Verify the pinned asset names against the Tauri release before publishing.

## Version Checklist

1. Update package versions consistently.
2. Update `RELEASE_VERSION` in `website/src/App.tsx`, for the badge and update DOWNLOAD_TAG after verification. IOS_DOWNLOAD_URL remains pinned separately.
3. Update release notes and workflow references if version-specific filenames change.
4. Validate desktop, backend, website, and Android as applicable.
5. Use `release-assets/Yorumi.apk` as the v5.0.9 certificate reference only. Never publish it as the new version. For a local signing recovery, verify the Actions artifact digest and compare app sources with the tag. Sign the universal APK locally, verify its certificate, version and package, rerun the emulator test, then verify the uploaded digest. Keep the APK outside Git.
6. Verify the four Android and desktop downloads (plus iOS when approved) on the version tag before updating the production website. Main pushes also build the apps, but only tags publish release assets.


## Update dialog release notes

Keep the introduction unheaded. Use the four level-two headings New Features, Improvements, Fixes and Under the hood with short bullets and bold labels. AppUpdateModal maps these headings to icons. Android version codes must increase beyond all prior builds, including same-version rebuilds.
