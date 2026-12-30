---
type: snapshot
status: maintained
last_verified: 2026-12-30
---

# Current State

## Application Shape

- Version is `5.1.2` in the root, Cargo workspace, Tauri config, and website packages.
- React 19 + TypeScript + Vite provide the shared UI.
- Tauri v2 packages Desktop (Windows, macOS, Linux) and Android with native Rust integrations (`crates/yorumi-core` + `src-tauri/`), including HTTP/2 multiplexed `yorumi-media` image caching, native Android PiP, MediaStore image/panel saving, and local source adapters.
- Browser deployments use the remote `/api` backend; Discord Cloud Sync & Global Chat connect to `yorumibot-1.onrender.com` + Neon Postgres, and Settings exposes both Discord login and optional Yorumi email/password accounts (`backend/src/routes/account.routes.ts`).
- Firebase integration is currently a local-user shim; `isFirebaseEnabled` is false.
- **Architectural Revision:** Root Cargo workspace (`Cargo.toml`) with shared pure-Rust core `crates/yorumi-core` (SQLite WAL + SWR `kv_cache`, Anime/Manga/LN scrapers & AniList/TMDB clients, `LocalMediaProxy`, broadcast `DownloadManager`) powering `src-tauri/` behind the React 19 UI.

## Content Direction

- Anime uses provider-qualified identity and separates descriptive metadata, season mapping, and stream-provider numbering.
- TMDB, AniBridge, AniList, and scraper providers have distinct responsibilities; mappings must not be guessed.
- Manga separates metadata identity from readable-provider availability.
- Light novels preserve LN versus web-novel edition identity.

## Operational Notes

- Frontend stream/session caches are deliberately invalidated at startup.
- Data-fetching fixes must account for stale local and backend caches during testing.
- Android is the current mobile release target; `ios/` is ignored.
- `website/` is a separate marketing site and has its own package/build.
- `yorumi-cli/`, when present, is a separate product and must not depend on the Yorumi backend.

## Source of Truth

This note is a snapshot, not a contract. Verify claims in source before modifying behavior, then update this note if the architecture changed.

