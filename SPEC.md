# SPEC: university-pointer-experiment

> Reference: [Issue #1](https://github.com/SAGBdev/university-pointer-experiment/issues/1)

## 1. Overview & Goal
A fast, dependable, local-first search utility for university subject folders. Point it at a directory of PDFs, search naturally (regex, lexical, or semantic), get the exact file, page, and matched line, and jump straight to that page.

**Core Philosophy:** Just a pointer. No AI chat wrapper, no custom PDF viewer, no cloud backend, and no native desktop packaging.

---

## 2. Scope & Non-Goals

### In Scope (v1)
* **Offline CLI Indexer (`uvx`):** Extracts PDF text, computes quantized embeddings, and writes a single portable `.pointer` file inside the target directory.
* **Static Web Reader (Svelte):** Runs 100% client-side with zero backend required for daily searching. Reads `.pointer` and the folder's PDFs in read-only mode.
* **Natural Search Routing:** Auto-detects regex, lexical, or hybrid/semantic intent with a visible, manually overridable mode pill.
* **Cross-OS Portability:** Works identically on Windows and Linux over synced or copied folders.
* **Explicit Health & Drift Signals:** Surfaces unindexed/modified PDFs, scanned/image-only PDFs, and version mismatches clearly in the UI.

### Explicit Non-Goals (v1)
* No conversational/RAG chat interface or LLM summarization.
* No custom PDF rendering engine (opens hits in the browser's built-in viewer at `#page=N`).
* No native installers (`.exe`, `.msi`, `.AppImage`, Tauri, Electron).
* No BYOK, Ollama, or remote/OpenAI-compatible embedding endpoints (keeps `.pointer` indexes 100% offline-portable and avoids browser CORS/Private Network Access friction).
* No OCR for scanned PDFs (detect and report them instead of silently failing).
* No background file-watching daemon.
* No cross-folder or full-hard-drive indexing (scoped to a single subject/university directory at a time).

---

## 3. Architecture: Split Indexer & Static Reader

```text
[When adding/updating PDFs]
  PDF Folder ──▶ Python CLI Indexer (uvx) ──▶ writes .pointer into folder

[Daily searching — zero server]
  PDF Folder + .pointer ──▶ Static Svelte App (Browser, Read-Only)
                              ├── Regex / Lexical (JS/WASM, instant)
                              ├── Semantic query embedding (Web Worker ONNX)
                              └── Click hit ──▶ new tab: blob:...#page=N
```

### Why This Split & Runtime Choice
* **Heavy work runs natively:** Native PDF extraction handles broken academic PDFs reliably, and native ONNX Runtime embeds hundreds of pages quickly across CPU cores.
* **Daily work has zero friction:** Searching only embeds a single short query (5–15 words) in a Web Worker, keeping the reader completely static and instantly accessible from a bookmark.
* **Why ONNX (over Model2Vec / GGUF / Candle):** ONNX is the only mature format with pre-compiled, zero-build runtimes in both Python (`onnxruntime`) and the browser (`@huggingface/transformers`: WASM SIMD for `q8`/`int8` quantized models to avoid WebGPU CPU-fallback overhead, WebGPU with WASM fallback for `fp16`/`fp32` models) sharing identical weights, while retaining full transformer semantic quality for conceptual queries.
* **No write-permission lock-in:** Because the browser only *reads* the directory, it works with `showDirectoryPicker` on Chromium and falls back to `<input webkitdirectory>` on Firefox/Safari.

---

## 4. Functional Requirements

### 4.1 CLI Indexer (`pointer index <dir>`)
* Recursively scans `<dir>` for `.pdf` files, ignoring hidden directories and `.pointer`.
* Extracts text page-by-page (via `PyMuPDF` or `pypdfium2`—see Licensing note in Section 6), preserving reading order.
* Detects pages/files with zero extractable text and marks them as `scanned` in the index metadata.
* Splits page text into overlapping chunks (with page number + line/snippet offsets) for semantic indexing while retaining clean page text for regex and lexical search.
* Computes embeddings with a pinned ONNX model from `shared/models.json` and writes `.pointer` atomically (write to temp file, then rename) to prevent corruption.
* Incremental re-indexing: skips unchanged files by comparing `(file_size, fast_hash)` against the existing `.pointer`.

### 4.2 Static Web Reader (Svelte 5)
* **UI Structure (`v0.1.0` → pre-styling):** Semantic HTML5 (`<main data-state="...">`, `<search>`, `<fieldset>`, `<output>`, `<progress>`, `<details>`, `<ol>`, `<mark>`) with minimal utility styles for active toggle state and match-type badges so search, health signals, and keyboard shortcuts can be verified before the full visual styling pass:
  * **Search section:** Full-width input (`/` shortcut to focus), live auto-detected mode badge (`AUTO → HYBRID` / `AUTO → LEXICAL` / `AUTO → REGEX`) with live ONNX pending/running indicators and explicit override buttons (`Auto`, `Hybrid (Lexical + ONNX)`, `Lexical (Words)`, `Regex (/pattern/)`).
  * **Progressive Search Timing:** Regex and lexical BM25 run **immediately** on every keystroke; ONNX semantic embedding is **debounced by 300 ms** during typing (cancelled/run immediately on Enter, mode change, or subject filter change).
  * **Status & Health section:** Indexed PDF/page/chunk counts, drift alert (*"1 added, 0 modified, 0 deleted"* with expandable file lists), scanned PDFs warning (with page numbers), extraction error list, and model status (`warming up` / `ready (wasm|webgpu)` / `unsupported`).
  * **Filter section:** Clickable subfolder/subject buttons derived from top-level POSIX path segments.
  * **Results section:** Ordered list with color-coded per-result match badges (`LEXICAL`, `LEXICAL + SEMANTIC (XX%)`, `SEMANTIC · ONNX (XX%)`, `REGEX`), filename, subject, page number with vertical page-area hint (`Top` / `Middle` / `Bottom`), `<mark>`-highlighted lexical/regex line snippets or cleaned chunk previews (skipping bare page-number / 1-char leading lines; XSS-safe segment rendering, no `{@html}`), direct open button (`blob:...#page=N&view=FitH[,<top>]`), and 1-click copy (`filename p.N`).
* **Styling Pass (`v0.2.0`):** Compact bento grid layout (inspired by `oklch.com` utility density) layered onto the existing semantic markup.
* **Core UI States:**
  1. **No Folder Loaded:** Folder picker + 1-line `uvx` command for first-time indexing.
  2. **Missing `.pointer`:** PDFs found, no index yet → copyable `uvx pointer index` command.
  3. **Loaded + Warming Up:** Regex and lexical live immediately; semantic cell shows Web Worker model load progress.
  4. **Loaded + Warnings:** Healthy search + compact drift and scanned-PDF badges.
  5. **Version / Model Mismatch:** Schema mismatch blocks cleanly; model mismatch keeps regex + lexical live and dims semantic mode.
* **Auto-Routing Rules:**
  * **Regex:** Triggered by `/pattern/` or regex metacharacters (`\d+`, `.*`, `[A-Z]`, `^`, `$`). Runs against raw extracted page text.
  * **Lexical:** Triggered by quoted phrases (`"Gauss's law"`) or short 1–2 word technical terms/acronyms. Runs accent-folded BM25 with exact + 3+ char prefix matching (exact tokens ranked above prefix matches).
  * **Hybrid (Default):** For longer or conceptual queries, runs both lexical and vector similarity, merging results via Reciprocal Rank Fusion (RRF) while preserving ONNX similarity scores.

---

## 5. Data Model & Versioning (`.pointer` & `shared/models.json`)

`.pointer` is a single canonical, self-contained binary file stored at the root of the indexed folder (never versioned by filename, avoiding stale orphan indexes when models change).

### 5.1 `.pointer` Binary Container Layout
All multi-byte integers and floats are **little-endian** (`<` in Python `struct`, `littleEndian = true` in JS `DataView`).

| Offset | Size | Type | Field | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `0` | 4 B | `char[4]` | `magic` | ASCII `"PNTR"` (`0x50 0x4E 0x54 0x52`) |
| `4` | 2 B | `uint16` | `container_version` | Binary framing version (`1`) |
| `6` | 2 B | `uint16` | `flags` | Bit 0: `1` = payload gzipped; Bit 1: `1` = vectors present |
| `8` | 4 B | `uint32` | `header_len` | Byte length of Section 1 (UTF-8 JSON header) |
| `12` | 4 B | `uint32` | `payload_len` | Byte length of Section 2 (gzipped JSON payload) |
| `16` | 4 B | `uint32` | `vectors_len` | Byte length of Section 3 (scales + int8 vectors) |
| `20` | 4 B | `uint32` | `reserved` | `0` in v1 (keeps preamble 24 B, 8-byte aligned) |
| `24` | `header_len` | `utf8` | **Section 1: Header** | Uncompressed JSON (instant version/model check) |
| `24 + header_len` | `payload_len` | `gzip` | **Section 2: Payload** | Gzipped UTF-8 JSON (manifest, pages, chunk offsets) |
| `...` | `0–3 B` | `uint8[]` | `padding` | Zero bytes so Section 3 starts on a **4-byte boundary** (`(end + 3) & ~3`) |
| `vectors_offset` | `vectors_len` | `bin` | **Section 3: Vectors** | Contiguous `Float32Array` scales + `Int8Array` vectors |

* **Alignment requirement:** The 0–3 byte zero-padding before Section 3 guarantees `vectors_offset % 4 === 0`, allowing zero-copy `new Float32Array(buffer, vectorsOffset, chunkCount)` and `new Int8Array(...)` views in the browser without `RangeError`.
* **Integrity check:** On read, verify `vectors_offset + vectors_len === buffer.byteLength`.

#### Section 1: Header JSON (Uncompressed)
Read before decompressing Section 2 so version/model checks and stats render immediately.
```json
{
  "schema_version": 1,
  "indexer_version": "0.1.0",
  "generated_at": "2026-12-25T03:00:00Z",
  "model": {
    "provider": "onnx-local",
    "id": "multilingual-e5-small",
    "dtype": "q8",
    "dims": 384,
    "pooling": "mean",
    "normalize": true
  },
  "stats": {
    "file_count": 42,
    "scanned_file_count": 2,
    "page_count": 618,
    "chunk_count": 1840
  },
  "quantization": {
    "scheme": "per-vector-symmetric-int8",
    "scales_dtype": "float32"
  }
}
```

#### Section 2: Payload JSON (Gzipped)
Decompressed natively in the browser via `DecompressionStream('gzip')`. Avoids text duplication by storing chunks as character slices into their parent page.
```json
{
  "files": [
    {
      "path": "Fisica/unidad-2.pdf",
      "size": 1482910,
      "fast_hash": "a3f9c012...",
      "page_count": 24,
      "scanned_pages": [12, 13],
      "status": "partial_scanned"
    }
  ],
  "pages": [
    [0, 1, "Unidad 2: Ley de Gauss y flujo electrico..."]
  ],
  "chunks": [
    [0, 0, 512],
    [0, 412, 924]
  ]
}
```
* `files[f]`: Manifest entry for drift detection (`status`: `"ok" | "partial_scanned" | "scanned" | "error"`).
* `pages[p]`: `[file_idx, page_num, text]` (`page_num` is 1-based to match `#page=N`).
* `chunks[c]`: `[page_idx, char_start, char_end]`; index `c` maps 1:1 to vector `c` in Section 3 (default `chunk_chars = 800`, `overlap_chars = 120`, snapped to nearby whitespace/newlines).
* `stats.scanned_file_count`: count of files with status `"scanned"` or `"partial_scanned"`.

#### Section 3: Vectors Block (Per-Vector Symmetric `int8`)
Total size: `chunk_count * 4 + chunk_count * dims` bytes.
1. `scales`: `Float32Array` of length `chunk_count` (`scale = max(|v|) / 127.0` per L2-normalized chunk vector).
2. `vectors`: `Int8Array` of length `chunk_count * dims` (`round(v / scale)` clamped to `[-127, 127]`).
* **Scoring:** For an L2-normalized query vector `q`, `score(c) = scales[c] * dot(q, vectors[c])`.
* **Incremental benefit:** Each chunk vector has its own scale, so newly added PDFs can be quantized independently without re-quantizing existing vectors.

---

### 5.2 Curated Model Registry (`shared/models.json`)
Single source of truth imported by `web/` (TypeScript) and bundled into `indexer/src/indexer/models.json` for standalone `uvx` wheel builds (enforced byte-equal in `indexer/tests/test_models.py`) so weights, tokenization prefixes, and pooling never drift.

```json
{
  "$schema": "./models.schema.json",
  "default_model": "multilingual-e5-small",
  "models": {
    "multilingual-e5-small": {
      "id": "multilingual-e5-small",
      "provider": "onnx-local",
      "hf_repo": "Xenova/multilingual-e5-small",
      "onnx_file": "onnx/model_quantized.onnx",
      "license": "MIT",
      "dtype": "q8",
      "dims": 384,
      "max_tokens": 512,
      "pooling": "mean",
      "normalize": true,
      "prefixes": {
        "query": "query: ",
        "passage": "passage: "
      },
      "languages": ["es", "en", "multilingual"],
      "approx_size_mb": 118
    }
  }
}
```
* **v1 ships with 1 multilingual model** (`Xenova/multilingual-e5-small`, MIT license) to keep browser cache size and Python-vs-JS parity testing lean.
* The `model.provider` field (`"onnx-local"`) future-proofs the schema with zero remote code in v1.

---

### 5.3 Cross-OS, Sync Safety & Graceful Degradation
* **Paths:** Always stored relative to the index root using POSIX forward slashes (e.g., `Fisica/unidad-2.pdf`). Never store drive letters or absolute paths.
* **Change Detection:** Use `(file_size, fast_hash)` where `fast_hash` is the lowercase hex SHA-256 of the entire file when `size <= 128 KiB` (`131072` B), or the first `64 KiB` (`65536` B) concatenated with the last `64 KiB` otherwise—avoiding false re-indexes from Windows/Linux `mtime` drift while staying identical across Python and the browser's `File.slice()`.
* **Ignored Files:** Hidden directories/files (any path segment starting with `.`, except root `.pointer` when reading) and `desktop.ini` are ignored; `.pdf` matching is case-insensitive.
* **Single File:** No sidecar `-wal`/`-shm` files so folder syncing between Windows and Linux cannot corrupt the index.
* **`schema_version` / `container_version` mismatch:** Block loading and display a single status card with the copyable re-index command.
* **`model.id` mismatch (not in `shared/models.json`, compatible schema):** Keep **regex and lexical search 100% active**; disable semantic mode with a visible badge prompting a re-index.
* **Folder drift:** Compare current directory PDFs against `payload.files` on load; surface added, modified, or deleted file counts without blocking search on already-indexed files.

---

## 6. Non-Functional Requirements, Licensing & Repo Structure
* **Search Latency:** Under 500ms end-to-end (including Web Worker query embedding for semantic/hybrid queries) on a typical laptop CPU.
* **Model Parity:** Python indexer and browser Web Worker must produce identical embeddings (`cosine_similarity > 0.999` on shared Spanish/English test sentences, verified via `fixtures/parity_py.py` + `fixtures/parity_js.mjs`).
* **Offline Capable:** Once the static site and quantized ONNX model are cached in the browser, searching works 100% offline.
* **Licensing Notes:**
  * `Xenova/multilingual-e5-small` (and upstream `intfloat/multilingual-e5-small`): **MIT**.
  * PDF extractor choice: `PyMuPDF` is **AGPLv3**; `pypdfium2` is **Apache-2.0 / BSD** if keeping the entire repo permissively licensed is preferred.
* **Repo Structure:**
  ```text
  university-pointer-experiment/
  ├── SPEC.md
  ├── shared/
  │   └── models.json          # Single source of truth for SUPPORTED_MODELS
  ├── indexer/                 # Python package (uv / pyproject.toml, bundles models.json)
  ├── web/                     # Static SvelteKit 5 app (pnpm + adapter-static)
  └── fixtures/
      ├── parity_py.py         # Python onnxruntime reference generator (uv run)
      ├── parity_js.mjs        # JS @huggingface/transformers cosine parity check
      └── pdfs/                # Local gitignored test PDFs (not committed)
  ```

---

## 7. Acceptance Criteria (v1 MVP)
1. Running `uvx --from ./indexer pointer index <folder>` on both Windows and Linux produces a valid `.pointer` file matching Section 5.1 with relative POSIX paths.
2. Opening the static Svelte app and selecting `<folder>` parses `.pointer` zero-copy, flags any scanned or unindexed PDFs, and enables regex + lexical search immediately.
3. Semantic/hybrid search loads the ONNX model in a Web Worker, passes the Python-vs-JS parity check (`> 0.999`), and returns ranked results in under 500ms.
4. Clicking a result opens the PDF in a new browser tab jumped to `#page=N`.
5. Changing `header.model.id` to an unsupported model disables semantic mode gracefully while keeping regex and lexical search working.

---

## 8. Open Questions & Decisions Before Coding
- [x] **`.pointer` Binary Container:** Custom 24-byte little-endian preamble (`PNTR`) + uncompressed JSON header + gzipped JSON payload + 4-byte aligned per-vector symmetric `int8` vectors block.
- [x] **Embedding Runtime & Model:** ONNX (`Xenova/multilingual-e5-small`, MIT) chosen over Model2Vec/GGUF/Candle for cross-runtime parity and transformer semantic quality.
- [x] **Run ONNX Parity Verification:** Verified locally via `uv run fixtures/parity_py.py && node fixtures/parity_js.mjs` on 8 Spanish/English academic strings using `Xenova/multilingual-e5-small` (`onnx/model_quantized.onnx`). Result: `min float32 cosine = 1.000000` (single-item, > 0.999), `min int8 dot score = 0.999470` (per-vector symmetric `int8`), cached JS model load `1002.7 ms`, warm single-query latency `5.63 ms` (Python) / `6.08 ms` (JS Node, < 500 ms). Note: `DynamicQuantizeLinear` shows ~0.003–0.005 cosine drift when short and long sequences share a padded batch; indexer should bucket chunks by length when batching.
- [x] **PDF Extractor License Choice:** `PyMuPDF` (`pymupdf`, AGPLv3) selected for strong academic PDF text extraction quality.
- [x] **Lexical Engine in Browser:** Custom BM25 (~100 lines TS, zero extra dependencies) for full control over Spanish diacritic folding, technical tokens, exact quoted phrases, 3+ char prefix matching, and snippet highlighting.
- [x] **Browser ONNX Backend Selection (`q8` → WASM):** Int8-quantized ONNX models (`q8`/`int8`/`uint8`) use CPU-oriented `DynamicQuantizeLinear` / `MatMulInteger` ops that trigger slow CPU-fallback roundtrips under WebGPU; route int8 dtypes directly to `wasm` SIMD and reserve `webgpu` (with `wasm` fallback) for `fp16`/`fp32` models.

---

## 9. `v0.2.0` Roadmap
- [x] **300 ms Semantic Debounce:** Keep lexical/regex instant on keystroke while debouncing ONNX embedding; cancel/flush immediately on submit, mode switch, or subject filter.
- [x] **Obvious Search Modes & Match Badges:** Explicit mode labels, active button highlights, live ONNX pending/running indicators, and color-coded per-result match badges (`LEXICAL`, `LEXICAL + SEMANTIC`, `SEMANTIC · ONNX`, `REGEX`) with ONNX similarity %.
- [x] **BM25 Prefix Matching & Semantic Chunk Snippets:** 3+ char token prefix matching in BM25 and cleaned chunk excerpts skipping bare page-number / 1-char lines.
- [x] **Route `q8` Models to WASM SIMD:** Avoid WebGPU CPU-fallback latency on quantized ONNX models.
- [x] **Page-Area Hints & FitH PDF Zoom/Scroll:** Display `Top` / `Middle` / `Bottom` on every hit and open PDFs with `#page=N&view=FitH[,<approxTop>]`.
- [x] **Hybrid Ranking Cleanup:** Filter common ES/EN stopwords in BM25 (outside quoted phrases), apply a semantic relevance cutoff (`minScore` + `maxScoreDrop`) in vector search, and weight lexical above semantic in Hybrid RRF (`1.4` vs `1.0`).
- [x] **Remember Last Opened Folder (Chromium):** Persist `FileSystemDirectoryHandle` in IndexedDB with 1-click **"Reopen"** (auto-reopens when read permission is already granted; degrades silently on Firefox/Safari).
- [ ] **Compact Bento-Grid Styling Pass & Keyboard Navigation:** Utility-dense styling (light/dark) + `↑`/`↓`/`Enter` result navigation.
- [ ] **GitHub Pages Deployment & `v0.2.0` Release Prep:** Add GitHub Actions Pages workflow, update copyable `uvx` command to the GitHub URL, document Windows/WSL2 workflow in `README.md`, and bump versions to `0.2.0`.
