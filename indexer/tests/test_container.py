"""Tests for .pntr v1 binary container reader/writer."""

from __future__ import annotations

import struct
import tomllib
from importlib.metadata import PackageNotFoundError
from pathlib import Path

import numpy as np
import pytest

from pntr import container
from pntr.container import (
    CONTAINER_VERSION,
    FLAG_PAYLOAD_GZIP,
    FLAG_VECTORS_PRESENT,
    INDEXER_VERSION,
    MAGIC,
    PREAMBLE_STRUCT,
    _resolve_indexer_version,
    build_header,
    read_pointer,
    serialize_pointer,
    write_pointer_atomic,
)
from pntr.models import get_model


@pytest.mark.parametrize("pad_chars", [0, 1, 2, 3, 4])
def test_container_roundtrip_and_alignment(tmp_path: Path, pad_chars: int) -> None:
    model = get_model()
    files = [
        {
            "path": f"Fisica/unidad-{pad_chars}.pdf",
            "size": 12345,
            "fast_hash": "a" * 64,
            "page_count": 2,
            "scanned_pages": [2],
            "status": "partial_scanned",
        }
    ]
    pages = [[0, 1, "Unidad 2: Ley de Gauss y flujo eléctrico."]]
    chunks = [[0, 0, 20], [0, 10, 41]]
    header = build_header(model, files, pages, chunks, generated_at="2026-12-25T12:00:00Z")
    # Vary header byte length to exercise all 4 alignment residues mod 4.
    header["indexer_version"] = "0.1.0" + ("x" * pad_chars)
    payload = {"files": files, "pages": pages, "chunks": chunks}

    scales = np.array([0.004, 0.005], dtype=np.float32)
    vectors = np.arange(2 * model.dims, dtype=np.int32).reshape(2, model.dims)
    vectors = ((vectors % 255) - 127).astype(np.int8)

    raw = serialize_pointer(header, payload, scales, vectors)
    magic, ver, flags, header_len, payload_len, vectors_len, reserved = PREAMBLE_STRUCT.unpack_from(raw, 0)
    assert magic == MAGIC
    assert ver == CONTAINER_VERSION
    assert flags == (FLAG_PAYLOAD_GZIP | FLAG_VECTORS_PRESENT)
    assert reserved == 0

    unpadded_end = 24 + header_len + payload_len
    vectors_offset = (unpadded_end + 3) & ~3
    assert vectors_offset % 4 == 0
    assert raw[unpadded_end:vectors_offset] == b"\x00" * (vectors_offset - unpadded_end)
    assert vectors_offset + vectors_len == len(raw)

    target = tmp_path / ".pntr"
    written = write_pointer_atomic(target, header, payload, scales, vectors)
    assert written == len(raw)
    assert not list(tmp_path.glob(".pntr.tmp.*"))

    parsed = read_pointer(target)
    assert parsed.header["schema_version"] == 1
    assert parsed.header["generated_at"].endswith("Z")
    assert parsed.header["stats"] == {
        "file_count": 1,
        "scanned_file_count": 1,
        "page_count": 2,
        "chunk_count": 2,
    }
    assert parsed.payload == payload
    assert np.array_equal(parsed.scales, scales)
    assert np.array_equal(parsed.vectors, vectors)


def test_container_validation_errors(tmp_path: Path) -> None:
    model = get_model()
    files: list[dict] = []
    pages: list[list] = []
    chunks: list[list] = []
    header = build_header(model, files, pages, chunks)
    payload = {"files": files, "pages": pages, "chunks": chunks}
    raw = serialize_pointer(
        header,
        payload,
        np.empty((0,), dtype=np.float32),
        np.empty((0, model.dims), dtype=np.int8),
    )

    bad_magic = tmp_path / "bad_magic.pntr"
    bad_magic.write_bytes(b"NOPE" + raw[4:])
    with pytest.raises(ValueError, match="magic"):
        read_pointer(bad_magic)

    truncated = tmp_path / "truncated.pntr"
    truncated.write_bytes(raw[:-1])
    with pytest.raises(ValueError, match="truncated"):
        read_pointer(truncated)

    # Extra trailing byte triggers total size mismatch check.
    oversized = tmp_path / "oversized.pntr"
    oversized.write_bytes(raw + b"\x00")
    with pytest.raises(ValueError, match="size mismatch"):
        read_pointer(oversized)

    too_short = tmp_path / "short.pntr"
    too_short.write_bytes(b"PNTR")
    with pytest.raises(ValueError, match="too short"):
        read_pointer(too_short)

    bad_ver = tmp_path / "bad_ver.pntr"
    bad_ver.write_bytes(raw[:4] + struct.pack("<H", 99) + raw[6:])
    with pytest.raises(ValueError, match="container_version"):
        read_pointer(bad_ver)

    bad_schema = tmp_path / "bad_schema.pntr"
    bad_header = dict(header, schema_version=2)
    bad_schema.write_bytes(
        serialize_pointer(
            bad_header,
            payload,
            np.empty((0,), dtype=np.float32),
            np.empty((0, model.dims), dtype=np.int8),
        )
    )
    with pytest.raises(ValueError, match="schema_version"):
        read_pointer(bad_schema)


def test_indexer_version_matches_pyproject_and_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    pyproject_path = Path(__file__).resolve().parents[1] / "pyproject.toml"
    pyproject_version = tomllib.loads(pyproject_path.read_text(encoding="utf-8"))["project"]["version"]

    assert INDEXER_VERSION == pyproject_version
    header = build_header(get_model(), [], [], [])
    assert header["indexer_version"] == pyproject_version

    def _raise_not_found(_name: str) -> str:
        raise PackageNotFoundError(_name)

    monkeypatch.setattr(container, "version", _raise_not_found)
    assert _resolve_indexer_version() == "0.0.0+unknown"
