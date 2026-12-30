---
type: feature-map
status: maintained
last_verified: 2026-10-16
source_paths:
  - src/features/player/context/PersistentPlayerContext.tsx
  - src/features/player/hooks/usePlayer.ts
  - src/hooks/useStreams.ts
  - src/features/player/components
  - backend/src/api/anime
  - backend/src/routes
---

# Playback and Streaming

## Frontend

- The inline video timeline centers the seek thumb and rail inside a 20 px hit area. The paused Explore timeline sits above mobile navigation with space for both ends of its thumb.
- The mobile episode sheet accepts downward pulls on its header or from a list starting at scroll position zero. Upward gestures and gestures beginning within a scrolled list keep native scrolling. Short pulls spring back.
- Explore keeps its active trailer mounted across rotation. Fullscreen suppresses the tablet rail, its margin and mobile navigation. On phones the episode sheet and trailer share a safe-area-aware height calculation so the full trailer stays visible above the sheet. Android Back closes fullscreen or the sheet before navigating away.
- Stream lookups discard cached promises across network transitions and retry unresolved playback. A working stream stays mounted.

- Mobile anime playback opens a dedicated viewing surface with the title, season and episode information, and genre-matched related recommendations. Leaving the surface closes playback; mobile does not show an in-app mini player.
- Mobile inline and mini settings use `MobilePlayerSettings.tsx`, rendered into the document body to avoid the video container clipping the sheet. Fullscreen retains its compact popover. The season menu matches its trigger width, wraps long arc names and leaves Sub/Dub clear.
- Mobile player controls include container-less icons, remaining-time countdown, a scrubber above the bottom controls in fullscreen (flush at the bottom inline), server selector, and a right-sliding landscape episodes drawer with thumbnails, progress checkmarks, and synopses.
- Fullscreen zoom transitions support native screen orientation lock and CSS landscape rotation fallbacks (`.yorumi-player-rotated`) when device orientation lock is restricted.

- `PersistentPlayerContext` keeps playback state across route changes.
- `usePlayer` coordinates selected content, progress, and player lifecycle.
- `useStreams` resolves source/server choices and failover.
- The episode toolbar and player settings share `yorumi_anime_audio_v1` via `src/utils/animeAudio.ts`. Playback can fall back to an available track without changing the preference. Downloads require the chosen audio. A saved episode contains one audio version.
- Himmel uses Miruro. The backend accepts `himmel`, `miruro` and legacy `reanime`. The Tauri adapter in `src/platform/sources/miruro.ts` uses Rust HTTP and the local media proxy. Both paths import the transport-independent parser in `backend/src/scraper/miruro-data.ts`, validate AniList and episode numbers, and keep Miruro streams separate from the local HiAnime cache. Verify with `node --test tests/miruro.test.mjs` and a live episode before releasing.
- `src/utils/subtitlePreferences.ts` and `PlaybackSettingsSection.tsx` manage default subtitle language (18 languages + Off with English/first-track fallback), live-applied cue appearance (50%–200% font size, bold, font family, colors, outline, shadow, background opacity, vertical position), and the Picture-in-Picture toggle.
- Native Android Picture-in-Picture (`src-tauri/mobile/android/MainActivity.kt` + `CustomVideoControls.tsx` + `html.yorumi-pip-active`) syncs video aspect ratio and Play/Pause `RemoteAction` controls, supports Android 12+ auto-enter, isolates the full-bleed video+subtitles surface in PiP, and pauses playback when PiP is closed.
- `src/features/player/components` contains the video element, HLS integration, custom controls, and subtitles. Episode navigation remains in the player controls; the watch page does not display adjacent episode backgrounds.

- Explore keeps full controls on the active card and its neighbors. Other slides retain snap geometry and a title. Crossing the halfway point pauses the old player and activates an already loaded preview. Mobile waits 280 ms after the last scroll before committing a new card because WebView can emit scrollend at every snap during a fling. After playback starts one paused next embed may load unless Data Saver or a slow connection is reported. YouTube chooses adaptive quality.

## Backend/Desktop

- Scraper routes resolve playable sources and proxy protected manifests/assets.
- Video source orchestration lives in `backend/src/api/anime`.
- Electron runs the backend locally, avoiding browser CORS and referer limitations through Yorumi proxies.

## Native

- HiAnime/local adapters can resolve episodes and streams on-device.
- `LocalMediaProxyPlugin` serves rewritten/protected network and local media to the WebView/HLS player.

## Identity Rules

- Stream caches include provider and canonical content ownership, not just episode number.
- Player reuse requires exact content and season identity.
- Display numbering can differ from stream-provider numbering; pass both explicitly.
- Proxy URLs must retain required headers/referers and return real bodies rather than invalid empty cache responses.
- A failed lookup must settle into the unavailable-stream state instead of automatically restarting indefinitely; resolving a different provider episode may trigger a fresh lookup.

## Failure Order

When playback fails, inspect: route identity → episode owner → mapping → provider episode → stream server → manifest rewrite → segment/subtitle requests → player loader.

- Leaving the foreground and opening embedded details pause playback. YouTube controls and transient overlays remain provider-controlled. A mobile tab return within ten minutes restores the session and slide in memory. Explicit refresh creates a fresh feed.

- Mobile fullscreen exit retains the fullscreen surface until portrait orientation returns, then refreshes the inline player bounds.

- The mobile watch surface mounts as soon as an episode is selected and displays stream loading inside the player. It shows the selected season, episode number, and episode title below the anime title, and fullscreen uses the selected season number.

- Mobile player controls and the video surface mount while the stream is being resolved, with a non-interactive loading overlay on the same surface.

- On mobile, episode changes replace the current history entry. Back closes playback first; Back from anime details returns to Anime Home rather than revisiting playback.

Spotlight and anime details use local watch history via useWatchHistory and findWatchResume without fetching episode metadata. Both pass the saved episode and seconds through the existing ep and t parameters. Manga and novel Spotlight actions use autoRead and share the details chapter selection. When a saved chapter cannot be matched, stay on details instead of auto-opening the first chapter.
Mobile settings and Explore episodes share useSheetDismiss for drag thresholds and scroll handling. The Tauri Android setNavigationBarColor call switches between the dark sheet and black with light controls.
