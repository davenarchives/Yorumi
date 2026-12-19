# Android release setup

Run `npm run android:audit` for the isolated ARM64 Tauri debug build. For release use `npm run android:build:release`. The preparation script recreates the Android overlay under the generated project. Edit the tracked sources under src-tauri/mobile and android/app/src/main.

Before tagging, upgrade a disposable seeded v5.0.9 install with the same signing identity. Confirm history, library, cover art, chapter contents and video playback offline after two launches. Keep v5.1.1 off the iOS release and feed until the same check passes on a signed iPhone upgrade. The separate audit package cannot perform this check.

## Android secrets

- `ANDROID_KEYSTORE_BASE64`: base64-encoded `.jks`/keystore file.
- `ANDROID_KEYSTORE_PASSWORD`: keystore password.
- `ANDROID_KEY_ALIAS`: signing key alias.
- `ANDROID_KEY_PASSWORD`: signing key password.

Generate the base64 value without line wrapping and add it as a GitHub Actions repository secret. Keep the original keystore backed up permanently. Losing or changing it prevents users from installing updates over earlier builds.

## Publishing

Tag only after device approval. Each workflow reads RELEASE_NOTES_<tag>.md. Android tags require the original signing key and verify the certificate against release-assets/Yorumi.apk. The iOS workflow creates an unsigned device IPA and a simulator bundle on macOS. For v5.1.1 keep those iOS builds in Actions only. Leave IOS_RELEASE_APPROVED_TAG unset until signed upgrade testing passes. Update the website download tag once Android and desktop downloads are verified. Keep the iOS link and feed on v5.0.9.

## v5.1.0 verification

The signed universal Android package passed an offline in-place upgrade from v5.0.9 on an Android 14 x86_64 emulator. The first and second launches preserved all 11 sample storage keys, five IndexedDB stores and three download files. Sample manga and video decoded on both launches. No physical ARM64 or signed iOS upgrade was tested.

The tag workflow stopped during SDK setup. The replacement [Android build](https://github.com/davenarchives/Yorumi/actions/runs/50264564970) used the same application source and a corrected SDK setup. Its unsigned APK was signed locally and checked against the v5.0.9 certificate. Configure the four Android secrets above for automatic signing on future tags.
