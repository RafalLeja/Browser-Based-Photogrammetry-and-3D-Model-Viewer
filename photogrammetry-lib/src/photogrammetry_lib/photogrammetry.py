import json
import shutil
import subprocess
import time
from collections.abc import AsyncGenerator
from enum import Enum
from pathlib import Path

import pycolmap

from .cameras import camera_groups, read_cameras
from .cuda import dense_backend
from .depth import complete_depth_maps, write_depth_maps
from .masks import drop_still_matches, write_still_camera_masks
from .postprocess import main as make_web_model
from .postprocess import ply_vertex_count, poisson_depth, read_ply
from .storage import get_output_directory
from .views import choose_views, keep_views
from .vision import write_subject_masks


# Raise when a change makes old workspaces wrong to resume. 2: a coarser, less trimmed Poisson
# mesh that postprocess.py turns into the web model, instead of the Blender bake. 3: cameras
# shared per lens, affine-covariant SIFT with guided matching, and a lighter patch match.
# 4: the unchanging background hidden when a still camera watched the object turn. 5: object
# outlines, and dense matching on the sharpest of the photos taken from one spot. 6: depth from
# single photos without CUDA, and small gaps in patch match's depth filled from it.
PIPELINE_VERSION = 6

# COLMAP's advice for more matches: affine-covariant SIFT with domain size pooling, then guided
# matching. On 19 speaker photos taken 20-40 degrees apart, 13 were placed with 376 points without
# them and all 19 with 1861 points with them. COLMAP's GPU SIFT has neither, so the CPU extracts.
# At 2400 px (COLMAP's "high" preset) rather than its default 3200, a 12 MP phone photo takes 30%
# less time: 41 statue photos gave 40,428 points against 40,836, all placed, as accurately.
FEATURE_SIZE = 2400
SIFT_OPTIONS = (
    "--FeatureExtraction.use_gpu", "0",
    "--FeatureExtraction.max_image_size", str(FEATURE_SIZE),
    "--SiftExtraction.estimate_affine_shape", "1",
    "--SiftExtraction.domain_size_pooling", "1",
)  # fmt: skip

# Patch match. COLMAP's defaults search as hard as its "extreme" quality preset; the search here
# follows COLMAP's own speed-ups (its FAQ and "medium" preset): on 25 photos of a plush toy it
# measured as much of the toy (44 against 43%) in 37% of the time. The geometric pass that checks
# each depth against the other photos stays: it removes the noise. 1200 px: seen larger, a plush
# toy's fur looks different from every side and stops matching (views.py).
PATCH_MATCH = {
    "max_image_size": 1200,
    "window_step": 2,
    "num_samples": 10,
    "geom_consistency": 1,
    "gpu_index": "0",
}


class PhotogrammetryStep(Enum):
    INIT = 1
    LOADING = 2
    FEATURE_EXTRACTION = 3
    FEATURE_MATCHING = 4
    SPARSE_RECONSTRUCTION = 5
    EXPORT_SPARSE_MODEL = 6
    UNDISTORTION = 7
    VIEW_SELECTION = 8
    PATCH_MATCHING = 9
    DEPTH_COMPLETION = 10
    STEREO_FUSION = 11
    POISSON_MESHING = 12
    EXPORT_DENSE_MODEL = 13
    FINISHED = 14


class PhotogrammetryModel:
    def __init__(
        self, image_path: Path, output_file: Path | None = None, restart: bool = False
    ) -> None:
        """
        Arguments:
            image_path (Path): The path to the directory containing the input images.
            output_file (Path | None): Where the model is saved: a .ply file gets the raw Poisson mesh,
                a .glb file the web-ready model (postprocess.py). If None, the model is not exported.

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
            PhotogrammetryStep.VIEW_SELECTION: self.select_views,
            PhotogrammetryStep.PATCH_MATCHING: self.patch_match,
            PhotogrammetryStep.DEPTH_COMPLETION: self.complete_depth,
            PhotogrammetryStep.STEREO_FUSION: self.stereo_fusion,
            PhotogrammetryStep.POISSON_MESHING: self.poisson_meshing,
            PhotogrammetryStep.EXPORT_DENSE_MODEL: self.export_model,
        }
        if not restart:
            self.get_status()
            # Workspaces are keyed by the photos, so the same upload again resumes the old run: one
            # left by an older pipeline starts over instead of repeating what that version got wrong.
            restart = self.version != PIPELINE_VERSION
        if restart:
            self.step = PhotogrammetryStep.INIT
            self.times = {}
            # COLMAP skips photos already in the database, so a restart starts from an empty one.
            self.database_path.unlink(missing_ok=True)
            # Patch match also skips views whose depth maps exist: old ones must not be reused.
            for old in (self.sparse_dir, self.dense_dir):
                shutil.rmtree(old, ignore_errors=True)

        # The cameras are written before SPARSE_RECONSTRUCTION is saved as done, so a run that
        # stopped right after it must load them too: the export step that comes next needs them.
        if (
            self.step.value < PhotogrammetryStep.SPARSE_RECONSTRUCTION.value
            or not self.sparse_dir.exists()
        ):
            self.reconstruction: pycolmap.Reconstruction | None = None
            self.sparse_dir.mkdir(exist_ok=True)
        else:
            self.reconstruction = pycolmap.Reconstruction(self.sparse_dir)

        # Patch match needs CUDA: in pycolmap itself, or in COLMAP's own program (see cuda.py).
        # With the program, SIFT extraction (on the CPU, see SIFT_OPTIONS), matching and patch match
        # run through it and the rest stays in pycolmap; the two read each other's files. Without
        # CUDA every step runs on the CPU, and depth from single photos replaces patch match (see
        # depth.py).
        self.backend = dense_backend()
        self.program = None if self.backend in (None, "pycolmap") else self.backend
        self.device = "cuda" if self.backend == "pycolmap" else "cpu"
        self.mask_dir = self.output_dir / "masks"  # still camera: what never moves (masks.py)
        self.outline_dir = self.dense_dir / "masks"  # the object's outline, for fusion (vision.py)
        self.alpha_dir = self.dense_dir / "alpha"  # the same outline, soft, for Gaussian splats

    def get_status(self):
        try:
            with open(self.output_dir / "status.json") as f:
                status_json = json.load(f)
                self.times = status_json.get("times", {})
                self.step = PhotogrammetryStep[status_json.get("step", "INIT")]
                self.version = status_json.get("version", 1)
        except Exception as e:
            print(f"Warning: Failed to read status file: {e}")
            self.step = PhotogrammetryStep.INIT
            self.times = {}
            self.version = PIPELINE_VERSION
            self.save_status()

    def save_status(self):
        status_json = {
            "step": self.step.name,
            "times": self.times,
            "version": PIPELINE_VERSION,
        }

        with open(self.output_dir / "status.json", "w") as f:
            json.dump(status_json, f, indent=4)

    def load_images(self):
        self.image_dir.mkdir(exist_ok=True)
        for item in self.input_dir.iterdir():
            if item.is_file():
                shutil.copy(item, self.image_dir / item.name)

    def run_program(self, command: str, *options: str) -> None:
        """Runs a COLMAP command through its CUDA program; the output goes to the job log."""
        self.wait_program(command, subprocess.Popen([self.program, command, *options]))

    @staticmethod
    def wait_program(command: str, process: subprocess.Popen) -> None:
        if code := process.wait():
            raise RuntimeError(
                f"COLMAP's {command} stopped with exit code {code & 0xFFFFFFFF:#x} "
                "(see the log above). If it stopped at once, this COLMAP build may not support the "
                "GPU: 4.1 and newer need a GeForce RTX 20 series or newer, and older cards such as "
                "the GTX 10 series need COLMAP 4.0.4."
            )

    def extract_features(self):
        reader = pycolmap.ImageReaderOptions()
        shutil.rmtree(self.mask_dir, ignore_errors=True)  # masks of an earlier run must not linger
        if masked := write_still_camera_masks(self.image_dir, self.mask_dir):
            print(
                f"The camera stood still while the object was turned: the unchanging background "
                f"is hidden in {masked} photos, so only the object is matched."
            )
            reader.mask_path = str(self.mask_dir)
        # Photos from one camera and lens share one camera (see cameras.py); a still camera's
        # photos are one such group. One extraction per group, as COLMAP sets cameras per run.
        shared, alone = camera_groups(read_cameras(self.image_dir))
        if shared:
            print(f"{sum(map(len, shared))} photos share {len(shared)} camera(s): same size and lens.")
        runs = [(names, True) for names in shared] + ([(alone, False)] if alone else [])
        for names, single in runs:
            if self.program:
                image_list = self.output_dir / "image-list.txt"
                image_list.write_text("\n".join(names) + "\n", encoding="utf-8")
                still = ["--ImageReader.mask_path", str(self.mask_dir)] if masked else []
                self.run_program(
                    "feature_extractor",
                    "--database_path", str(self.database_path),
                    "--image_path", str(self.image_dir),
                    "--image_list_path", str(image_list),
                    "--ImageReader.single_camera", "1" if single else "0",
                    *still,
                    *SIFT_OPTIONS,
                )  # fmt: skip
                continue
            extraction = pycolmap.FeatureExtractionOptions()
            extraction.max_image_size = FEATURE_SIZE
            extraction.sift.estimate_affine_shape = extraction.sift.domain_size_pooling = True
            pycolmap.extract_features(
                database_path=self.database_path,
                image_path=self.image_dir,
                image_names=names,
                camera_mode=pycolmap.CameraMode.SINGLE if single else pycolmap.CameraMode.AUTO,
                reader_options=reader,
                extraction_options=extraction,
                device="cpu",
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
                "--FeatureMatching.guided_matching", "0" if still else "1",
            )  # fmt: skip
        else:
            options = pycolmap.FeatureMatchingOptions()
            options.skip_geometric_verification = still
            options.guided_matching = not still  # guided matching needs the geometry it skips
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

    def outline_subject(self, names: list[str]) -> None:
        """Masks the background in the undistorted photos, when the outline model can run (vision.py)."""
        try:
            masked = write_subject_masks(self.dense_dir / "images", self.outline_dir, self.alpha_dir, names)
        except Exception as error:  # the outlines make a cleaner model; it works without them
            for folder in (self.outline_dir, self.alpha_dir):
                shutil.rmtree(folder, ignore_errors=True)  # partial outlines would hide parts of the object
            print(f"The object could not be outlined, so the background stays in ({error}).")
            return
        print(f"Outlined the object in {masked} photos: the floor and the room stay out of the model.")

    def select_views(self):
        """The photos dense matching uses (views.py), outlined."""
        names = choose_views(self.dense_dir)
        photos = sum(1 for p in (self.dense_dir / "images").iterdir() if p.is_file())
        if len(names) < photos:
            print(f"Dense matching uses the sharpest {len(names)} of {photos} photos: the others repeat a view.")
        keep_views(self.dense_dir, names)
        self.outline_subject(names)

    def patch_match(self):
        if self.backend is None:
            made = write_depth_maps(self.dense_dir, self.alpha_dir if self.alpha_dir.is_dir() else None)
            if made < 2:
                raise RuntimeError(
                    "Depth could not be estimated: too few photos share enough points. Take more "
                    "photos with more overlap (see the capture guide)."
                )
            print(f"No CUDA GPU, so depth comes from Depth Anything: {made} photos have depth maps.")
            return

        if self.program:
            options = [f"--PatchMatchStereo.{key}={value}" for key, value in PATCH_MATCH.items()]
            self.run_program("patch_match_stereo", "--workspace_path", str(self.dense_dir), *options)
            return

        options = pycolmap.PatchMatchOptions()
        for key, value in PATCH_MATCH.items():
            setattr(options, key, type(getattr(options, key))(value))
        pycolmap.patch_match_stereo(workspace_path=self.dense_dir, options=options)

    def complete_depth(self):
        """Fills the holes patch match left on the object with Depth Anything's depth (depth.py)."""
        if self.backend is None:
            return  # all the depth already comes from Depth Anything
        try:
            filled = complete_depth_maps(self.dense_dir, self.alpha_dir if self.alpha_dir.is_dir() else None)
        except Exception as error:  # the holes stay, as before
            print(f"The holes in the depth could not be filled ({error}).")
            return
        print(f"Filled {filled:.0%} of the object's pixels that patch match left without depth.")

    def stereo_fusion(self):
        self.fused_path = self.dense_dir / "fused.ply"
        options = pycolmap.StereoFusionOptions()
        if self.outline_dir.is_dir():
            options.mask_path = str(self.outline_dir)
        if self.backend is None:
            # Depth from single photos: a point needs 3 photos that agree, not 5. Looser depth or
            # normal limits only let in noise, which coarsens the Poisson depth (tried on Jake: 0.05
            # and 25° gave depth 6 and a bulky shape; COLMAP's 0.01 and 10° gave depth 7).
            options.min_num_pixels = 3

        pycolmap.stereo_fusion(
            workspace_path=self.dense_dir,
            output_path=self.fused_path,
            input_type="geometric",
            output_type="ply",
            options=options,
        )
        if ply_vertex_count(self.fused_path) == 0:  # Poisson meshing would crash on it
            raise RuntimeError(
                "Dense matching found no surface points. The photos may be too blurry or too far "
                "apart, or the object too plain or shiny to match (see the capture guide)."
            )

    def poisson_meshing(self):
        options = pycolmap.PoissonMeshingOptions()

        # COLMAP's defaults (depth 13, trim 10) left a plain plush toy pitted and full of holes,
        # where its fabric gave few points; trim 7 closed it. The depth follows the cloud's noise.
        options.depth = poisson_depth(read_ply(self.fused_path).vertices)
        print(f"Poisson depth {options.depth}, matched to the noise of the dense points.")
        options.point_weight = 1.0
        options.trim = 7.0
        options.color = True

        pycolmap.poisson_meshing(
            input_path=self.fused_path,
            output_path=self.dense_dir / "meshed-poisson.ply",
            options=options,
        )

        self.meshed_path = self.dense_dir / "meshed-poisson.ply"
        if ply_vertex_count(self.meshed_path) == 0:  # trimmed away: too few points to hold a surface
            raise RuntimeError(
                f"Dense matching found only {ply_vertex_count(self.fused_path)} surface points, too "
                "few to build a surface. The photos may be too small, blurry or far apart, or the "
                "object too plain or shiny to match (see the capture guide)."
            )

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

        if self.meshed_path.exists():
            print(f"Exporting dense model to {self.output_file}")
            self.output_file.parent.mkdir(parents=True, exist_ok=True)
            if self.output_file.suffix.lower() == ".glb":
                # Upright, cropped to the object and painted from the photos (postprocess.py).
                make_web_model(
                    [str(self.meshed_path), str(self.output_file), "--sparse", str(self.sparse_dir), "--workspace", str(self.dense_dir)]
                )
            else:
                shutil.copy(self.meshed_path, self.output_file)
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
