"""Curated model registry loader backed by the bundled models.json."""

from __future__ import annotations

import importlib.resources
import json
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ModelSpec:
    """Metadata and preprocessing rules for a pinned ONNX embedding model."""

    id: str
    provider: str
    hf_repo: str
    onnx_file: str
    license: str
    dtype: str
    dims: int
    max_tokens: int
    pooling: str
    normalize: bool
    query_prefix: str
    passage_prefix: str
    languages: tuple[str, ...]
    approx_size_mb: int


def load_registry() -> dict[str, Any]:
    """Load the bundled models.json registry."""
    raw = importlib.resources.files("punteria").joinpath("models.json").read_text(encoding="utf-8")
    data: dict[str, Any] = json.loads(raw)
    return data


def get_default_model_id() -> str:
    """Return the default model ID from the bundled registry."""
    return str(load_registry()["default_model"])


def get_model(model_id: str | None = None) -> ModelSpec:
    """Resolve a model specification by ID (or the default when None)."""
    registry = load_registry()
    resolved_id = model_id if model_id is not None else str(registry["default_model"])
    models: dict[str, dict[str, Any]] = registry["models"]
    if resolved_id not in models:
        available = ", ".join(sorted(models.keys()))
        raise ValueError(f"Unknown model '{resolved_id}'. Available models: {available}")

    entry = models[resolved_id]
    prefixes = entry["prefixes"]
    return ModelSpec(
        id=str(entry["id"]),
        provider=str(entry["provider"]),
        hf_repo=str(entry["hf_repo"]),
        onnx_file=str(entry["onnx_file"]),
        license=str(entry["license"]),
        dtype=str(entry["dtype"]),
        dims=int(entry["dims"]),
        max_tokens=int(entry["max_tokens"]),
        pooling=str(entry["pooling"]),
        normalize=bool(entry["normalize"]),
        query_prefix=str(prefixes["query"]),
        passage_prefix=str(prefixes["passage"]),
        languages=tuple(str(lang) for lang in entry["languages"]),
        approx_size_mb=int(entry["approx_size_mb"]),
    )
