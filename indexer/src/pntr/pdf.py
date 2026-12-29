"""PDF discovery, cross-OS fast hashing, and text extraction."""

from __future__ import annotations

import hashlib
import os
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import pymupdf

FAST_HASH_EDGE_BYTES = 65_536
FAST_HASH_FULL_LIMIT = FAST_HASH_EDGE_BYTES * 2  # 128 KiB


@dataclass(frozen=True)
class PageText:
    """Extracted text for a single 1-based PDF page."""

    page_num: int
    text: str


@dataclass(frozen=True)
class ExtractedPdf:
    """Result of extracting text and health status from a PDF."""

    page_count: int
    pages: list[PageText]
    scanned_pages: list[int]
    status: str  # "ok" | "partial_scanned" | "scanned" | "error"
    error: str | None = None


def discover_pdfs(root: Path) -> list[tuple[str, Path]]:
    """Recursively discover PDF files under root, returning sorted (rel_posix_path, abs_path)."""
    root_resolved = root.resolve()
    discovered: list[tuple[str, Path]] = []

    def _on_walk_error(exc: OSError) -> None:
        target = exc.filename or str(root_resolved)
        print(f"Warning: skipping unreadable directory {target}: {exc}", file=sys.stderr)

    for dirpath, dirnames, filenames in os.walk(root_resolved, onerror=_on_walk_error):
        # Prune hidden directories (including .pntr if ever a directory) in-place.
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))

        current_dir = Path(dirpath)
        for filename in sorted(filenames):
            if filename.startswith(".") or filename == ".pntr":
                continue
            if not filename.lower().endswith(".pdf"):
                continue

            abs_path = current_dir / filename
            try:
                if abs_path.is_symlink() and not abs_path.exists():
                    print(f"Warning: skipping broken symlink {abs_path}", file=sys.stderr)
                    continue
                if not abs_path.is_file():
                    continue
            except OSError as exc:
                print(f"Warning: skipping inaccessible path {abs_path}: {exc}", file=sys.stderr)
                continue

            rel_posix = unicodedata.normalize(
                "NFC", abs_path.relative_to(root_resolved).as_posix()
            )
            discovered.append((rel_posix, abs_path))

    discovered.sort(key=lambda item: item[0])
    return discovered


def compute_fast_hash(path: Path) -> tuple[int, str]:
    """Compute (size, sha256_hex) using full file if <= 128 KiB, else first 64 KiB + last 64 KiB."""
    hasher = hashlib.sha256()
    with path.open("rb") as fh:
        fh.seek(0, os.SEEK_END)
        size = fh.tell()
        fh.seek(0)
        if size <= FAST_HASH_FULL_LIMIT:
            while chunk := fh.read(FAST_HASH_EDGE_BYTES):
                hasher.update(chunk)
        else:
            hasher.update(fh.read(FAST_HASH_EDGE_BYTES))
            fh.seek(-FAST_HASH_EDGE_BYTES, os.SEEK_END)
            hasher.update(fh.read(FAST_HASH_EDGE_BYTES))
    return size, hasher.hexdigest()


def _normalize_text(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")


def extract_pdf(path: Path) -> ExtractedPdf:
    """Extract normalized 1-based page text and classify scanned/error status."""
    try:
        with pymupdf.open(path) as doc:
            if doc.needs_pass:
                return ExtractedPdf(
                    page_count=0,
                    pages=[],
                    scanned_pages=[],
                    status="error",
                    error="Password-protected PDF",
                )
            pages: list[PageText] = []
            scanned_pages: list[int] = []
            for page_num, page in enumerate(doc, start=1):
                text = _normalize_text(page.get_text("text"))
                pages.append(PageText(page_num=page_num, text=text))
                if len(text.strip()) == 0:
                    scanned_pages.append(page_num)
    except Exception as exc:
        return ExtractedPdf(
            page_count=0,
            pages=[],
            scanned_pages=[],
            status="error",
            error=str(exc),
        )

    page_count = len(pages)
    if page_count == 0 or len(scanned_pages) == page_count:
        status = "scanned"
    elif len(scanned_pages) > 0:
        status = "partial_scanned"
    else:
        status = "ok"

    return ExtractedPdf(
        page_count=page_count,
        pages=pages,
        scanned_pages=scanned_pages,
        status=status,
    )
