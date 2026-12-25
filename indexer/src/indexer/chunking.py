"""Character-slice page chunking with boundary snapping and overlap."""

from __future__ import annotations


def chunk_page(
    text: str,
    chunk_chars: int = 800,
    overlap_chars: int = 120,
) -> list[tuple[int, int]]:
    """Split page text into non-empty (char_start, char_end) slices."""
    if chunk_chars <= 0:
        raise ValueError("chunk_chars must be positive")
    if overlap_chars < 0 or overlap_chars >= chunk_chars:
        raise ValueError("overlap_chars must satisfy 0 <= overlap_chars < chunk_chars")

    n = len(text)
    if n == 0 or not text.strip():
        return []

    chunks: list[tuple[int, int]] = []
    start = 0

    while start < n:
        while start < n and text[start].isspace():
            start += 1
        if start >= n:
            break

        raw_end = min(start + chunk_chars, n)
        end = raw_end

        if raw_end < n:
            min_snap = start + chunk_chars // 2
            newline_min = max(min_snap, raw_end - chunk_chars // 4)
            snapped: int | None = None

            nl_idx = text.rfind("\n", newline_min, raw_end + 1)
            if nl_idx > start:
                snapped = nl_idx
            else:
                for idx in range(raw_end, min_snap - 1, -1):
                    if idx < n and text[idx].isspace():
                        snapped = idx
                        break

            if snapped is not None and snapped > start:
                end = snapped

        while end > start and text[end - 1].isspace():
            end -= 1

        if end > start:
            chunks.append((start, end))

        if raw_end >= n:
            break

        if overlap_chars == 0:
            next_start = end
        else:
            cand = max(start + 1, end - overlap_chars)
            # If we landed mid-word, advance to the next whitespace boundary when it stays inside this chunk.
            if cand < end and not text[cand].isspace() and not text[cand - 1].isspace():
                ws = cand
                while ws < end and not text[ws].isspace():
                    ws += 1
                while ws < end and text[ws].isspace():
                    ws += 1
                next_start = ws if ws < end else cand
            else:
                next_start = cand

        start = max(start + 1, next_start)

    return chunks
