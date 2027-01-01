# Changelog

All notable changes to `pntr` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2027-01-01

### Added
- Added phased folder loading indicator (`Scanning folder…` → `Reading .pntr…` → `Building search index…`, reusing the header `warming` dot when switching folders) and single-folder drag-and-drop onto `EmptyState` via `getAsFileSystemHandle()` with `webkitGetAsEntry()` fallback.
- Displayed tabular monospace per-subject PDF counts with ellipsis truncation and full-name tooltips in `SubjectFilter`, and auto-hid the subject rail for flat root-only folders so Search + Results take full width.
- Added relative-scoped `manifest.webmanifest` and linked it in `+layout.svelte` for installable offline PWA support (including subpath builds).
- Added pre-paint inline theme initialization in `app.html` with `prefers-color-scheme` fallback and matching CSS media fallback to eliminate light-mode FOUC.

### Changed
- Tuned light/dark `oklch` palette, opaque badge tints, and UI borders to meet WCAG AA contrast (`4.5:1` text / `3:1` controls), raised interactive hit targets to `30–34px` desktop / `40–44px` coarse-pointer touch, and fixed keyboard traversal (`#folder-input` ghost tab stop, `:focus-visible` clipping, and `Enter` on focused buttons).
- Extracted `CopyCommandStrip.svelte` for reused `uvx` command strips and moved folder/search orchestration from `+page.svelte` into `web/src/lib/session.svelte.ts`.
- Converted `HealthPanel` drift, scanned, and error drawers to native HTML `popover="auto"` / `popovertarget` for light-dismiss, `Escape`, mutual exclusion, and viewport-safe positioning.
- Swept `web/src/app.css` and component styles to replace ad-hoc spacing, font-size, and control-height values with semantic tokens (`--space-0-5`, `--space-1-5`, `--space-2-5`, `--text-2xs`, `--control-sm`, `--control-md`).
- Updated brand identity with the stacked `PN`/`TR.` favicon & PNG app icons (`icon-192.png`, `icon-512.png`, `icon-maskable.png`, `apple-touch-icon.png`), design-system-colored `.pntr` header logotype (`--fg` letters, `--accent` dot), and `<head>` description/theme-color/Open Graph metadata.

## [0.3.0] - 2026-12-29

### Added
- Self-contained `ROADMAP.md`, `CHANGELOG.md`, and updated `AGENTS.md` defining Task Mode and Release Mode workflows toward `v1.0.0`.
- `pntr --version` CLI flag.
- Repeatable CLI-only `--exclude <glob>` option and shared `.pntrignore` support across indexer discovery and web drift detection (zero-dep glob subset: `#` comments, `*`/`?`/`**`, trailing `/`).
- CLI `status` and `inspect` subcommands, per-subcommand `--quiet` / `--json` flags, and documented exit codes (`0` ok, `1` fatal error, `2` partial file errors on `index`).
- CLI `--offline` and `--threads <n>` flags on `pntr index`, with actionable Hugging Face cache/network error messages.
- Formal `shared/models.schema.json` (linked from `shared/models.json` and `indexer/src/pntr/models.json`) with schema validation in `test_models.py`.
- Displayed optional per-file `files[].error` reasons in the `HealthPanel` extraction errors drawer.
- Added one-click **Reload** folder actions in `FolderControl` and the `HealthPanel` drift popover (Chromium `FileSystemDirectoryHandle`), preserving the active query and valid subject filter.
- Added offline/network detection for ONNX model loading with a friendly status message and **Retry** worker recovery in `HealthPanel`.

### Changed
- Single-sourced `INDEXER_VERSION` from `importlib.metadata.version("pntr")` with an uninstalled fallback (`0.0.0+unknown`).
- Skipped serializing and rewriting `.pntr` on no-op runs (printing an "Up to date" summary) to preserve file bytes and mtime.
- Switched web reader drift hashing in `detectDrift()` to bounded concurrency (`6` files in flight) with `AbortSignal` cancellation on folder switches.
- Hoisted the Service Worker precache set to module scope and replaced automatic `skipWaiting()` with a subtle **Update available — Reload** header prompt.

### Fixed
- Isolated per-file hashing/read errors in the indexer, explicitly detected password-protected PDFs, and persisted optional `files[].error` reasons in `.pntr`.
- Normalized relative POSIX paths to Unicode `NFC` across indexer and web reader, skipped broken symlinks, and warned on unreadable directories during `os.walk`.
- Added a 250 ms time-budget guard and empty-pattern rejection to `searchRegex()` so slow regex patterns return partial results with a warning instead of stalling the tab.
- Added clipboard `execCommand` fallback and accessible header notices for denied clipboard permissions or blocked PDF pop-ups.
- Validated `.pntr` payload entry shapes, tuple bounds, and character offsets strictly in the web reader and caught `pointerFile.arrayBuffer()` read failures cleanly.

## [0.2.0] - 2026-12-28

### Added
- Compact bento-grid light/dark UI with self-hosted Atkinson Hyperlegible variable fonts (`web/`).
- Keyboard navigation (`/` focus, `↑`/`↓` result selection, `Enter` open PDF, `C` copy citation, `Escape` clear/blur).
- Last-opened folder persistence via IndexedDB (`FileSystemDirectoryHandle` with 1-click Reopen/Forget on Chromium).
- Explicit search mode switcher (`Auto`, `Hybrid`, `Lexical`, `Regex`), live ONNX status indicators, and color-coded per-result match badges with similarity percentages.
- Page-area hints (`Top` / `Middle` / `Bottom`) and `#page=N&view=FitH[,<top>]` PDF opening.
- GitHub Actions CI and GitHub Pages static deployment workflows, plus offline Service Worker caching.

### Changed
- Renamed project, CLI, and binary index container format to `pntr` / `.pntr`.
- Routed `q8`/int8 quantized ONNX models directly to WASM SIMD to avoid WebGPU CPU-fallback overhead.
- Improved hybrid search ranking with 300 ms semantic debounce, ES/EN stopword filtering in BM25, 3+ char prefix matching, semantic relevance cutoffs, and lexical-weighted RRF.

## [0.1.0] - 2026-12-25

### Added
- Initial `.pntr` v1 binary container format (24-byte preamble, uncompressed JSON header, gzipped JSON payload, 4-byte aligned per-vector symmetric `int8` vectors).
- One-shot Python CLI indexer (`indexer/`) using PyMuPDF, ONNX Runtime, and `Xenova/multilingual-e5-small` with incremental `(file_size, fast_hash)` reuse and atomic writes.
- Static Svelte 5 web reader (`web/`) with zero-copy `.pntr` parsing, custom BM25, regex, ONNX Web Worker semantic search, drift detection, and scanned-PDF warnings.
- Python-vs-JS ONNX embedding parity verification scripts (`fixtures/`).
