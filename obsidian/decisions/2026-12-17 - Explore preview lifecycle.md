---
type: decision
status: accepted
date: 2026-12-17
owners: []
source_paths:
  - src/pages/ExplorePage.tsx
  - src/features/explore/recommendation/useExploreFeed.ts
---

# Separate visible previews from settled Explore navigation

## Context

Android WebView can emit scrollend at every snap during rapid navigation. Constructing a YouTube player for each skipped slide stalled rendering on the audit device.

## Decision

Pause offscreen playback on the halfway crossing and immediately activate an existing preview. Commit a missing mobile player after 280 ms without scrolling. Keep a single optional next embed paused once active playback starts. Retain the mobile feed and slide in memory for ten minutes across route changes.

## Alternatives

Mounting all cards increased the cost of progress updates. Creating a fresh iframe on each scrollend also delayed frames during fast scrolling.

## Consequences

Skipped slides retain a title and snap geometry. A cold preview can incur the settle delay. Explicit refresh resets the session and the background page does not keep playing.

## Validation

See [[runbooks/Mobile Performance]] for WebView timings and the iframe mutation trace.
