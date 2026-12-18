---
type: data-map
status: maintained
last_verified: 2026-10-16
source_paths:
  - src/utils/storage.ts
  - src/context/AnimeContext.tsx
  - src/services/downloadService.ts
  - src/services/offlineImageCache.ts
---

# Storage Caches and Persistence

## Durable User State

`src/utils/storage.ts` manages continue watching/reading, pending deletes, watch/read lists, episode/chapter history, vault variants, anime watch time, completion/genre caches, and queued cloud writes.

Additional local keys cover title language, local user, profile visuals, activity history, and seen state.

Android mirrors native episode and manga chapter metadata outside WebView storage. See [[features/Downloads and Offline]] for recovery and deletion rules.

## Important Cache Families

- Anime home cache uses `yorumi_home_cache_*`. The seasonal row and fast bundle include the broadcast season and year in their keys.
- Local anime home v45 uses a separate airing-season-v2 cache keyed by broadcast quarter and year. It excludes the separate latest-release request from completeness checks. Mobile Explore retains a ten-minute in-memory session. Offline image reads and writes share pending work by URL. Section height hints and tab scroll offsets are transient.
- Episode/session cache uses `yorumi_ep_cache_v9`. Native session IDs include the provider-qualified anime key and active mapping when available. Provisional resume numbers stay out of the episode cache.
- Season-chain, AniZip metadata, and TMDB caches are independently versioned.
- Backend mapping downloads use a time-bounded cache with stale fallback.
- Stream/session cache is proactively cleared on app boot.
- Downloads use IndexedDB; images use browser offline storage. Android Anime HLS records include exact source-segment byte ranges; legacy native HLS records without that metadata are deliberately purged because their synthetic fixed-size ranges are not safely playable.

## Cache Change Checklist

1. Decide whether the existing serialized shape is still valid.
2. Include canonical provider/content/season ownership in keys.
3. Rotate the version when stale values could reproduce the bug.
4. Clear backend caches when scraper or response-shape behavior changes.
5. Test both cold and warm cache paths.
6. Preserve user progress and downloaded media unless migration is deliberate.

See [[runbooks/Debugging Data and Cache Bugs]].

## v5.1 preview

See [[decisions/Tauri mobile upgrade]]. src/main.tsx imports previous preferences and offline databases before loading bootstrap.tsx. Do not clear either origin on failure.

Light novel Latest Updates caches AniList catalog changes in ln_latest_anilist_v4 to exclude previous NovGo results.

Reading source overrides use yorumi_reading_source_v1 with format and catalog key. Manga unified cache v8 includes the chosen source. The automatic winner and failure cooldowns are memory-only. See [[decisions/Reading source identity]].

The three library lists use the latest committed localStorage snapshot. Under quota pressure library writes can evict rebuildable HTTP cache entries while keeping saved chapters, reading content and offline library snapshots. yorumi_download_library_repaired_v1 is scoped by format. Native novel resolution uses ln_v9_resolve and unified novel search uses ln_v4_search_unified.
