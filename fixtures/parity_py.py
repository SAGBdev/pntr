# /// script
# requires-python = ">=3.12,<3.15"
# dependencies = [
#   "huggingface-hub>=0.25",
#   "numpy>=2.0",
#   "onnxruntime>=1.19",
#   "tokenizers>=1.0",
# ]
# ///
"""Generate reference ONNX embeddings in Python for JS parity verification."""

from __future__ import annotations

import json
import statistics
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from tokenizers import CompiledTokenizer, Tokenizer, Truncation


def build_inputs(
    encodings: list, input_names: set[str]
) -> dict[str, np.ndarray]:
    input_ids = np.array([e.ids for e in encodings], dtype=np.int64)
    attention_mask = np.array([e.attention_mask for e in encodings], dtype=np.int64)
    feeds: dict[str, np.ndarray] = {}
    if "input_ids" in input_names:
        feeds["input_ids"] = input_ids
    if "attention_mask" in input_names:
        feeds["attention_mask"] = attention_mask
    if "token_type_ids" in input_names:
        token_type_ids = np.array(
            [e.type_ids if e.type_ids else [0] * len(e.ids) for e in encodings],
            dtype=np.int64,
        )
        feeds["token_type_ids"] = token_type_ids
    return feeds


def embed(
    session: ort.InferenceSession,
    tokenizer: CompiledTokenizer,
    texts: list[str],
    input_names: set[str],
    pooling: str,
    normalize: bool,
) -> np.ndarray:
    encodings = tokenizer.encode_batch(texts)
    feeds = build_inputs(encodings, input_names)
    outputs = session.run(None, feeds)
    last_hidden_state = outputs[0].astype(np.float32)

    if pooling == "mean":
        mask = feeds["attention_mask"].astype(np.float32)
        denom = np.clip(mask.sum(axis=1, keepdims=True), 1e-9, None)
        pooled = (last_hidden_state * mask[..., None]).sum(axis=1) / denom
    elif pooling == "cls":
        pooled = last_hidden_state[:, 0, :]
    else:
        raise ValueError(f"Unsupported pooling method: {pooling}")

    if normalize:
        norms = np.clip(np.linalg.norm(pooled, axis=-1, keepdims=True), 1e-12, None)
        pooled = pooled / norms

    return pooled.astype(np.float32)


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    registry = json.loads((repo_root / "shared" / "models.json").read_text(encoding="utf-8"))
    model_id = registry["default_model"]
    model = registry["models"][model_id]

    t0 = time.perf_counter()
    onnx_path = hf_hub_download(repo_id=model["hf_repo"], filename=model["onnx_file"])
    tokenizer_path = hf_hub_download(repo_id=model["hf_repo"], filename="tokenizer.json")
    dl_ms = (time.perf_counter() - t0) * 1000.0

    tokenizer = Tokenizer.from_file(tokenizer_path)
    tokenizer.truncation = Truncation(max_length=model["max_tokens"])
    tokenizer.padding = None
    compiled = tokenizer.compile()

    t1 = time.perf_counter()
    session = ort.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
    load_ms = (time.perf_counter() - t1) * 1000.0
    input_names = {inp.name for inp in session.get_inputs()}

    q_prefix = model["prefixes"]["query"]
    p_prefix = model["prefixes"]["passage"]

    inputs = [
        f"{q_prefix}Ley de Gauss y flujo eléctrico en superficies cerradas",
        f"{q_prefix}autovalores y autovectores de una matriz simétrica",
        f"{q_prefix}Reciprocal rank fusion for combining lexical and vector search",
        f"{q_prefix}Completeness theorem in first-order predicate logic",
        f"{q_prefix}Big-O Quicksort",
        f"{p_prefix}La ley de Gauss relaciona el flujo eléctrico total a través de una superficie cerrada con la carga neta encerrada en su interior.",
        f"{p_prefix}An eigenvalue of a square matrix A is a scalar λ such that there exists a nonzero vector v satisfying Av = λv.",
        (
            f"{p_prefix}In information retrieval, hybrid search merges ranked lists from "
            "sparse lexical scorers like BM25 and dense bi-encoder vector models. "
            "Reciprocal Rank Fusion (RRF) combines document positions without requiring "
            "raw score calibration across incompatible distributions, awarding 1 / (k + rank) "
            "to each occurrence across the contributing result sets."
        ),
    ]

    # Encode each text individually to match single-query browser execution and
    # avoid DynamicQuantizeLinear batch-padding activation scale drift.
    vectors = np.vstack(
        [
            embed(
                session=session,
                tokenizer=compiled,
                texts=[text],
                input_names=input_names,
                pooling=model["pooling"],
                normalize=model["normalize"],
            )
            for text in inputs
        ]
    )

    assert vectors.shape == (len(inputs), model["dims"]), (
        f"Unexpected vector shape: {vectors.shape}, expected ({len(inputs)}, {model['dims']})"
    )

    # Measure warm single-query latency (1 warmup + 5 timed runs)
    sample_query = [inputs[0]]
    embed(
        session, compiled, sample_query, input_names,
        model["pooling"], model["normalize"],
    )
    latencies_ms = []
    for _ in range(5):
        start = time.perf_counter()
        embed(
            session, compiled, sample_query, input_names,
            model["pooling"], model["normalize"],
        )
        latencies_ms.append((time.perf_counter() - start) * 1000.0)

    median_ms = statistics.median(latencies_ms)
    avg_ms = statistics.mean(latencies_ms)

    out_path = Path(__file__).resolve().parent / "py_vectors.json"
    out_path.write_text(
        json.dumps(
            {
                "model_id": model_id,
                "inputs": inputs,
                "vectors": vectors.tolist(),
                "py_warm_ms": round(median_ms, 3),
                "py_warm_avg_ms": round(avg_ms, 3),
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    print(f"model_id: {model_id} ({model['hf_repo']}/{model['onnx_file']})")
    print(f"inputs: {sorted(input_names)} | mode: single-item (no padding)")
    print(f"download/cache: {dl_ms:.1f} ms | session load: {load_ms:.1f} ms")
    print(f"shape: {tuple(vectors.shape)} | warm single-query: median={median_ms:.2f} ms, avg={avg_ms:.2f} ms")
    print(f"wrote: {out_path}")


if __name__ == "__main__":
    main()
