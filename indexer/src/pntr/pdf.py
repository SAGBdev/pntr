"""PDF discovery, cross-OS fast hashing, and text extraction."""

from __future__ import annotations

import hashlib
import os
import re
import sys
import unicodedata
from collections.abc import Sequence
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


@dataclass(frozen=True)
class IgnoreRule:
    """Compiled ignore pattern matching relative POSIX NFC paths."""

    dir_regex: re.Pattern[str]
    file_regex: re.Pattern[str]


def _normalize_rel_posix(path: str) -> str:
    normalized = unicodedata.normalize("NFC", path.replace("\\", "/"))
    while normalized.startswith("./") or normalized.startswith("/"):
        normalized = normalized[2:] if normalized.startswith("./") else normalized[1:]
    return normalized


def parse_ignore_text(text: str) -> list[str]:
    """Parse .pntrignore contents, dropping blank lines and # comments."""
    patterns: list[str] = []
    for raw_line in re.split(r"\r?\n", text):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        patterns.append(line)
    return patterns


def load_pntrignore(root: Path) -> list[str]:
    """Read root/.pntrignore if present; warn and return [] on I/O errors."""
    ignore_path = root / ".pntrignore"
    if not ignore_path.is_file():
        return []
    try:
        text = ignore_path.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"Warning: failed to read {ignore_path}: {exc}", file=sys.stderr)
        return []
    return parse_ignore_text(text)


def _compile_glob_body(pattern: str) -> str:
    parts: list[str] = []
    i = 0
    length = len(pattern)
    while i < length:
        if pattern[i : i + 3] == "**/":
            parts.append("(?:.*/)?")
            i += 3
        elif i + 3 == length and pattern[i : i + 3] == "/**":
            parts.append("/.*")
            i += 3
        elif pattern[i : i + 2] == "**":
            parts.append(".*")
            i += 2
        elif pattern[i] == "*":
            parts.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            parts.append("[^/]")
            i += 1
        else:
            parts.append(re.escape(pattern[i]))
            i += 1
    return "".join(parts)


def compile_ignore_patterns(patterns: Sequence[str]) -> list[IgnoreRule]:
    """Compile shared minimal gitignore-style patterns (no ! negation) into regex rules."""
    rules: list[IgnoreRule] = []
    for raw in patterns:
        pattern = unicodedata.normalize("NFC", raw.strip().replace("\\", "/"))
        if not pattern or pattern.startswith("#"):
            continue
        while pattern.startswith("./"):
            pattern = pattern[2:]
        dir_only = pattern.endswith("/")
        if dir_only:
            pattern = pattern.rstrip("/")
        anchored = pattern.startswith("/")
        if anchored:
            pattern = pattern.lstrip("/")
        if not pattern:
            continue
        has_slash = "/" in pattern
        prefix = "^" if (anchored or has_slash) else "^(?:.*/)?"
        body = _compile_glob_body(pattern)
        if dir_only:
            dir_regex = re.compile(f"{prefix}{body}(?:/.*)?$")
            file_regex = re.compile(f"{prefix}{body}/.*$")
        else:
            both = re.compile(f"{prefix}{body}(?:/.*)?$")
            dir_regex = both
            file_regex = both
        rules.append(IgnoreRule(dir_regex=dir_regex, file_regex=file_regex))
    return rules


def is_path_excluded(
    rel_posix: str, rules: Sequence[IgnoreRule], *, is_dir: bool = False
) -> bool:
    """Return True if rel_posix matches any compiled ignore rule."""
    if not rules:
        return False
    normalized = _normalize_rel_posix(rel_posix)
    if not normalized:
        return False
    for rule in rules:
        regex = rule.dir_regex if is_dir else rule.file_regex
        if regex.match(normalized) is not None:
            return True
    return False


def discover_pdfs(
    root: Path,
    *,
    exclude: Sequence[str] = (),
    use_pntrignore: bool = True,
) -> list[tuple[str, Path]]:
    """Recursively discover PDF files under root, returning sorted (rel_posix_path, abs_path)."""
    root_resolved = root.resolve()
    patterns: list[str] = []
    if use_pntrignore:
        patterns.extend(load_pntrignore(root_resolved))
    patterns.extend(exclude)
    rules = compile_ignore_patterns(patterns)

    discovered: list[tuple[str, Path]] = []

    def _on_walk_error(exc: OSError) -> None:
        target = exc.filename or str(root_resolved)
        print(f"Warning: skipping unreadable directory {target}: {exc}", file=sys.stderr)

    for dirpath, dirnames, filenames in os.walk(root_resolved, onerror=_on_walk_error):
        current_dir = Path(dirpath)
        rel_dir = current_dir.relative_to(root_resolved)
        rel_dir_prefix = (
            ""
            if rel_dir == Path(".")
            else unicodedata.normalize("NFC", rel_dir.as_posix())
        )

        # Prune hidden directories (including .pntr if ever a directory) and excluded dirs in-place.
        kept_dirs: list[str] = []
        for d in sorted(dirnames):
            if d.startswith("."):
                continue
            d_nfc = unicodedata.normalize("NFC", d)
            rel_subdir = f"{rel_dir_prefix}/{d_nfc}" if rel_dir_prefix else d_nfc
            if is_path_excluded(rel_subdir, rules, is_dir=True):
                continue
            kept_dirs.append(d)
        dirnames[:] = kept_dirs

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
            if is_path_excluded(rel_posix, rules, is_dir=False):
                continue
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
