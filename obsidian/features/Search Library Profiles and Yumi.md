---
type: feature-map
status: maintained
last_verified: 2026-10-16
source_paths:
  - src/features/search
  - src/pages
  - src/services/firebase.ts
  - src/utils/storage.ts
  - backend/src/routes
---

# Search Library Profiles and Yumi

## Search

- `src/utils/searchIntelligence.ts` folds case, punctuation, width and Latin accents, and scores matches with `scoreSearchRelevance` (exact > alias > prefix > dynamic acronym > word boundary > partial > fuzzy). `searchApi.getInstantPreview` returns exact/prefix cached, local library, and curated matches synchronously (`0ms` via `useMemo` in `SearchPage`) while `searchAllGroupsProgressive` fires a single lean abortable AniList GraphQL query (`src/platform/sources/anilistSearch.ts`) for Anime, Manga, and Light Novels simultaneously (`3x` fewer hits against AniList's 30 req/min limit), tracks shared HTTP 429 cooldowns without `nativeHttp` double-retrying, and only runs bounded fallbacks (`searchMangaDexFallback` with official AniList `links.al` IDs, single-query MangaKatana, TMDB, and LN scrapers) when a group has fewer than 3 hits or AniList is rate-limited/unavailable. `SearchPage` cancels superseded searches via `AbortController` and decouples URL `?q=` syncing from active search effects.
- Shared search UI lives in `src/features/search` and route pages.
- Results must navigate with canonical provider-qualified IDs.
- Anime search may combine sources, but ranking and exact-season ownership must survive normalization.

## Library and Progress

- Continue watching/reading, favorites, watch/read lists, and history are persisted locally through `src/utils/storage.ts`.
- The mobile Library uses one labeled category dropdown for Anime, Manga, and Light Novel; desktop retains the compact segmented media selector.
- Mobile Library categories and display preferences are persisted separately in local storage. Categories contain explicit content IDs; search, Yorumi-native Downloaded/Started/Completed filters, sorting, display mode, and random-entry selection operate on the active Anime, Manga, or Light Novel view without mutating the underlying watch/read/download records. The global mobile navbar is suppressed while a Library sheet or category dialog is open.
- Completed downloads call `addDownloadedSeries` with the same ID used for bookmarking. Anime and manga use planned status. LN uses the shared local read list. Existing entries keep progress and status. Removing media does not remove the bookmark.
- Pending cloud writes are queued even though current Firebase behavior is local-only.
- Vault lists use separate keys and must not leak into normal library state.

## Profiles

- `src/services/firebase.ts` currently exposes a local-user shim with Firebase disabled.
- Profile/avatar/banner/activity values are stored locally; Firestore rules remain in the repository for future/optional cloud behavior.

## Yumi

- Frontend recommendation/chat UI calls backend `/api/chat/yumi`.
- Backend model access uses server environment variables; never expose model keys in frontend code or this vault.

## v5.1 preview

Search previews, downloaded entries and library rows use src/utils/seriesIdentity.ts within a single format. Prefer stable IDs and preserve distinct numeric catalog entries even if titles match.
