"""End-to-end tests for pntr CLI and incremental indexing."""

from __future__ import annotations

import hashlib
import json
import os
import tomllib
from collections.abc import Callable
from pathlib import Path

import numpy as np
import pymupdf
import pytest

from pntr import cli
from pntr.container import build_header, read_pointer, write_pointer_atomic
from pntr.models import ModelSpec, get_model


def _make_pdf(path: Path, pages: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        if text:
            page.insert_text((72, 72), text)
    doc.save(path)
    doc.close()


def _make_image_pdf(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 10, 10), False)
    pix.clear_with(200)
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_image(pymupdf.Rect(10, 10, 60, 60), stream=pix.tobytes("png"))
    doc.save(path)
    doc.close()


class FakeEmbedder:
    """Deterministic offline embedder matching ModelSpec dimensions."""

    def __init__(
        self,
        spec: ModelSpec,
        *,
        offline: bool = False,
        threads: int | None = None,
    ) -> None:
        self.spec = spec
        self.offline = offline
        self.threads = threads
        self.embedded_texts: list[str] = []

    def embed_passages(
        self,
        texts: list[str],
        batch_size: int = 32,
        progress_cb: Callable[[int, int], None] | None = None,
    ) -> np.ndarray:
        self.embedded_texts.extend(texts)
        out = np.zeros((len(texts), self.spec.dims), dtype=np.float32)
        for i, text in enumerate(texts):
            digest = hashlib.sha256(text.encode("utf-8")).digest()
            seed = int.from_bytes(digest[:4], "little")
            rng = np.random.default_rng(seed)
            vec = rng.standard_normal(self.spec.dims).astype(np.float32)
            vec /= np.linalg.norm(vec)
            out[i] = vec
        if progress_cb is not None:
            progress_cb(len(texts), len(texts))
        return out


def test_cli_full_and_incremental_lifecycle(tmp_path: Path) -> None:
    folder = tmp_path / "subject"
    _make_pdf(folder / "algebra" / "unidad1.pdf", ["Vectores en R3 y producto escalar."])
    _make_pdf(folder / "fisica" / "gauss.pdf", ["Ley de Gauss y flujo eléctrico."])
    _make_image_pdf(folder / "scanned.pdf")
    (folder / "broken.pdf").write_bytes(b"corrupt")

    created_embedders: list[FakeEmbedder] = []

    def factory(spec: ModelSpec) -> FakeEmbedder:
        emb = FakeEmbedder(spec)
        created_embedders.append(emb)
        return emb

    # 1. Initial index
    s1 = cli.index_directory(folder, embedder_factory=factory)
    assert s1.total_files == 4
    assert s1.reused_files == 0
    assert s1.indexed_files == 4
    assert s1.scanned_files == 1
    assert s1.error_files == 1
    assert s1.chunk_count == 2
    assert len(created_embedders) == 1
    assert len(created_embedders[0].embedded_texts) == 2

    data1 = read_pointer(folder / ".pntr")
    paths1 = [f["path"] for f in data1.payload["files"]]
    assert paths1 == [
        "algebra/unidad1.pdf",
        "broken.pdf",
        "fisica/gauss.pdf",
        "scanned.pdf",
    ]
    gauss_vec_1 = data1.vectors[1].copy()
    gauss_scale_1 = data1.scales[1]

    # 2. Incremental re-run with no changes: error file retried (0 chunks), valid files reused,
    #    embedder must NOT be instantiated!
    created_embedders.clear()
    s2 = cli.index_directory(folder, embedder_factory=factory)
    assert s2.reused_files == 3
    assert s2.indexed_files == 1  # broken.pdf retried
    assert s2.error_files == 1
    assert created_embedders == []

    # 3. Modify algebra/unidad1.pdf and remove broken.pdf -> only modified file embedded;
    #    fisica/gauss.pdf vector stays byte-identical with remapped indices.
    _make_pdf(
        folder / "algebra" / "unidad1.pdf",
        ["Transformación de matrices y determinantes."],
    )
    (folder / "broken.pdf").unlink()
    created_embedders.clear()
    s3 = cli.index_directory(folder, embedder_factory=factory)
    assert s3.total_files == 3
    assert s3.reused_files == 2
    assert s3.indexed_files == 1
    assert s3.error_files == 0
    assert len(created_embedders) == 1
    assert len(created_embedders[0].embedded_texts) == 1

    data3 = read_pointer(folder / ".pntr")
    assert [f["path"] for f in data3.payload["files"]] == [
        "algebra/unidad1.pdf",
        "fisica/gauss.pdf",
        "scanned.pdf",
    ]
    # Verify chunk 1 maps to fisica/gauss.pdf page 1 and preserved exact vector/scale.
    gauss_page_idx = data3.payload["chunks"][1][0]
    assert data3.payload["pages"][gauss_page_idx][0] == 1
    assert "Gauss" in data3.payload["pages"][gauss_page_idx][2]
    assert data3.scales[1] == gauss_scale_1
    assert np.array_equal(data3.vectors[1], gauss_vec_1)

    # 4. --force rebuilds everything
    created_embedders.clear()
    s4 = cli.index_directory(folder, force=True, embedder_factory=factory)
    assert s4.reused_files == 0
    assert s4.indexed_files == 3
    assert len(created_embedders) == 1
    assert len(created_embedders[0].embedded_texts) == 2

    # 5. Corrupted existing .pntr falls back to rebuild
    (folder / ".pntr").write_bytes(b"garbage")
    created_embedders.clear()
    s5 = cli.index_directory(folder, embedder_factory=factory)
    assert s5.reused_files == 0
    assert s5.indexed_files == 3
    assert len(created_embedders) == 1

    # 6. Model mismatch in existing .pntr falls back to rebuild
    model = get_model()
    bad_header = build_header(model, [], [], [])
    bad_header["model"]["id"] = "other-model"
    write_pointer_atomic(
        folder / ".pntr",
        bad_header,
        {"files": [], "pages": [], "chunks": []},
        np.empty((0,), dtype=np.float32),
        np.empty((0, model.dims), dtype=np.int8),
    )
    created_embedders.clear()
    s6 = cli.index_directory(folder, embedder_factory=factory)
    assert s6.reused_files == 0
    assert s6.indexed_files == 3
    assert len(created_embedders) == 1


def test_cli_main_entrypoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    folder = tmp_path / "docs"
    _make_pdf(folder / "hello.pdf", ["Hello world from pntr CLI."])
    monkeypatch.setattr(cli, "OnnxEmbedder", FakeEmbedder)

    cli.main(["index", str(folder)])
    assert (folder / ".pntr").is_file()

    with pytest.raises(SystemExit) as excinfo:
        cli.main(["index", str(tmp_path / "missing")])
    assert excinfo.value.code != 0


def test_cli_version_flag(capsys: pytest.CaptureFixture[str]) -> None:
    pyproject_path = Path(__file__).resolve().parents[1] / "pyproject.toml"
    pyproject_version = tomllib.loads(pyproject_path.read_text(encoding="utf-8"))["project"]["version"]

    with pytest.raises(SystemExit) as excinfo:
        cli.main(["--version"])

    assert excinfo.value.code == 0
    captured = capsys.readouterr()
    assert captured.out.strip() == f"pntr {pyproject_version}"


def test_cli_skips_rewrite_on_noop(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    folder = tmp_path / "stable"
    _make_pdf(folder / "a.pdf", ["Alpha content."])
    _make_pdf(folder / "b.pdf", ["Beta content."])

    created_embedders: list[FakeEmbedder] = []

    def factory(spec: ModelSpec) -> FakeEmbedder:
        emb = FakeEmbedder(spec)
        created_embedders.append(emb)
        return emb

    s1 = cli.index_directory(folder, embedder_factory=factory)
    assert s1.up_to_date is False
    assert len(created_embedders) == 1

    pointer_path = folder / ".pntr"
    bytes_before = pointer_path.read_bytes()
    old_mtime_ns = pointer_path.stat().st_mtime_ns - 10_000_000_000
    os.utime(pointer_path, ns=(old_mtime_ns, old_mtime_ns))

    created_embedders.clear()
    s2 = cli.index_directory(folder, embedder_factory=factory)
    assert s2.up_to_date is True
    assert s2.reused_files == 2
    assert s2.indexed_files == 0
    assert s2.pointer_bytes == len(bytes_before)
    assert created_embedders == []
    assert pointer_path.read_bytes() == bytes_before
    assert pointer_path.stat().st_mtime_ns == old_mtime_ns

    monkeypatch.setattr(cli, "OnnxEmbedder", FakeEmbedder)
    cli.main(["index", str(folder)])
    assert "Up to date" in capsys.readouterr().out
    assert pointer_path.read_bytes() == bytes_before
    assert pointer_path.stat().st_mtime_ns == old_mtime_ns

    s3 = cli.index_directory(folder, force=True, embedder_factory=factory)
    assert s3.up_to_date is False
    assert pointer_path.stat().st_mtime_ns != old_mtime_ns

    os.utime(pointer_path, ns=(old_mtime_ns, old_mtime_ns))
    (folder / "b.pdf").unlink()
    s4 = cli.index_directory(folder, embedder_factory=factory)
    assert s4.up_to_date is False
    assert s4.total_files == 1
    assert pointer_path.stat().st_mtime_ns != old_mtime_ns


def test_cli_isolates_io_corrupt_and_encrypted_errors(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folder = tmp_path / "errors"
    _make_pdf(folder / "good.pdf", ["Healthy PDF content."])
    (folder / "corrupt.pdf").write_bytes(b"corrupt")
    (folder / "unreadable.pdf").write_bytes(b"%PDF-1.4 placeholder")

    locked_path = folder / "locked.pdf"
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Protected content.")
    doc.save(
        locked_path,
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        user_pw="secret",
        owner_pw="owner",
    )
    doc.close()

    real_hash = cli.compute_fast_hash

    def fake_hash(path: Path) -> tuple[int, str]:
        if path.name == "unreadable.pdf":
            raise PermissionError("Permission denied")
        return real_hash(path)

    monkeypatch.setattr(cli, "compute_fast_hash", fake_hash)

    summary = cli.index_directory(folder, embedder_factory=FakeEmbedder)
    assert summary.total_files == 4
    assert summary.error_files == 3
    assert summary.chunk_count == 1

    data = read_pointer(folder / ".pntr")
    by_path = {entry["path"]: entry for entry in data.payload["files"]}

    assert by_path["good.pdf"]["status"] == "ok"
    assert "error" not in by_path["good.pdf"]

    assert by_path["corrupt.pdf"]["status"] == "error"
    assert isinstance(by_path["corrupt.pdf"]["error"], str)
    assert by_path["corrupt.pdf"]["error"] != ""

    assert by_path["locked.pdf"]["status"] == "error"
    assert by_path["locked.pdf"]["error"] == "Password-protected PDF"

    assert by_path["unreadable.pdf"]["status"] == "error"
    assert by_path["unreadable.pdf"]["fast_hash"] == ""
    assert by_path["unreadable.pdf"]["error"] == "Permission denied"


def test_cli_respects_pntrignore_and_exclude_flag(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folder = tmp_path / "ignored"
    _make_pdf(folder / "keep.pdf", ["Keep this file."])
    _make_pdf(folder / "ignored_dir" / "a.pdf", ["Ignored dir."])
    _make_pdf(folder / "tmp" / "b.pdf", ["Excluded via flag."])
    _make_pdf(folder / "notes.draft.pdf", ["Excluded via glob."])
    (folder / ".pntrignore").write_text("# skip\nignored_dir/\n", encoding="utf-8")

    monkeypatch.setattr(cli, "OnnxEmbedder", FakeEmbedder)
    cli.main(
        [
            "index",
            str(folder),
            "--exclude",
            "tmp/",
            "--exclude",
            "*.draft.pdf",
        ]
    )

    data = read_pointer(folder / ".pntr")
    assert [entry["path"] for entry in data.payload["files"]] == ["keep.pdf"]


def test_cli_status_subcommand_without_onnx(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    folder = tmp_path / "status_dir"
    _make_pdf(folder / "keep.pdf", ["Stable content."])
    _make_pdf(folder / "delete_me.pdf", ["Will be removed."])
    (folder / ".pntrignore").write_text("ignored_dir/\n", encoding="utf-8")
    _make_pdf(folder / "ignored_dir" / "skip.pdf", ["Ignored."])

    def fail_onnx(*args, **kwargs):
        raise AssertionError("OnnxEmbedder must not be instantiated by status")

    # 1. Missing index
    monkeypatch.setattr(cli, "OnnxEmbedder", fail_onnx)
    cli.main(["status", str(folder), "--json"])
    missing = json.loads(capsys.readouterr().out)
    assert missing["has_index"] is False
    assert missing["added"] == ["delete_me.pdf", "keep.pdf"]

    # 2. Index and verify clean status
    cli.index_directory(folder, embedder_factory=FakeEmbedder, quiet=True)
    cli.main(["status", str(folder), "--json"])
    clean = json.loads(capsys.readouterr().out)
    assert clean["has_index"] is True
    assert clean["up_to_date"] is True
    assert clean["added"] == []
    assert clean["modified"] == []
    assert clean["deleted"] == []

    # 3. Drift: add, modify, delete, and apply --exclude
    _make_pdf(folder / "added.pdf", ["New file."])
    _make_pdf(folder / "flag_skip.pdf", ["Excluded via flag."])
    _make_pdf(folder / "keep.pdf", ["Updated content that is longer."])
    (folder / "delete_me.pdf").unlink()

    cli.main(["status", str(folder), "--exclude", "flag_skip.pdf", "--json"])
    drifted = json.loads(capsys.readouterr().out)
    assert drifted["up_to_date"] is False
    assert drifted["added"] == ["added.pdf"]
    assert drifted["modified"] == ["keep.pdf"]
    assert drifted["deleted"] == ["delete_me.pdf"]


def test_cli_inspect_subcommand_and_corrupt_exit_code(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    folder = tmp_path / "inspect_dir"
    _make_pdf(folder / "good.pdf", ["Valid text."])
    _make_image_pdf(folder / "scan.pdf")
    (folder / "bad.pdf").write_bytes(b"not a pdf")

    cli.index_directory(folder, embedder_factory=FakeEmbedder, quiet=True)

    # Inspect by directory (JSON)
    cli.main(["inspect", str(folder), "--json"])
    data = json.loads(capsys.readouterr().out)
    assert data["integrity_ok"] is True
    assert data["schema_version"] == 1
    assert data["stats"]["file_count"] == 3
    assert [f["path"] for f in data["scanned_files"]] == ["scan.pdf"]
    assert len(data["error_files"]) == 1
    assert data["error_files"][0]["path"] == "bad.pdf"
    assert isinstance(data["error_files"][0].get("error"), str)

    # Inspect by file path (human output)
    cli.main(["inspect", str(folder / ".pntr")])
    out = capsys.readouterr().out
    assert "integrity=ok" in out
    assert "scan.pdf" in out
    assert "bad.pdf" in out

    # Corrupt index exits 1
    corrupt = tmp_path / "corrupt.pntr"
    corrupt.write_bytes(b"garbage")
    with pytest.raises(SystemExit) as excinfo:
        cli.main(["inspect", str(corrupt)])
    assert excinfo.value.code == 1


def test_cli_index_quiet_json_and_partial_error_exit_code(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    folder = tmp_path / "partial"
    _make_pdf(folder / "ok.pdf", ["Healthy file."])
    (folder / "broken.pdf").write_bytes(b"broken")

    monkeypatch.setattr(cli, "OnnxEmbedder", FakeEmbedder)

    # --quiet suppresses stdout and exits 2 on partial file errors
    with pytest.raises(SystemExit) as excinfo:
        cli.main(["index", str(folder), "--quiet"])
    assert excinfo.value.code == 2
    assert capsys.readouterr().out == ""

    # --json outputs machine-readable summary and exits 2 on partial file errors
    with pytest.raises(SystemExit) as excinfo:
        cli.main(["index", str(folder), "--json"])
    assert excinfo.value.code == 2
    payload = json.loads(capsys.readouterr().out)
    assert payload["error_files"] == 1
    assert payload["total_files"] == 2

    # Clean folder exits 0
    (folder / "broken.pdf").unlink()
    cli.main(["index", str(folder), "--json"])
    clean_payload = json.loads(capsys.readouterr().out)
    assert clean_payload["error_files"] == 0


def test_embedder_offline_threads_and_download_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from huggingface_hub.errors import LocalEntryNotFoundError

    from pntr import embedder as embedder_mod

    spec = get_model()
    calls: list[dict[str, object]] = []

    def fake_download(*, repo_id: str, filename: str, local_files_only: bool = False) -> str:
        calls.append(
            {
                "repo_id": repo_id,
                "filename": filename,
                "local_files_only": local_files_only,
            }
        )
        return f"/fake/{filename}"

    class FakeCompiled:
        def token_to_id(self, token: str) -> int | None:
            return 1 if token == "<pad>" else None

    class FakeTokenizer:
        def __init__(self) -> None:
            self.truncation = None
            self.padding = None

        def compile(self) -> FakeCompiled:
            return FakeCompiled()

    captured_sessions: list[object] = []

    class FakeSession:
        def __init__(self, path: str, sess_options=None, providers=None) -> None:
            captured_sessions.append((path, sess_options, providers))

        def get_inputs(self) -> list[object]:
            return []

    monkeypatch.setattr(embedder_mod, "hf_hub_download", fake_download)
    monkeypatch.setattr(embedder_mod.Tokenizer, "from_file", lambda _p: FakeTokenizer())
    monkeypatch.setattr(embedder_mod.ort, "InferenceSession", FakeSession)

    embedder_mod.OnnxEmbedder(spec, offline=True, threads=2)
    assert len(calls) == 2
    assert all(c["local_files_only"] is True for c in calls)
    assert len(captured_sessions) == 1
    _, sess_options, _ = captured_sessions[0]
    assert sess_options.intra_op_num_threads == 2

    with pytest.raises(ValueError, match="threads must be positive"):
        embedder_mod.OnnxEmbedder(spec, threads=0)

    def raise_missing(**_kwargs):
        raise LocalEntryNotFoundError("not cached")

    monkeypatch.setattr(embedder_mod, "hf_hub_download", raise_missing)
    with pytest.raises(RuntimeError, match="--offline"):
        embedder_mod.OnnxEmbedder(spec, offline=True)

    def raise_network(**_kwargs):
        raise OSError("network unreachable")

    monkeypatch.setattr(embedder_mod, "hf_hub_download", raise_network)
    with pytest.raises(RuntimeError, match="Failed to download model"):
        embedder_mod.OnnxEmbedder(spec, offline=False)


def test_cli_offline_and_threads_wiring(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folder = tmp_path / "offline_cli"
    _make_pdf(folder / "doc.pdf", ["Offline indexing test."])

    captured: list[dict[str, object]] = []

    class RecordingEmbedder(FakeEmbedder):
        def __init__(
            self,
            spec: ModelSpec,
            *,
            offline: bool = False,
            threads: int | None = None,
        ) -> None:
            super().__init__(spec)
            captured.append({"offline": offline, "threads": threads})

    monkeypatch.setattr(cli, "OnnxEmbedder", RecordingEmbedder)
    cli.main(["index", str(folder), "--offline", "--threads", "3", "--quiet"])
    assert captured == [{"offline": True, "threads": 3}]

    with pytest.raises(SystemExit) as excinfo:
        cli.main(["index", str(folder), "--threads", "0"])
    assert excinfo.value.code == 1
