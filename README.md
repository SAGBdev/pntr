# university-pointer-experiment

Fast, local-first search utility for university subject folders. Index a folder of PDFs offline into a single portable `.pointer` file, then search it client-side with regex, custom BM25 lexical search (Spanish diacritic folding + exact phrases), and multilingual semantic/hybrid search — jumping straight to `blob:...#page=N` in your browser's built-in PDF viewer.

See [SPEC.md](SPEC.md) for the full architecture and `.pointer` v1 binary format.

> **v0.1.0 Note:** The Svelte 5 web reader ships intentionally **unstyled** (pure semantic HTML5 structure) so search, health signals, and workflows work end-to-end before the styling pass.

## Requirements
- **Indexer:** [`uv`](https://docs.astral.sh/uv/) (Python 3.12–3.14; `onnxruntime` does not yet ship 3.15 wheels)
- **Web Reader:** Node.js 26+ and `pnpm` 12+

## Quick Start

### 1. Index a PDF folder (offline CLI)
Linux / macOS / Windows:

```bash
uvx --from ./indexer pointer index /path/to/subject-folder
```

Re-running skips unchanged PDFs using `(file_size, fast_hash)` (full SHA-256 up to 128 KiB, else first 64 KiB + last 64 KiB). Pass `--force` to rebuild from scratch.

### 2. Run the static Web Reader
```bash
pnpm --dir web install
pnpm --dir web dev
```

Or build the static bundle (`web/build/`):

```bash
pnpm --dir web build
pnpm --dir web preview
```

Open the app, select your indexed folder (read-only), and search immediately. Regex and lexical modes work instantly while the quantized ONNX model (`Xenova/multilingual-e5-small`, ~118 MB, cached in the browser) warms up in a Web Worker. Press `/` to focus the search box.

> **Static hosting note:** The bundled ONNX Runtime WASM binary (`ort-wasm-simd-threaded.asyncify-*.wasm`) is ~26.9 MB uncompressed (~6.8 MB gzipped). GitHub Pages (via GitHub Actions `actions/upload-pages-artifact`) and self-hosting work out of the box. Cloudflare Pages enforces a 25 MiB per-file limit, which requires loading the WASM binary from a CDN via `env.backends.onnx.wasm.wasmPaths`.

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
- `shared/models.json` — single source of truth for supported ONNX embedding models (bundled into `indexer/src/indexer/models.json` for standalone `uvx` wheels and checked for byte equality by `pytest`).
- `indexer/` — Python CLI indexer (`PyMuPDF`, `onnxruntime`, `tokenizers>=1.0`, `numpy`, `huggingface-hub`).
- `web/` — static SvelteKit 5 reader (`@huggingface/transformers`, zero-copy `.pointer` parser, custom BM25, regex, RRF hybrid search, ONNX Web Worker).
- `fixtures/` — Python-vs-JS ONNX parity scripts (`fixtures/pdfs/` is gitignored for local PDFs).

## Licensing
- `indexer/` uses **PyMuPDF** (**AGPLv3**).
- `Xenova/multilingual-e5-small` (and upstream `intfloat/multilingual-e5-small`) is **MIT**.
