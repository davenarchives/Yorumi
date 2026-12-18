---
type: decision
status: accepted
date: 2026-12-18
owners: []
source_paths: [src/services/readingSources.ts, src/platform/sources/reading.ts, src-tauri/src/commands/reading.rs]
---

# Reading source identity

## Context
An early search hit may have no chapters. Different editions can share a title and chapter number.

## Decision
Use one catalog identity per series and keep the original provider on each chapter. Tauri handles HTTP and parses the embedded JSON for Comizy and NovelBuddy in Rust. TypeScript orchestrates existing adapters and the new native sources. Automatic selection starts two lookups and accepts a nonempty chapter list. A manual choice limits resolution to that provider. When a source fails, saved chapters remain available.

## Alternatives
Combining chapters by number can mix translations or web and print editions. Running all crawlers on every visit wastes bandwidth.

## Consequences
A fast partial list can win. Users can change the provider without deleting saved media. Download IDs remain source-specific. Provider failures temporarily reduce their priority. A timeout releases the caller but an outstanding network request may still finish.

## Validation
Exercise explicit selection, empty results, overlapping requests, chapter order, edition matching and exact catalog IDs in tests/reading-sources.test.ts. Audit the selectors and reader on Android.
