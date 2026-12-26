# punteria (CLI Indexer)

Offline Python CLI that extracts text from a directory of PDFs, computes quantized ONNX embeddings (`Xenova/multilingual-e5-small`), and writes a single portable `.punteria` v1 binary index at the folder root.

## Usage

```bash
# Run directly with uvx (no clone required)
uvx --from "git+https://github.com/SAGBdev/punteria#subdirectory=indexer" punteria index /path/to/pdfs

# Or from a local checkout
uvx --from ./indexer punteria index /path/to/pdfs
```

### Options

```text
punteria index <dir> [--force] [--model <id>] [--batch-size <n>]
```

- `--force`: rebuild `.punteria` from scratch instead of reusing unchanged files.
- `--model <id>`: model ID from `shared/models.json` (default: `multilingual-e5-small`).
- `--batch-size <n>`: embedding batch size (default: `32`).

## Development

```bash
uv run --project indexer pytest
```

See the root [SPEC.md](../SPEC.md) for the `.punteria` binary layout and model parity rules.
