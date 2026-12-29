# pntr

Fast, local-first search for university subject PDF folders. Point it at a folder, search by keyword, exact phrase, regex, or meaning, and jump straight to the matching page (`#page=N`) in your browser's built-in PDF viewer.

See [SPEC.md](SPEC.md) for the full design and `.pntr` v1 binary format, and [web/SPEC.md](web/SPEC.md) for frontend architecture and keyboard shortcuts.

---

## How It Works (There Is No Backend Server)

Nothing runs continuously in the background. The project is split into **two separate pieces**:

1. **The Indexer (`indexer/`, one-shot Python CLI):** You run it once when you add or change PDFs. It extracts text from every PDF in a folder, computes quantized semantic embeddings, writes a single `.pntr` file at the root of that folder, and **exits**.
2. **The Web Reader (`web/`, static Svelte 5 app):** Runs 100% in your browser. It reads `.pntr` and your PDFs in read-only mode — no API, no database, no server required for daily searching.

```text
[Only when adding or changing PDFs]
  Your PDF folder ──▶ pntr index <folder> ──▶ writes .pntr inside folder (then exits)

[Daily searching — zero backend]
  Your PDF folder + .pntr ──▶ Browser (pnpm dev or GitHub Pages)
                                   ├── Regex & BM25 lexical search (instant)
                                   ├── Semantic query embedding (Web Worker ONNX)
                                   └── Click "Open PDF" ──▶ new tab at blob:...#page=N
```

Because `.pntr` is a single self-contained file with relative POSIX paths, you can copy or sync the folder between Linux and Windows and searching keeps working without re-indexing.

---

## Try It Right Now

### 1. Index a folder of PDFs (skip if already indexed)

`uvx` downloads dependencies into an isolated cache and runs the CLI without leaving a Python server running.

```bash
# Run directly from GitHub without cloning
uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index /path/to/your/folder

# Or from a local clone
uvx --from ./indexer pntr index fixtures/pdfs
```

> If you already ran the indexer on `fixtures/pdfs`, `fixtures/pdfs/.pntr` is already there — re-running finishes in milliseconds and skips unchanged files.

On the first run, the indexer downloads `Xenova/multilingual-e5-small` (~118 MB) into your Hugging Face cache (`~/.cache/huggingface/hub/`). Subsequent runs are fully offline.

### 2. Start the Web Reader

```bash
pnpm --dir web dev
```

Open the local URL Vite prints (typically `http://localhost:5173`).

*(For a production static build instead of the dev server: `pnpm --dir web build && pnpm --dir web preview`.)*

### 3. Pick the folder and search

1. Click **Open folder** (Chromium) or **Choose folder** (Firefox/Safari fallback) and select `fixtures/pdfs` (or any folder containing a `.pntr` file).
2. Try different queries — the mode pill updates automatically, and you can override it anytime:
   - **Lexical (accents folded automatically):** `hiperbola` (matches `hipérbola`)
   - **Exact phrase:** `"producto escalar"`
   - **Regex:** `/\bSEL\b/` or `/\(\d+\.\d+\)/`
   - **Hybrid (lexical + semantic):** `como calcular el determinante de una matriz`
3. Press **`/`** anytime to jump back to the search box, **`↑`/`↓`** to move through hits, **`Enter`** to open the highlighted PDF page, **`c`** to copy `filename p.N`, or filter by subfolder/subject.

---

## What to Expect During Daily Use

- **Warm-up:** Regex and lexical search work **immediately** as soon as the folder loads. On the very first visit, the browser downloads `Xenova/multilingual-e5-small` (~118 MB) into browser cache inside a Web Worker; after that, it loads in ~1 second offline.
- **Scanned / image-only PDFs:** The indexer detects pages with no extractable text and lists them under **Scanned PDFs warning** (no OCR in v1).
- **Drift warning:** If you add, edit, or delete PDFs inside the folder later, the reader flags them immediately while keeping search working on already-indexed files. Just re-run the indexer:

  ```bash
  uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index /path/to/your/folder
  ```

  Unchanged PDFs are skipped via `(file_size, fast_hash)` (full SHA-256 up to 128 KiB, else first 64 KiB + last 64 KiB), so updates take a fraction of a second.

### Windows & WSL2 Workflow

- **Native Windows (PowerShell / cmd):** Install `uv` (`winget install astral-sh.uv`) and run `uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index "C:\Users\you\Uni"`.
- **WSL2:** You can index a Windows folder directly from WSL2 (e.g. `/mnt/c/Users/you/Uni`) and open that same folder in your Windows browser. Because `.pntr` stores POSIX relative paths and hashes file contents instead of `mtime`, indexes work identically across Linux, WSL2, and Windows without false drift.

### CLI Commands & Options

```text
pntr index <dir> [--force] [--model <id>] [--batch-size <n>] [--offline] [--threads <n>] [--exclude <glob>]... [--quiet] [--json]
pntr status <dir> [--exclude <glob>]... [--quiet] [--json]
pntr inspect <dir-or-file> [--quiet] [--json]
```

- `index`: build or incrementally update `<dir>/.pntr`.
- `status`: dry-run drift report (`added`, `modified`, `deleted`, `unreadable`) without loading ONNX.
- `inspect`: print header metadata, model info, stats, scanned/error files, and verify container integrity.
- `--force`: rebuild `.pntr` from scratch instead of reusing unchanged files.
- `--model <id>`: choose a model ID from `shared/models.json` (default: `multilingual-e5-small`).
- `--batch-size <n>`: embedding batch size (default: `32`).
- `--offline`: use only locally cached Hugging Face model files (fail cleanly if uncached).
- `--threads <n>`: set ONNX Runtime `intra_op_num_threads` for CPU embedding.
- `--exclude <glob>`: repeatable CLI-only ignore pattern (use a root `.pntrignore` file to also suppress browser drift).
- `-q`, `--quiet`: suppress non-error stdout messages.
- `--json`: emit machine-readable JSON to stdout.
- **Exit codes:** `0` ok, `1` fatal error, `2` `index` completed with partial per-file errors.

---

## Requirements

- **Indexer:** [`uv`](https://docs.astral.sh/uv/) (Python 3.12–3.14; `onnxruntime` does not yet publish 3.15 wheels).
- **Web Reader:** Node.js 26+ and `pnpm` 12+.

---

## Static Hosting Note

The bundled ONNX Runtime WASM binary (`ort-wasm-simd-threaded.asyncify-*.wasm`) is ~26.9 MB uncompressed (~6.8 MB gzipped). **GitHub Pages** (via GitHub Actions `actions/upload-pages-artifact`) and self-hosting work out of the box. Cloudflare Pages enforces a 25 MiB per-file limit, which requires loading the WASM binary from a CDN via `env.backends.onnx.wasm.wasmPaths`.

---

## Verification

```bash
# Python indexer tests
uv run --project indexer pytest

# Python vs JS ONNX embedding parity check (cosine > 0.999)
uv run fixtures/parity_py.py && node fixtures/parity_js.mjs

# Web type-check, lint, unit tests, static build, and E2E tests
pnpm --dir web check && pnpm --dir web lint
pnpm --dir web test:unit --run --project server
pnpm --dir web build
pnpm --dir web exec playwright test
```

## Repo Layout

- `shared/models.json` — single source of truth for supported ONNX embedding models (bundled into `indexer/src/pntr/models.json` for standalone `uvx` wheels and checked byte-equal by `pytest`).
- `indexer/` — one-shot Python CLI indexer (`PyMuPDF`, `onnxruntime`, `tokenizers>=1.0`, `numpy`, `huggingface-hub`).
- `web/` — static SvelteKit 5 reader (`@huggingface/transformers`, zero-copy `.pntr` parser, custom BM25, regex, RRF hybrid search, ONNX Web Worker).
- `fixtures/` — Python-vs-JS ONNX parity scripts (`fixtures/pdfs/` is gitignored for local PDFs).

## Licensing

- **pntr** is licensed under the **GNU AGPLv3** — see [LICENSE](LICENSE).
- `indexer/` uses **PyMuPDF** (**AGPLv3**).
- `Xenova/multilingual-e5-small` (and upstream `intfloat/multilingual-e5-small`) is **MIT**.
