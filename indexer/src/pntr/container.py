"""Binary .pntr v1 container reader and atomic writer."""

from __future__ import annotations

import gzip
import json
import os
import struct
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from typing import Any

import numpy as np

from .models import ModelSpec

MAGIC = b"PNTR"
CONTAINER_VERSION = 1
SCHEMA_VERSION = 1
def _resolve_indexer_version() -> str:
    try:
        return version("pntr")
    except PackageNotFoundError:
        return "0.0.0+unknown"


INDEXER_VERSION = _resolve_indexer_version()
FLAG_PAYLOAD_GZIP = 0b01
FLAG_VECTORS_PRESENT = 0b10
PREAMBLE_STRUCT = struct.Struct("<4sHHIIII")
QUANTIZATION_SCHEME = "per-vector-symmetric-int8"
SCALES_DTYPE = "float32"


@dataclass(frozen=True)
class PointerData:
    """Parsed contents of a .pntr v1 container."""

    header: dict[str, Any]
    payload: dict[str, Any]
    scales: np.ndarray  # float32, shape (chunk_count,)
    vectors: np.ndarray  # int8, shape (chunk_count, dims)


def build_header(
    model: ModelSpec,
    files: list[dict[str, Any]],
    pages: list[list[Any]],
    chunks: list[list[Any]],
    generated_at: str | None = None,
) -> dict[str, Any]:
    """Construct the uncompressed Section 1 header dictionary."""
    ts = (
        generated_at
        if generated_at is not None
        else datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    )
    scanned_file_count = sum(
        1 for entry in files if entry.get("status") in ("scanned", "partial_scanned")
    )
    page_count = sum(int(entry.get("page_count", 0)) for entry in files)
    return {
        "schema_version": SCHEMA_VERSION,
        "indexer_version": INDEXER_VERSION,
        "generated_at": ts,
        "model": {
            "provider": model.provider,
            "id": model.id,
            "dtype": model.dtype,
            "dims": model.dims,
            "pooling": model.pooling,
            "normalize": model.normalize,
        },
        "stats": {
            "file_count": len(files),
            "scanned_file_count": scanned_file_count,
            "page_count": page_count,
            "chunk_count": len(chunks),
        },
        "quantization": {
            "scheme": QUANTIZATION_SCHEME,
            "scales_dtype": SCALES_DTYPE,
        },
    }


def serialize_pointer(
    header: dict[str, Any],
    payload: dict[str, Any],
    scales: np.ndarray,
    vectors: np.ndarray,
) -> bytes:
    """Serialize header, payload, scales, and int8 vectors into .pntr v1 bytes."""
    chunk_count = len(payload["chunks"])
    dims = int(header["model"]["dims"])

    scales_arr = np.ascontiguousarray(scales, dtype="<f4")
    vectors_arr = np.ascontiguousarray(vectors, dtype="i1")
    if scales_arr.shape != (chunk_count,):
        raise ValueError(
            f"scales shape {scales_arr.shape} does not match chunk_count ({chunk_count},)"
        )
    if vectors_arr.shape != (chunk_count, dims):
        raise ValueError(
            f"vectors shape {vectors_arr.shape} does not match ({chunk_count}, {dims})"
        )

    header_bytes = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    payload_bytes = gzip.compress(payload_json, compresslevel=6, mtime=0)

    unpadded_end = PREAMBLE_STRUCT.size + len(header_bytes) + len(payload_bytes)
    pad_len = (4 - (unpadded_end % 4)) % 4

    vectors_bytes = scales_arr.tobytes() + vectors_arr.tobytes()
    flags = FLAG_PAYLOAD_GZIP | FLAG_VECTORS_PRESENT
    preamble = PREAMBLE_STRUCT.pack(
        MAGIC,
        CONTAINER_VERSION,
        flags,
        len(header_bytes),
        len(payload_bytes),
        len(vectors_bytes),
        0,
    )
    return preamble + header_bytes + payload_bytes + (b"\x00" * pad_len) + vectors_bytes


def write_pointer_atomic(
    target_path: Path,
    header: dict[str, Any],
    payload: dict[str, Any],
    scales: np.ndarray,
    vectors: np.ndarray,
) -> int:
    """Atomically write a .pntr v1 file via tempfile + fsync + os.replace."""
    data = serialize_pointer(header, payload, scales, vectors)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=target_path.parent,
            prefix=".pntr.tmp.",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp_path, target_path)
        tmp_path = None
    finally:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
    return len(data)


def read_pointer(path: Path) -> PointerData:
    """Read and validate a .pntr v1 binary container."""
    data = path.read_bytes()
    if len(data) < PREAMBLE_STRUCT.size:
        raise ValueError(f"Invalid .pntr file: too short ({len(data)} bytes)")

    magic, container_version, flags, header_len, payload_len, vectors_len, _reserved = (
        PREAMBLE_STRUCT.unpack_from(data, 0)
    )
    if magic != MAGIC:
        raise ValueError(f"Invalid .pntr magic: {magic!r}")
    if container_version != CONTAINER_VERSION:
        raise ValueError(
            f"Unsupported .pntr container_version: {container_version} (expected {CONTAINER_VERSION})"
        )
    if not (flags & FLAG_PAYLOAD_GZIP) or not (flags & FLAG_VECTORS_PRESENT):
        raise ValueError(f"Unsupported .pntr flags: {flags:#x}")

    header_start = PREAMBLE_STRUCT.size
    header_end = header_start + header_len
    payload_end = header_end + payload_len
    vectors_offset = (payload_end + 3) & ~3

    if vectors_offset % 4 != 0:
        raise ValueError("Internal error: vectors_offset is not 4-byte aligned")
    if payload_end > len(data) or vectors_offset > len(data):
        raise ValueError("Invalid .pntr file: truncated header or payload section")
    if data[payload_end:vectors_offset] != b"\x00" * (vectors_offset - payload_end):
        raise ValueError("Invalid .pntr file: non-zero alignment padding")
    if vectors_offset + vectors_len != len(data):
        raise ValueError(
            f"Invalid .pntr file: size mismatch (expected {vectors_offset + vectors_len}, got {len(data)})"
        )

    header = json.loads(data[header_start:header_end].decode("utf-8"))
    if header.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(
            f"Unsupported .pntr schema_version: {header.get('schema_version')} (expected {SCHEMA_VERSION})"
        )

    payload_raw = gzip.decompress(data[header_end:payload_end])
    payload = json.loads(payload_raw.decode("utf-8"))

    chunk_count = len(payload["chunks"])
    dims = int(header["model"]["dims"])
    scales_bytes = chunk_count * 4
    expected_vectors_len = scales_bytes + chunk_count * dims
    if vectors_len != expected_vectors_len:
        raise ValueError(
            f"Invalid .pntr vectors_len: got {vectors_len}, expected {expected_vectors_len}"
        )

    scales = np.frombuffer(
        data, dtype="<f4", count=chunk_count, offset=vectors_offset
    ).copy()
    vectors = (
        np.frombuffer(
            data,
            dtype="i1",
            count=chunk_count * dims,
            offset=vectors_offset + scales_bytes,
        )
        .reshape(chunk_count, dims)
        .copy()
    )
    return PointerData(header=header, payload=payload, scales=scales, vectors=vectors)
