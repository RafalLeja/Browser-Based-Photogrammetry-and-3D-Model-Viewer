"""Where dense matching runs. COLMAP's patch match stereo needs an NVIDIA GPU with CUDA.

pycolmap's wheels include CUDA only on Linux (the pycolmap-cuda12 package). Elsewhere, for example
on Windows, every other step runs on pycolmap's CPU build and the dense step calls the `colmap`
program from COLMAP's CUDA release, found through the COLMAP_BIN variable or the PATH. Without
either, the pipeline still runs, on any computer: depth from single photos (see depth.py) takes
the place of patch match.
"""

import os
import shutil
import subprocess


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
    """One line for the API's log: where the dense step runs. Raises ImportError without pycolmap."""
    backend = dense_backend()
    if backend is None:
        return "pycolmap on the CPU, with depth from Depth Anything (no CUDA build of COLMAP was found)"
    return "pycolmap with CUDA" if backend == "pycolmap" else f"COLMAP with CUDA ({backend})"
