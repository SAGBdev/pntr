"""ONNX embedding runtime and per-vector symmetric int8 quantization."""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from huggingface_hub.errors import (
    HfHubHTTPError,
    LocalEntryNotFoundError,
    OfflineModeIsEnabled,
)
from tokenizers import CompiledTokenizer, Padding, Tokenizer, Truncation

from .models import ModelSpec


def quantize_symmetric_int8(vectors: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Quantize float32 vectors (n, dims) into per-vector float32 scales and int8 vectors."""
    arr = np.asarray(vectors, dtype=np.float32)
    if arr.ndim != 2:
        raise ValueError(f"Expected 2D vectors array, got shape {arr.shape}")
    if arr.shape[0] == 0:
        return (
            np.empty((0,), dtype=np.float32),
            np.empty((0, arr.shape[1]), dtype=np.int8),
        )

    scales = np.max(np.abs(arr), axis=1) / np.float32(127.0)
    scales = np.where(scales == 0.0, np.float32(1.0), scales).astype(np.float32)
    quantized = np.clip(np.rint(arr / scales[:, None]), -127, 127).astype(np.int8)
    return scales, quantized


def _build_feeds(
    encodings: list,
    input_names: set[str],
) -> dict[str, np.ndarray]:
    feeds: dict[str, np.ndarray] = {}
    if "input_ids" in input_names:
        feeds["input_ids"] = np.array([e.ids for e in encodings], dtype=np.int64)
    if "attention_mask" in input_names:
        feeds["attention_mask"] = np.array([e.attention_mask for e in encodings], dtype=np.int64)
    if "token_type_ids" in input_names:
        feeds["token_type_ids"] = np.array(
            [e.type_ids if e.type_ids else [0] * len(e.ids) for e in encodings],
            dtype=np.int64,
        )
    return feeds


def _download_model_file(spec: ModelSpec, filename: str, *, offline: bool) -> str:
    try:
        return hf_hub_download(
            repo_id=spec.hf_repo,
            filename=filename,
            local_files_only=offline,
        )
    except (LocalEntryNotFoundError, OfflineModeIsEnabled) as exc:
        raise RuntimeError(
            f"Model '{spec.id}' ({spec.hf_repo}) is not in the local Hugging Face cache. "
            "Run once without --offline to download it."
        ) from exc
    except (HfHubHTTPError, OSError, Exception) as exc:
        raise RuntimeError(
            f"Failed to download model '{spec.id}' ({spec.hf_repo}): {exc}. "
            "Check your internet connection or use --offline if already cached."
        ) from exc


class OnnxEmbedder:
    """CPU ONNX Runtime embedder sharing exact weights and tokenization with the web worker."""

    def __init__(
        self,
        spec: ModelSpec,
        *,
        offline: bool = False,
        threads: int | None = None,
    ) -> None:
        if threads is not None and threads <= 0:
            raise ValueError("threads must be positive")
        self.spec = spec
        onnx_path = _download_model_file(spec, spec.onnx_file, offline=offline)
        tokenizer_path = _download_model_file(spec, "tokenizer.json", offline=offline)

        tokenizer = Tokenizer.from_file(tokenizer_path)
        tokenizer.truncation = Truncation(max_length=spec.max_tokens)
        tokenizer.padding = None
        unpadded: CompiledTokenizer = tokenizer.compile()

        pad_token: str | None = None
        pad_id: int | None = None
        for candidate in ("<pad>", "[PAD]"):
            cid = unpadded.token_to_id(candidate)
            if cid is not None:
                pad_token = candidate
                pad_id = cid
                break
        if pad_id is None or pad_token is None:
            raise ValueError(f"Tokenizer for '{spec.id}' has neither <pad> nor [PAD]")

        tokenizer.padding = Padding(pad_id=pad_id, pad_token=pad_token)
        self._unpadded_tokenizer = unpadded
        self._tokenizer: CompiledTokenizer = tokenizer.compile()
        sess_options = ort.SessionOptions()
        if threads is not None:
            sess_options.intra_op_num_threads = threads
        self._session = ort.InferenceSession(
            onnx_path,
            sess_options=sess_options,
            providers=["CPUExecutionProvider"],
        )
        self._input_names = {inp.name for inp in self._session.get_inputs()}

    def embed_passages(
        self,
        texts: list[str],
        batch_size: int = 32,
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> np.ndarray:
        """Embed passage texts into L2-normalized float32 vectors of shape (len(texts), dims)."""
        if batch_size <= 0:
            raise ValueError("batch_size must be positive")
        if not texts:
            return np.empty((0, self.spec.dims), dtype=np.float32)

        prefixed = [f"{self.spec.passage_prefix}{text}" for text in texts]
        # Sort by unpadded token length so batches stay homogeneous, mitigating
        # DynamicQuantizeLinear activation-scale drift and minimizing padding work.
        unpadded_encs = self._unpadded_tokenizer.encode_batch(prefixed)
        order = sorted(range(len(prefixed)), key=lambda i: len(unpadded_encs[i].ids))

        total = len(prefixed)
        result = np.empty((total, self.spec.dims), dtype=np.float32)
        done = 0

        for start in range(0, total, batch_size):
            batch_indices = order[start : start + batch_size]
            batch_texts = [prefixed[i] for i in batch_indices]
            encodings = self._tokenizer.encode_batch(batch_texts)
            feeds = _build_feeds(encodings, self._input_names)

            outputs = self._session.run(None, feeds)
            last_hidden = outputs[0].astype(np.float32)

            if self.spec.pooling == "mean":
                mask = feeds["attention_mask"].astype(np.float32)
                denom = np.clip(mask.sum(axis=1, keepdims=True), 1e-9, None)
                pooled = (last_hidden * mask[..., None]).sum(axis=1) / denom
            elif self.spec.pooling == "cls":
                pooled = last_hidden[:, 0, :]
            else:
                raise ValueError(f"Unsupported pooling method: {self.spec.pooling}")

            if self.spec.normalize:
                norms = np.clip(np.linalg.norm(pooled, axis=-1, keepdims=True), 1e-12, None)
                pooled = pooled / norms

            result[batch_indices] = pooled.astype(np.float32)
            done += len(batch_indices)
            if progress_cb is not None:
                progress_cb(done, total)

        return result
