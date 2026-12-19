---
type: architecture
status: maintained
last_verified: 2026-10-16
source_paths:
  - src/app
  - src/context
  - src/features
  - src/hooks
  - src/services
  - src/utils
---

# Frontend Map

## Layers

| Area | Responsibility |
| --- | --- |
| `src/app` | boot shell, providers, routing |
| `src/pages` | route-level composition |
| `src/features` | feature UI and feature-local logic |
| `src/components` | shared presentation/layout/player pieces |
| `src/context` | long-lived cross-route state such as Anime and player |
| `src/hooks` | reusable stateful behavior |
| `src/services` | API/provider/native I/O |
| `src/platform` | runtime and native bridges |
| `src/utils` | pure transforms, identity, storage helpers |
| `src/types` | shared contracts and Electron globals |

## Global State

- `AnimeContext` orchestrates anime discovery/details, episodes, watched progress, and important caches.
- `PersistentPlayerContext` keeps playback alive across navigation.
- Auth and title-language providers control local identity and preferred title display.

## High-Risk Frontend Flows

- Anime details joins canonical route identity, season chains, TMDB metadata, mapping segments, provider episodes, and playback numbering.
- Offline content spans UI, storage, IndexedDB/CacheStorage, native proxying, and Electron filesystem APIs.
- Native routing/back handling is centralized; avoid component-specific platform hacks when a shared helper exists.

## Navigation

- Mobile home sections use paint containment. The ranked-section class reserves 12 px inside each edge for rank circles positioned 8 px beyond the poster. Keep the matching negative margins so artwork stays aligned with other sections.
- Mobile pull-to-refresh runs cloud sync alongside an in-app refresh. Anime home revalidates its bundle while retaining visible data. Catalog routes remount only the active route tree. Playback, readers and Explore use their own gestures. Never reload the WebView for a pull, since it owns active transfers and startup migration.
- Browse Anime keeps See all and the paging arrows fixed beside a horizontally scrolling row of three sort pills. Studio, anime browse and Top 100 use `CatalogBackButton` to pop in-app history, falling back to the corresponding home tab for direct links.
- The native router commits tab changes without React transitions. ScrollRestoration keys window offsets by tab path and other history entries by location key. DeferredSection records measured row heights in memory to preserve scroll geometry. Explore owns its internal snap offset.
- Narrow screens use a floating primary navigation bar ordered Explore, Anime, Manga, LN, Library; search remains available in the top-right button.

See [[reference/Routes and Endpoints]] for route families and [[architecture/Content Identity and Mapping]] before changing content URLs or cache keys.

