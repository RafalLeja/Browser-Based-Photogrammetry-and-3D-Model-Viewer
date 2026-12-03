"""Finds a CUDA build of COLMAP: dense matching (patch match stereo) only runs on an NVIDIA GPU.

pycolmap's wheels include CUDA only on Linux (the pycolmap-cuda12 package). Elsewhere, for example
on Windows, every other step runs on pycolmap's CPU build and the dense step calls the `colmap`
program from COLMAP's CUDA release, found through the COLMAP_BIN variable or the PATH.
"""

import os
import shutil
import subprocess

NO_CUDA = (
    "no CUDA build of COLMAP was found: pycolmap was built without CUDA, and COLMAP_BIN does not "
    "point to the colmap program of COLMAP's CUDA release"
)


def colmap_program() -> str | None:
    """COLMAP's own program, if it was built with CUDA: COLMAP_BIN, or `colmap` on the PATH."""
    program = os.environ.get("COLMAP_BIN") or shutil.which("colmap")
    if not program:
        return None
    try:
        result = subprocess.run([program, "help"], capture_output=True, text=True, timeout=60, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    # The first line reads e.g. "COLMAP 4.2.1 (Commit bd1fcf6 on 2026-09-29 with CUDA)".
    return program if "with CUDA" in result.stdout else None


def dense_backend() -> str | None:
    """Where dense matching runs: "pycolmap", the path of COLMAP's program, or None."""
    import pycolmap

    if getattr(pycolmap, "has_cuda", False):
        return "pycolmap"
    return colmap_program()


def describe() -> str:
    """One line for the API's log. Raises RuntimeError when no CUDA build is available."""
    backend = dense_backend()
    if backend is None:
        raise RuntimeError(NO_CUDA)
    return "pycolmap with CUDA" if backend == "pycolmap" else f"COLMAP with CUDA ({backend})"
