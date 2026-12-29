"""Command-line interface for pntr indexing."""

from __future__ import annotations

import argparse
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from .chunking import chunk_page
from .container import (
    INDEXER_VERSION,
    PointerData,
    build_header,
    read_pointer,
    write_pointer_atomic,
)
from .embedder import OnnxEmbedder, quantize_symmetric_int8
from .models import ModelSpec, get_default_model_id, get_model
from .pdf import compute_fast_hash, discover_pdfs, extract_pdf


class EmbedderProtocol(Protocol):
    def embed_passages(
        self,
        texts: list[str],
        batch_size: int = 32,
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> np.ndarray: ...


@dataclass(frozen=True)
class IndexSummary:
    """Summary metrics returned after indexing a directory."""

    total_files: int
    reused_files: int
    indexed_files: int
    scanned_files: int
    partial_scanned_files: int
    error_files: int
    page_count: int
    chunk_count: int
    pointer_bytes: int
    elapsed_seconds: float
    up_to_date: bool = False


@dataclass(frozen=True)
class _ReusableIndex:
    files_by_key: dict[tuple[str, int, str], tuple[int, dict[str, Any]]]
    pages_by_file: dict[int, list[tuple[int, int, str]]]
    chunks_by_page: dict[int, list[tuple[int, int, int]]]
    scales: np.ndarray
    vectors: np.ndarray
    existing_file_count: int
    pointer_bytes: int


def _load_reusable_index(pointer_path: Path, model: ModelSpec) -> _ReusableIndex | None:
    if not pointer_path.is_file():
        return None

    try:
        existing: PointerData = read_pointer(pointer_path)
    except Exception as exc:
        print(f"Existing .pntr ignored ({exc}); rebuilding index.", file=sys.stderr)
        return None

    existing_model = existing.header.get("model", {})
    if (
        existing_model.get("id") != model.id
        or existing_model.get("dims") != model.dims
        or existing_model.get("dtype") != model.dtype
    ):
        print(
            "Existing .pntr uses a different model configuration; rebuilding index.",
            file=sys.stderr,
        )
        return None

    files_by_key: dict[tuple[str, int, str], tuple[int, dict[str, Any]]] = {}
    for file_idx, entry in enumerate(existing.payload["files"]):
        if entry.get("status") == "error":
            continue
        key = (str(entry["path"]), int(entry["size"]), str(entry["fast_hash"]))
        files_by_key[key] = (file_idx, entry)

    pages_by_file: dict[int, list[tuple[int, int, str]]] = {}
    for page_idx, page_entry in enumerate(existing.payload["pages"]):
        file_idx, page_num, text = int(page_entry[0]), int(page_entry[1]), str(page_entry[2])
        pages_by_file.setdefault(file_idx, []).append((page_idx, page_num, text))

    chunks_by_page: dict[int, list[tuple[int, int, int]]] = {}
    for chunk_idx, chunk_entry in enumerate(existing.payload["chunks"]):
        page_idx, char_start, char_end = (
            int(chunk_entry[0]),
            int(chunk_entry[1]),
            int(chunk_entry[2]),
        )
        chunks_by_page.setdefault(page_idx, []).append((chunk_idx, char_start, char_end))

    return _ReusableIndex(
        files_by_key=files_by_key,
        pages_by_file=pages_by_file,
        chunks_by_page=chunks_by_page,
        scales=existing.scales,
        vectors=existing.vectors,
        existing_file_count=len(existing.payload["files"]),
        pointer_bytes=pointer_path.stat().st_size,
    )


def index_directory(
    root: Path,
    *,
    force: bool = False,
    model_id: str | None = None,
    batch_size: int = 32,
    exclude: Sequence[str] = (),
    embedder_factory: Callable[[ModelSpec], EmbedderProtocol] | None = None,
) -> IndexSummary:
    """Index all PDFs under root and atomically write root/.pntr."""
    t0 = time.perf_counter()
    if not root.is_dir():
        raise NotADirectoryError(f"Not a directory: {root}")
    if batch_size <= 0:
        raise ValueError("batch_size must be positive")

    model = get_model(model_id)
    pointer_path = root / ".pntr"
    reusable = None if force else _load_reusable_index(pointer_path, model)

    discovered = discover_pdfs(root, exclude=exclude)
    files: list[dict[str, Any]] = []
    pages: list[list[Any]] = []
    chunks: list[list[Any]] = []
    chunk_sources: list[tuple[bool, int]] = []  # (is_new, source_idx)
    new_chunk_texts: list[str] = []

    reused_count = 0
    indexed_count = 0
    scanned_count = 0
    partial_scanned_count = 0
    error_count = 0

    for rel_path, abs_path in discovered:
        try:
            size, fast_hash = compute_fast_hash(abs_path)
        except OSError as exc:
            try:
                size = abs_path.stat().st_size
            except OSError:
                size = 0
            print(
                f"Warning: failed to read {rel_path}: {exc}",
                file=sys.stderr,
            )
            files.append(
                {
                    "path": rel_path,
                    "size": size,
                    "fast_hash": "",
                    "page_count": 0,
                    "scanned_pages": [],
                    "status": "error",
                    "error": str(exc),
                }
            )
            indexed_count += 1
            error_count += 1
            continue

        key = (rel_path, size, fast_hash)
        new_file_idx = len(files)

        if reusable is not None and key in reusable.files_by_key:
            old_file_idx, old_entry = reusable.files_by_key[key]
            status = str(old_entry["status"])
            files.append(
                {
                    "path": rel_path,
                    "size": size,
                    "fast_hash": fast_hash,
                    "page_count": int(old_entry["page_count"]),
                    "scanned_pages": list(old_entry["scanned_pages"]),
                    "status": status,
                }
            )
            for old_page_idx, page_num, text in reusable.pages_by_file.get(old_file_idx, ()):
                new_page_idx = len(pages)
                pages.append([new_file_idx, page_num, text])
                for old_chunk_idx, char_start, char_end in reusable.chunks_by_page.get(
                    old_page_idx, ()
                ):
                    chunks.append([new_page_idx, char_start, char_end])
                    chunk_sources.append((False, old_chunk_idx))
            reused_count += 1
        else:
            extracted = extract_pdf(abs_path)
            status = extracted.status
            file_entry: dict[str, Any] = {
                "path": rel_path,
                "size": size,
                "fast_hash": fast_hash,
                "page_count": extracted.page_count,
                "scanned_pages": extracted.scanned_pages,
                "status": status,
            }
            if status == "error":
                error_msg = extracted.error or "Unknown extraction error"
                file_entry["error"] = error_msg
                print(
                    f"Warning: failed to read {rel_path}: {error_msg}",
                    file=sys.stderr,
                )
            files.append(file_entry)
            for page in extracted.pages:
                if len(page.text.strip()) == 0:
                    continue
                new_page_idx = len(pages)
                pages.append([new_file_idx, page.page_num, page.text])
                for char_start, char_end in chunk_page(page.text):
                    chunks.append([new_page_idx, char_start, char_end])
                    chunk_sources.append((True, len(new_chunk_texts)))
                    new_chunk_texts.append(page.text[char_start:char_end])
            indexed_count += 1

        if status == "scanned":
            scanned_count += 1
        elif status == "partial_scanned":
            partial_scanned_count += 1
        elif status == "error":
            error_count += 1

    if reusable is not None and indexed_count == 0 and len(files) == reusable.existing_file_count:
        elapsed = time.perf_counter() - t0
        page_count = sum(int(entry.get("page_count", 0)) for entry in files)
        return IndexSummary(
            total_files=len(files),
            reused_files=reused_count,
            indexed_files=0,
            scanned_files=scanned_count,
            partial_scanned_files=partial_scanned_count,
            error_files=0,
            page_count=page_count,
            chunk_count=len(chunks),
            pointer_bytes=reusable.pointer_bytes,
            elapsed_seconds=elapsed,
            up_to_date=True,
        )

    if new_chunk_texts:
        print(
            f"Embedding {len(new_chunk_texts)} chunks from {indexed_count} file(s) "
            f"with {model.id} (batch_size={batch_size})..."
        )
        factory = embedder_factory or OnnxEmbedder
        embedder = factory(model)

        last_reported = 0

        def _progress(done: int, total: int) -> None:
            nonlocal last_reported
            if done == total or done - last_reported >= max(batch_size * 4, 128):
                last_reported = done
                print(f"  embedded {done}/{total} chunks")

        new_vectors_f32 = embedder.embed_passages(
            new_chunk_texts,
            batch_size=batch_size,
            progress_cb=_progress,
        )
        new_scales, new_vectors = quantize_symmetric_int8(new_vectors_f32)
    else:
        new_scales = np.empty((0,), dtype=np.float32)
        new_vectors = np.empty((0, model.dims), dtype=np.int8)

    total_chunks = len(chunks)
    if total_chunks == 0:
        final_scales = np.empty((0,), dtype=np.float32)
        final_vectors = np.empty((0, model.dims), dtype=np.int8)
    else:
        final_scales = np.empty((total_chunks,), dtype=np.float32)
        final_vectors = np.empty((total_chunks, model.dims), dtype=np.int8)

        old_dst = np.array([i for i, (is_new, _) in enumerate(chunk_sources) if not is_new], dtype=np.intp)
        old_src = np.array([src for is_new, src in chunk_sources if not is_new], dtype=np.intp)
        if old_dst.size > 0 and reusable is not None:
            final_scales[old_dst] = reusable.scales[old_src]
            final_vectors[old_dst] = reusable.vectors[old_src]

        new_dst = np.array([i for i, (is_new, _) in enumerate(chunk_sources) if is_new], dtype=np.intp)
        new_src = np.array([src for is_new, src in chunk_sources if is_new], dtype=np.intp)
        if new_dst.size > 0:
            final_scales[new_dst] = new_scales[new_src]
            final_vectors[new_dst] = new_vectors[new_src]

    header = build_header(model, files, pages, chunks)
    payload = {"files": files, "pages": pages, "chunks": chunks}
    pointer_bytes = write_pointer_atomic(pointer_path, header, payload, final_scales, final_vectors)
    elapsed = time.perf_counter() - t0

    return IndexSummary(
        total_files=len(files),
        reused_files=reused_count,
        indexed_files=indexed_count,
        scanned_files=scanned_count,
        partial_scanned_files=partial_scanned_count,
        error_files=error_count,
        page_count=int(header["stats"]["page_count"]),
        chunk_count=total_chunks,
        pointer_bytes=pointer_bytes,
        elapsed_seconds=elapsed,
    )


def _format_bytes(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 * 1024:
        return f"{num_bytes / 1024:.1f} KiB"
    return f"{num_bytes / (1024 * 1024):.2f} MiB"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="pntr",
        description="Build portable .pntr search indexes for PDF folders.",
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"%(prog)s {INDEXER_VERSION}",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    index_parser = subparsers.add_parser(
        "index",
        help="Scan a folder of PDFs and write a .pntr index at its root.",
    )
    index_parser.add_argument("dir", type=Path, help="Target directory containing PDFs")
    index_parser.add_argument(
        "--force",
        action="store_true",
        help="Ignore any existing .pntr and rebuild from scratch",
    )
    index_parser.add_argument(
        "--model",
        default=None,
        help=f"Embedding model ID from registry (default: {get_default_model_id()})",
    )
    index_parser.add_argument(
        "--batch-size",
        type=int,
        default=32,
        help="Batch size for ONNX passage embedding (default: 32)",
    )
    index_parser.add_argument(
        "--exclude",
        action="append",
        default=[],
        metavar="GLOB",
        help=(
            "Exclude matching PDFs/dirs (repeatable, CLI-only; "
            "use .pntrignore to also suppress browser drift)"
        ),
    )
    return parser


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "index":
        try:
            summary = index_directory(
                args.dir.resolve(),
                force=args.force,
                model_id=args.model,
                batch_size=args.batch_size,
                exclude=args.exclude,
            )
        except Exception as exc:
            print(f"Error: {exc}", file=sys.stderr)
            sys.exit(1)

        if summary.up_to_date:
            print(
                f"Up to date: {args.dir.resolve() / '.pntr'} ({summary.elapsed_seconds:.2f}s) | "
                f"files={summary.total_files} (scanned={summary.scanned_files}, "
                f"partial_scanned={summary.partial_scanned_files}) | "
                f"pages={summary.page_count} | chunks={summary.chunk_count} | "
                f"size={_format_bytes(summary.pointer_bytes)}"
            )
        else:
            print(
                f"Indexed {args.dir.resolve() / '.pntr'} in {summary.elapsed_seconds:.2f}s | "
                f"files={summary.total_files} (reused={summary.reused_files}, indexed={summary.indexed_files}, "
                f"scanned={summary.scanned_files}, partial_scanned={summary.partial_scanned_files}, "
                f"errors={summary.error_files}) | "
                f"pages={summary.page_count} | chunks={summary.chunk_count} | "
                f"size={_format_bytes(summary.pointer_bytes)}"
            )
