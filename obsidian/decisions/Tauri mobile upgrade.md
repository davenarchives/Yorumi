---
type: decision
status: proposed
date: 2026-12-18
owners: []
source_paths: [src/main.tsx, src/platform/tauri/migrate.ts, src-tauri/mobile/legacy.html, src-tauri/mobile/LegacyImport.m, tests/mobile-import.test.mjs]
---

# Tauri mobile upgrade

## Context
Tauri and Capacitor use different WebView origins. An unchanged package ID preserves files but the new page cannot read the old origin directly.

## Decision
Bootstrap a top-level reader at the previous origin before initializing application state. An iframe in WebKit exposed local settings but missed all five IndexedDB databases. iOS uses a dedicated WKWebView with the default persistent store and a new completion marker to retry earlier preview imports. Android uses the original http://localhost origin. Transfer each Blob in 90,000-byte pieces and check its length before saving the record. Transfer records in chunks and acknowledge writes before advancing. Preserve existing destination keys on retry. Keep Android media and installer services and use a separate debug package.

## Alternatives
Clearing storage loses offline data. Reading WebView storage files directly depends on private browser formats.

## Consequences
The first upgrade requires extra space. Keep remote fonts out of the bootstrap stylesheet. Vite waits for that stylesheet before mounting React, so a network timeout can leave the library opening screen visible even after a successful import. Debug installations cannot validate access to a different package's private files.

## Validation
Run node --test tests/mobile-import.test.mjs in Chrome. To use WebKit, set YORUMI_WEBKIT_PLAYWRIGHT to an installed Playwright module path. These two-origin fixtures simulate native messaging. Test signed in-place upgrades with seeded settings, downloads in all three formats, covers and history. Interrupt the transfer and retry. Verify offline playback, reading and a second launch on both platforms before tagging.

The signed Android 14 x86_64 emulator test used the v5.0.9 release and a locally built v5.1.0 APK. Both offline launches preserved 11 localStorage entries, five IndexedDB stores and three byte-identical sample files. Library playback also worked with a missing anime file size. The universal Actions APK was signed locally and passed the same two-launch upgrade check on Android 14 x86_64. A physical arm64 phone and a signed iPhone update remain untested.
