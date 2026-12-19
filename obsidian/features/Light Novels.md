---
type: feature-map
status: maintained
last_verified: 2026-11-12
source_paths:
  - src/services/lnService.ts
  - src/platform/sources/novelbin.ts
  - src/features
  - src/pages
  - backend/src/routes
  - backend/src/scraper/novel.ts
---

# Light Novels

## Architecture

- The novel home uses the anime-style full-height reading spotlight and section headers with landscape cards matching the anime card presentation and chapter badges for titles not marked finished. The spotlight displays a three-cover carousel on desktop, full-screen banner or cover artwork blurred to match its details page on desktop and mobile, yellow controls, a shared rating and metadata row, and a four-line synopsis.

- Catalog/curated metadata identifies the title.
- Tauri details label NovGo (anf) as Maomao, NovelBuddy (buddy) as Klein, NovelCool (cool) as Violet and Baka-Tsuki (bt) as Chitanda. Latest Updates shows AniList NOVEL metadata sorted by update time, independently of chapter availability. The dropdown beside More like this shows only provider aliases. The legacy NovelBin adapter keeps nb and nf identifiers readable. Old nf preferences select Violet. Native NovelCool search excludes manga, checks edition and title and pins chapter links to the original provider. See src/platform/sources/novelcool.ts and src-tauri/src/commands/reading.rs. See [[decisions/Reading source identity]].
- Browser/Electron use `/api/ln`; native mobile registers NovelBin locally as `novelbin` with kind `novel`.

## Japanese title lookup

- Keep Latest Updates on the original AniList query, order and cache. Never probe, filter or reorder cards for availability. On details, the native resolver checks Baka-Tsuki project pages by exact title and accepts only listed, same-project volume chapters. Empty or withdrawn projects fall through to the other sources in automatic mode. The reader and downloader both use bt:series/part IDs. Explicit source preferences still win.
- NovelBuddy aliases use AniList IDs to avoid applying shortened names to sequels. NovelCool can query the shorter title but still checks the full result and edition.

## Flow

- The details page uses the shared anime-style reading hero with a softly blurred full-screen banner or cover backdrop and keeps provider-specific chapter lists, read actions, and downloads. A single More like this row shows format-matched AniList recommendations when the title is identified.

```text
catalog/search identity
→ provider resolve
→ edition compatibility check
→ chapter list
→ chapter content or offline copy
→ reading progress
```

## Guardrails

- Do not merge an explicit web-novel edition into a light-novel identity or vice versa.
- Keep provider IDs/slugs stable across details and reader navigation.
- Reader back/title navigation should return to the canonical novel details route; desktop reader overlays begin below the title bar.
- Bulk downloads must remain concurrency-bounded to avoid source throttling.
- The local novelbin adapter keeps anf: IDs but requests novgo.net directly. The backend uses the same host. Native details use independent provider loops with a shared 15-second title lookup deadline. Each alternates slug checks and title queries, stops on a blocked host and reuses a verified page once within 15 seconds. Resolution cache keys use v9 locally and v5 on the backend.
- Cached and downloaded chapters remain visible while refreshing. Empty results can be retried. Identical AniList queries share one pending request.
- Native details prefer the full chapter option list before paginated and inline fallbacks, and offline caches reject empty chapter payloads.

See [[architecture/Content Identity and Mapping]] and [[features/Downloads and Offline]].
