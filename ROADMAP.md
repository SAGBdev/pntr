# ROADMAP to `v1.0.0`

Active queue of self-contained tasks to make `pntr` a build-it-and-forget-it `1.0.0` release.

> **Workflow:** See [AGENTS.md](AGENTS.md). When a task is completed, **delete its block from this file** and **add a 1-line entry under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md)**.

---

## Milestone `v0.3.0` — Core Reliability & Contract Lock

Lock the `.pntr` v1 contract and harden both CLI and Web Reader against real-world folders, broken PDFs, and offline edge cases.

### 1.1 Single-source indexer version & `--version` flag
- **Files:** `indexer/src/pntr/container.py`, `indexer/src/pntr/cli.py`, `indexer/tests/test_cli.py`, `indexer/tests/test_container.py`
- **Scope:** Replace hardcoded `INDEXER_VERSION` in `container.py` with `importlib.metadata.version("pntr")` (with a clean fallback when running uninstalled) and add `pntr --version` to `argparse`.
- **Done when:** `pntr --version` prints the version from `pyproject.toml`, `header["indexer_version"]` matches `pyproject.toml` automatically, and unit tests cover both.

### 1.2 Skip rewriting `.pntr` on no-op runs
- **Files:** `indexer/src/pntr/cli.py`, `indexer/tests/test_cli.py`
- **Scope:** When all discovered PDFs match existing `.pntr` `(path, size, fast_hash)` entries, no files were deleted, model config matches, and `--force` is false, skip serializing and writing `.pntr` so `generated_at` and file mtime do not churn sync tools (OneDrive, Syncthing, Google Drive).
- **Done when:** Re-running `pntr index` on an unchanged folder leaves `.pntr` byte-identical with unchanged mtime, prints a clear "up to date" summary, and passes a unit test.

### 1.3 Isolate per-file I/O errors & persist error reasons in `.pntr`
- **Files:** `indexer/src/pntr/cli.py`, `indexer/src/pntr/pdf.py`, `indexer/tests/test_cli.py`, `indexer/tests/test_pdf_chunking.py`
- **Scope:** Wrap `compute_fast_hash` in error handling so one unreadable/locked PDF does not abort the whole indexing run; detect password-protected PDFs explicitly (`doc.needs_pass` → `"Password-protected PDF"`); store an optional `"error": str` field on `files[]` entries when `status == "error"` (backwards-compatible with schema v1).
- **Done when:** Unreadable, corrupt, and encrypted PDFs record `status: "error"` + `error` message without aborting the run, and unit tests cover each failure mode.

### 1.4 Windows/Linux path normalization & filesystem edge cases
- **Files:** `indexer/src/pntr/pdf.py`, `indexer/tests/test_pdf_chunking.py`
- **Scope:** Pass `onerror` to `os.walk` so unreadable subdirectories warn to stderr instead of silently skipping; guard against broken symlinks; normalize relative POSIX paths to Unicode `NFC` so accented folder/file names (e.g., `Física/`, `Álgebra/`) never trigger false drift across macOS, Linux, and Windows.
- **Done when:** NFD vs NFC paths normalize identically to NFC, unreadable dirs log a warning without crashing, and unit tests verify both.

### 1.5 Exclude patterns & `.pntrignore` support
- **Files:** `indexer/src/pntr/pdf.py`, `indexer/src/pntr/cli.py`, `web/src/lib/folder.ts`, `indexer/tests/test_cli.py`, `web/src/lib/folder.test.ts`
- **Scope:** Support `--exclude <glob>` (repeatable) and an optional root `.pntrignore` file (gitignore-style lines, comments `#`, blank lines) during PDF discovery. Teach `web/src/lib/folder.ts` to read `.pntrignore` if present in the folder so excluded PDFs are not reported as false drift.
- **Done when:** Ignored directories/globs are skipped by both indexer and browser drift detection, with unit tests on both sides.

### 1.6 CLI diagnostic subcommands (`status`, `inspect`) & flags
- **Files:** `indexer/src/pntr/cli.py`, `indexer/tests/test_cli.py`, `README.md`
- **Scope:** Add `pntr status <dir>` (dry-run drift report showing added/modified/deleted counts without loading ONNX), `pntr inspect <dir-or-file>` (prints header metadata, model, stats, scanned/error files, and container integrity check), `--quiet`, `--json`, and documented exit codes (`0` ok, `1` fatal error, `2` indexed with partial file errors).
- **Done when:** Both subcommands and flags work end-to-end with unit tests and concise usage docs in `README.md`.

### 1.7 CLI `--offline`, `--threads`, and download error UX
- **Files:** `indexer/src/pntr/embedder.py`, `indexer/src/pntr/cli.py`, `indexer/tests/test_cli.py`
- **Scope:** Add `--offline` (`local_files_only=True` in `hf_hub_download`) and `--threads <n>` (`ort.SessionOptions().intra_op_num_threads`) to `pntr index`. Catch Hugging Face network/cache errors and print a concise, actionable message instead of a raw traceback.
- **Done when:** `--offline` fails cleanly when uncached and succeeds when cached, `--threads` configures ONNX Runtime session options, and tests verify CLI wiring.

### 1.8 Formalize `shared/models.schema.json`
- **Files:** `shared/models.schema.json`, `shared/models.json`, `indexer/src/pntr/models.json`, `indexer/tests/test_models.py`
- **Scope:** Create `shared/models.schema.json` matching the `SPEC.md` model registry contract, link it via `"$schema"` if appropriate (keeping `shared/models.json` and `indexer/src/pntr/models.json` byte-equal), and validate all registry entries against required fields/types in `test_models.py`.
- **Done when:** Schema file exists and `pytest` validates `models.json` against every required field, type, and enum constraint.

### 1.9 Strict `.pntr` payload validation & error resilience in Web Reader
- **Files:** `web/src/lib/pointer.ts`, `web/src/lib/pointer.test.ts`, `web/src/routes/+page.svelte`
- **Scope:** Strengthen `isValidPayload()` to validate tuple shapes and index bounds (`fileIdx` in `files`, `pageIdx` in `pages`, non-negative char offsets) so corrupt `.pntr` files return `status: 'invalid'` instead of throwing during search. Catch `pointerFile.arrayBuffer()` failures in `applyLoadedFolder()` cleanly.
- **Done when:** Malformed payloads and out-of-bounds indices return `status: 'invalid'` with a clear reason, covered by unit tests.

### 1.10 Surface per-file extraction error reasons in `HealthPanel`
- **Files:** `web/src/lib/pointer.ts`, `web/src/lib/components/HealthPanel.svelte`
- **Scope:** Add optional `error?: string` to `PointerFileEntry` and render the reason next to each failed filename inside the `HealthPanel` extraction errors drawer when present.
- **Done when:** `.pntr` files with `error` strings display the reason in the drawer, and older `.pntr` files without `error` continue rendering cleanly.

### 1.11 One-click "Reload folder" after re-indexing
- **Files:** `web/src/routes/+page.svelte`, `web/src/lib/components/FolderControl.svelte`, `web/src/lib/components/HealthPanel.svelte`
- **Scope:** Retain the active `FileSystemDirectoryHandle` (Chromium) in memory so users can click **Reload** in the header or inside the drift popover to re-read `.pntr` and re-run drift detection in place without re-opening the OS folder picker.
- **Done when:** Clicking Reload refreshes `.pntr`, clears resolved drift, preserves current query/subject when valid, and is hidden cleanly on Firefox/Safari fallback.

### 1.12 Non-blocking drift hashing & bounded concurrency
- **Files:** `web/src/lib/folder.ts`, `web/src/lib/folder.test.ts`, `web/src/routes/+page.svelte`
- **Scope:** Replace sequential `await computeFastHash` in `detectDrift()` with bounded concurrency (e.g., 6 files in flight) and an `AbortSignal` so switching folders mid-drift cancels stale work immediately.
- **Done when:** `detectDrift()` supports `AbortSignal`, hashes concurrently without blocking folder switches, and passes unit tests.

### 1.13 Regex ReDoS / slow-pattern guard
- **Files:** `web/src/lib/search/regex.ts`, `web/src/lib/search/search.test.ts`
- **Scope:** Add a per-search wall-clock time budget check across pages in `searchRegex()` (e.g., 250 ms) that stops scanning and returns partial results with a clear warning in `error` if a pathological pattern stalls, and reject obviously empty/invalid patterns cleanly.
- **Done when:** Slow regex queries abort gracefully instead of hanging the tab, returning a clear warning, with unit test coverage.

### 1.14 Worker crash recovery & offline ONNX retry UX
- **Files:** `web/src/lib/worker/embed-client.ts`, `web/src/lib/worker/embed.worker.ts`, `web/src/routes/+page.svelte`, `web/src/lib/components/HealthPanel.svelte`
- **Scope:** Detect offline/network failures during ONNX model fetch and display a friendly status ("Offline — lexical & regex ready; connect once to cache semantic model"). Add a **Retry** button in `HealthPanel` when `semanticState === 'error'` that cleanly disposes and re-initializes the worker.
- **Done when:** Users can recover from offline start or worker errors via Retry without reloading the page or re-picking the folder.

### 1.15 Service Worker precache optimization & update prompt
- **Files:** `web/src/service-worker/index.ts`, `web/src/routes/+page.svelte`
- **Scope:** Hoist `precacheSet` out of the `fetch` handler so it is computed once instead of on every request. Avoid surprising mid-session `skipWaiting()` reloads—surface a subtle "Update available — Reload" action when a new SW version is waiting, and verify offline reload under `/pntr/` subpath.
- **Done when:** `precacheSet` is module-scoped, SW updates notify cleanly without breaking active sessions, and `pnpm --dir web build` succeeds cleanly.

### 1.16 Clipboard & popup-blocker feedback
- **Files:** `web/src/routes/+page.svelte`, `web/src/lib/components/ResultRow.svelte`
- **Scope:** Stop silently swallowing `navigator.clipboard.writeText` errors (provide an inline fallback or brief error feedback) and detect `window.open(...) === null` in `openPdfHit()` to show a non-intrusive notice if the browser blocked the PDF tab.
- **Done when:** Blocked popups and denied clipboard permissions produce visible, accessible feedback instead of failing silently.

---

## Milestone `v0.4.0` — Branding, PWA & Design System

Nail down visual identity, installable offline PWA support, strict token compliance, and polished UI/accessibility primitives.

### 2.1 Finalize brand mark, favicons & meta tags
- **Files:** `web/src/lib/assets/favicon.svg`, `web/src/lib/components/HeaderBar.svelte`, `web/src/routes/+layout.svelte`, `web/src/app.html`, `web/static/`
- **Scope:** Refine the `pntr` mark and favicon SVG, add PNG app icons (`icon-192.png`, `icon-512.png`, `icon-maskable.png`, `apple-touch-icon.png`), and add `<meta name="description">`, light/dark `<meta name="theme-color">`, and Open Graph metadata.
- **Done when:** Brand mark is consistent across header and icons, all assets resolve under `/` and `/pntr/`, and `<head>` metadata is complete.

### 2.2 Installable PWA `manifest.webmanifest`
- **Files:** `web/static/manifest.webmanifest`, `web/src/routes/+layout.svelte`
- **Scope:** Add a relative-scoped `manifest.webmanifest` (`display: "standalone"`, `start_url: "./"`, `scope: "./"`, theme/background colors matching the dark bento palette) and link it from `+layout.svelte`.
- **Done when:** Chromium recognizes `pntr` as an installable offline PWA both locally and under a subpath build (`BASE_PATH=/pntr`).

### 2.3 Eliminate theme FOUC & support `prefers-color-scheme`
- **Files:** `web/src/app.html`, `web/src/routes/+page.svelte`, `web/src/app.css`
- **Scope:** Add a minimal inline `<script>` in `app.html` before first paint that reads `localStorage['pntr-theme']` or falls back to `window.matchMedia('(prefers-color-scheme: light)')` and sets `document.documentElement.dataset.theme`. Sync `theme` state in `+page.svelte` from that initial value.
- **Done when:** Reloading in light mode produces zero dark-to-light flash, and first-time visitors match their OS theme automatically.

### 2.4 Design-system token sweep (zero magic values)
- **Files:** `web/src/app.css`, `web/src/lib/components/*.svelte`
- **Scope:** Audit all component `<style>` blocks against `web/SPEC.md` Section 3: add missing semantic/primitive tokens (`--space-1-5`, `--space-2-5`, `--text-2xs`, `--control-sm`, `--control-md`) in `app.css` and replace raw one-off `rem`/`px` spacing, font sizes, and control heights across components.
- **Done when:** No ad-hoc magic spacing/font/height values remain in components, and visual layout holds at `390px`, `800px`, and `1280px`.

### 2.5 Native Popover API for `HealthPanel` drawers
- **Files:** `web/src/lib/components/HealthPanel.svelte`
- **Scope:** Replace `<details class="footer-drawer">` popovers with native HTML `popover` + `popovertarget` so clicking outside or pressing `Escape` dismisses them, opening one closes the others, and positioning stays inside the viewport on narrow screens.
- **Done when:** All three health drawers (drift, scanned, errors) support light-dismiss, `Escape`, mutual exclusion, and zero horizontal overflow on `390px` viewports.

### 2.6 Extract shared UI primitives & slim `+page.svelte`
- **Files:** `web/src/routes/+page.svelte`, `web/src/lib/components/CopyCommandStrip.svelte`, `web/src/lib/components/EmptyState.svelte`, `web/src/lib/components/HealthPanel.svelte`, `web/src/lib/session.svelte.ts` (or similar)
- **Scope:** Extract the duplicated copyable `uvx` command strip into `CopyCommandStrip.svelte` and move folder/search state orchestration out of the 875-line `+page.svelte` into a clean Svelte 5 `.svelte.ts` state module.
- **Done when:** `+page.svelte` is a concise view/event wiring shell, all existing unit and E2E tests pass unchanged, and `pnpm --dir web check && pnpm --dir web lint` are clean.

### 2.7 WCAG AA contrast, hit targets & keyboard focus audit
- **Files:** `web/src/app.css`, `web/src/lib/components/SearchBar.svelte`, `web/src/lib/components/SubjectFilter.svelte`, `web/src/lib/components/HealthPanel.svelte`, `web/src/lib/components/ResultRow.svelte`
- **Scope:** Verify all light and dark `oklch` text/badge/border combinations meet WCAG AA (`4.5:1` text, `3:1` UI controls); bring undersized interactive controls (`clear-btn`, `footer-drawer` triggers, `subject-item`) to at least `28–32px` desktop / `40–44px` touch targets; verify `:focus-visible` ring visibility on every control.
- **Done when:** All color pairs pass AA contrast in both themes and full keyboard-only traversal works without focus traps.

### 2.8 Subject rail counts & auto-hide for flat folders
- **Files:** `web/src/lib/components/SubjectFilter.svelte`, `web/src/routes/+page.svelte`, `web/src/app.css`
- **Scope:** Display per-subject PDF counts beside each subject item, truncate long subject names cleanly with tooltips, and hide the subject rail cleanly when a folder only contains root-level PDFs (`subjects` is only `['(root)']`).
- **Done when:** Subject counts render in tabular monospace, flat folders give full width to Search + Results, and split-screen/mobile layouts remain intact.

### 2.9 Folder loading indicator & drag-and-drop onto `EmptyState`
- **Files:** `web/src/routes/+page.svelte`, `web/src/lib/components/EmptyState.svelte`, `web/src/lib/folder.ts`
- **Scope:** Add an `isLoadingFolder` visual indicator while walking directories, parsing `.pntr`, and building BM25; allow dropping a folder directly onto `EmptyState` (using `getAsFileSystemHandle()` on Chromium with `webkitGetAsEntry()` fallback where supported).
- **Done when:** Large folder loads show clear progress/busy state, and dropping a folder loads it identically to the folder picker.

---

## Milestone `v0.5.0` — Search Quality & Daily Ergonomics

Make daily studying noticeably faster without adding bloat or violating non-goals.

### 3.1 Filename & relative-path boost in BM25
- **Files:** `web/src/lib/search/bm25.ts`, `web/src/lib/search/search.test.ts`
- **Scope:** Index accent-folded filename and relative path tokens alongside page body text with a modest field weight so queries like `"guia 3"` or `"parcial 2024"` surface matching files even when those words only appear in the filename.
- **Done when:** Filename/path queries return expected hits without drowning out strong body-text matches, verified by unit tests.

### 3.2 Multi-match count & snippet boundary polish
- **Files:** `web/src/lib/search/types.ts`, `web/src/lib/search/bm25.ts`, `web/src/lib/search/regex.ts`, `web/src/lib/search/snippet.ts`, `web/src/lib/components/ResultRow.svelte`
- **Scope:** Expose per-page match count on `SearchHit` (display e.g. `3×` subtly next to `p.14` when > 1), and ensure snippet truncation snaps to word boundaries without splitting surrogate pairs or math tokens.
- **Done when:** Multi-hit pages show match counts cleanly, snippets never split mid-word/surrogate, and snippet unit tests pass.

### 3.3 Recent queries & mode/subject keyboard shortcuts
- **Files:** `web/src/routes/+page.svelte`, `web/src/lib/components/SearchBar.svelte`
- **Scope:** Keep the last 10 non-empty queries per folder in `sessionStorage` (recallable with `ArrowUp` when `#search-input` is empty) and add non-conflicting shortcuts for search modes (`Alt+1` Auto, `Alt+2` Hybrid, `Alt+3` Lexical, `Alt+4` Regex).
- **Done when:** Recent queries cycle cleanly without interfering with result `ArrowUp`/`ArrowDown` navigation, and mode shortcuts work reliably.

### 3.4 Result sort toggle (Relevance vs. File & Page Order)
- **Files:** `web/src/routes/+page.svelte`, `web/src/lib/components/ResultsPanel.svelte`
- **Scope:** Add a compact toggle in `ResultsPanel` header to switch between **Relevance** (default) and **File / Page order** (`path`, then `pageNum`) for reviewing all hits sequentially across a textbook or subject.
- **Done when:** Toggling sort reorders displayed hits immediately, resets/preserves active cursor cleanly, and works across all search modes.

---

## Milestone `v1.0.0` — Release Engineering, Cross-OS CI & Freeze

Make distribution, CI, and documentation rock-solid so the repo can sit untouched and keep working.

### 4.1 Cross-OS & stricter CI pipeline
- **Files:** `.github/workflows/ci.yml`, `indexer/pyproject.toml`
- **Scope:** Add a `windows-latest` job for `indexer` `pytest`; add `ruff check` and `ruff format --check` to the Python CI job; add a version-sync check ensuring `indexer/pyproject.toml` and `web/package.json` match; add a `workflow_dispatch` (or scheduled) ONNX parity check job.
- **Done when:** CI runs green on both Ubuntu and Windows with Python lint/format checks and version-sync verification.

### 4.2 Automated release workflow & pinned `uvx` distribution
- **Files:** `.github/workflows/release.yml`, `indexer/pyproject.toml`, `web/src/routes/+page.svelte`, `README.md`
- **Scope:** Add a tag-triggered (`v*`) GitHub Actions workflow that builds the Python wheel/sdist, attaches them to a GitHub Release (and optionally publishes to PyPI via OIDC trusted publishing), and updates the copyable `uvx` command in `web/` and `README.md` to use the pinned release/PyPI package instead of mutable `main`.
- **Done when:** Tagging `v1.0.0` produces a reproducible release artifact and the documented `uvx` command is version-pinned.

### 4.3 Expand Playwright E2E coverage
- **Files:** `web/src/routes/page.svelte.e2e.ts`
- **Scope:** Add E2E tests for: theme toggle + reload persistence (no FOUC), mobile (`390×844`) and split-screen (`800×720`) zero-horizontal-overflow assertions, HealthPanel popover open/Escape/light-dismiss, `schema_mismatch` and `invalid_index` states, and offline Service Worker reload.
- **Done when:** All new E2E tests pass reliably in `pnpm --dir web exec playwright test` and CI.

### 4.4 Freeze `SPEC.md`, `web/SPEC.md`, and `README.md` for `v1.0.0`
- **Files:** `SPEC.md`, `web/SPEC.md`, `README.md`
- **Scope:** Remove outdated `v0.1.0`/`v0.2.0` transition wording in `SPEC.md`, document the `.pntr` v1 stability guarantee and optional `files[].error` field, update `README.md` with the final `1.0.0` `uvx` command, live GitHub Pages URL, and updated CLI options/subcommands.
- **Done when:** All docs accurately reflect the shipped `1.0.0` behavior with zero stale references.
