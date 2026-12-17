Yorumi **v5.0.9** improves mobile navigation, Explore, offline libraries and chapter loading.

If Android stays at **Installing...**, close Yorumi and download **Yorumi.apk** from the release page. Open it from Downloads to update in place. Keep your existing app installed.

## New Features
- **Automatic Library entries** add a series when its first episode or chapter finishes downloading.
- **Download Queue** shows each cover, series name, format, episode or chapter and status.
- **Explore episodes** lift the trailer above the list. Pull down from the top to close it.
- **Seasonal anime** switches to the next lineup in March, June, September and December.

## Improvements
- **Mobile navigation** remembers scroll positions and opens the account drawer faster.
- **Explore** resumes your feed for up to ten minutes and pauses offscreen trailers.
- **Details** show available artwork and text while episodes and chapters load.
- **Search** recognizes lowercase names, initials, punctuation and alternate titles.
- **Browse Anime** keeps See all and both arrows visible while you swipe the sort pills.

## Fixes
- **Android updates** use the system package installer directly. Cancelling leaves the controls available. If Android keeps Yorumi closed after an update, tap the update notification when available or open the app again.
- **Light novels** keep saved chapters visible during refresh and offer a retry when sources return nothing.
- **Continue Watching** shows saved anime and episode numbers while the catalog loads.
- **Downloads** handle large collections, parallel saves and retries more reliably. Android keeps a recovery index for in-place updates.
- **Connectivity** handles brief interruptions without immediately switching to the offline Library.
- **Explore fullscreen** hides the sidebar in landscape. Android Back closes open overlays first.
- **Mobile layout** restores back buttons on Studio, Browse and Top 100 and fixes clipped rank badges and playback controls.

## Under the hood
- **Artwork and sources** share overlapping requests and defer offscreen work.
- **Novel providers** resolve independently and use the current AllNovelFull address.
- **Storage** loads large media on demand and reduces progress updates during transfers.
