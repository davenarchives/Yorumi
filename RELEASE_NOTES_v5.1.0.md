Yorumi **v5.1.0** brings Tauri to Android, adds more reading sources and restores missing library entries.

**Android:** Install the signed APK over v5.0.9 without uninstalling or clearing app data. Let the first launch finish copying your library. The separate audit app has its own storage. **iOS** stays on v5.0.9 while we test upgrades.

## New Features
- **Reading sources** let you choose a provider per manga or novel on Tauri. Choose one of three names beside More like this. Light novel Latest Updates uses AniList. Manga keeps MangaKatana.
- **Continue Watching** brings back See all beside your shows.
- **Mobile data import** copies saved settings, library records and offline indexes on first launch after an in-place upgrade.

## Improvements
- **Library repair** restores missing titles from completed downloads without changing existing progress. The repair runs once per format.
- **Violet** replaces Rimuru in the novel picker. Existing NovelFire downloads keep their original chapter IDs.
- **Navigation** aligns the back arrow with Search and Menu. Find Studio Ghibli alongside MAPPA in Studios.
- **Airing** shows ongoing titles from the current season and switches in January, April, July and October.
- **Downloaded manga** shows saved chapters while the source checks for updates.
- **Search previews** recognize alternate titles and non-Latin names across sources.

## Fixes
- **Offline startup** no longer waits for a remote font before opening your library.
- **Downloaded episodes** play even when the saved record has no file size.
- **Explore** keeps the background blended as you scroll through anime details.
- **Library and search** match downloads to existing entries to avoid duplicates across all three formats.
- **Repeated searches** keep extra manga results out of the cached catalog.

## Under the hood
- **Tauri mobile** uses Rust for networking and local media, with Android services for downloads and updates.
- **Release builds** check the application identity and version before packaging.
