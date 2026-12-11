import subprocess

import pytest

from photogrammetry_lib import cuda


def fake_help(stdout: str):  # noqa: ANN201
    def run(command, **_):  # noqa: ANN001, ANN003, ANN202
        assert command[1] == "help"
        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

    return run


def test_colmap_bin_with_cuda_is_used(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COLMAP_BIN", "C:/tools/colmap/bin/colmap.exe")
    monkeypatch.setattr(cuda.subprocess, "run", fake_help("COLMAP 4.2.1 (Commit bd1fcf6 on 2026-09-29 with CUDA)\n"))

    assert cuda.colmap_program() == "C:/tools/colmap/bin/colmap.exe"


def test_a_build_without_cuda_is_not_used(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COLMAP_BIN", "colmap")
    monkeypatch.setattr(cuda.subprocess, "run", fake_help("COLMAP 4.2.1 (Commit bd1fcf6 on 2026-09-29 without CUDA)\n"))

    assert cuda.colmap_program() is None


def test_colmap_on_the_path_is_found(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COLMAP_BIN", raising=False)
    monkeypatch.setattr(cuda.shutil, "which", lambda name: f"/usr/local/bin/{name}")
    monkeypatch.setattr(cuda.subprocess, "run", fake_help("COLMAP 4.2.1 (with CUDA)"))

    assert cuda.colmap_program() == "/usr/local/bin/colmap"


def test_no_program_or_a_broken_one_means_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COLMAP_BIN", raising=False)
    monkeypatch.setattr(cuda.shutil, "which", lambda name: None)
    assert cuda.colmap_program() is None

    def broken(command, **_):  # noqa: ANN001, ANN003, ANN202
        raise OSError("not a program")

    monkeypatch.setenv("COLMAP_BIN", "C:/missing.exe")
    monkeypatch.setattr(cuda.subprocess, "run", broken)
    assert cuda.colmap_program() is None
