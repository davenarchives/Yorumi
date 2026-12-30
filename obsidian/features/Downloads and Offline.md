---
type: feature-map
status: maintained
last_verified: 2026-10-16
source_paths:
  - src/services/downloadService.ts
  - src/services/mangaDownloadService.ts
  - src/services/downloadIndex.ts
  - src/services/offlineImageCache.ts
  - src/platform/localMediaProxy.ts
  - src/platform/downloadNotification.ts
  - src/platform/nativeDownloadStorage.ts
  - src/platform/tauri/readingExports.ts
  - src-tauri/src/commands/reading_export.rs
  - android/app/src/main/java
---

# Downloads and Offline

## Library and recovery

- Downloaded only remains a drawer preference with no top banner. When the device is offline (`!isOnline`), `LibraryPage` automatically applies a temporary downloaded-only visibility filter across Anime, Manga, and Light Novels without mutating library entries or the manual `Downloaded only` toggle, restoring the full library seamlessly on reconnect. Mobile headers always respect the device safe area. Pull-to-refresh never reloads the WebView and skips the gesture during pending anime transfers. The WebView records native completion in IndexedDB. Anime downloads keep the audio chosen when the single or batch request starts and reject mismatched sources.

- Download discovery, episode availability and playback use `hasUsableDownloadedMedia` in `downloadService.ts`. A legacy file path may have no recorded byte count. Treat a missing size as unknown and reject an explicitly empty file or blob. Test the player from Library as well as decoding the raw file.

- Anime and manga share a cursor-based IndexedDB index per store. Library rows omit video blobs, subtitle payloads, HLS ranges and chapter pages. Playback, reading and export retrieve individual records. Cover lookups are deduplicated and batched.
- The download hooks register anime batches before stream resolution and keep series names and covers across progress updates. Each timer removes only its own attempt. Manga and LN batches run two chapter workers each. Manga uses four page workers per active chapter and retries failed transfers. A missing page fails the chapter. Cancelling queued work suppresses it before dispatch.
- LN lists index metadata through `downloadIndex.ts` with native mirroring disabled because the native chapters catalog is for manga. Fetch the full chapter on demand for reading or exporting. The LN database retains its existing schema.
- Capacitor Android mirrors each completed native record in an atomic file under the private no-backup directory. On first access per store, it restores missing records only after checking the media files and backfills older indexed native downloads in the background. Explicit deletion removes the mirror.
- This protects in-place updates that retain app files. Clearing app data or uninstalling removes app-owned files. A file that already lost its only catalog entry cannot be reconstructed by this migration.

## Anime Downloads

- IndexedDB database: `yorumi_downloads_v1`.
- Tauri downloads anime through Rust commands and records local files in SQLite.
- Browser downloads store blobs and metadata in IndexedDB. Android streams media to app-owned files and keeps only lightweight metadata in IndexedDB.
- HLS downloads preserve duration and cache artwork. Android fetches up to twelve subtitle tracks concurrently with video and persists successfully converted WebVTT tracks. Unavailable subtitles can be skipped.
- Anime, Manga, and Light Novel rows use Mihon's exact Apache-2.0 Material Symbol paths and state treatment: `DownloadCircle` when available, `DownloadArrow` with a wavy circular progress ring while queued/downloading, and filled `CheckCircle` when downloaded.
- Queued/downloading indicators remain neutral rather than inheriting Anime, Manga, or Light Novel accent colors. Page accents are reserved for active view controls: blue for Anime, purple for Manga, and yellow for Light Novels.
- Android Anime downloads run with a native foreground progress notification that reports percentages. Its Pause/Resume action controls native HLS segment reads or direct-stream reads; Show entry returns to Yorumi.
- Native HLS downloads unwrap Yorumi's localhost playback URLs and fetch upstream media directly with the embedded referer/origin context. A bounded parallel prefetch window writes segments to disk staging, retries failures, supports AES-128 HLS keys, emits byte-level progress, assembles in playlist order, and deletes each staged segment after assembly. Android attempts MP4 transmuxing and can retain a transport stream with its segment ranges on mux failure. The native layer estimates the selected rendition's size and rejects downloads that cannot fit the final file plus a small staging buffer.
- Android honors an explicit source quality when present and otherwise caps adaptive HLS downloads at 720p. Do not automatically choose the highest-bandwidth master-playlist rendition: mobile download size and completion time are product constraints, not merely playback quality concerns.
- Android writes to temporary transport and MP4 files, verifies that the muxed MP4 is non-empty, and promotes the selected nonempty output to its final path. Offline video is served through the loopback proxy with byte-range support.
- Android preserves media during discovery. Legacy MP4 records with an HLS flag play as MP4. Incompatible transport streams without segment ranges stay off the playable list.

## Desktop Finalization

- Tauri owns desktop download paths and native download commands.
- HLS is downloaded and finalized into one MP4. A `.ts` fallback is never accepted as a completed download.
- The selected player provider is persisted locally and is the first provider used by episode downloads; normal provider failover remains available.

## Manga and Novel Downloads

- Each content type has its own download service and progress behavior.
- Manga persists page blobs and recreates usable blob URLs when reading.
- Android Manga pages and Light Novel chapter files are streamed/written to the app-owned download tree; their IndexedDB records retain native paths for offline loading and deletion.
- Tauri exports manga pages and novel chapter HTML to `Downloads/Yorumi/Manga` and `Downloads/Yorumi/LightNovels`, while IndexedDB remains the offline reader store. Previously stored chapters are exported when their download list loads; deletion removes the matching export.
- Native protected pages/media use the on-device local proxy.
- Bulk operations stay concurrency-bounded.

## Offline Images

`offlineImageCache` uses browser storage facilities such as CacheStorage/IndexedDB so covers and banners survive network loss.

## Correctness Rules

- Download identity includes canonical content and season where applicable.
- Do not match later seasons by repeated local episode number.
- Treat partial files and false HTTP successes as failures.
- Preserve valid HLS loader statistics and byte-range semantics.
- Keep offline byte ranges aligned to the original HLS fragments; splitting concatenated transport streams into arbitrary byte sizes can freeze playback at the first artificial boundary.
- Clean abandoned desktop staging files safely on startup.

See [[platforms/Android and Mobile]], and [[data/Storage Caches and Persistence]].

## v5.1 preview

Android Tauri retains the previous app-specific media paths and catalog via NativeModule. The audit package has separate files. The WebView importer copies offline indexes before the library mounts.

Completed downloads repair missing watch/read list entries once per format on the first nonempty load. Exclude Vault records and match aliases using seriesIdentity. Preserve existing status and progress. The marker prevents a later manual removal from being reversed. The repair reads metadata only.
