import json
import shutil
import subprocess
import time
from collections.abc import AsyncGenerator
from enum import Enum
from pathlib import Path

import pycolmap
import trimesh

from .cuda import NO_CUDA, dense_backend
from .masks import drop_still_matches, write_still_camera_masks
from .postprocess import ply_vertex_count
from .storage import get_output_directory


class PhotogrammetryStep(Enum):
    INIT = 1
    LOADING = 2
    FEATURE_EXTRACTION = 3
    FEATURE_MATCHING = 4
    SPARSE_RECONSTRUCTION = 5
    EXPORT_SPARSE_MODEL = 6
    UNDISTORTION = 7
    PATCH_MATCHING = 8
    STEREO_FUSION = 9
    POISSON_MESHING = 10
    CONVERT_TO_GLB = 11
    EXPORT_DENSE_MODEL = 12
    FINISHED = 13


class PhotogrammetryModel:
    def __init__(
        self, image_path: Path, output_file: Path | None = None, restart: bool = False
    ) -> None:
        """
        Arguments:
            image_path (Path): The path to the directory containing the input images.
            output_file (Path | None): The path to the output file where the generated .ply file will be saved. If None, the model will not be exported to a file.

        """
        self.output_dir = get_output_directory(image_path)
        self.database_path = self.output_dir / "database.db"
        self.input_dir = image_path
        # Every step after loading reads the workspace's copy, also when a resumed run skips loading.
        self.image_dir = self.output_dir / "images"
        self.output_file = output_file
        self.sparse_dir = self.output_dir / "sparse"
        self.dense_dir = self.output_dir / "dense"
        self.meshed_path: Path = self.dense_dir / "meshed-poisson.ply"
        self.fused_path = self.dense_dir / "fused.ply"  # here too, so a resumed run can mesh
        self.times = {}

        self.steps = {
            PhotogrammetryStep.LOADING: self.load_images,
            PhotogrammetryStep.FEATURE_EXTRACTION: self.extract_features,
            PhotogrammetryStep.FEATURE_MATCHING: self.feature_matching,
            PhotogrammetryStep.SPARSE_RECONSTRUCTION: self.sparse_reconstruction,
            PhotogrammetryStep.EXPORT_SPARSE_MODEL: self.export_sparse_model,
            PhotogrammetryStep.UNDISTORTION: self.undistort_images,
            PhotogrammetryStep.PATCH_MATCHING: self.patch_match,
            PhotogrammetryStep.STEREO_FUSION: self.stereo_fusion,
            PhotogrammetryStep.POISSON_MESHING: self.poisson_meshing,
            PhotogrammetryStep.CONVERT_TO_GLB: self.convert_to_glb,
            PhotogrammetryStep.EXPORT_DENSE_MODEL: self.export_model,
        }
        if restart:
            self.step = PhotogrammetryStep.INIT
            self.times = {}
            # COLMAP skips photos already in the database, so a restart starts from an empty one.
            self.database_path.unlink(missing_ok=True)
        else:
            self.get_status()

        if (
            self.step.value < PhotogrammetryStep.EXPORT_SPARSE_MODEL.value
            or not self.sparse_dir.exists()
        ):
            self.reconstruction: pycolmap.Reconstruction | None = None
            self.sparse_dir.mkdir(exist_ok=True)
        else:
            self.reconstruction = pycolmap.Reconstruction(self.sparse_dir)

        # Dense matching needs CUDA: in pycolmap itself, or in COLMAP's own program (see cuda.py).
        # With the program, the GPU steps (SIFT extraction and matching, patch match) run through
        # it and the rest stays in pycolmap; the two read each other's files.
        backend = dense_backend()
        if backend is None:
            raise RuntimeError(NO_CUDA)
        self.program = None if backend == "pycolmap" else backend
        self.device = "cuda" if self.program is None else "cpu"
        self.mask_dir = self.output_dir / "masks"

    def get_status(self):
        try:
            with open(self.output_dir / "status.json") as f:
                status_json = json.load(f)
                self.times = status_json.get("times", {})
                self.step = PhotogrammetryStep[status_json.get("step", "INIT")]
        except Exception as e:
            print(f"Warning: Failed to read status file: {e}")
            self.step = PhotogrammetryStep.INIT
            self.times = {}
            self.save_status()

    def save_status(self):
        status_json = {
            "step": self.step.name,
            "times": self.times,
        }

        with open(self.output_dir / "status.json", "w") as f:
            json.dump(status_json, f, indent=4)

    def load_images(self):
        self.image_dir.mkdir(exist_ok=True)
        for item in self.input_dir.iterdir():
            if item.is_file():
                item.copy_into(self.image_dir)

    def run_program(self, command: str, *options: str) -> None:
        """Runs a COLMAP command through its CUDA program; the output goes to the job log."""
        try:
            subprocess.run([self.program, command, *options], check=True)
        except subprocess.CalledProcessError as error:
            raise RuntimeError(
                f"COLMAP's {command} stopped with exit code {error.returncode & 0xFFFFFFFF:#x} "
                "(see the log above). If it stopped at once, this COLMAP build may not support the "
                "GPU: 4.1 and newer need a GeForce RTX 20 series or newer, and older cards such as "
                "the GTX 10 series need COLMAP 4.0.4."
            ) from error

    def extract_features(self):
        reader = pycolmap.ImageReaderOptions()
        camera_mode = pycolmap.CameraMode.AUTO
        shutil.rmtree(self.mask_dir, ignore_errors=True)  # masks of an earlier run must not linger
        if masked := write_still_camera_masks(self.image_dir, self.mask_dir):
            print(
                f"The camera stood still while the object was turned: the unchanging background "
                f"is hidden in {masked} photos, so only the object is matched."
            )
            reader.mask_path = str(self.mask_dir)
            camera_mode = pycolmap.CameraMode.SINGLE  # one camera that never moved
        if self.program:
            still = ["--ImageReader.mask_path", str(self.mask_dir), "--ImageReader.single_camera", "1"]
            self.run_program(
                "feature_extractor",
                "--database_path", str(self.database_path),
                "--image_path", str(self.image_dir),
                *(still if masked else []),
            )  # fmt: skip
            return
        pycolmap.extract_features(
            database_path=self.database_path,
            image_path=self.image_dir,
            camera_mode=camera_mode,
            reader_options=reader,
            device=self.device,
        )

    def feature_matching(self):
        # Still camera: drop the matches that stay put (background the masks missed) before the
        # geometry is checked, or they would pin the photos to one spot.
        still = self.mask_dir.is_dir()
        if self.program:
            self.run_program(
                "exhaustive_matcher",
                "--database_path", str(self.database_path),
                "--FeatureMatching.skip_geometric_verification", "1" if still else "0",
            )  # fmt: skip
        else:
            options = pycolmap.FeatureMatchingOptions()
            options.skip_geometric_verification = still
            pycolmap.match_exhaustive(
                database_path=self.database_path,
                matching_options=options,
                device=self.device,
            )
        if not still:
            return
        pairs = self.output_dir / "pairs.txt"
        removed, total = drop_still_matches(self.database_path, pairs)
        print(f"Removed {removed} of {total} matches that did not move between photos.")
        pycolmap.verify_matches(self.database_path, pairs)

    def sparse_reconstruction(self):
        maps = pycolmap.incremental_mapping(
            database_path=self.database_path,
            image_path=self.image_dir,
            output_path=self.output_dir,
        )

        photos = sum(1 for p in self.image_dir.iterdir() if p.is_file())
        if not maps:
            raise RuntimeError(
                f"None of the {photos} photos could be placed: they share too few recognisable "
                "points. Shiny, dark, see-through or plain objects need help: stand the object on "
                "a printed sheet that turns with it, or dust it with a matte spray, and take more "
                "photos with more overlap (see the capture guide)."
            )

        reconstruction = max(maps.values(), key=lambda r: r.num_reg_images())
        print(f"Placed {reconstruction.num_reg_images()} of {photos} photos.")
        self.reconstruction = reconstruction

        reconstruction.write(self.sparse_dir)

    def undistort_images(self):
        pycolmap.undistort_images(
            output_path=self.dense_dir,
            input_path=self.sparse_dir,
            image_path=self.image_dir,
        )

    def patch_match(self):
        if self.program:
            self.run_program(
                "patch_match_stereo",
                "--workspace_path", str(self.dense_dir),
                "--PatchMatchStereo.max_image_size", "1200",
                "--PatchMatchStereo.geom_consistency", "1",
                "--PatchMatchStereo.gpu_index", "0",
            )  # fmt: skip
            return

        options = pycolmap.PatchMatchOptions()

        options.max_image_size = 1200
        options.geom_consistency = True
        options.gpu_index = "0"

        pycolmap.patch_match_stereo(
            workspace_path=self.dense_dir,
            options=options,
        )

    def stereo_fusion(self):
        self.fused_path = self.dense_dir / "fused.ply"

        pycolmap.stereo_fusion(
            workspace_path=self.dense_dir,
            output_path=self.fused_path,
            input_type="geometric",
            output_type="ply",
        )
        if ply_vertex_count(self.fused_path) == 0:  # Poisson meshing would crash on it
            raise RuntimeError(
                "Dense matching found no surface points. The photos may be too blurry or too far "
                "apart, or the object too plain or shiny to match (see the capture guide)."
            )

    def poisson_meshing(self):
        options = pycolmap.PoissonMeshingOptions()

        options.depth = 13
        options.point_weight = 1.0
        options.trim = 10.0
        options.color = True

        pycolmap.poisson_meshing(
            input_path=self.fused_path,
            output_path=self.dense_dir / "meshed-poisson.ply",
            options=options,
        )

        self.meshed_ply_path = self.dense_dir / "meshed-poisson.ply"

    def convert_to_glb(self):
        trimesh_mesh = trimesh.load_mesh(self.meshed_ply_path)
        trimesh_mesh.export(self.meshed_glb_path, file_type="glb")

    def export_sparse_model(self):
        if self.output_file is None:
            return

        if self.reconstruction is not None:
            print(f"Exporting sparse model to {self.output_file}")
            self.output_file.parent.mkdir(parents=True, exist_ok=True)
            self.reconstruction.export_PLY(self.output_file)
            return

        raise RuntimeError("No sparse reconstruction available; run pipeline first.")

    def export_model(self):
        if self.output_file is None:
            return

        if self.meshed_glb_path.exists():
            print(f"Exporting dense model to {self.output_file}")
            self.output_file.parent.mkdir(parents=True, exist_ok=True)
            self.meshed_glb_path.copy(self.output_file)
            return

        raise RuntimeError("No dense reconstruction available; run pipeline first.")

    async def run_pipeline(self) -> AsyncGenerator[PhotogrammetryStep]:
        for step in self.steps:
            if self.step.value >= step.value:
                continue

            start_time = time.perf_counter()
            self.steps[step]()
            end_time = time.perf_counter()
            self.step = step
            self.times[step.name] = end_time - start_time
            self.save_status()

            yield step

        yield PhotogrammetryStep.FINISHED
