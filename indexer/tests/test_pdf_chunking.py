"""Tests for PDF discovery, hashing, extraction, chunking, and quantization."""

from __future__ import annotations

import hashlib
import os
import unicodedata
from pathlib import Path

import numpy as np
import pymupdf
import pytest

from pntr.chunking import chunk_page
from pntr.embedder import quantize_symmetric_int8
from pntr.pdf import (
    FAST_HASH_EDGE_BYTES,
    FAST_HASH_FULL_LIMIT,
    compile_ignore_patterns,
    compute_fast_hash,
    discover_pdfs,
    extract_pdf,
    is_path_excluded,
    parse_ignore_text,
)


def _write_text_pdf(path: Path, pages: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        if text:
            page.insert_text((72, 72), text)
    doc.save(path)
    doc.close()


def _write_image_only_pdf(path: Path, num_pages: int = 1) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 10, 10), False)
    pix.clear_with(128)
    png_bytes = pix.tobytes("png")
    doc = pymupdf.open()
    for _ in range(num_pages):
        page = doc.new_page()
        page.insert_image(pymupdf.Rect(50, 50, 150, 150), stream=png_bytes)
    doc.save(path)
    doc.close()


def test_discover_pdfs_filters_and_sorts_posix(tmp_path: Path) -> None:
    _write_text_pdf(tmp_path / "b.PDF", ["b"])
    _write_text_pdf(tmp_path / "sub" / "nested" / "a.pdf", ["a"])
    _write_text_pdf(tmp_path / ".hidden_dir" / "skip.pdf", ["skip"])
    _write_text_pdf(tmp_path / "sub" / ".hidden.pdf", ["skip"])
    (tmp_path / ".pntr").write_bytes(b"index")
    (tmp_path / "desktop.ini").write_text("[.ShellClassInfo]", encoding="utf-8")
    (tmp_path / "notes.txt").write_text("not a pdf", encoding="utf-8")

    found = discover_pdfs(tmp_path)
    assert [rel for rel, _ in found] == ["b.PDF", "sub/nested/a.pdf"]
    assert all("\\" not in rel for rel, _ in found)
    assert all(p.is_file() for _, p in found)


def test_discover_pdfs_normalizes_nfc(tmp_path: Path) -> None:
    nfd_dir = tmp_path / unicodedata.normalize("NFD", "Física")
    nfd_file = nfd_dir / unicodedata.normalize("NFD", "Álgebra.pdf")
    _write_text_pdf(nfd_file, ["Contenido"])

    found = discover_pdfs(tmp_path)
    assert len(found) == 1
    rel_path, _ = found[0]
    expected_nfc = unicodedata.normalize("NFC", "Física/Álgebra.pdf")
    assert rel_path == expected_nfc
    assert unicodedata.is_normalized("NFC", rel_path)


def test_discover_pdfs_skips_broken_symlinks_and_warns_on_unreadable_dirs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _write_text_pdf(tmp_path / "good.pdf", ["ok"])
    broken = tmp_path / "broken.pdf"
    broken.symlink_to(tmp_path / "does-not-exist.pdf")

    real_walk = os.walk

    def fake_walk(top: Path, onerror=None, **kwargs):
        if onerror is not None:
            onerror(PermissionError(13, "Permission denied", str(tmp_path / "secret")))
        yield from real_walk(top, onerror=onerror, **kwargs)

    monkeypatch.setattr(os, "walk", fake_walk)

    found = discover_pdfs(tmp_path)
    assert [rel for rel, _ in found] == ["good.pdf"]
    stderr = capsys.readouterr().err
    assert "broken symlink" in stderr
    assert "unreadable directory" in stderr
    assert "secret" in stderr


def test_pntrignore_and_exclude_patterns(tmp_path: Path) -> None:
    _write_text_pdf(tmp_path / "keep.pdf", ["keep"])
    _write_text_pdf(tmp_path / "root-only.pdf", ["root"])
    _write_text_pdf(tmp_path / "sub" / "root-only.pdf", ["nested"])
    _write_text_pdf(tmp_path / "sub" / "draft.draft.pdf", ["draft"])
    _write_text_pdf(tmp_path / "archive" / "old.pdf", ["old"])
    _write_text_pdf(tmp_path / "nested" / "archive" / "old2.pdf", ["old2"])
    _write_text_pdf(tmp_path / "old" / "deep" / "a.pdf", ["a"])
    _write_text_pdf(tmp_path / "a" / "backup" / "b.pdf", ["b"])
    _write_text_pdf(tmp_path / "extra" / "skip.pdf", ["skip"])
    nfd_dir = tmp_path / unicodedata.normalize("NFD", "Exclúido")
    _write_text_pdf(nfd_dir / "item.pdf", ["item"])

    ignore_text = "\n".join(
        [
            "# Comment line",
            "",
            "archive/",
            "*.draft.pdf",
            "old/**",
            "/root-only.pdf",
            "**/backup/*.pdf",
            unicodedata.normalize("NFD", "Exclúido") + "/",
        ]
    )
    (tmp_path / ".pntrignore").write_text(ignore_text, encoding="utf-8")

    parsed = parse_ignore_text(ignore_text)
    assert len(parsed) == 6
    rules = compile_ignore_patterns(parsed)
    assert is_path_excluded("archive", rules, is_dir=True) is True
    assert is_path_excluded("archive.pdf", rules, is_dir=False) is False
    assert is_path_excluded("root-only.pdf", rules, is_dir=False) is True
    assert is_path_excluded("sub/root-only.pdf", rules, is_dir=False) is False

    found = discover_pdfs(tmp_path, exclude=["extra/"])
    assert [rel for rel, _ in found] == ["keep.pdf", "sub/root-only.pdf"]


@pytest.mark.parametrize("size", [0, 1024, FAST_HASH_FULL_LIMIT])
def test_compute_fast_hash_small_files(tmp_path: Path, size: int) -> None:
    data = (b"0123456789abcdef" * (size // 16 + 1))[:size]
    f = tmp_path / "small.bin"
    f.write_bytes(data)

    got_size, got_hash = compute_fast_hash(f)
    assert got_size == size
    assert got_hash == hashlib.sha256(data).hexdigest()


def test_compute_fast_hash_large_file(tmp_path: Path) -> None:
    head = bytes(range(256)) * (FAST_HASH_EDGE_BYTES // 256)
    middle_a = b"A" * 50_000
    middle_b = b"B" * 50_000
    tail = bytes(reversed(range(256))) * (FAST_HASH_EDGE_BYTES // 256)

    f = tmp_path / "large.bin"
    f.write_bytes(head + middle_a + tail)
    size_a, hash_a = compute_fast_hash(f)

    expected = hashlib.sha256(head + tail).hexdigest()
    assert size_a == len(head) + len(middle_a) + len(tail)
    assert hash_a == expected

    # Mutating only the middle preserves fast_hash.
    f.write_bytes(head + middle_b + tail)
    size_b, hash_b = compute_fast_hash(f)
    assert size_b == size_a
    assert hash_b == hash_a

    # Mutating the tail changes fast_hash.
    f.write_bytes(head + middle_b + tail[:-1] + b"\xFF")
    _, hash_c = compute_fast_hash(f)
    assert hash_c != hash_a


def test_extract_pdf_text_and_diacritics(tmp_path: Path) -> None:
    pdf_path = tmp_path / "math.pdf"
    _write_text_pdf(
        pdf_path,
        [
            "Ecuación de la circunferencia y parábola.\nSección cónica.",
            "Álgebra matricial: transformación y cálculo básico.",
        ],
    )
    res = extract_pdf(pdf_path)
    assert res.status == "ok"
    assert res.page_count == 2
    assert res.scanned_pages == []
    assert "circunferencia" in res.pages[0].text
    assert "parábola" in res.pages[0].text
    assert res.pages[0].page_num == 1
    assert res.pages[1].page_num == 2
    assert "\r" not in res.pages[0].text
    assert "\x00" not in res.pages[0].text


def test_extract_pdf_scanned_partial_and_error(tmp_path: Path) -> None:
    scanned = tmp_path / "scanned.pdf"
    _write_image_only_pdf(scanned, num_pages=2)
    res_scanned = extract_pdf(scanned)
    assert res_scanned.status == "scanned"
    assert res_scanned.page_count == 2
    assert res_scanned.scanned_pages == [1, 2]

    partial = tmp_path / "partial.pdf"
    _write_text_pdf(partial, ["Page one has text.", "", "Page three has text."])
    res_partial = extract_pdf(partial)
    assert res_partial.status == "partial_scanned"
    assert res_partial.page_count == 3
    assert res_partial.scanned_pages == [2]

    corrupt = tmp_path / "corrupt.pdf"
    corrupt.write_bytes(b"not a real pdf file at all")
    res_err = extract_pdf(corrupt)
    assert res_err.status == "error"
    assert res_err.page_count == 0
    assert res_err.pages == []
    assert res_err.scanned_pages == []
    assert res_err.error is not None


def test_extract_pdf_password_protected(tmp_path: Path) -> None:
    locked = tmp_path / "locked.pdf"
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Secret content.")
    doc.save(
        locked,
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        user_pw="secret",
        owner_pw="owner",
    )
    doc.close()

    res = extract_pdf(locked)
    assert res.status == "error"
    assert res.page_count == 0
    assert res.pages == []
    assert res.scanned_pages == []
    assert res.error == "Password-protected PDF"


def test_chunk_page_basic_and_edge_cases() -> None:
    assert chunk_page("") == []
    assert chunk_page("   \n\t  ") == []

    short = "Ley de Gauss y flujo eléctrico."
    assert chunk_page(short, chunk_chars=800, overlap_chars=120) == [(0, len(short))]

    # Multi-chunk prose with newlines and spaces should overlap and snap cleanly.
    para = "Vectores en el espacio tridimensional y producto escalar. "
    text = (para * 30).strip()
    spans = chunk_page(text, chunk_chars=250, overlap_chars=50)
    assert len(spans) > 1
    for i, (s, e) in enumerate(spans):
        assert 0 <= s < e <= len(text)
        assert text[s:e].strip() != ""
        if i > 0:
            prev_s, prev_e = spans[i - 1]
            assert s > prev_s
            assert s < prev_e  # overlap maintained
    assert spans[-1][1] == len(text)

    # Giant unspaced token must make strict forward progress and cover everything.
    blob = "x" * 2000
    blob_spans = chunk_page(blob, chunk_chars=800, overlap_chars=120)
    assert blob_spans == [(0, 800), (680, 1480), (1360, 2000)]

    with pytest.raises(ValueError):
        chunk_page("abc", chunk_chars=0)
    with pytest.raises(ValueError):
        chunk_page("abc", chunk_chars=100, overlap_chars=100)


def test_quantize_symmetric_int8() -> None:
    s_empty, q_empty = quantize_symmetric_int8(np.empty((0, 384), dtype=np.float32))
    assert s_empty.shape == (0,)
    assert s_empty.dtype == np.float32
    assert q_empty.shape == (0, 384)
    assert q_empty.dtype == np.int8

    vecs = np.zeros((2, 4), dtype=np.float32)
    vecs[1] = np.array([0.5, -0.5, 0.5, -0.5], dtype=np.float32)
    scales, q = quantize_symmetric_int8(vecs)
    assert scales[0] == np.float32(1.0)
    assert np.all(q[0] == 0)
    dequant = scales[1] * q[1].astype(np.float32)
    assert np.allclose(dequant, vecs[1], atol=0.01)
