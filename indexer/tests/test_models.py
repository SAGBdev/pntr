"""Tests for bundled model registry."""

from __future__ import annotations

from pathlib import Path

import pytest

from punteria.models import ModelSpec, get_default_model_id, get_model, load_registry


def test_bundled_models_json_matches_shared() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    bundled = repo_root / "indexer" / "src" / "punteria" / "models.json"
    shared = repo_root / "shared" / "models.json"
    assert bundled.read_bytes() == shared.read_bytes()


def test_load_registry_and_get_model() -> None:
    registry = load_registry()
    default_id = get_default_model_id()
    assert default_id == registry["default_model"]

    spec = get_model()
    assert isinstance(spec, ModelSpec)
    assert spec.id == default_id
    assert spec.provider == "onnx-local"
    assert spec.dims == 384
    assert spec.max_tokens == 512
    assert spec.pooling == "mean"
    assert spec.normalize is True
    assert spec.query_prefix == "query: "
    assert spec.passage_prefix == "passage: "

    assert get_model(default_id) == spec


def test_get_model_unknown_raises() -> None:
    with pytest.raises(ValueError, match="Unknown model"):
        get_model("does-not-exist")
