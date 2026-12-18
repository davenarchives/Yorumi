# Mobile performance checks

Measured on 17 December 2026. The baseline already included the connectivity, episode, offline storage and fullscreen fixes. The comparison isolates the subsequent rendering and source changes. These are small diagnostic samples, and live catalog items and network delays varied.

## Connected Android phone

The Infinix X6711 ran the Capacitor debug APK before and after an in-place install. Tests used WebView input, DOM events and animation frames with warm application data. They exclude physical touch latency. An interrupted run with the app backgrounded was discarded. No phone cache was cleared.

| Interaction | Before | After |
|---|---:|---:|
| Median tab activation, six switches | 257 ms | 56 ms |
| Six rapid taps including six 85 ms waits | 874 ms | 793 ms |
| Anime vertical offset on return from 650 px | 0 px | 650 px |
| Enter Explore | 109 ms | 39 ms |
| Explore DOM descendants at card index 7 | 1,726 | 271 |
| Maximum YouTube frames mounted | 3 | 2 |
| 95th percentile frame interval during fast scroll | 36 ms | 20 ms |
| Frame intervals over 50 ms | 1 | 1 |
| Swipe start to embedded details open | 348 ms | 314 ms |
| Hamburger tap to fully open drawer | 275 ms | 229 ms |
| Manga details initial UI, two visits | 302 / 176 ms | 210 / 173 ms |
| LN details initial UI, two visits | 56 / 52 ms | 44 / 37 ms |
| Anime details initial UI, two visits | 142 / 145 ms | 150 / 92 ms |

Use the mobile nav and alternate Manga, LN and Anime twice. Time the click through aria-current and one further animation frame. For the burst use LN, Manga, Anime, LN, Anime, Manga. Both phone builds ended on Manga. For details, click Details once visible and wait for the details URL, disappearance of the home button and a heading or navigation control plus a frame. This does not measure full chapter or stream readiness. The final run also included a temporary native HTTP timing wrapper. Manga, LN and Anime home image counts dropped from 104, 174 and 114 to 31, 30 and 48 respectively at the sampled offsets. These counts include offscreen markup, not downloaded bytes.

Additional checks restored LN at 810 px, Manga at 550 px, Anime at 400 px, Library at its 104 px scroll limit and Explore at index 7. Library still took 223 and 191 ms to open. Swipe left opened an anime heading, and closing it allowed the hamburger drawer to open. Settings opened and Back returned to index 7. Neither drawer nor Settings exposed a dedicated Account button in this build.

### Video

Advance the snap container seven heights over 1.8 seconds via requestAnimationFrame and observe for 3.2 seconds more. A second final run recorded a 32 ms p95 interval and two gaps over 50 ms. A mutation trace showed no player creation on the six intermediate cards. Previously a trial implementation created an embed at each snap and produced a 127 ms p95, which led to the 280 ms settle delay.

Measure YouTube state 1 from the visible iframe only. One baseline run reached playing at 4.73 s from scroll start, another missed the five-second window. A final trace reached the destination player at 3.29 s. Isolated final single-card changes paused the previous player in 124 and 73 ms and reached playing in 2.39 and 2.07 s. Different trailers, provider availability and buffering prevent a reliable percentage comparison. State 1 is a proxy for playback, not a decoded-frame timestamp.

## Slower-device simulation

Production bundles ran in isolated headless Chromium at 375 x 855, DPR 2, touch input and 4x CPU slowdown. Synthetic Capacitor HTTP responses supplied 30 catalog items after 600 ms, with a 1,800 ms recent updates response in the cold/warm load tests. SVG covers took 350 ms. Each cold route used fresh storage, then reloaded with the same storage. Routing intercepted network traffic, so warm means persisted application data, not a guaranteed HTTP cache hit. The Explore candidate pool was preseeded. Native notifications and App lifecycle plugins were unavailable. This is not a second physical phone.

| Route | Cold Details button before / after | Cold cover before / after | Warm Details button before / after | Warm cover before / after |
|---|---:|---:|---:|---:|
| Anime | 3,875 / 2,813 ms | 4,175 / 3,621 ms | 725 / 1,033 ms | 1,001 / 1,438 ms |
| Manga | 2,548 / 1,857 ms | 2,906 / 2,069 ms | 600 / 535 ms | 792 / 694 ms |
| LN | 3,025 / 2,417 ms | 3,276 / 2,789 ms | 1,403 / 540 ms | 1,575 / 708 ms |

Warm Anime reload regressed in this sample. A separate intermediate run measured 536 ms to controls and 851 ms to cover, so repeat on physical lower-end hardware before treating the difference as stable. The main bundle remains about 552 KB gzip.

In a separate throttled interaction pass with 600 ms source delays, rapid taps took 1,398 / 1,009 ms. The baseline still showed LN at the sample frame while the final build showed the requested Manga tab. Explore p95 was 52 / 9 ms with a lightweight mock iframe, and swipe-to-details took 582 / 192 ms. Mock video startup is excluded from playback results. Calls during this scenario fell from 6 to 1 for LocalAnimeHome, 20 to 11 for LocalMangaPage, and 9 to 2 for the unnamed AniList query group used by LN. Empty fixture results triggered retries for daily trends and novel resolution.

## Source timings and transport

With real source parsers in Chromium and fixed synthetic HTML, a 600 ms primary and 1,800 ms fallback, a validated novel probe fell from 1,803 to 602 ms. Time through the first chapter list fell from 3,011 to 1,210 ms. Reusing the verified page removed one fetch. Concurrent manga detail and chapter reads used two requests before and one after, with about the same elapsed time (606 / 616 ms). Both warm lookups completed within 1 ms. Each fixture returned one chapter. The manga test measures request sharing, not an upstream speedup.

Real phone traces included a MangaKatana request over two seconds, AniList page calls around 300–620 ms and an AllNovelFull 404. No local optimization guarantees a provider response. The installed APK uses Capacitor. The Tauri mobile HTTP dispatch test exercises a mocked Rust command boundary, without timing a native Tauri binary.

For regression checks run the tests in tests/mobile-sources.test.ts, tests/connectivity.test.ts and tests/anime-season.test.ts with tsx --test. Use isolated storage for cold fixtures. Never clear an audit phone's storage to simulate cold data.

## v5.1 preview

Use npm run android:audit for ARM64 Rust transport measurements. Record the app ID and version. The isolated debug package starts with independent caches.

The transformed Explore panel stays fixed while its anime-details-page child scrolls. Check the ambient layer stays at the top of the viewport and the toolbar sticks when swiping into details.
