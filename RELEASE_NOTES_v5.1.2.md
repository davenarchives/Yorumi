Yorumi **v5.1.2** delivers faster unified search, exact Resume reading, long-press manga page and panel saving, native Android Picture-in-Picture, strict offline downloaded-only filtering, and an upgraded HTTP/2 poster pipeline.

**Android:** Update in place with the signed APK. Keep your existing installation and app data. **iOS** stays on v5.0.9 pending signed upgrade testing.

## New Features
- **Save manga pages & panels:** Long-press any page in the manga, manhwa, or manhua reader to save the full-resolution image to `Pictures/Yorumi`, crop and save a single selected panel at original resolution, or share it directly.
- **Native Android Picture-in-Picture:** Continue watching in a floating window with native Play/Pause controls and full-bleed playback when leaving the app; toggle in Settings → Playback or player settings.
- **Subtitle preferences & live player sizing:** Choose a default subtitle language across 18 languages or Off in Settings → Playback, and adjust subtitle position, size, background opacity, and bold weight live from the player Subtitles sheet.
- **Long-press anime trailer peek:** Long-press any anime card (or right-click on desktop) to preview its trailer inline with quick Details, Watchlist, and Favorites actions.
- **Account & Cloud Sync in Settings:** Sign in with Discord directly from Settings with automatic Neon Cloud Sync, plus Yorumi email/password account support and profile customization once deployed on the backend.

## Improvements
- **Unified fast search:** Anime, Manga, and Light Novel search now uses a single lean abortable AniList query (~300–600ms, 3× fewer rate-limit hits) with instant cached/local previews, acronym and punctuation matching, and a fast MangaDex fallback.
- **Strict offline & Downloaded-only filtering:** Going offline or enabling Downloaded only shows strictly completed playable episodes and chapters across Library, Continue Watching, Details, and Readers (for example, only downloaded chapters 1, 3, and 5) and restores everything on reconnect.
- **Faster, sharper artwork & posters:** Added CDN preconnects, crisp TMDB `w780` mobile Details posters and `w300`/`w500`/`w1280` sized artwork, decoded-cache instant reveals, and removed online Library blob-swap flashes.
- **Cold-start & scroll smoothness:** Code-split `VideoPlayer`/`hls.js` out of the initial bundle, shared list stores via `useSyncExternalStore`, memoized manga cards, and shared a single `IntersectionObserver` across landscape card grids.

## Fixes
- **Exact Resume reading:** Resuming manga, manhwa, manhua, or light novels now restores the exact chapter, page, and mid-page scroll position instead of resetting to page 1.
- **Broken MangaKatana & scraper covers:** Routed hotlink-protected cover CDNs through the local Rust media proxy with automatic site referers and multi-stage fallbacks so broken image icons no longer appear.
- **Discord sign-in reliability:** Persisted pending Discord OAuth state across Android browser handoffs and drawer closes, polling immediately on app resume with clear status and error feedback.
- **Navigation & reader polish:** Fixed Manga Reader `HashRouter` URL handling, Android hardware Back navigation across drawers and modals, and anime movie Episode 1 thumbnails.

## Under the hood
- **Rust HTTP/2 image proxy cache:** Enabled `reqwest` HTTP/2 multiplexing with a 48 MB in-memory LRU image cache, singleflight request deduplication, WebP/AVIF negotiation, and 12s image timeouts in `yorumi-core`.
