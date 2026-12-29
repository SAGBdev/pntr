"""Tests for bundled model registry."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from pntr.models import ModelSpec, get_default_model_id, get_model, load_registry


def test_bundled_models_json_matches_shared() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    bundled = repo_root / "indexer" / "src" / "pntr" / "models.json"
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


def test_models_json_conforms_to_schema() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    schema = json.loads((repo_root / "shared" / "models.schema.json").read_text(encoding="utf-8"))
    registry = json.loads((repo_root / "shared" / "models.json").read_text(encoding="utf-8"))

    # Root contract checks
    assert registry.get("$schema") == "./models.schema.json"
    root_required = set(schema["required"])
    root_allowed = set(schema["properties"].keys())
    assert root_required.issubset(registry.keys())
    assert set(registry.keys()).issubset(root_allowed)
    assert isinstance(registry["default_model"], str) and len(registry["default_model"]) >= 1
    assert isinstance(registry["models"], dict) and len(registry["models"]) >= 1
    assert registry["default_model"] in registry["models"]

    spec_schema = schema["$defs"]["modelSpec"]
    spec_props = spec_schema["properties"]
    spec_required = set(spec_schema["required"])
    spec_allowed = set(spec_props.keys())

    for key, spec in registry["models"].items():
        assert isinstance(spec, dict)
        assert spec_required.issubset(spec.keys())
        assert set(spec.keys()).issubset(spec_allowed)
        assert spec["id"] == key

        for field, field_schema in spec_props.items():
            val = spec[field]
            expected_type = field_schema["type"]
            if expected_type == "string":
                assert isinstance(val, str), f"{key}.{field} must be string"
                if "minLength" in field_schema:
                    assert len(val) >= field_schema["minLength"]
                if "enum" in field_schema:
                    assert val in field_schema["enum"], f"{key}.{field} invalid enum {val!r}"
            elif expected_type == "integer":
                assert isinstance(val, int) and not isinstance(val, bool)
                assert val >= field_schema["minimum"]
            elif expected_type == "number":
                assert isinstance(val, (int, float)) and not isinstance(val, bool)
                assert val > field_schema["exclusiveMinimum"]
            elif expected_type == "boolean":
                assert isinstance(val, bool)
            elif expected_type == "object":
                assert isinstance(val, dict)
                assert set(val.keys()) == set(field_schema["required"])
                for sub_k, sub_v in val.items():
                    assert isinstance(sub_v, str), f"{key}.{field}.{sub_k} must be string"
            elif expected_type == "array":
                assert isinstance(val, list)
                assert len(val) >= field_schema["minItems"]
                assert all(isinstance(item, str) and len(item) >= 1 for item in val)
