# Frontend SPEC: `web/` (Pointer Static Reader)

> Companion to root [SPEC.md](../SPEC.md). This document defines both the **Frontend UI & Styling Standards** and the **Pointer-specific technical architecture, state contracts, and keyboard/accessibility behavior** for the Svelte 5 static web reader.

---

## Frontend UI & Styling Standards

### 1. Document Structure & Semantic HTML (No Div Soup)

- Build page structure with native landmarks first: `<header>`, `<nav>`, `<main>`, `<aside>`, `<footer>`, `<section>`, `<article>`, `<figure>`, `<figcaption>`, `<search>`.
- **Zero decorative wrapper `<div>`s:** Never wrap an element in a `<div>` solely to add padding, margin, width, flex/grid, or a border when the element itself (or its semantic parent) can hold those styles. Before adding a `<div>`, check if a real HTML element fits or if CSS Grid/Flexbox on the parent handles it.
- Keep one `<h1>` per view and never skip heading levels for visual size — style heading classes/tokens separately from heading rank.
- Native interactive controls only: `<button type="button">` for actions, `<a href>` for navigation. Never put click handlers, `role="button"`, or `tabindex` on `<div>`/`<span>`.
- Use `<dl>`/`<dt>`/`<dd>` for label–value pairs, `<ul>`/`<ol>` for lists (including nav lists), `<table>` with `<th>` scopes for tabular data, and `<dialog>` / Popover API before custom JS overlays.
- Label landmarks and icon-only controls (`aria-label` or `aria-labelledby` when multiple `<nav>`s or repeated labels like "Edit"/"Open" exist). Use ARIA only to fill gaps HTML cannot express.

### 2. Layout Architecture (Do Not Guess Grids)

- **Layout shells belong at the layout layer, not repeated inside pages.** Define page shell regions (header, rails/sidebar, main content, footer) once in `+layout.svelte` / `app.css` with named CSS Grid areas or explicit track tokens.
- **Avoid nested card boxes.** Do not put bordered/elevated cards inside bordered/elevated cards, and do not default to "everything is a rounded white box with a drop shadow." Use whitespace, alignment, hairlines (`border-block-start`), and typography hierarchy first.
- **Intrinsic sizing before breakpoints:** Use `grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--card-min)), 1fr))`, Flexbox with `gap`, and `minmax(0, 1fr)` on shrinkable grid tracks (prevents horizontal overflow from long words, code blocks, or tables).
- Reserve `@media` queries for macro page-shell shifts only; use `@container` queries for components that adapt to their slot.
- Never use negative margins, magic pixel offsets, `height: 100vh` (use `dvh` or intrinsic flow), or `position: absolute` to fake normal document layout.
- Respect content width: prose caps at `60ch–72ch`; wide tables, diagrams, and code scroll inside their own `overflow-x: auto` container so the document itself never scrolls horizontally.
- **Media:** Always reserve intrinsic dimensions (`aspect-ratio` or `width`/`height`). Eager-load above-the-fold hero/LCP images (`fetchpriority="high"`); lazy-load the rest.

### 3. Tokens & Color (`oklch`)

- Enforce a strict 2-tier token system:
  1. **Primitives:** raw palette, type scale, space scale, radii, z-index layers, breakpoints.
  2. **Semantics:** surface (`--bg`, `--bg-subtle`), text (`--fg`, `--fg-muted`), border (`--border`), interactive/accent (`--accent`, `--signal`), status, and match kinds (`--match-lexical`, `--match-hybrid`, `--match-semantic`, `--match-regex`, `--mark`).
- Components consume **semantic tokens only**. No hardcoded hex/RGB/HSL values, arbitrary z-indexes, or one-off pixel spacing inside component styles.
- Define colors in `oklch` with restrained chroma so text and UI stay inside sRGB gamut and meet WCAG AA contrast (`4.5:1` body text, `3:1` large text and non-text UI boundaries).
- Derive light/dark and interaction states (`hover`, `active`, `subtle`, `tint`) with `light-dark()` and `color-mix(in oklch, ...)` rather than inventing extra palette tokens.

### 4. Typography & Spacing

- Fluid display headings use `clamp(min, preferred, max)` where `preferred` **always** combines `rem` with a viewport/container unit (e.g., `clamp(2rem, 1.4rem + 2.5vw, 3.5rem)`) so browser zoom works properly.
- Body text, metadata, labels, and UI controls stay in stable `rem` units — never scale body copy below `0.875rem` for readability or let labels shrink with viewport width.
- Set unitless `line-height` (tight for display `1.05–1.2`, comfortable for body `1.5–1.65`).
- Apply `text-wrap: balance` on headings and `text-wrap: pretty` on prose.
- Use logical properties everywhere (`margin-inline`, `padding-block`, `border-inline-start`, `inset-block-start`, `text-align: start`) — no physical `left`/`right`/`top`/`bottom` unless strictly geometric.
- Space rhythm uses `gap` on flex/grid containers instead of fragile child `margin-top`/`margin-bottom` hacks.

### 5. CSS Architecture

- Declare `@layer` order once upfront (`@layer reset, base, tokens, components, utilities;`) to avoid specificity wars and `!important`.
- Keep global component styles minimal and reusable; avoid deeply nested selectors or tying CSS selectors to generated DOM structure.
- Stick to Baseline Widely Available CSS features; do not pull in JS layout libraries or heavy polyfills when native CSS covers it.
- Do not add duplicate inline utility strings across multiple components — extract a shared primitive or component class when a pattern repeats 3+ times.

### 6. Components, States & Motion

- Keep three clean layers:
  1. **Layout primitives** (shell, stack, container, split)
  2. **UI primitives** (button, link, icon, dialog, popover, tooltip)
  3. **Domain compositions** (search bar, health rail, result row/card, empty state)
- Every interactive control must have: visible `:focus-visible` ring (`outline` with `outline-offset`, never `outline: none` without a replacement), comfortable hit target (at least `24×24px` CSS minimum; `44×44px` preferred on touch), and clear `hover`, `active`, and `disabled` states.
- Cover `loading`, `empty`, and `error` states **only where data is async or user-driven** — do not invent dead branches on static components.
- Keep motion restrained and always honor `@media (prefers-reduced-motion: reduce)`. Prefer `transform` and `opacity`; only animate other properties when it materially improves the design, and check frame cost for large or frequent effects.

### 7. Anti-Defaults Checklist (Review Before Finishing UI Work)

- [ ] No unnecessary wrapper `<div>`s or nested bordered cards.
- [ ] No horizontal page overflow on narrow (`390px`) or desktop (`1280px+`) viewports.
- [ ] No hardcoded colors, magic pixel offsets, or arbitrary `z-index` values.
- [ ] Keyboard navigation works end-to-end with visible `:focus-visible` states.
- [ ] One `<h1>`, logical heading hierarchy, proper landmark labels.
- [ ] Changed _only_ what was asked — no unrequested layout drift, extra dependencies, or new test files.

---

## Pointer Frontend Technical Architecture

### 8. Stack & Build Constraints

- **Framework:** Svelte 5 (runes mode enforced for project code via [vite.config.ts](vite.config.ts)) + SvelteKit (`@sveltejs/adapter-static`, 100% static prerendered SPA).
- **100% Offline After First Visit:** Zero external CDN fonts or scripts; everything runs locally once static assets and the ONNX model are cached.
- **Zero Extra UI/CSS Dependencies:** Native CSS with `@layer`, `oklch`, `light-dark()`, and `color-mix(in oklch, ...)` in `src/app.css` + scoped Svelte styles.
- **Subpath Hosting Ready (GitHub Pages):** Static assets, icons, and Web Worker URLs (`new URL(..., import.meta.url)`) must work both at `/` and under a repository subpath (`/university-pointer-experiment/`).
- **No Custom PDF Viewer:** Hits open in the browser's built-in PDF viewer via `blob:` URLs with `#page=N&view=FitH[,<approxTop>]`.

### 9. Module & Component Structure

Pure TypeScript logic (search, binary parsing, folder I/O, IndexedDB, Web Worker) lives under `src/lib/` and is unit-tested in Node via Vitest. The UI layer splits cleanly across layout, primitives, and domain compositions:

```text
web/src/
├── app.css                         # @layer order, primitive + semantic oklch tokens, reset, base, layout primitives
├── routes/
│   ├── +layout.svelte              # Imports app.css, page shell grid regions, <svelte:head>
│   └── +page.svelte                # Thin state orchestrator (folder lifecycle, search, keyboard shortcuts)
└── lib/
    ├── components/
    │   ├── HeaderBar.svelte        # Brand mark, FolderControl, and dark/light theme switch
    │   ├── FolderControl.svelte    # Unified active folder name + Change button, Reopen/Forget (Chromium), hidden webkitdirectory fallback
    │   ├── EmptyState.svelte       # empty, missing-index, schema-mismatch, invalid-index + copyable uvx cmd
    │   ├── SubjectFilter.svelte    # Top-left active subject rail (wide) → 1-row horizontal chip strip (split-screen/mobile)
    │   ├── HealthPanel.svelte      # Slim bottom status footer: <dl> stats, ONNX warm-up, upward warning drawers, keyboard hints
    │   ├── SearchBar.svelte        # <search>, #search-input (/), mode indicator + ONNX status, segmented mode switcher
    │   ├── ResultsPanel.svelte     # Scrollable results bento pane, live match count/timing output, idle/empty states
    │   └── ResultRow.svelte        # Match badge, metadata (file/subject/page/area), XSS-safe snippet, Open/Copy actions + @container layout
    ├── folder.ts                   # Directory walk, fast hash, drift detection, Blob URL & FitH fragment builder
    ├── folder-store.ts             # IndexedDB FileSystemDirectoryHandle persistence (Chromium only)
    ├── pointer.ts                  # Zero-copy .pointer v1 binary parser
    ├── search/                     # bm25.ts, regex.ts, vector.ts, hybrid.ts, router.ts, snippet.ts, types.ts
    └── worker/                     # embed-client.ts, embed.worker.ts (WASM SIMD for q8, WebGPU for fp16/fp32)
```

- Use Svelte 5 runes only (`$state`, `$derived`, `$props`, `$effect` strictly for external browser/DOM sync). Avoid deprecated `{@const}` tags in templates.

### 10. UI State Machine & Preserved DOM Contracts

Keep these stable attributes and hooks so styling and [page.svelte.e2e.ts](src/routes/page.svelte.e2e.ts) stay reliable:

| Hook                        | Values / Role                                                          | Meaning                                                                |
| :-------------------------- | :--------------------------------------------------------------------- | :--------------------------------------------------------------------- |
| `main[data-state]`          | `empty \| missing-index \| schema-mismatch \| invalid-index \| loaded` | Top-level view state                                                   |
| `main[data-model-mismatch]` | `"true"` or omitted                                                    | Unsupported index model (regex & lexical stay active, hybrid disabled) |
| `[data-semantic-state]`     | `idle \| unsupported \| warming-up \| ready \| error`                  | Web Worker ONNX lifecycle                                              |
| `output[data-mode]`         | `hybrid \| lexical \| regex`                                           | Active resolved search mode                                            |
| `article[data-match-kind]`  | `lexical \| hybrid \| semantic \| regex`                               | Match origin for styling                                               |
| `span[data-match-badge]`    | `lexical \| hybrid \| semantic \| regex`                               | Match-type badge pill                                                  |
| `#folder-input`             | `<input type="file" multiple webkitdirectory>`                         | Must stay in DOM for Firefox/Safari & Playwright `setInputFiles`       |
| `#search-input`             | `<input type="search">`                                                | Primary query box (`/` shortcut target)                                |

### 11. Search Pipeline & Progressive Rendering

1. **Immediate Literal Path (`0 ms`):** Keystrokes execute `searchRegex` or `Bm25Index.search` (accent-folded, ES/EN stopwords filtered outside quotes, 3+ char prefix matching) synchronously and render immediately.
2. **Debounced Semantic Path (`300 ms`):** In `hybrid` mode with `semanticState === 'ready'`, typing schedules ONNX embedding after `300 ms` (`waiting for ONNX…` → `running ONNX…`). Pressing `Enter` in the search box, changing mode, changing subject, or completing warm-up flushes immediately.
3. **Hybrid Ranking:** Vector search applies `minScore: 0.79`, `maxScoreDrop: 0.08`, and `limit: 25`; RRF weights lexical (`1.4`) above semantic (`1.0`) while preserving `semanticScore` for badge display.
4. **Race Safety & Zero CLS:** Monotonic `searchSeq` + `EmbedClient` `AbortError` superseding prevent stale overwrites. Reserve stable block height for the live status/ONNX output line so progressive updates never shift layout vertically.
5. **XSS & Memory Safety:** Never use `{@html}`; render `<mark>` highlights strictly via `splitHighlights()`. Open `blob:` PDFs with `noopener,noreferrer` and revoke Blob URLs + terminate the worker on folder switch and unmount.

### 12. Keyboard Navigation Contract

| Key                     | Context                                     | Action                                                                                |
| :---------------------- | :------------------------------------------ | :------------------------------------------------------------------------------------ |
| `/`                     | Outside form inputs                         | Focus `#search-input`                                                                 |
| `Escape`                | Inside `#search-input`                      | Clear non-empty query, or blur input if empty                                         |
| `ArrowDown` / `ArrowUp` | Loaded state with results                   | Move active result cursor (`activeHitIndex`) + `scrollIntoView({ block: 'nearest' })` |
| `Enter`                 | Result selected via arrows                  | Open selected PDF hit (`#page=N&view=FitH[,<approxTop>]`)                             |
| `Enter`                 | `#search-input` focused, no result selected | Flush pending ONNX debounce immediately                                               |
| `c`                     | Outside inputs, result selected             | Copy selected hit citation (`filename p.N`)                                           |

### 13. Browser Compatibility & Verification

- **Chromium (Chrome, Edge, Brave, etc.):** `showDirectoryPicker`, IndexedDB `FileSystemDirectoryHandle` persistence (`Reopen` / `Forget`, auto-reopen when read permission is already granted), `FitH` PDF zoom/scroll.
- **Firefox & Safari:** `<input webkitdirectory>` fallback (`Choose folder`), Reopen/Forget hidden cleanly, `#page=N` PDF opening.
- **Required Verification:**
  1. `pnpm --dir web check` (`0` errors, `0` warnings)
  2. `pnpm --dir web lint` (Prettier + ESLint clean)
  3. `pnpm --dir web test:unit --run --project server` (all unit tests pass)
  4. `pnpm --dir web build` (static build succeeds)
  5. `pnpm --dir web exec playwright test` (E2E suite passes when Playwright browser is installed)

---

## Visual Design & Taste

- **Visual reference / mood:** Inspired by `oklch.com` and Evil Martians' devtool guidelines (_Devs in mind_) — tactile, high-density precision instrument built to fit cleanly inside a single small-laptop screen (`1280×720`) **and** survive half-screen tiled study sessions (`700–900px` beside a PDF viewer) with zero outer page scroll on desktop. High-contrast framing, rounded bento surfaces (`1.375rem`), recessed plum-charcoal controls, monospace telemetry & keycaps, restrained toolbars, and zero drop shadows.
- **Primitive `oklch` palette (light & dark):**
  - Ground: `light-dark(oklch(0.955 0.007 82), oklch(0 0 0))` (pure black frame in dark mode; warm archival paper in light mode to soften alt-tabbing into bright white PDFs).
  - Bento surface: `light-dark(oklch(0.994 0.003 82), oklch(0.275 0.013 300))` (`#2c2a30` charcoal-plum tint in dark mode).
  - Control / recessed surface: `light-dark(oklch(0.93 0.009 82), oklch(0.355 0.02 300))` (`#423d48` step in dark mode).
  - Warm amber primary accent: `light-dark(oklch(0.52 0.135 66), oklch(0.74 0.115 79))` (derived from `oklch(0.7 0.1 79)`).
  - Match accents (all sRGB-safe `oklch`, WCAG AA): Lexical emerald (`152°`), Hybrid cobalt (`250°`), Semantic violet (`305°`), Regex amber (`75°`).
- **Typography & scale:** Self-hosted offline variable fonts (`@fontsource-variable/atkinson-hyperlegible-mono` and `@fontsource-variable/atkinson-hyperlegible-next`, zero CDN requests) with system fallbacks — monospace (`'Atkinson Hyperlegible Mono Variable', ui-monospace, ...`) for instrument chrome, titles, numeric readouts, keycaps, badges, and search input; sans (`'Atkinson Hyperlegible Next Variable', system-ui, ...`) for multi-line PDF snippets so academic prose and math/engineering identifiers (`1 / l / I`, `0 / O`) stay effortlessly scannable. Shared type tokens (`--text-xs: 0.75rem`, `--text-sm: 0.8125rem`, `--text-base: 0.875rem`, `--text-md: 0.9375rem`) live in `src/app.css`.
- **Layout density & control hierarchy:**
  - **Wide desktop (`>= 64rem` / `1024px`):** Top-down, left-to-right control flow inside a `100dvh` 3-row shell (`HeaderBar` / `Main` / `StatusFooter`). Active **Subjects** filter takes prime top-left real estate (`minmax(13.25rem, 15.25rem)`), directly governing **Search** + independently scrollable **Results** on the right. Passive telemetry (`PDFs · pp · chunks`), ONNX model state, upward-opening warning drawers, and keyboard hints live in a single slim bottom panel footer.
  - **Split-screen tiled (`44rem–63.99rem` / `704px–1023px`):** Still locked to `100dvh`; the left rail collapses into a 1-row horizontal scrollable Subjects chip strip between Search and Results so Search & Result rows get 100% of the window width (`@container` adjusts row header wrapping below `36rem`).
  - **Narrow mobile (`< 44rem`):** Natural vertical flow (`Search → Subjects → Results → StatusFooter`), zero horizontal overflow.
- **Signature details:** Restrained header toolbar (hidden fallback picker on Chromium while preserving `#folder-input`), square outlined shortcut keycaps (`/` `↑` `↓` `↵` `C`), recessed segmented mode switcher (`Auto | Hybrid | Lexical | Regex`), tactile pill theme switch, hairline-separated results inside a single bento pane (no nested cards), warm amber `<mark>` highlights, and an unmistakable `4px` amber bar + inset hairline highlight for the active keyboard cursor.
