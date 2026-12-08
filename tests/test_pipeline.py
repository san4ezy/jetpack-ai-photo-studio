"""Unit tests for AI Photo Studio non-destructive pipeline and worker opcodes."""

from __future__ import annotations

import hashlib
import io
import json
import os
import struct
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, List, Optional

from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from pipeline import (  # noqa: E402
    ALL_STUDIO_TOOLS,
    CANONICAL_FORMAT_ORDER,
    JobCancelledError,
    PipelineError,
    StudioPipeline,
    collect_device_diagnostics,
    configure_model_cache,
    get_onnx_provider_diagnostics,
    get_onnx_providers,
)
from worker import PhotoStudioWorker, decode_request_payload  # noqa: E402
from jetpack_sdk.framing import pack_msgpack  # noqa: E402


def _make_png_bytes(width: int = 32, height: int = 24, color: tuple[int, int, int, int] = (20, 120, 240, 255)) -> bytes:
    im = Image.new("RGBA", (width, height), color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _make_jpg_bytes(width: int = 40, height: int = 30, color: tuple[int, int, int] = (210, 90, 40)) -> bytes:
    im = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    im.save(buf, format="JPEG")
    return buf.getvalue()


def _decode_envelope(payload: bytes) -> tuple[dict[str, Any], bytes]:
    meta_len = struct.unpack("<I", payload[:4])[0]
    meta = json.loads(payload[4 : 4 + meta_len].decode("utf-8"))
    return meta, payload[4 + meta_len :]


@dataclass
class _FakeFrame:
    opcode: str
    payload: bytes
    channel_id: int = 1
    correlation_id: Optional[int] = 1


class _FakeClient:
    def __init__(self) -> None:
        self.sent: List[_FakeFrame] = []

    def send_frame(
        self,
        opcode: str,
        payload: bytes = b"",
        channel_id: int = 0,
        correlation_id: Optional[int] = None,
    ) -> None:
        self.sent.append(
            _FakeFrame(
                opcode=opcode,
                payload=payload,
                channel_id=channel_id,
                correlation_id=correlation_id,
            )
        )


class TestStudioPipeline(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.work_dir = Path(self.tmp_dir.name) / "workspace"
        self.cache_dir = Path(self.tmp_dir.name) / "model_cache"

        def mock_spandrel(img: Image.Image, model_key: str, emit: Any) -> Image.Image:
            emit("processing", 70.0)
            factor = 4 if model_key == "upscale_x4" else (2 if model_key == "upscale_x2" else 1)
            return img.resize((img.width * factor, img.height * factor), Image.Resampling.NEAREST)

        def mock_rembg(img: Image.Image, only_mask: bool, emit: Any) -> Image.Image:
            emit("processing", 65.0)
            mask = Image.new("L", img.size, 0)
            for y in range(img.height // 4, (3 * img.height) // 4):
                for x in range(img.width // 4, (3 * img.width) // 4):
                    mask.putpixel((x, y), 255)
            if only_mask:
                return mask
            out = img.convert("RGBA")
            out.putalpha(mask)
            return out

        self.pipeline = StudioPipeline(
            working_dir=self.work_dir,
            model_cache_dir=self.cache_dir,
            spandrel_runner=mock_spandrel,
            rembg_runner=mock_rembg,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def test_model_cache_env_configured(self) -> None:
        self.assertEqual(Path(os.environ["JETPACK_MODEL_CACHE_DIR"]), self.cache_dir)
        self.assertEqual(Path(os.environ["U2NET_HOME"]), self.cache_dir / "u2net")
        self.assertEqual(Path(os.environ["NUMBA_CACHE_DIR"]), self.cache_dir / "numba")
        self.assertEqual(Path(os.environ["TMPDIR"]), self.cache_dir / "tmp")
        self.assertTrue((self.cache_dir / "spandrel").is_dir())
        self.assertTrue((self.cache_dir / "numba").is_dir())
        self.assertTrue((self.cache_dir / "tmp").is_dir())

    def test_list_files_filters_non_images_hidden_and_output(self) -> None:
        (self.work_dir / "photo.jpg").write_bytes(_make_jpg_bytes())
        (self.work_dir / "icon.PNG").write_bytes(_make_png_bytes())
        (self.work_dir / ".DS_Store").write_bytes(b"junk")
        (self.work_dir / ".secret.png").write_bytes(_make_png_bytes())
        (self.work_dir / "notes.txt").write_text("hello", encoding="utf-8")
        (self.work_dir / "subdir").mkdir()
        photo_vdir = self.work_dir / "output" / "photo"
        photo_vdir.mkdir(parents=True, exist_ok=True)
        (photo_vdir / "photo-v001.png").write_bytes(_make_png_bytes())

        records = self.pipeline.list_files()
        names = [r.filename for r in records]
        self.assertEqual(names, ["icon.PNG", "photo.jpg"])

        by_name = {r.filename: r for r in records}
        self.assertFalse(by_name["icon.PNG"].is_processed)
        self.assertEqual(by_name["icon.PNG"].version_count, 1)
        self.assertFalse(by_name["icon.PNG"].has_outputs)
        self.assertTrue(by_name["photo.jpg"].is_processed)
        self.assertTrue(by_name["photo.jpg"].has_outputs)
        self.assertEqual(by_name["photo.jpg"].active_version_id, "v001")
        self.assertEqual(by_name["photo.jpg"].version_count, 2)
        self.assertEqual(by_name["photo.jpg"].output_filename, "photo-v001.png")

    def test_rich_metadata_dpi_and_color_mode_extracted(self) -> None:
        im = Image.new("RGB", (64, 48), (10, 20, 30))
        buf = io.BytesIO()
        im.save(buf, format="PNG", dpi=(300, 300))
        (self.work_dir / "print_ready.png").write_bytes(buf.getvalue())

        rec = self.pipeline.process_file("print_ready.png", "resize", {"width": 32, "height": 24, "keep_aspect": False})
        self.assertEqual(rec.color_mode, "RGB")
        self.assertEqual(rec.source, "workspace")
        self.assertAlmostEqual(rec.dpi_x or 0, 300.0, places=0)
        self.assertAlmostEqual(rec.dpi_y or 0, 300.0, places=0)
        self.assertEqual(rec.output_color_mode, "RGB")
        self.assertEqual(len(rec.versions), 2)
        self.assertAlmostEqual(rec.versions[0].dpi_x or 0, 300.0, places=0)

    def test_non_destructive_chaining_preserves_intermediate_versions_across_formats(self) -> None:
        orig_bytes = _make_jpg_bytes(40, 30)
        orig_path = self.work_dir / "portrait.jpg"
        orig_path.write_bytes(orig_bytes)
        orig_sha = hashlib.sha256(orig_bytes).hexdigest()

        # Step 1: resize to 80x60 -> writes output/portrait/portrait-v001.jpg
        rec1 = self.pipeline.process_file("portrait.jpg", "resize", {"width": 80, "height": 60, "keep_aspect": False})
        self.assertTrue(rec1.is_processed)
        self.assertEqual(rec1.active_version_id, "v001")
        self.assertEqual(rec1.version_count, 2)
        self.assertEqual(rec1.output_filename, "portrait-v001.jpg")
        self.assertEqual((rec1.output_width, rec1.output_height), (80, 60))

        # Step 2: upscale 2x chains on v001 (80x60 -> 160x120) and converts to webp -> portrait-v002.webp
        rec2 = self.pipeline.process_file("portrait.jpg", "upscale", {"scale": 2}, output_format="webp")
        self.assertEqual(rec2.active_version_id, "v002")
        self.assertEqual(rec2.version_count, 3)
        self.assertEqual(rec2.output_filename, "portrait-v002.webp")
        self.assertEqual((rec2.output_width, rec2.output_height), (160, 120))

        # Both intermediate versions must coexist on disk
        self.assertTrue((self.work_dir / "output" / "portrait" / "portrait-v001.jpg").is_file())
        self.assertTrue((self.work_dir / "output" / "portrait" / "portrait-v002.webp").is_file())

        # Original portrait.jpg must remain byte-for-byte unchanged
        self.assertEqual(hashlib.sha256(orig_path.read_bytes()).hexdigest(), orig_sha)

    def test_branching_from_v001_and_original_creates_monotonic_versions(self) -> None:
        (self.work_dir / "branch.png").write_bytes(_make_png_bytes(40, 20))
        r1 = self.pipeline.process_file("branch.png", "resize", {"width": 80, "height": 40, "keep_aspect": False})
        self.assertEqual(r1.active_version_id, "v001")
        r2 = self.pipeline.process_file("branch.png", "resize", {"width": 120, "height": 60, "keep_aspect": False})
        self.assertEqual(r2.active_version_id, "v002")

        # Select v001 as active base and branch -> should produce v003 from 80x40 (upscale 2x -> 160x80)
        selected_v1 = self.pipeline.select_version("branch.png", "v001")
        self.assertEqual(selected_v1.active_version_id, "v001")
        self.assertTrue(selected_v1.is_processed)
        self.assertEqual((selected_v1.output_width, selected_v1.output_height), (80, 40))

        r3 = self.pipeline.process_file("branch.png", "upscale", {"scale": 2})
        self.assertEqual(r3.active_version_id, "v003")
        self.assertEqual((r3.output_width, r3.output_height), (160, 80))

        # Select original as active base without deleting v001..v003, then process -> produces v004 from 40x20
        selected_orig = self.pipeline.select_version("branch.png", "original")
        self.assertEqual(selected_orig.active_version_id, "original")
        self.assertFalse(selected_orig.is_processed)
        self.assertTrue(selected_orig.has_outputs)
        self.assertEqual(selected_orig.version_count, 4)

        r4 = self.pipeline.process_file("branch.png", "upscale", {"scale": 2})
        self.assertEqual(r4.active_version_id, "v004")
        self.assertEqual((r4.output_width, r4.output_height), (80, 40))
        self.assertEqual([v.version_id for v in r4.versions], ["original", "v001", "v002", "v003", "v004"])

    def test_intermediate_deletion_monotonic_counter_and_active_fallback(self) -> None:
        (self.work_dir / "del.png").write_bytes(_make_png_bytes(40, 20))
        self.pipeline.process_file("del.png", "resize", {"width": 20, "height": 10, "keep_aspect": False})
        self.pipeline.process_file("del.png", "resize", {"width": 30, "height": 15, "keep_aspect": False})
        self.pipeline.process_file("del.png", "resize", {"width": 40, "height": 20, "keep_aspect": False})

        # Delete middle non-active version v002 -> next save still creates v004
        rec_after_mid = self.pipeline.delete_version("del.png", "v002")
        self.assertEqual([v.version_id for v in rec_after_mid.versions], ["original", "v001", "v003"])
        self.assertEqual(rec_after_mid.active_version_id, "v003")
        self.assertFalse((self.work_dir / "output" / "del" / "del-v002.png").exists())

        rec_v4 = self.pipeline.process_file("del.png", "resize", {"width": 50, "height": 25, "keep_aspect": False})
        self.assertEqual(rec_v4.active_version_id, "v004")

        # Deleting currently active v004 falls back safely to v003
        rec_fallback = self.pipeline.delete_version("del.png", "v004")
        self.assertEqual(rec_fallback.active_version_id, "v003")
        self.assertTrue(rec_fallback.is_processed)

        # Deleting all remaining versions falls back to original and removes output/del/
        self.pipeline.delete_version("del.png", "v003")
        rec_empty = self.pipeline.delete_version("del.png", "v001")
        self.assertEqual(rec_empty.active_version_id, "original")
        self.assertFalse(rec_empty.is_processed)
        self.assertFalse(rec_empty.has_outputs)
        self.assertEqual(rec_empty.version_count, 1)
        self.assertFalse((self.work_dir / "output" / "del").exists())

        # Deleting original must be rejected
        with self.assertRaises(PipelineError):
            self.pipeline.delete_version("del.png", "original")

    def test_remove_bg_transparent_forces_png_and_color_fills(self) -> None:
        (self.work_dir / "hero.jpg").write_bytes(_make_jpg_bytes(32, 32))

        rec_t = self.pipeline.process_file("hero.jpg", "remove_bg", {"bg_mode": "transparent"}, output_format="auto")
        self.assertEqual(rec_t.output_filename, "hero-v001.png")
        with Image.open(self.work_dir / "output" / "hero" / "hero-v001.png") as im:
            self.assertEqual(im.mode, "RGBA")
            self.assertEqual(im.getpixel((0, 0))[3], 0)
            self.assertEqual(im.getpixel((16, 16))[3], 255)

        rec_c = self.pipeline.process_file("hero.jpg", "remove_bg", {"bg_mode": "color", "bg_color": "#ff0000"}, output_format="jpg")
        self.assertEqual(rec_c.output_filename, "hero-v002.jpg")
        with Image.open(self.work_dir / "output" / "hero" / "hero-v002.jpg") as im:
            self.assertEqual(im.mode, "RGB")
            r, g, b = im.getpixel((1, 1))
            self.assertGreater(r, 240)
            self.assertLess(g, 15)
            self.assertLess(b, 15)

    def test_blur_bg_and_enhance_tools(self) -> None:
        (self.work_dir / "scene.png").write_bytes(_make_png_bytes(48, 48))
        rec_blur = self.pipeline.process_file("scene.png", "blur_bg", {"level": 60})
        self.assertTrue(rec_blur.is_processed)
        rec_enh = self.pipeline.process_file("scene.png", "enhance", {})
        self.assertEqual((rec_enh.output_width, rec_enh.output_height), (48, 48))
        self.assertEqual(rec_enh.version_count, 3)

    def test_resize_cover_fit_mode_center_crops_proportionally(self) -> None:
        # Image with green center stripe and red side bands: center-crop 40x20 -> 20x40 keeps center green
        im = Image.new("RGB", (40, 20), (220, 20, 20))
        for x in range(15, 25):
            for y in range(20):
                im.putpixel((x, y), (20, 220, 20))
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        (self.work_dir / "wide.png").write_bytes(buf.getvalue())

        rec = self.pipeline.process_file(
            "wide.png",
            "resize",
            {"width": 20, "height": 40, "keep_aspect": False, "fit_mode": "cover"},
        )
        self.assertEqual((rec.output_width, rec.output_height), (20, 40))
        with Image.open(self.work_dir / "output" / "wide" / "wide-v001.png") as out_im:
            r, g, b = out_im.getpixel((10, 20))
            self.assertGreater(g, 180)
            self.assertLess(r, 60)

        # Invalid fit_mode is rejected cleanly
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "wide.png",
                "resize",
                {"width": 20, "height": 20, "fit_mode": "invalid"},
            )

    def test_resize_explicit_normalized_crop_rect_and_validation(self) -> None:
        # Left third (x in 0..20) is blue; right two thirds are red
        im = Image.new("RGB", (60, 20), (220, 40, 20))
        for x in range(20):
            for y in range(20):
                im.putpixel((x, y), (20, 40, 220))
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        (self.work_dir / "split.png").write_bytes(buf.getvalue())

        rec = self.pipeline.process_file(
            "split.png",
            "resize",
            {
                "width": 40,
                "height": 40,
                "keep_aspect": False,
                "fit_mode": "cover",
                "crop_x": 0.0,
                "crop_y": 0.0,
                "crop_w": 1.0 / 3.0,
                "crop_h": 1.0,
            },
        )
        self.assertEqual((rec.output_width, rec.output_height), (40, 40))
        with Image.open(self.work_dir / "output" / "split" / "split-v001.png") as out_im:
            r, g, b = out_im.getpixel((20, 20))
            self.assertGreater(b, 180)
            self.assertLess(r, 60)

        # Partial or zero-size crop coordinates must fail cleanly
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "split.png",
                "resize",
                {"width": 20, "height": 20, "fit_mode": "cover", "crop_x": 0.1},
            )
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "split.png",
                "resize",
                {
                    "width": 20,
                    "height": 20,
                    "fit_mode": "cover",
                    "crop_x": 0.0,
                    "crop_y": 0.0,
                    "crop_w": 0.0,
                    "crop_h": 1.0,
                },
            )

    def test_crop_cuts_exact_pixels_without_scaling_and_supports_batch_modes(self) -> None:
        # 60x20 image: left third (0..20) blue, center (20..40) green, right (40..60) red
        im = Image.new("RGB", (60, 20), (220, 40, 20))
        for x in range(20):
            for y in range(20):
                im.putpixel((x, y), (20, 40, 220))
        for x in range(20, 40):
            for y in range(20):
                im.putpixel((x, y), (20, 220, 40))
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        (self.work_dir / "tri.png").write_bytes(buf.getvalue())

        # 1. Explicit single-image crop region: output MUST be 20x20 (actual cropped size, NOT resized!)
        rec_exact = self.pipeline.process_file(
            "tri.png",
            "crop",
            {
                "width": 20,
                "height": 20,
                "crop_mode": "ratio",
                "crop_x": 0.0,
                "crop_y": 0.0,
                "crop_w": 1.0 / 3.0,
                "crop_h": 1.0,
            },
        )
        self.assertEqual((rec_exact.output_width, rec_exact.output_height), (20, 20))
        with Image.open(self.work_dir / "output" / "tri" / "tri-v001.png") as out_im:
            r, g, b = out_im.getpixel((10, 10))
            self.assertGreater(b, 180)
            self.assertLess(g, 60)

        # Reset output and test batch ratio 1:1 (center 20x20 green square without scaling)
        self.pipeline.restore_file("tri.png")
        rec_ratio = self.pipeline.process_file(
            "tri.png",
            "crop",
            {"width": 1080, "height": 1080, "crop_mode": "ratio"},
        )
        self.assertEqual((rec_ratio.output_width, rec_ratio.output_height), (20, 20))
        with Image.open(self.work_dir / "output" / "tri" / "tri-v001.png") as out_im:
            r, g, b = out_im.getpixel((10, 10))
            self.assertGreater(g, 180)
            self.assertLess(r, 60)

        # Custom batch crop clamps to source bounds without scaling
        self.pipeline.restore_file("tri.png")
        rec_custom = self.pipeline.process_file(
            "tri.png",
            "crop",
            {"width": 14, "height": 100, "crop_mode": "custom"},
        )
        self.assertEqual((rec_custom.output_width, rec_custom.output_height), (14, 20))

    def test_resize_contain_vs_stretch_behavior(self) -> None:
        (self.work_dir / "rect.png").write_bytes(_make_png_bytes(40, 20))

        # Contain preserves aspect ratio inside 20x40 -> 20x10
        rec_contain = self.pipeline.process_file(
            "rect.png",
            "resize",
            {"width": 20, "height": 40, "keep_aspect": True, "fit_mode": "contain"},
        )
        self.assertEqual((rec_contain.output_width, rec_contain.output_height), (20, 10))

        # Stretch forces exact 10x40 (intentional distortion in Resize: Custom)
        self.pipeline.restore_file("rect.png")
        rec_stretch = self.pipeline.process_file(
            "rect.png",
            "resize",
            {"width": 10, "height": 40, "keep_aspect": False, "fit_mode": "stretch"},
        )
        self.assertEqual((rec_stretch.output_width, rec_stretch.output_height), (10, 40))

    def test_restore_and_restore_all_keep_originals(self) -> None:
        (self.work_dir / "a.png").write_bytes(_make_png_bytes())
        (self.work_dir / "b.jpg").write_bytes(_make_jpg_bytes())
        self.pipeline.process_file("a.png", "resize", {"width": 16})
        self.pipeline.process_file("a.png", "resize", {"width": 12})
        self.pipeline.process_file("b.jpg", "resize", {"width": 16})

        self.assertTrue(self.pipeline.restore_file("a.png"))
        self.assertFalse((self.work_dir / "output" / "a").exists())
        self.assertTrue((self.work_dir / "a.png").is_file())
        self.assertTrue((self.work_dir / "output" / "b" / "b-v001.jpg").is_file())

        removed = self.pipeline.restore_all()
        self.assertEqual(removed, 1)
        self.assertFalse((self.work_dir / "output" / "b").exists())
        self.assertTrue((self.work_dir / "b.jpg").is_file())
        self.assertFalse(self.pipeline.can_undo)

    def test_single_and_batch_multi_step_undo_cleans_files_from_disk(self) -> None:
        (self.work_dir / "alpha.png").write_bytes(_make_png_bytes(40, 40))
        (self.work_dir / "beta.jpg").write_bytes(_make_jpg_bytes(40, 40))

        self.assertFalse(self.pipeline.can_undo)

        # Action 1: single file -> alpha-v001.png
        self.pipeline.process_file("alpha.png", "resize", {"width": 20, "height": 20})
        self.assertTrue(self.pipeline.can_undo)
        self.assertTrue((self.work_dir / "output" / "alpha" / "alpha-v001.png").is_file())

        # Action 2: batch Process All -> creates alpha-v002.png & beta-v001.jpg
        self.pipeline.process_batch(["alpha.png", "beta.jpg"], "resize", {"width": 10, "height": 10})
        self.assertTrue((self.work_dir / "output" / "alpha" / "alpha-v002.png").is_file())
        self.assertTrue((self.work_dir / "output" / "beta" / "beta-v001.jpg").is_file())

        # Undo batch action -> deletes alpha-v002 and beta-v001 + empty output/beta/
        u1 = self.pipeline.undo_last_action()
        self.assertEqual(u1["undone_tool"], "resize")
        self.assertEqual(len(u1["removed"]), 2)
        self.assertFalse((self.work_dir / "output" / "alpha" / "alpha-v002.png").exists())
        self.assertFalse((self.work_dir / "output" / "beta").exists())
        self.assertTrue(self.pipeline.can_undo)

        by_name_1 = {r.filename: r for r in u1["records"]}
        self.assertEqual(by_name_1["alpha.png"].active_version_id, "v001")
        self.assertEqual(by_name_1["beta.jpg"].active_version_id, "original")

        # Undo first single-file action -> deletes alpha-v001 + empty output/alpha/
        u2 = self.pipeline.undo_last_action()
        self.assertEqual(len(u2["removed"]), 1)
        self.assertFalse((self.work_dir / "output" / "alpha").exists())
        self.assertFalse(self.pipeline.can_undo)

        with self.assertRaises(PipelineError):
            self.pipeline.undo_last_action()

    def test_path_traversal_rejected(self) -> None:
        for bad in ("../escape.png", "/etc/passwd", "sub/img.png", ".hidden.png", "output", "bad.txt"):
            with self.assertRaises(PipelineError):
                self.pipeline.validate_filename(bad, allow_missing=True)

    def test_create_output_zip(self) -> None:
        with self.assertRaises(PipelineError):
            self.pipeline.create_output_zip()

        (self.work_dir / "one.png").write_bytes(_make_png_bytes())
        (self.work_dir / "two.jpg").write_bytes(_make_jpg_bytes())
        self.pipeline.process_file("one.png", "resize", {"width": 20})
        self.pipeline.process_file("one.png", "resize", {"width": 14}, output_format="webp")
        self.pipeline.process_file("two.jpg", "resize", {"width": 20})

        zip_bytes, count = self.pipeline.create_output_zip()
        self.assertEqual(count, 3)
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            self.assertEqual(
                sorted(zf.namelist()),
                ["one/one-v001.png", "one/one-v002.webp", "two/two-v001.jpg"],
            )

    def test_batch_resize_does_not_deadlock_when_exceeding_pool_workers(self) -> None:
        small_pool_work = Path(self.tmp_dir.name) / "small_pool_ws"
        bounded_pipeline = StudioPipeline(
            working_dir=small_pool_work,
            model_cache_dir=self.cache_dir,
            max_cpu_workers=2,
        )
        try:
            names = [f"img_{i:02d}.jpg" for i in range(8)]
            for name in names:
                (small_pool_work / name).write_bytes(_make_jpg_bytes(64, 48))

            progress_events: List[tuple[str, int, int, float, str]] = []
            errors: List[BaseException] = []
            records_holder: List[Any] = []

            def _run() -> None:
                try:
                    recs = bounded_pipeline.process_batch(
                        names,
                        "resize",
                        {"width": 32, "height": 24, "keep_aspect": True},
                        on_progress=lambda fn, idx, tot, pct, st: progress_events.append(
                            (fn, idx, tot, pct, st)
                        ),
                    )
                    records_holder.extend(recs)
                except BaseException as exc:  # pragma: no cover
                    errors.append(exc)

            t = threading.Thread(target=_run, daemon=True)
            t.start()
            t.join(timeout=5.0)
            self.assertFalse(t.is_alive(), "process_batch deadlocked on CPU pool resize")
            self.assertEqual(errors, [])
            self.assertEqual(len(records_holder), len(names))
            for rec in records_holder:
                self.assertTrue(rec.is_processed)
                self.assertEqual((rec.output_width, rec.output_height), (32, 24))

            percents = [e[3] for e in progress_events]
            self.assertGreater(len(percents), 0)
            self.assertEqual(percents, sorted(percents))
            self.assertEqual(percents[-1], 100.0)
        finally:
            bounded_pipeline.close()


class TestPhotoStudioWorker(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.pipeline = StudioPipeline(
            working_dir=Path(self.tmp_dir.name) / "ws",
            model_cache_dir=Path(self.tmp_dir.name) / "cache",
        )
        self.client = _FakeClient()
        self.worker = PhotoStudioWorker(self.client, pipeline=self.pipeline)

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def test_decode_msgpack_plus_binary_memoryview(self) -> None:
        raw_img = _make_png_bytes()
        payload = pack_msgpack({"filename": "drag.png", "overwrite": True}) + raw_img
        meta, binary_mv = decode_request_payload(payload)
        self.assertIsInstance(binary_mv, memoryview)
        self.assertEqual(meta["filename"], "drag.png")
        self.assertEqual(bytes(binary_mv), raw_img)

    def test_worker_upload_process_versions_undo_zip_restore_lifecycle(self) -> None:
        # 1. Upload via zero-copy MsgPack + binary frame
        png_bytes = _make_png_bytes(32, 32)
        upload_payload = pack_msgpack({"filename": "sample.png", "overwrite": True}) + png_bytes
        self.worker.dispatch(_FakeFrame("studio.upload_files", upload_payload, correlation_id=10))
        self.assertEqual(self.client.sent[-1].opcode, "studio.upload_files.ok")
        self.assertEqual(self.client.sent[-1].correlation_id, 10)

        # 2. List files
        self.worker.dispatch(_FakeFrame("studio.list_files", b"", correlation_id=11))
        list_meta, list_bin = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual(len(list_meta["files"]), 1)
        self.assertFalse(list_meta["can_undo"])
        self.assertEqual(list_meta["total_output_versions"], 0)
        self.assertGreater(len(list_bin), 0)

        # 3. Process twice (v001 webp, then v002 png)
        proc_payload = pack_msgpack(
            {
                "filenames": ["sample.png"],
                "tool": "resize",
                "params": {"width": 16, "height": 16, "keep_aspect": False},
                "output_format": "webp",
                "job_id": "j1",
            }
        )
        self.worker.handle_process(1, 12, proc_payload, async_exec=False)
        progress_frames = [f for f in self.client.sent if f.opcode == "studio.process.progress"]
        self.assertGreaterEqual(len(progress_frames), 2)
        for pf in progress_frames:
            self.assertIsNone(pf.correlation_id)

        done_frame = self.client.sent[-1]
        self.assertEqual(done_frame.opcode, "studio.process.ok")
        self.assertEqual(done_frame.correlation_id, 12)
        done_meta, _ = _decode_envelope(done_frame.payload)
        self.assertTrue(done_meta["can_undo"])
        self.assertEqual(done_meta["total_output_versions"], 1)

        proc_payload_2 = pack_msgpack(
            {
                "filenames": ["sample.png"],
                "tool": "resize",
                "params": {"width": 12, "height": 12, "keep_aspect": False},
                "output_format": "png",
                "job_id": "j2",
            }
        )
        self.worker.handle_process(1, 13, proc_payload_2, async_exec=False)

        # 4. Lazy version thumbnails returns 3 thumbnails (original, v001, v002)
        self.worker.dispatch(
            _FakeFrame("studio.get_version_thumbnails", pack_msgpack({"filename": "sample.png"}), correlation_id=14)
        )
        self.assertEqual(self.client.sent[-1].opcode, "studio.get_version_thumbnails.ok")
        thumbs_meta, thumbs_bin = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual([t["version_id"] for t in thumbs_meta["thumbnails"]], ["original", "v001", "v002"])
        self.assertEqual(sum(t["thumb_length"] for t in thumbs_meta["thumbnails"]), len(thumbs_bin))

        # 5. Get image for explicit version_id="v001"
        self.worker.dispatch(
            _FakeFrame(
                "studio.get_image",
                pack_msgpack({"filename": "sample.png", "variant": "both", "version_id": "v001"}),
                correlation_id=15,
            )
        )
        img_meta, img_bin = _decode_envelope(self.client.sent[-1].payload)
        self.assertTrue(img_meta["is_processed"])
        self.assertEqual(img_meta["output_version_id"], "v001")
        self.assertEqual(img_meta["output_filename"], "sample-v001.webp")
        self.assertEqual(img_meta["original_length"] + img_meta["output_length"], len(img_bin))

        # 6. Select version v001 cleanly without deleting v002
        self.worker.dispatch(
            _FakeFrame(
                "studio.select_version",
                pack_msgpack({"filename": "sample.png", "version_id": "v001"}),
                correlation_id=16,
            )
        )
        self.assertEqual(self.client.sent[-1].opcode, "studio.select_version.ok")
        sel_meta, _ = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual(sel_meta["file"]["active_version_id"], "v001")
        self.assertEqual(sel_meta["total_output_versions"], 2)

        # 7. Download ZIP includes both versions in sample/ subfolder
        self.worker.dispatch(_FakeFrame("studio.download_zip", b"", correlation_id=17))
        zip_meta, zip_bin = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual(zip_meta["file_count"], 2)
        with zipfile.ZipFile(io.BytesIO(zip_bin), "r") as zf:
            self.assertEqual(sorted(zf.namelist()), ["sample/sample-v001.webp", "sample/sample-v002.png"])

        # 8. Delete v001 -> removes sample-v001.webp and shifts active to v002
        self.worker.dispatch(
            _FakeFrame(
                "studio.delete_version",
                pack_msgpack({"filename": "sample.png", "version_id": "v001"}),
                correlation_id=18,
            )
        )
        self.assertEqual(self.client.sent[-1].opcode, "studio.delete_version.ok")
        del_meta, _ = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual(del_meta["file"]["active_version_id"], "v002")
        self.assertEqual(del_meta["total_output_versions"], 1)

        # 9. Deleting original fails cleanly with system.error
        self.worker.dispatch(
            _FakeFrame(
                "studio.delete_version",
                pack_msgpack({"filename": "sample.png", "version_id": "original"}),
                correlation_id=19,
            )
        )
        self.assertEqual(self.client.sent[-1].opcode, "system.error")

        # 10. Undo removes v002 from disk and empties undo stack (since v001 was already deleted)
        self.worker.dispatch(_FakeFrame("studio.undo", b"", correlation_id=20))
        self.assertEqual(self.client.sent[-1].opcode, "studio.undo.ok")
        undo_meta, _ = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual(undo_meta["total_output_versions"], 0)
        self.assertFalse(undo_meta["can_undo"])
        self.assertFalse((Path(self.tmp_dir.name) / "ws" / "output" / "sample").exists())

        # 11. Restore (after another process) & Terminate
        self.worker.handle_process(1, 21, proc_payload, async_exec=False)
        self.worker.dispatch(
            _FakeFrame("studio.restore", pack_msgpack({"filename": "sample.png", "restore_all": False}), correlation_id=22)
        )
        restore_meta, _ = _decode_envelope(self.client.sent[-1].payload)
        self.assertEqual(restore_meta["restored_count"], 1)
        self.assertEqual(restore_meta["processed_count"], 0)
        self.assertEqual(restore_meta["total_output_versions"], 0)
        self.assertFalse(restore_meta["can_undo"])

        keep_running = self.worker.dispatch(_FakeFrame("app.terminate", b"", correlation_id=23))
        self.assertFalse(keep_running)
        self.assertEqual(self.client.sent[-1].opcode, "app.terminate.ok")

    def test_worker_open_folder_opcode(self) -> None:
        opened_paths: List[Path] = []
        pipeline_ok = StudioPipeline(
            working_dir=Path(self.tmp_dir.name) / "ws_open",
            model_cache_dir=Path(self.tmp_dir.name) / "cache_open",
            folder_opener=lambda p: opened_paths.append(p),
        )
        try:
            client_ok = _FakeClient()
            worker_ok = PhotoStudioWorker(client_ok, pipeline=pipeline_ok)
            worker_ok.dispatch(_FakeFrame("studio.open_folder", b"", correlation_id=21))
            self.assertEqual(client_ok.sent[-1].opcode, "studio.open_folder.ok")
            meta, _ = _decode_envelope(client_ok.sent[-1].payload)
            self.assertTrue(meta["opened"])
            self.assertEqual(Path(meta["path"]), pipeline_ok.working_dir)
            self.assertEqual(opened_paths, [pipeline_ok.working_dir])
        finally:
            pipeline_ok.close()

        def _failing_opener(_p: Path) -> None:
            raise OSError("desktop launcher unavailable")

        pipeline_err = StudioPipeline(
            working_dir=Path(self.tmp_dir.name) / "ws_open_err",
            model_cache_dir=Path(self.tmp_dir.name) / "cache_open_err",
            folder_opener=_failing_opener,
        )
        try:
            res = pipeline_err.open_working_dir()
            self.assertFalse(res["opened"])
            self.assertIn("desktop launcher unavailable", res["message"])
        finally:
            pipeline_err.close()

    def test_convert_tool_versions_alpha_rejection_and_undo(self) -> None:
        ws = Path(self.tmp_dir.name) / "ws_convert"
        cache = Path(self.tmp_dir.name) / "cache_convert"
        pipeline = StudioPipeline(working_dir=ws, model_cache_dir=cache)
        try:
            rgba_bytes = _make_png_bytes(32, 24, color=(10, 120, 220, 0))
            pipeline.save_uploaded_file("sprite.png", rgba_bytes)

            # 1. Explicit 'auto' is rejected without creating any output version
            with self.assertRaises(PipelineError):
                pipeline.process_file("sprite.png", "convert", params={}, output_format="auto")
            self.assertFalse((ws / "output" / "sprite").exists())

            # 2. Convert original RGBA PNG -> WEBP creates v001 without altering dimensions
            rec_v1 = pipeline.process_file("sprite.png", "convert", params={}, output_format="webp")
            self.assertEqual(rec_v1.active_version_id, "v001")
            self.assertEqual(rec_v1.output_filename, "sprite-v001.webp")
            self.assertEqual((rec_v1.output_width, rec_v1.output_height), (32, 24))
            self.assertEqual(rec_v1.version_count, 2)
            self.assertTrue((ws / "output" / "sprite" / "sprite-v001.webp").exists())

            # 3. Convert active v001 (RGBA WEBP) -> JPG creates v002 and composites transparency over white
            rec_v2 = pipeline.process_file("sprite.png", "convert", params={}, output_format="jpg")
            self.assertEqual(rec_v2.active_version_id, "v002")
            self.assertEqual(rec_v2.output_filename, "sprite-v002.jpg")
            self.assertEqual((rec_v2.output_width, rec_v2.output_height), (32, 24))
            self.assertEqual(rec_v2.version_count, 3)
            jpg_path = ws / "output" / "sprite" / "sprite-v002.jpg"
            self.assertTrue(jpg_path.exists())
            with Image.open(jpg_path) as jpg_im:
                self.assertEqual(jpg_im.format, "JPEG")
                self.assertEqual(jpg_im.mode, "RGB")
                # Fully transparent pixel must composite onto white background
                r, g, b = jpg_im.getpixel((0, 0))
                self.assertGreater(r, 240)
                self.assertGreater(g, 240)
                self.assertGreater(b, 240)

            # 4. Worker dispatch with tool='convert' produces v003 PNG and supports undo
            proc_payload = pack_msgpack(
                {
                    "filenames": ["sprite.png"],
                    "tool": "convert",
                    "params": {},
                    "output_format": "png",
                    "job_id": "job-conv-1",
                }
            )
            client_conv = _FakeClient()
            worker_conv = PhotoStudioWorker(client_conv, pipeline=pipeline)
            worker_conv.handle_process(1, 50, proc_payload, async_exec=False)
            self.assertEqual(client_conv.sent[-1].opcode, "studio.process.ok")
            proc_meta, _ = _decode_envelope(client_conv.sent[-1].payload)
            self.assertEqual(proc_meta["processed_files"][0]["active_version_id"], "v003")
            self.assertEqual(proc_meta["processed_files"][0]["output_filename"], "sprite-v003.png")
            self.assertTrue(proc_meta["can_undo"])

            # 5. Undo reverts v003 physically and restores active_version_id='v002'
            undo_res = pipeline.undo_last_action()
            self.assertEqual(undo_res["undone_tool"], "convert")
            self.assertFalse((ws / "output" / "sprite" / "sprite-v003.png").exists())
            after_undo = pipeline.list_files()[0]
            self.assertEqual(after_undo.active_version_id, "v002")
            self.assertEqual(after_undo.version_count, 3)
        finally:
            pipeline.close()


class TestExpandedFormatsAndCompatibility(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.ws = Path(self.tmp_dir.name) / "ws_expanded"
        self.cache = Path(self.tmp_dir.name) / "cache_expanded"

        def mock_spandrel(img: Image.Image, model_key: str, emit: Any) -> Image.Image:
            emit("processing", 70.0)
            factor = 4 if model_key == "upscale_x4" else (2 if model_key == "upscale_x2" else 1)
            return img.resize((img.width * factor, img.height * factor), Image.Resampling.NEAREST)

        def mock_rembg(img: Image.Image, only_mask: bool, emit: Any) -> Image.Image:
            emit("processing", 65.0)
            mask = Image.new("L", img.size, 0)
            for y in range(img.height // 4, (3 * img.height) // 4):
                for x in range(img.width // 4, (3 * img.width) // 4):
                    mask.putpixel((x, y), 255)
            if only_mask:
                return mask
            out = img.convert("RGBA")
            out.putalpha(mask)
            return out

        self.pipeline = StudioPipeline(
            working_dir=self.ws,
            model_cache_dir=self.cache,
            spandrel_runner=mock_spandrel,
            rembg_runner=mock_rembg,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def _make_format_bytes(self, fmt_ext: str, width: int = 32, height: int = 24) -> bytes:
        buf = io.BytesIO()
        if fmt_ext in {"jpg", "jpeg", "bmp"}:
            im = Image.new("RGB", (width, height), (30, 140, 210))
        elif fmt_ext == "gif":
            # Palette image with transparency index
            im = Image.new("RGBA", (width, height), (0, 0, 0, 0))
            for y in range(height // 4, (3 * height) // 4):
                for x in range(width // 4, (3 * width) // 4):
                    im.putpixel((x, y), (220, 60, 40, 255))
            im.save(buf, format="GIF")
            return buf.getvalue()
        else:
            im = Image.new("RGBA", (width, height), (30, 140, 210, 255))
            im.putpixel((0, 0), (0, 0, 0, 0))

        pil_fmt = {
            "png": "PNG",
            "jpg": "JPEG",
            "jpeg": "JPEG",
            "webp": "WEBP",
            "avif": "AVIF",
            "tiff": "TIFF",
            "tif": "TIFF",
            "ico": "ICO",
            "bmp": "BMP",
            "heic": "HEIF",
            "heif": "HEIF",
        }[fmt_ext]
        if pil_fmt == "ICO":
            im.save(buf, format="ICO", sizes=[(width, height)])
        else:
            im.save(buf, format=pil_fmt)
        return buf.getvalue()

    def test_upload_list_convert_and_process_all_new_formats(self) -> None:
        new_exts = ["avif", "tiff", "tif", "gif", "ico", "bmp", "heic", "heif"]
        for ext in new_exts:
            fname = f"asset_{ext}.{ext}"
            raw = self._make_format_bytes(ext, 32, 24)
            rec = self.pipeline.save_uploaded_file(fname, raw)
            self.assertEqual((rec.width, rec.height), (32, 24))

        listed = self.pipeline.list_files()
        self.assertEqual(len(listed), len(new_exts))

        # Run every studio tool across formats (and verify convert -> every target format)
        tools_and_params = [
            ("upscale", {"scale": 2}),
            ("enhance", {}),
            ("remove_bg", {"bg_mode": "transparent"}),
            ("blur_bg", {"level": 35}),
            ("crop", {"width": 16, "height": 12, "crop_mode": "custom"}),
            ("resize", {"width": 20, "height": 15, "keep_aspect": False, "fit_mode": "stretch"}),
        ]
        for idx, ext in enumerate(new_exts):
            fname = f"asset_{ext}.{ext}"
            tool_name, params = tools_and_params[idx % len(tools_and_params)]
            out_rec = self.pipeline.process_file(fname, tool_name, params, output_format="auto")
            self.assertTrue(out_rec.is_processed, f"Failed {tool_name} on {fname}")
            # Also verify explicit convert round-trip from original -> target format
            target_fmt = new_exts[(idx + 1) % len(new_exts)]
            self.pipeline.select_version(fname, "original")
            conv_rec = self.pipeline.process_file(fname, "convert", {}, output_format=target_fmt)
            self.assertEqual(conv_rec.output_filename, f"asset_{ext}-v002.{target_fmt if target_fmt != 'tif' else 'tiff'}")

    def test_palette_cmyk_and_16bit_normalization_across_tools(self) -> None:
        # 1. Palette GIF with transparency -> resize & blur_bg & enhance
        gif_bytes = self._make_format_bytes("gif", 32, 24)
        self.pipeline.save_uploaded_file("pal.gif", gif_bytes)
        rec_blur = self.pipeline.process_file("pal.gif", "blur_bg", {"level": 40})
        self.assertTrue(rec_blur.is_processed)
        rec_enh = self.pipeline.process_file("pal.gif", "enhance", {})
        self.assertEqual((rec_enh.output_width, rec_enh.output_height), (32, 24))

        # 2. CMYK TIFF -> convert to GIF & ICO (normally raises in Pillow without RGB normalization)
        cmyk_img = Image.new("CMYK", (40, 30), (0, 200, 150, 10))
        cmyk_buf = io.BytesIO()
        cmyk_img.save(cmyk_buf, format="TIFF")
        self.pipeline.save_uploaded_file("print.tif", cmyk_buf.getvalue())
        rec_gif = self.pipeline.process_file("print.tif", "convert", {}, output_format="gif")
        self.assertEqual(rec_gif.output_filename, "print-v001.gif")
        rec_ico = self.pipeline.process_file("print.tif", "upscale", {"scale": 2}, output_format="ico")
        self.assertEqual(rec_ico.output_filename, "print-v002.ico")
        self.assertEqual((rec_ico.output_width, rec_ico.output_height), (80, 60))

        # 3. 16-bit grayscale (I;16) PNG mid-gray value 32768 must not clip to white
        im16 = Image.new("I;16", (24, 24), 32768)
        buf16 = io.BytesIO()
        im16.save(buf16, format="PNG")
        self.pipeline.save_uploaded_file("depth16.png", buf16.getvalue())
        rec_16 = self.pipeline.process_file("depth16.png", "enhance", {})
        out_path = self.ws / "output" / "depth16" / rec_16.output_filename
        with Image.open(out_path) as out16:
            r, g, b = out16.convert("RGB").getpixel((12, 12))
            self.assertGreater(r, 100)
            self.assertLess(r, 160)

    def test_ico_downscales_oversized_and_bmp_composites_alpha_onto_white(self) -> None:
        # Large transparent PNG (400x200) -> ICO must clamp proportionally <= 256x256 (256x128)
        big_png = _make_png_bytes(400, 200, color=(15, 90, 200, 0))
        self.pipeline.save_uploaded_file("logo.png", big_png)
        rec_ico = self.pipeline.process_file("logo.png", "convert", {}, output_format="ico")
        self.assertEqual(rec_ico.output_filename, "logo-v001.ico")
        self.assertLessEqual(rec_ico.output_width or 999, 256)
        self.assertLessEqual(rec_ico.output_height or 999, 256)
        self.assertEqual((rec_ico.output_width, rec_ico.output_height), (256, 128))

        # Transparent PNG -> BMP must composite transparent alpha onto white RGB
        self.pipeline.select_version("logo.png", "original")
        rec_bmp = self.pipeline.process_file("logo.png", "convert", {}, output_format="bmp")
        bmp_path = self.ws / "output" / "logo" / rec_bmp.output_filename
        with Image.open(bmp_path) as bmp_im:
            self.assertEqual(bmp_im.format, "BMP")
            self.assertEqual(bmp_im.mode, "RGB")
            self.assertEqual(bmp_im.getpixel((0, 0)), (255, 255, 255))

    def test_get_image_bytes_browser_preview_vs_raw_download(self) -> None:
        for ext, native_mime in [("tiff", "image/tiff"), ("heic", "image/heic"), ("heif", "image/heif")]:
            fname = f"doc_{ext}.{ext}"
            raw = self._make_format_bytes(ext, 24, 24)
            self.pipeline.save_uploaded_file(fname, raw)
            self.pipeline.process_file(fname, "convert", {}, output_format=ext)

            # Preview mode (for_download=False) transcodes browser-unsafe formats to PNG
            prev = self.pipeline.get_image_bytes(fname, variant="both", for_download=False)
            self.assertEqual(prev["original_mime"], "image/png")
            self.assertEqual(prev["output_mime"], "image/png")
            with Image.open(io.BytesIO(prev["original_bytes"])) as prev_orig:
                self.assertEqual(prev_orig.format, "PNG")
                self.assertEqual(prev_orig.size, (24, 24))

            # Download mode (for_download=True) returns exact untouched bytes & native MIME
            dl = self.pipeline.get_image_bytes(fname, variant="both", for_download=True)
            self.assertEqual(dl["original_mime"], native_mime)
            self.assertEqual(dl["original_bytes"], raw)
            self.assertEqual(dl["output_mime"], native_mime)

    def test_tool_supported_formats_matrix_and_override_rejection(self) -> None:
        restricted = StudioPipeline(
            working_dir=Path(self.tmp_dir.name) / "ws_restricted",
            model_cache_dir=Path(self.tmp_dir.name) / "cache_restricted",
            tool_format_overrides={"upscale": ["png", "jpg"]},
        )
        try:
            client = _FakeClient()
            worker = PhotoStudioWorker(client, pipeline=restricted)
            restricted.save_uploaded_file("photo.webp", self._make_format_bytes("webp", 24, 24))

            worker.dispatch(_FakeFrame("studio.list_files", b"", correlation_id=91))
            list_meta, _ = _decode_envelope(client.sent[-1].payload)
            self.assertIn("tool_supported_formats", list_meta)
            self.assertEqual(list_meta["tool_supported_formats"]["upscale"], ["png", "jpg"])
            self.assertIn("webp", list_meta["tool_supported_formats"]["convert"])

            with self.assertRaises(PipelineError) as ctx:
                restricted.process_file("photo.webp", "upscale", {"scale": 2})
            self.assertIn("PNG", str(ctx.exception))
            self.assertIn("JPG", str(ctx.exception))

            # Converting first to PNG succeeds, after which upscale also succeeds
            restricted.process_file("photo.webp", "convert", {}, output_format="png")
            up_rec = restricted.process_file("photo.webp", "upscale", {"scale": 2})
            self.assertEqual((up_rec.output_width, up_rec.output_height), (48, 48))
        finally:
            restricted.close()


class TestMasksAndInpaintingTools(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.ws = Path(self.tmp_dir.name) / "ws_masks"
        self.cache = Path(self.tmp_dir.name) / "cache_masks"
        self.inpaint_calls: list[tuple[tuple[int, int], int]] = []

        def mock_inpaint(image_rgb: Image.Image, mask_l: Image.Image, emit: Any) -> Image.Image:
            emit("inpainting", 72.0)
            nonzero = sum(1 for v in mask_l.tobytes() if v > 16)
            self.inpaint_calls.append((image_rgb.size, nonzero))
            # Fill masked region cleanly with warm neutral sky color
            filled = Image.new("RGB", image_rgb.size, (180, 190, 200))
            out = image_rgb.copy()
            out.paste(filled, (0, 0), mask_l)
            return out

        self.pipeline = StudioPipeline(
            working_dir=self.ws,
            model_cache_dir=self.cache,
            inpaint_runner=mock_inpaint,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def _make_mask_png(
        self,
        width: int,
        height: int,
        rects: list[tuple[int, int, int, int]],
    ) -> bytes:
        mask = Image.new("L", (width, height), 0)
        for x0, y0, x1, y1 in rects:
            for y in range(max(0, y0), min(height, y1)):
                for x in range(max(0, x0), min(width, x1)):
                    mask.putpixel((x, y), 255)
        buf = io.BytesIO()
        mask.save(buf, format="PNG")
        return buf.getvalue()

    def test_magic_eraser_requires_mask_preserves_outside_and_alpha_and_supports_undo(self) -> None:
        w, h = 48, 48
        im = Image.new("RGBA", (w, h), (30, 90, 210, 255))
        # Preserve transparent pixel outside mask
        im.putpixel((1, 1), (0, 0, 0, 0))
        # Paint unwanted green box inside center (18..30)
        for y in range(18, 30):
            for x in range(18, 30):
                im.putpixel((x, y), (40, 220, 70, 255))
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        self.pipeline.save_uploaded_file("scene.png", buf.getvalue())

        # 1. Missing mask fails
        with self.assertRaises(PipelineError) as ctx_missing:
            self.pipeline.process_file("scene.png", "magic_eraser", {})
        self.assertIn("mask", str(ctx_missing.exception).lower())

        # 2. All-zero empty mask fails
        empty_mask = self._make_mask_png(w, h, [])
        with self.assertRaises(PipelineError) as ctx_empty:
            self.pipeline.process_file("scene.png", "magic_eraser", {}, mask_bytes=empty_mask)
        self.assertIn("mask", str(ctx_empty.exception).lower())
        self.assertEqual(len(self.inpaint_calls), 0)

        # 3. Non-empty mask runs inpaint, creates v001, keeps outside pixel-identical and alpha intact
        valid_mask = self._make_mask_png(w, h, [(18, 18, 30, 30)])
        rec = self.pipeline.process_file("scene.png", "magic_eraser", {}, mask_bytes=valid_mask)
        self.assertEqual(rec.active_version_id, "v001")
        self.assertEqual(rec.output_filename, "scene-v001.png")
        self.assertEqual(len(self.inpaint_calls), 1)

        out_path = self.ws / "output" / "scene" / "scene-v001.png"
        with Image.open(out_path) as out_im:
            self.assertEqual(out_im.mode, "RGBA")
            self.assertEqual(out_im.getpixel((1, 1)), (0, 0, 0, 0))
            self.assertEqual(out_im.getpixel((5, 5)), (30, 90, 210, 255))
            self.assertEqual(out_im.getpixel((24, 24)), (180, 190, 200, 255))

        # 4. Undo reverts v001
        undo_res = self.pipeline.undo_last_action()
        self.assertEqual(undo_res["undone_tool"], "magic_eraser")
        self.assertFalse(out_path.exists())
        after_undo = self.pipeline.list_files()[0]
        self.assertEqual(after_undo.active_version_id, "original")

    def test_worker_studio_process_decodes_binary_mask_and_lists_new_tools(self) -> None:
        self.pipeline.save_uploaded_file("sample.png", _make_png_bytes(40, 40, (25, 80, 170, 255)))
        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)

        worker.dispatch(_FakeFrame("studio.list_files", b"", correlation_id=11))
        list_meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertIn("magic_eraser", list_meta["tool_supported_formats"])
        self.assertIn("watermark_remover", list_meta["tool_supported_formats"])

        mask_png = self._make_mask_png(40, 40, [(10, 10, 22, 22)])
        meta_bytes = pack_msgpack(
            {
                "filenames": ["sample.png"],
                "tool": "magic_eraser",
                "params": {},
                "output_format": "auto",
                "job_id": "job-mask-1",
                "has_mask": True,
                "mask_mime": "image/png",
            }
        )
        hybrid_payload = meta_bytes + mask_png

        worker.handle_process(1, 200, hybrid_payload, async_exec=False)
        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")
        proc_meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(proc_meta["processed_files"][0]["active_version_id"], "v001")
        self.assertEqual(len(self.inpaint_calls), 1)
        out_path = self.ws / "output" / "sample" / proc_meta["processed_files"][0]["output_filename"]
        with Image.open(out_path) as out_im:
            self.assertEqual(out_im.getpixel((15, 15))[:3], (180, 190, 200))
            self.assertEqual(out_im.getpixel((2, 2))[:3], (25, 80, 170))

    def test_watermark_remover_auto_detection_and_mask_restriction(self) -> None:
        w, h = 100, 100
        # Build natural-looking background with two bright watermark stamps:
        # one in bottom-right (68..92, 68..92) and one in top-left (6..24, 6..24)
        base = Image.new("RGB", (w, h), (35, 70, 120))
        for y in range(h):
            for x in range(w):
                base.putpixel((x, y), (35 + (x // 4), 70 + (y // 4), 120))
        for y in range(70, 90, 2):
            for x in range(68, 94):
                base.putpixel((x, y), (255, 255, 255))
        for y in range(8, 22, 2):
            for x in range(8, 26):
                base.putpixel((x, y), (255, 255, 255))

        buf = io.BytesIO()
        base.save(buf, format="PNG")
        self.pipeline.save_uploaded_file("watermarked.png", buf.getvalue())

        # 1. Auto mode (no mask): detects and inpaints watermark areas while clean center stays intact
        rec_auto = self.pipeline.process_file("watermarked.png", "watermark_remover", {})
        self.assertEqual(rec_auto.active_version_id, "v001")
        self.assertGreaterEqual(len(self.inpaint_calls), 1)
        auto_path = self.ws / "output" / "watermarked" / rec_auto.output_filename
        with Image.open(auto_path) as auto_im:
            # Clean center untouched
            self.assertEqual(auto_im.getpixel((50, 50)), base.getpixel((50, 50)))
            # Corner watermark pixels replaced
            self.assertNotEqual(auto_im.getpixel((80, 80)), (255, 255, 255))

        # 2. Restrict strictly to bottom-right mask on original: top-left bright stamp MUST stay untouched!
        self.pipeline.select_version("watermarked.png", "original")
        self.inpaint_calls.clear()
        br_mask = self._make_mask_png(w, h, [(62, 62, 98, 98)])
        rec_masked = self.pipeline.process_file(
            "watermarked.png",
            "watermark_remover",
            {},
            mask_bytes=br_mask,
        )
        self.assertEqual(rec_masked.active_version_id, "v002")
        masked_path = self.ws / "output" / "watermarked" / rec_masked.output_filename
        with Image.open(masked_path) as masked_im:
            # Bottom-right stamp was removed
            self.assertNotEqual(masked_im.getpixel((80, 80)), (255, 255, 255))
            # Top-left stamp outside user mask was NOT modified
            self.assertEqual(masked_im.getpixel((14, 14)), (255, 255, 255))


class TestColorCorrectionAndPresetsTools(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.ws = Path(self.tmp_dir.name) / "ws_color"
        self.cache = Path(self.tmp_dir.name) / "cache_color"
        self.pipeline = StudioPipeline(
            working_dir=self.ws,
            model_cache_dir=self.cache,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def _make_textured_rgba_png(self, w: int = 40, h: int = 32) -> bytes:
        im = Image.new("RGBA", (w, h), (100, 120, 140, 255))
        for y in range(h):
            for x in range(w):
                r = (x * 6 + 30) % 256
                g = (y * 7 + 45) % 256
                b = ((x + y) * 4 + 60) % 256
                a = 0 if (x < 4 and y < 4) else (128 if (x >= w - 4 and y >= h - 4) else 255)
                im.putpixel((x, y), (r, g, b, a))
        # High-contrast step in middle for sharpness testing
        for y in range(min(h, 10), min(h, 22)):
            for x in range(min(w, 15), min(w, 25)):
                im.putpixel((x, y), (220, 40, 40, 255) if x < 20 else (30, 80, 230, 255))
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue()

    def test_tool_supported_formats_and_cpu_pool_batch_execution(self) -> None:
        self.assertIn("color_correction", ALL_STUDIO_TOOLS)
        self.assertIn("presets", ALL_STUDIO_TOOLS)
        formats = self.pipeline.get_tool_supported_formats()
        self.assertEqual(formats["color_correction"], list(CANONICAL_FORMAT_ORDER))
        self.assertEqual(formats["presets"], list(CANONICAL_FORMAT_ORDER))

        names = ["batch_1.png", "batch_2.png", "batch_3.png"]
        for n in names:
            self.pipeline.save_uploaded_file(n, self._make_textured_rgba_png(24, 24))

        # Spy on _gpu_semaphore to confirm CPU-only batching never acquires GPU semaphore,
        # and spy on _cpu_pool.submit to confirm multi-file execution uses thread pool.
        gpu_calls: list[str] = []
        orig_gpu_sem = self.pipeline._gpu_semaphore

        class _NoGpuGuard:
            def __enter__(self_inner):
                gpu_calls.append("enter")
                return orig_gpu_sem.__enter__()

            def __exit__(self_inner, *args):
                return orig_gpu_sem.__exit__(*args)

        self.pipeline._gpu_semaphore = _NoGpuGuard()  # type: ignore[assignment]
        orig_submit = self.pipeline._cpu_pool.submit
        cpu_submits: list[str] = []

        def _spy_submit(fn, *args, **kwargs):
            cpu_submits.append(getattr(fn, "__name__", "fn"))
            return orig_submit(fn, *args, **kwargs)

        self.pipeline._cpu_pool.submit = _spy_submit  # type: ignore[method-assign]
        try:
            recs = self.pipeline.process_batch(
                names,
                "color_correction",
                {"brightness": 25, "contrast": 20},
            )
            self.assertEqual(len(recs), 3)
            self.assertEqual(len(cpu_submits), 3)
            self.assertEqual(gpu_calls, [])

            cpu_submits.clear()
            preset_recs = self.pipeline.process_batch(
                names,
                "presets",
                {"preset_id": "sepia", "preset_intensity": 80, "preset_options": {"warmth": 60, "fade": 20}},
            )
            self.assertEqual(len(preset_recs), 3)
            self.assertEqual(len(cpu_submits), 3)
            self.assertEqual(gpu_calls, [])
            self.assertTrue(all(r.active_version_id == "v002" for r in preset_recs))
        finally:
            self.pipeline._gpu_semaphore = orig_gpu_sem
            self.pipeline._cpu_pool.submit = orig_submit  # type: ignore[method-assign]

    def test_color_correction_neutral_effects_alpha_and_validation(self) -> None:
        raw = self._make_textured_rgba_png(40, 32)
        self.pipeline.save_uploaded_file("grade.png", raw)
        with Image.open(io.BytesIO(raw)) as src_im:
            src_bytes = src_im.tobytes()

        # 1. Neutral all-0 parameters leaves RGB+A pixels untouched
        rec_neutral = self.pipeline.process_file("grade.png", "color_correction", {})
        self.assertEqual(rec_neutral.active_version_id, "v001")
        out_neutral = self.ws / "output" / "grade" / rec_neutral.output_filename
        with Image.open(out_neutral) as n_im:
            self.assertEqual(n_im.mode, "RGBA")
            self.assertEqual(n_im.tobytes(), src_bytes)

        # 2. Brightness/Contrast/RGB gains/Saturation/Vibrance/Temp/Tint/Sharpness mutate RGB and preserve alpha
        self.pipeline.select_version("grade.png", "original")
        rec_graded = self.pipeline.process_file(
            "grade.png",
            "color_correction",
            {
                "brightness": 20,
                "contrast": 30,
                "saturation": 25,
                "vibrance": 35,
                "temperature": 25,
                "tint": -15,
                "red": 15,
                "green": -5,
                "blue": -20,
                "sharpness": 60,
            },
        )
        self.assertEqual(rec_graded.active_version_id, "v002")
        out_graded = self.ws / "output" / "grade" / rec_graded.output_filename
        with Image.open(out_graded) as g_im:
            self.assertEqual(g_im.mode, "RGBA")
            # Alpha preserved cleanly on transparent (0), semi-transparent (128), and opaque (255) pixels
            self.assertEqual(g_im.getpixel((1, 1))[3], 0)
            self.assertEqual(g_im.getpixel((38, 30))[3], 128)
            self.assertEqual(g_im.getpixel((20, 15))[3], 255)
            self.assertNotEqual(g_im.tobytes(), src_bytes)

        # 3. Invalid bounds / types raise PipelineError
        for bad_params in [
            {"brightness": 101},
            {"contrast": -120},
            {"sharpness": -1},
            {"sharpness": 105},
            {"red": float("nan")},
            {"temperature": True},
            {"saturation": "bad"},
        ]:
            with self.assertRaises(PipelineError):
                self.pipeline.process_file("grade.png", "color_correction", bad_params)

    def test_all_14_presets_options_intensity_zero_stacking_and_undo(self) -> None:
        raw = self._make_textured_rgba_png(36, 28)
        self.pipeline.save_uploaded_file("look.png", raw)
        with Image.open(io.BytesIO(raw)) as src_im:
            src_bytes = src_im.tobytes()

        expected_presets = {
            "sepia",
            "monochrome",
            "old_photo",
            "vintage_film",
            "cinematic",
            "golden_hour",
            "cool_arctic",
            "vivid_pop",
            "matte_pastel",
            "noir",
            "bleach_bypass",
            "cyberpunk",
            "cross_process",
            "warm_portrait",
        }
        self.assertEqual(set(self.pipeline.PRESET_SCHEMAS.keys()), expected_presets)

        # 1. Execute every single preset cleanly on original and confirm alpha preserved
        for idx, pid in enumerate(sorted(expected_presets), start=1):
            self.pipeline.select_version("look.png", "original")
            rec = self.pipeline.process_file(
                "look.png",
                "presets",
                {"preset_id": pid, "preset_intensity": 85},
            )
            self.assertEqual(rec.active_version_id, f"v{idx:03d}")
            out_path = self.ws / "output" / "look" / rec.output_filename
            with Image.open(out_path) as pim:
                self.assertEqual(pim.mode, "RGBA")
                self.assertEqual(pim.getpixel((0, 0))[3], 0)
                self.assertEqual(pim.getpixel((35, 27))[3], 128)
                self.assertEqual(pim.getpixel((18, 14))[3], 255)

        # 2. preset_intensity = 0 produces pixel-identical copy of source
        self.pipeline.select_version("look.png", "original")
        rec_zero = self.pipeline.process_file(
            "look.png",
            "presets",
            {"preset_id": "cyberpunk", "preset_intensity": 0, "preset_options": {"magenta_shift": 100}},
        )
        with Image.open(self.ws / "output" / "look" / rec_zero.output_filename) as zim:
            self.assertEqual(zim.tobytes(), src_bytes)

        # 3. Preset-specific options measurably change output (monochrome red vs blue channel filter)
        self.pipeline.select_version("look.png", "original")
        rec_mono_red = self.pipeline.process_file(
            "look.png",
            "presets",
            {"preset_id": "monochrome", "preset_intensity": 100, "preset_options": {"contrast": 0, "channel_filter": "red"}},
        )
        self.pipeline.select_version("look.png", "original")
        rec_mono_blue = self.pipeline.process_file(
            "look.png",
            "presets",
            {"preset_id": "monochrome", "preset_intensity": 100, "preset_options": {"contrast": 0, "channel_filter": "blue"}},
        )
        with Image.open(self.ws / "output" / "look" / rec_mono_red.output_filename) as m_red, Image.open(
            self.ws / "output" / "look" / rec_mono_blue.output_filename
        ) as m_blue:
            # Pure red patch (17, 15) should be brighter under red filter; pure blue patch (22, 15) brighter under blue filter
            self.assertGreater(m_red.getpixel((17, 15))[0], m_blue.getpixel((17, 15))[0])
            self.assertGreater(m_blue.getpixel((22, 15))[0], m_red.getpixel((22, 15))[0])

        # 4. Deterministic grain repeatability for old_photo
        self.pipeline.select_version("look.png", "original")
        rec_old_a = self.pipeline.process_file(
            "look.png",
            "presets",
            {"preset_id": "old_photo", "preset_intensity": 100, "preset_options": {"grain": 90, "vignette": 50, "yellowing": 60}},
        )
        self.pipeline.select_version("look.png", "original")
        rec_old_b = self.pipeline.process_file(
            "look.png",
            "presets",
            {"preset_id": "old_photo", "preset_intensity": 100, "preset_options": {"grain": 90, "vignette": 50, "yellowing": 60}},
        )
        with Image.open(self.ws / "output" / "look" / rec_old_a.output_filename) as oa, Image.open(
            self.ws / "output" / "look" / rec_old_b.output_filename
        ) as ob:
            self.assertEqual(oa.tobytes(), ob.tobytes())

        # 5. Validation errors for unknown preset_id, invalid options, or out-of-range intensity
        for bad_preset in [
            {},
            {"preset_id": "unknown_filter"},
            {"preset_id": "sepia", "preset_intensity": 120},
            {"preset_id": "sepia", "preset_intensity": -1},
            {"preset_id": "noir", "preset_options": {"warmth": 50}},
            {"preset_id": "monochrome", "preset_options": {"channel_filter": "purple"}},
            {"preset_id": "monochrome", "preset_options": {"contrast": 95}},
        ]:
            with self.assertRaises(PipelineError):
                self.pipeline.process_file("look.png", "presets", bad_preset)

    def test_sequential_preset_stacking_undo_and_worker_rpc(self) -> None:
        self.pipeline.save_uploaded_file("stack.png", self._make_textured_rgba_png(28, 24))
        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)

        worker.dispatch(_FakeFrame("studio.list_files", b"", correlation_id=1))
        list_meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertIn("color_correction", list_meta["tool_supported_formats"])
        self.assertIn("presets", list_meta["tool_supported_formats"])

        # Step 1 via worker RPC: color_correction -> v001
        cc_payload = pack_msgpack(
            {
                "filenames": ["stack.png"],
                "tool": "color_correction",
                "params": {"brightness": 15, "red": 25, "sharpness": 30},
                "output_format": "auto",
                "job_id": "job-cc-1",
            }
        )
        worker.handle_process(1, 301, cc_payload, async_exec=False)
        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")
        meta1, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(meta1["processed_files"][0]["active_version_id"], "v001")

        # Step 2 via worker RPC: preset 'sepia' stacked over v001 -> v002
        p1_payload = pack_msgpack(
            {
                "filenames": ["stack.png"],
                "tool": "presets",
                "params": {
                    "preset_id": "sepia",
                    "preset_intensity": 90,
                    "preset_options": {"warmth": 70, "fade": 20},
                },
                "output_format": "auto",
                "job_id": "job-preset-1",
            }
        )
        worker.handle_process(1, 302, p1_payload, async_exec=False)
        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")
        meta2, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(meta2["processed_files"][0]["active_version_id"], "v002")

        # Step 3: second preset 'noir' stacked over v002 -> v003 (without returning to original)
        p2_payload = pack_msgpack(
            {
                "filenames": ["stack.png"],
                "tool": "presets",
                "params": {
                    "preset_id": "noir",
                    "preset_intensity": 75,
                    "preset_options": {"shadow_depth": 50, "vignette": 60},
                },
                "output_format": "auto",
                "job_id": "job-preset-2",
            }
        )
        worker.handle_process(1, 303, p2_payload, async_exec=False)
        meta3, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(meta3["processed_files"][0]["active_version_id"], "v003")

        # Undo reverts v003 -> v002 cleanly
        undo_res = self.pipeline.undo_last_action()
        self.assertEqual(undo_res["undone_tool"], "presets")
        self.assertEqual(self.pipeline.list_files()[0].active_version_id, "v002")
        self.assertFalse((self.ws / "output" / "stack" / "stack-v003.png").exists())
        self.assertTrue((self.ws / "output" / "stack" / "stack-v002.png").exists())


class TestAppHomeAndLocalization(unittest.TestCase):
    def test_app_home_precedence_ignores_legacy_vol_project_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app_home = Path(tmp) / "isolated_app_home"
            vol_dir = Path(tmp) / "legacy_vol_dir"
            model_cache = Path(tmp) / "model_cache"
            vol_dir.mkdir(parents=True, exist_ok=True)

            prev_app_home = os.environ.get("JETPACK_APP_HOME")
            prev_vol = os.environ.get("JETPACK_VOL_PROJECT_DIR")
            prev_cache = os.environ.get("JETPACK_MODEL_CACHE_DIR")
            os.environ["JETPACK_APP_HOME"] = str(app_home)
            os.environ["JETPACK_VOL_PROJECT_DIR"] = str(vol_dir)
            os.environ["JETPACK_MODEL_CACHE_DIR"] = str(model_cache)
            try:
                class _AppHomeClient(_FakeClient):
                    language = "uk-UA"

                    @property
                    def app_home(self) -> Path:
                        return app_home

                client = _AppHomeClient()
                worker = PhotoStudioWorker(client)
                try:
                    self.assertEqual(worker.pipeline.working_dir, app_home.resolve())
                    self.assertNotEqual(worker.pipeline.working_dir, vol_dir.resolve())
                    self.assertEqual(worker.language, "uk")
                    self.assertTrue((app_home / "output").is_dir())
                    self.assertEqual(worker.pipeline.model_cache_dir, model_cache)
                finally:
                    worker.pipeline.close()
            finally:
                for key, val in (
                    ("JETPACK_APP_HOME", prev_app_home),
                    ("JETPACK_VOL_PROJECT_DIR", prev_vol),
                    ("JETPACK_MODEL_CACHE_DIR", prev_cache),
                ):
                    if val is None:
                        os.environ.pop(key, None)
                    else:
                        os.environ[key] = val

    def test_en_and_uk_error_localization_and_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            en_pipe = StudioPipeline(
                working_dir=Path(tmp) / "ws_en",
                model_cache_dir=Path(tmp) / "cache_en",
                language="en-US",
            )
            uk_pipe = StudioPipeline(
                working_dir=Path(tmp) / "ws_uk",
                model_cache_dir=Path(tmp) / "cache_uk",
                language="uk_UA",
            )
            fallback_pipe = StudioPipeline(
                working_dir=Path(tmp) / "ws_fb",
                model_cache_dir=Path(tmp) / "cache_fb",
                language="fr-CA",
            )
            try:
                self.assertEqual(en_pipe.language, "en")
                self.assertEqual(uk_pipe.language, "uk")
                self.assertEqual(fallback_pipe.language, "en")

                with self.assertRaises(PipelineError) as ctx_en:
                    en_pipe.undo_last_action()
                self.assertEqual(str(ctx_en.exception), "Nothing to undo.")

                with self.assertRaises(PipelineError) as ctx_uk:
                    uk_pipe.undo_last_action()
                self.assertEqual(str(ctx_uk.exception), "Немає дій для скасування.")

                with self.assertRaises(PipelineError) as ctx_fb:
                    fallback_pipe.undo_last_action()
                self.assertEqual(str(ctx_fb.exception), "Nothing to undo.")

                # Worker-level error localization
                uk_client = _FakeClient()
                uk_worker = PhotoStudioWorker(uk_client, pipeline=uk_pipe)
                uk_worker.dispatch(
                    _FakeFrame(
                        "studio.restore",
                        pack_msgpack({"restore_all": False}),
                        correlation_id=901,
                    )
                )
                self.assertEqual(uk_client.sent[-1].opcode, "system.error")
                err_payload = json.loads(uk_client.sent[-1].payload.decode("utf-8"))
                self.assertIn("restore_all=true", err_payload["error"])
                self.assertIn("Вкажіть", err_payload["error"])

                # Unsupported opcode localized cleanly
                uk_worker.dispatch(_FakeFrame("studio.unknown", b"", correlation_id=902))
                err_unknown = json.loads(uk_client.sent[-1].payload.decode("utf-8"))
                self.assertIn("Непідтримувана операція", err_unknown["error"])

                # Progress stage tokens remain machine-readable
                uk_pipe.save_uploaded_file("sample.png", _make_png_bytes(16, 16))
                stages: List[str] = []
                uk_pipe.process_file(
                    "sample.png",
                    "resize",
                    {"width": 8, "height": 8},
                    on_progress=lambda stage, _pct: stages.append(stage),
                )
                self.assertIn("loading_image", stages)
                self.assertIn("resizing", stages)
                self.assertIn("saving", stages)
                self.assertIn("complete", stages)
            finally:
                fallback_pipe.close()
                uk_pipe.close()
                en_pipe.close()

    def test_model_cache_containment_preserves_sandbox_paths_and_overrides_strays(self) -> None:
        env_keys = (
            "JETPACK_MODEL_CACHE_DIR",
            "HF_HOME",
            "TORCH_HOME",
            "U2NET_HOME",
            "REMBG_HOME",
            "NUMBA_CACHE_DIR",
            "XDG_CACHE_HOME",
            "XDG_DATA_HOME",
            "TMPDIR",
            "TEMP",
            "TMP",
        )
        prev_env = {k: os.environ.get(k) for k in env_keys}
        prev_tempdir = tempfile.tempdir
        try:
            with tempfile.TemporaryDirectory() as tmp:
                base = Path(tmp)
                app_home = base / "app_home"
                cache_root = base / "model_cache"
                outside_dir = base / "outside_blocked"
                app_home.mkdir(parents=True, exist_ok=True)
                cache_root.mkdir(parents=True, exist_ok=True)

                daemon_u2net = cache_root / "models" / "u2net"
                app_home_hf = app_home / "hf_cache"
                os.environ["JETPACK_MODEL_CACHE_DIR"] = str(cache_root)
                os.environ["U2NET_HOME"] = str(daemon_u2net)
                os.environ["HF_HOME"] = str(app_home_hf)
                os.environ["TORCH_HOME"] = str(outside_dir / "torch")
                os.environ["XDG_CACHE_HOME"] = "~/.cache"
                os.environ["XDG_DATA_HOME"] = "relative/xdg_data"
                os.environ["TMPDIR"] = str(outside_dir / "tmp")
                os.environ.pop("REMBG_HOME", None)
                os.environ.pop("NUMBA_CACHE_DIR", None)

                resolved = configure_model_cache(app_home)
                self.assertEqual(resolved, cache_root)
                self.assertEqual(Path(os.environ["U2NET_HOME"]), daemon_u2net)
                self.assertEqual(Path(os.environ["REMBG_HOME"]), daemon_u2net)
                self.assertEqual(Path(os.environ["HF_HOME"]), app_home_hf)
                self.assertEqual(Path(os.environ["TORCH_HOME"]), cache_root / "torch")
                self.assertEqual(Path(os.environ["XDG_CACHE_HOME"]), cache_root / "xdg_cache")
                self.assertEqual(Path(os.environ["XDG_DATA_HOME"]), cache_root / "xdg_data")
                self.assertEqual(Path(os.environ["TMPDIR"]), cache_root / "tmp")
                self.assertEqual(Path(os.environ["TEMP"]), cache_root / "tmp")
                self.assertEqual(Path(os.environ["TMP"]), cache_root / "tmp")
                self.assertEqual(Path(tempfile.tempdir or ""), cache_root / "tmp")
                self.assertTrue(daemon_u2net.is_dir())
                self.assertTrue(app_home_hf.is_dir())
                self.assertFalse(outside_dir.exists())

                # When JETPACK_MODEL_CACHE_DIR is unset, fall back inside JETPACK_APP_HOME/.model_cache
                os.environ.pop("JETPACK_MODEL_CACHE_DIR", None)
                os.environ["U2NET_HOME"] = str(outside_dir / "u2net")
                os.environ["HF_HOME"] = str(outside_dir / "hf")
                os.environ["HF_HUB_CACHE"] = str(outside_dir / "hf_hub")
                os.environ["DIFFUSERS_CACHE"] = str(outside_dir / "diffusers")
                fallback_root = configure_model_cache(app_home)
                self.assertEqual(fallback_root, app_home / ".model_cache")
                self.assertEqual(Path(os.environ["U2NET_HOME"]), app_home / ".model_cache" / "u2net")
                self.assertEqual(Path(os.environ["HF_HOME"]), app_home / ".model_cache" / "huggingface")
                self.assertEqual(
                    Path(os.environ["HF_HUB_CACHE"]),
                    app_home / ".model_cache" / "huggingface" / "hub",
                )
                self.assertEqual(
                    Path(os.environ["DIFFUSERS_CACHE"]),
                    app_home / ".model_cache" / "huggingface" / "diffusers",
                )
        finally:
            for k, v in prev_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            tempfile.tempdir = prev_tempdir


class TestGenerativeTools(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.work_dir = Path(self.tmp_dir.name) / "workspace"
        self.cache_dir = Path(self.tmp_dir.name) / "model_cache"
        self.gen_calls: List[dict[str, Any]] = []
        self.inpaint_calls: List[dict[str, Any]] = []

        def mock_generate(prompt: str, model_id: str, width: int, height: int, emit: Any) -> Image.Image:
            self.gen_calls.append({"prompt": prompt, "model_id": model_id, "width": width, "height": height})
            emit("generating", 60.0)
            base_color = (30, 140, 210) if model_id == "sd_turbo" else (190, 90, 60)
            # Return fixed 64x64 to verify pipeline resizes to exact requested dimensions when needed
            return Image.new("RGB", (64, 64), base_color)

        def mock_gen_inpaint(
            image: Image.Image,
            mask: Image.Image,
            prompt: str,
            model_id: str,
            emit: Any,
        ) -> Image.Image:
            self.inpaint_calls.append(
                {"size": image.size, "mask_size": mask.size, "prompt": prompt, "model_id": model_id}
            )
            emit("generating", 65.0)
            fill = (240, 200, 40) if model_id == "sd_15_inpaint" else (60, 220, 130)
            return Image.new("RGB", image.size, fill)

        self.pipeline = StudioPipeline(
            working_dir=self.work_dir,
            model_cache_dir=self.cache_dir,
            generate_runner=mock_generate,
            generative_inpaint_runner=mock_gen_inpaint,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def test_generative_tools_registered_in_supported_formats(self) -> None:
        self.assertIn("ai_edit", ALL_STUDIO_TOOLS)
        self.assertIn("image_extend", ALL_STUDIO_TOOLS)
        formats = self.pipeline.get_tool_supported_formats()
        self.assertIn("ai_edit", formats)
        self.assertIn("image_extend", formats)
        self.assertIn("png", formats["ai_edit"])
        self.assertIn("jpg", formats["image_extend"])

    def test_generate_image_validation_exact_dims_chaining_and_undo(self) -> None:
        with self.assertRaises(PipelineError) as empty_ctx:
            self.pipeline.generate_image("   ")
        self.assertIn("Prompt", str(empty_ctx.exception))

        with self.assertRaises(PipelineError):
            self.pipeline.generate_image("sunset", model_id="unknown_model")

        for bad_w in (32, 5000, True, "abc", 512.5):
            with self.assertRaises(PipelineError):
                self.pipeline.generate_image("sunset", width=bad_w, height=512)  # type: ignore[arg-type]

        # Generate using sd_15 with non-multiple-of-8 size to verify exact resize parity
        rec = self.pipeline.generate_image(
            "Cyberpunk neon street!!",
            model_id="sd_15",
            width=301,
            height=199,
            output_format="jpg",
        )
        self.assertTrue(rec.filename.startswith("gen-cyberpunk-neon-street-"))
        self.assertTrue(rec.filename.endswith(".jpg"))
        root_path = self.work_dir / rec.filename
        self.assertTrue(root_path.is_file())
        self.assertEqual((rec.width, rec.height), (301, 199))
        self.assertEqual(rec.version_count, 1)
        self.assertEqual(rec.active_version_id, "original")
        self.assertFalse(rec.has_outputs)
        self.assertTrue(rec.versions[0].is_original)
        self.assertTrue(self.pipeline.can_undo)

        listed = self.pipeline.list_files()
        self.assertEqual([f.filename for f in listed], [rec.filename])

        # Chain a subsequent edit onto the generated root original -> creates output/<stem>/v001
        edited = self.pipeline.process_file(rec.filename, "resize", {"width": 150, "height": 100, "keep_aspect": False})
        self.assertEqual(edited.active_version_id, "v001")
        self.assertEqual(edited.version_count, 2)
        self.assertTrue((self.work_dir / "output" / rec.stem / f"{rec.stem}-v001.jpg").is_file())

        # Undo top action removes v001 while preserving generated root original
        undo_v1 = self.pipeline.undo_last_action()
        self.assertEqual(undo_v1["undone_tool"], "resize")
        self.assertTrue(root_path.is_file())
        self.assertFalse((self.work_dir / "output" / rec.stem).exists())

        # Now generate second edit then test guard if generate_image were below an active output
        # Directly guard against undoing generated original while derived outputs exist on disk
        self.pipeline.process_file(rec.filename, "resize", {"width": 120, "height": 80, "keep_aspect": False})
        with self.pipeline._undo_lock:
            # Drop the resize UndoAction to simulate derived file still present when generate_image is top
            self.pipeline._undo_stack.pop()
        with self.assertRaises(PipelineError) as blocked_ctx:
            self.pipeline.undo_last_action()
        self.assertIn("derived versions", str(blocked_ctx.exception))
        self.assertTrue(root_path.is_file())

        # Remove derived version and undo generate_image -> removes physical root original file
        self.pipeline.delete_version(rec.filename, "v001")
        undo_gen = self.pipeline.undo_last_action()
        self.assertEqual(undo_gen["undone_tool"], "generate_image")
        self.assertEqual(undo_gen["removed"], [{"filename": rec.filename, "version_id": "original"}])
        self.assertFalse(root_path.exists())
        self.assertFalse((self.work_dir / "output" / rec.stem).exists())
        self.assertEqual(self.pipeline.list_files(), [])

    def test_worker_generate_opcode_emits_progress_and_returns_record(self) -> None:
        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)
        payload = pack_msgpack(
            {
                "prompt": "Alpine lake at dawn",
                "model_id": "sd_turbo",
                "width": 256,
                "height": 256,
                "output_format": "png",
                "job_id": "gen-job-1",
            }
        )
        worker.handle_generate(1, 77, payload, async_exec=False)

        progress_frames = [f for f in client.sent if f.opcode == "studio.process.progress"]
        stages = [_decode_envelope(f.payload)[0]["stage"] for f in progress_frames]
        self.assertEqual(stages[0], "preparing")
        self.assertIn("generating", stages)
        self.assertIn("saving", stages)
        self.assertEqual(stages[-1], "complete")

        ok_frame = client.sent[-1]
        self.assertEqual(ok_frame.opcode, "studio.generate.ok")
        self.assertEqual(ok_frame.correlation_id, 77)
        meta, thumb = _decode_envelope(ok_frame.payload)
        self.assertEqual(meta["job_id"], "gen-job-1")
        self.assertTrue(meta["can_undo"])
        self.assertEqual((meta["file"]["width"], meta["file"]["height"]), (256, 256))
        self.assertGreater(len(thumb), 0)

    def test_ai_edit_requires_mask_and_prompt_and_preserves_outside_pixels_and_alpha(self) -> None:
        # Build source RGBA image with custom non-uniform alpha & RGB
        src = Image.new("RGBA", (40, 30), (15, 35, 75, 255))
        for y in range(30):
            for x in range(40):
                alpha = 180 if x < 10 else 255
                src.putpixel((x, y), (10 + x, 20 + y, 100, alpha))
        src_buf = io.BytesIO()
        src.save(src_buf, format="PNG")
        (self.work_dir / "scene.png").write_bytes(src_buf.getvalue())

        # Empty mask rejected
        empty_mask_buf = io.BytesIO()
        Image.new("L", (40, 30), 0).save(empty_mask_buf, format="PNG")
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "scene.png",
                "ai_edit",
                {"prompt": "add sunglasses", "model_id": "sd_15_inpaint"},
                mask_bytes=empty_mask_buf.getvalue(),
            )
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "scene.png",
                "ai_edit",
                {"prompt": "add sunglasses", "model_id": "sd_15_inpaint"},
                mask_bytes=None,
            )

        # Non-empty mask
        mask = Image.new("L", (40, 30), 0)
        for y in range(10, 20):
            for x in range(15, 25):
                mask.putpixel((x, y), 255)
        mask_buf = io.BytesIO()
        mask.save(mask_buf, format="PNG")

        # Empty prompt rejected
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "scene.png",
                "ai_edit",
                {"prompt": "   ", "model_id": "sd_15_inpaint"},
                mask_bytes=mask_buf.getvalue(),
            )

        # Unknown model rejected
        with self.assertRaises(PipelineError):
            self.pipeline.process_file(
                "scene.png",
                "ai_edit",
                {"prompt": "golden hat", "model_id": "bad_model"},
                mask_bytes=mask_buf.getvalue(),
            )

        # Valid AI Edit via worker.handle_process with zero-copy mask payload
        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)
        meta_bytes = pack_msgpack(
            {
                "filenames": ["scene.png"],
                "tool": "ai_edit",
                "params": {"prompt": "bright green emerald", "model_id": "dreamshaper_8_inpaint"},
                "output_format": "png",
                "job_id": "edit-job-1",
                "has_mask": True,
                "mask_mime": "image/png",
            }
        )
        worker.handle_process(1, 88, meta_bytes + mask_buf.getvalue(), async_exec=False)
        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")

        out_path = self.work_dir / "output" / "scene" / "scene-v001.png"
        self.assertTrue(out_path.is_file())
        with Image.open(out_path) as out_im:
            self.assertEqual(out_im.size, (40, 30))
            self.assertEqual(out_im.mode, "RGBA")
            # Outside mask remains bit-for-bit identical including alpha
            self.assertEqual(out_im.getpixel((3, 5)), src.getpixel((3, 5)))
            self.assertEqual(out_im.getpixel((35, 25)), src.getpixel((35, 25)))
            # Inside mask gets mock dreamshaper_8_inpaint RGB (60, 220, 130) with preserved alpha 255
            self.assertEqual(out_im.getpixel((20, 15)), (60, 220, 130, 255))

    def test_image_extend_all_four_directions_and_optional_prompt(self) -> None:
        base = Image.new("RGBA", (32, 24), (50, 80, 110, 255))
        for y in range(24):
            for x in range(32):
                alpha = 128 if x == 0 and y == 0 else 255
                base.putpixel((x, y), ((x * 7) % 255, (y * 9) % 255, 140, alpha))
        buf = io.BytesIO()
        base.save(buf, format="PNG")
        (self.work_dir / "canvas.png").write_bytes(buf.getvalue())

        # Validation checks
        for bad_dir in ("diagonal", "", "top"):
            with self.assertRaises(PipelineError):
                self.pipeline.process_file(
                    "canvas.png",
                    "image_extend",
                    {"extend_direction": bad_dir, "extend_px": 32, "model_id": "sd_15_inpaint"},
                )
        for bad_px in (4, 4096, True, 32.5):
            with self.assertRaises(PipelineError):
                self.pipeline.process_file(
                    "canvas.png",
                    "image_extend",
                    {"extend_direction": "right", "extend_px": bad_px, "model_id": "sd_15_inpaint"},
                )

        expectations = {
            "left": ((48, 24), (16, 0), (4, 12)),
            "right": ((48, 24), (0, 0), (40, 12)),
            "up": ((32, 40), (0, 16), (16, 4)),
            "down": ((32, 40), (0, 0), (16, 32)),
        }
        for direction, (expected_size, (ox, oy), (ext_x, ext_y)) in expectations.items():
            # Select original before each direction so every test extends original 32x24
            self.pipeline.select_version("canvas.png", "original")
            rec = self.pipeline.process_file(
                "canvas.png",
                "image_extend",
                {
                    "extend_direction": direction,
                    "extend_px": 16,
                    "model_id": "sd_15_inpaint",
                    "prompt": None,  # Optional empty prompt allowed
                },
                output_format="png",
            )
            self.assertEqual((rec.output_width, rec.output_height), expected_size)
            out_path = self.work_dir / "output" / "canvas" / str(rec.output_filename)
            with Image.open(out_path) as out_im:
                self.assertEqual(out_im.size, expected_size)
                # Original pixels in anchor region stay unmodified
                self.assertEqual(out_im.getpixel((ox, oy)), base.getpixel((0, 0)))
                self.assertEqual(out_im.getpixel((ox + 15, oy + 12)), base.getpixel((15, 12)))
                # Extended strip gets generated pixels (240, 200, 40) from sd_15_inpaint mock with opaque alpha 255
                self.assertEqual(out_im.getpixel((ext_x, ext_y)), (240, 200, 40, 255))

        # Undo reverts the latest extension cleanly
        undo_res = self.pipeline.undo_last_action()
        self.assertEqual(undo_res["undone_tool"], "image_extend")


class TestUi012Improvements(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.work_dir = Path(self.tmp_dir.name) / "workspace"
        self.cache_dir = Path(self.tmp_dir.name) / "model_cache"
        self.pipeline = StudioPipeline(
            working_dir=self.work_dir,
            model_cache_dir=self.cache_dir,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    def test_cancel_job_aborts_batch_and_cleans_temps_partials_and_model_cache(self) -> None:
        started_second = threading.Event()

        def slow_spandrel(img: Image.Image, model_key: str, emit: Any) -> Image.Image:
            emit("processing", 50.0)
            # Simulate second file in-flight when user clicks Cancel
            if started_second.is_set():
                time.sleep(0.25)
            started_second.set()
            return img.resize((img.width * 2, img.height * 2), Image.Resampling.NEAREST)

        cancel_pipe = StudioPipeline(
            working_dir=Path(self.tmp_dir.name) / "cancel_ws",
            model_cache_dir=Path(self.tmp_dir.name) / "cancel_cache",
            spandrel_runner=slow_spandrel,
        )
        try:
            client = _FakeClient()
            worker = PhotoStudioWorker(client, pipeline=cancel_pipe)
            cancel_pipe.save_uploaded_file("first.png", _make_png_bytes(16, 16))
            cancel_pipe.save_uploaded_file("second.png", _make_png_bytes(16, 16))

            # Seed orphaned temp/partial files as if created during inference or model download
            tmp_work = cancel_pipe.working_dir / ".tmp_work_artifact.png"
            tmp_work.write_bytes(b"partial")
            (cancel_pipe.output_dir).mkdir(parents=True, exist_ok=True)
            tmp_out = cancel_pipe.output_dir / ".tmp_partial.png"
            tmp_out.write_bytes(b"partial")
            inc_model = cancel_pipe.model_cache_dir / "huggingface" / "download.incomplete"
            inc_model.parent.mkdir(parents=True, exist_ok=True)
            inc_model.write_bytes(b"incomplete weights")
            tmp_model = cancel_pipe.model_cache_dir / ".tmp_model.pth.part"
            tmp_model.write_bytes(b"part weights")

            batch_errors: List[BaseException] = []

            def _run_batch() -> None:
                try:
                    cancel_pipe.process_batch(
                        ["first.png", "second.png"],
                        "upscale",
                        {"scale": 2},
                        job_id="cancel-batch-1",
                    )
                except BaseException as exc:
                    batch_errors.append(exc)

            t = threading.Thread(target=_run_batch, daemon=True)
            t.start()
            self.assertTrue(started_second.wait(timeout=3.0))

            # Dispatch studio.cancel via worker
            worker.dispatch(
                _FakeFrame(
                    "studio.cancel",
                    pack_msgpack({"job_id": "cancel-batch-1"}),
                    correlation_id=501,
                )
            )
            self.assertEqual(client.sent[-1].opcode, "studio.cancel.ok")
            cancel_meta, _ = _decode_envelope(client.sent[-1].payload)
            self.assertTrue(cancel_meta["cancelled"])
            self.assertEqual(cancel_meta["job_ids"], ["cancel-batch-1"])

            t.join(timeout=5.0)
            self.assertFalse(t.is_alive())
            self.assertEqual(len(batch_errors), 1)
            self.assertIsInstance(batch_errors[0], JobCancelledError)

            # Rollback removed first.png's intermediate v001 and all temp/partial artifacts
            self.assertFalse((cancel_pipe.output_dir / "first").exists())
            self.assertFalse((cancel_pipe.output_dir / "second").exists())
            self.assertFalse(tmp_work.exists())
            self.assertFalse(tmp_out.exists())
            self.assertFalse(inc_model.exists())
            self.assertFalse(tmp_model.exists())
            self.assertFalse(cancel_pipe.can_undo)
        finally:
            cancel_pipe.close()

    def test_tool_scoped_undo_rejects_mismatched_tool_or_filename_without_popping(self) -> None:
        self.pipeline.save_uploaded_file("alpha.png", _make_png_bytes(32, 24))
        self.pipeline.save_uploaded_file("beta.png", _make_png_bytes(32, 24))

        self.pipeline.process_file("alpha.png", "resize", {"width": 16, "height": 12, "keep_aspect": False})
        self.assertEqual(self.pipeline.last_undo_meta, ("resize", ["alpha.png"]))

        # Mismatched tool does not pop undo stack
        with self.assertRaises(PipelineError):
            self.pipeline.undo_last_action(expected_tool="crop", expected_filename="alpha.png")
        self.assertEqual(self.pipeline.last_undo_meta, ("resize", ["alpha.png"]))

        # Mismatched filename does not pop undo stack
        with self.assertRaises(PipelineError):
            self.pipeline.undo_last_action(expected_tool="resize", expected_filename="beta.png")
        self.assertEqual(self.pipeline.last_undo_meta, ("resize", ["alpha.png"]))

        # Exact matching tool + filename via worker studio.undo succeeds
        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)
        worker.dispatch(
            _FakeFrame(
                "studio.undo",
                pack_msgpack({"tool": "resize", "filename": "alpha.png"}),
                correlation_id=601,
            )
        )
        self.assertEqual(client.sent[-1].opcode, "studio.undo.ok")
        meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(meta["undone_tool"], "resize")
        self.assertEqual(meta["removed"], [{"filename": "alpha.png", "version_id": "v001"}])
        self.assertFalse(meta["can_undo"])
        self.assertIsNone(meta["last_undo_tool"])
        self.assertEqual(meta["last_undo_filenames"], [])

    def test_disconnected_multi_region_mask_watermark_and_eraser(self) -> None:
        # 64x48 canvas with two spatially separated painted ROIs:
        # ROI 1 (top-left bright text-like box on medium-dark bg) & ROI 2 (bottom-right dark box on light bg)
        img = Image.new("RGBA", (64, 48), (60, 80, 110, 255))
        for y in range(48):
            for x in range(64):
                if x >= 32:
                    img.putpixel((x, y), (205, 210, 215, 255))
        # Mark in ROI 1: (6..14, 6..12)
        for y in range(7, 11):
            for x in range(7, 13):
                img.putpixel((x, y), (245, 245, 245, 255))
        # Disconnected mark in ROI 2: (48..56, 34..40)
        for y in range(35, 39):
            for x in range(49, 55):
                img.putpixel((x, y), (25, 25, 30, 255))

        img_buf = io.BytesIO()
        img.save(img_buf, format="PNG")
        (self.work_dir / "dual_roi.png").write_bytes(img_buf.getvalue())

        # Single combined mask containing two disconnected filled regions separated by wide clean gap
        mask = Image.new("L", (64, 48), 0)
        for y in range(5, 13):
            for x in range(5, 15):
                mask.putpixel((x, y), 255)
        for y in range(33, 41):
            for x in range(47, 57):
                mask.putpixel((x, y), 255)
        mask_buf = io.BytesIO()
        mask.save(mask_buf, format="PNG")

        # 1. _detect_watermark_mask captures BOTH disconnected ROI components independently
        detected = StudioPipeline._detect_watermark_mask(img, roi_mask=mask)
        roi1_hits = sum(
            1 for y in range(7, 11) for x in range(7, 13) if detected.getpixel((x, y)) > 0
        )
        roi2_hits = sum(
            1 for y in range(35, 39) for x in range(49, 55) if detected.getpixel((x, y)) > 0
        )
        self.assertGreater(roi1_hits, 0)
        self.assertGreater(roi2_hits, 0)
        self.assertEqual(detected.getpixel((30, 22)), 0)

        # 2. _tool_watermark_remover modifies BOTH disconnected marks and leaves gap/outside untouched
        rec_wm = self.pipeline.process_file(
            "dual_roi.png",
            "watermark_remover",
            mask_bytes=mask_buf.getvalue(),
            output_format="png",
        )
        wm_out = self.work_dir / "output" / "dual_roi" / str(rec_wm.output_filename)
        with Image.open(wm_out) as out_wm:
            self.assertNotEqual(out_wm.getpixel((10, 9)), img.getpixel((10, 9)))
            self.assertNotEqual(out_wm.getpixel((52, 37)), img.getpixel((52, 37)))
            self.assertEqual(out_wm.getpixel((30, 22)), img.getpixel((30, 22)))
            self.assertEqual(out_wm.getpixel((1, 1)), img.getpixel((1, 1)))

        # 3. _tool_magic_eraser on original image inpaints BOTH disconnected ROIs via harmonic fallback/multi-ROI
        self.pipeline.select_version("dual_roi.png", "original")
        rec_me = self.pipeline.process_file(
            "dual_roi.png",
            "magic_eraser",
            mask_bytes=mask_buf.getvalue(),
            output_format="png",
        )
        me_out = self.work_dir / "output" / "dual_roi" / str(rec_me.output_filename)
        with Image.open(me_out) as out_me:
            self.assertNotEqual(out_me.getpixel((10, 9)), img.getpixel((10, 9)))
            self.assertNotEqual(out_me.getpixel((52, 37)), img.getpixel((52, 37)))
            self.assertEqual(out_me.getpixel((30, 22)), img.getpixel((30, 22)))
            self.assertEqual(out_me.getpixel((1, 1)), img.getpixel((1, 1)))

    def test_disconnected_multi_region_mask_ai_edit(self) -> None:
        gen_pipe = StudioPipeline(
            working_dir=Path(self.tmp_dir.name) / "ai_ws",
            model_cache_dir=Path(self.tmp_dir.name) / "ai_cache",
            generative_inpaint_runner=lambda image, _m, _p, _mid, emit: Image.new(
                "RGB", image.size, (10, 230, 90)
            ),
        )
        try:
            src = Image.new("RGBA", (48, 36), (120, 40, 200, 255))
            src_buf = io.BytesIO()
            src.save(src_buf, format="PNG")
            gen_pipe.save_uploaded_file("multi_edit.png", src_buf.getvalue())

            mask = Image.new("L", (48, 36), 0)
            for y in range(4, 10):
                for x in range(4, 10):
                    mask.putpixel((x, y), 255)
            for y in range(26, 32):
                for x in range(38, 44):
                    mask.putpixel((x, y), 255)
            mask_buf = io.BytesIO()
            mask.save(mask_buf, format="PNG")

            rec = gen_pipe.process_file(
                "multi_edit.png",
                "ai_edit",
                {"prompt": "emerald accents", "model_id": "sd_15_inpaint"},
                mask_bytes=mask_buf.getvalue(),
                output_format="png",
            )
            out_path = gen_pipe.working_dir / "output" / "multi_edit" / str(rec.output_filename)
            with Image.open(out_path) as out_im:
                self.assertEqual(out_im.getpixel((6, 6)), (10, 230, 90, 255))
                self.assertEqual(out_im.getpixel((40, 28)), (10, 230, 90, 255))
                self.assertEqual(out_im.getpixel((24, 18)), (120, 40, 200, 255))
        finally:
            gen_pipe.close()


class TestDeviceDiagnosticsAndFallbackTelemetry(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.work_dir = Path(self.tmp_dir.name) / "ws_diag"
        self.cache_dir = Path(self.tmp_dir.name) / "cache_diag"
        self.pipeline = StudioPipeline(
            working_dir=self.work_dir,
            model_cache_dir=self.cache_dir,
        )

    def tearDown(self) -> None:
        self.pipeline.close()
        self.tmp_dir.cleanup()

    @staticmethod
    def _make_fake_ort(providers: list[str]) -> types.ModuleType:
        mod = types.ModuleType("onnxruntime")
        mod.get_available_providers = lambda: list(providers)  # type: ignore[attr-defined]
        return mod

    @staticmethod
    def _make_fake_torch(
        *,
        version: str = "2.15.0",
        cuda_ver: Optional[str] = None,
        cuda_avail: bool = False,
        device_count: int = 0,
        gpu_name: str = "NVIDIA GeForce RTX 3070 Laptop GPU",
        mps_avail: bool = False,
    ) -> types.ModuleType:
        mod = types.ModuleType("torch")
        mod.__version__ = version  # type: ignore[attr-defined]
        mod.version = types.SimpleNamespace(cuda=cuda_ver)  # type: ignore[attr-defined]
        mod.cuda = types.SimpleNamespace(  # type: ignore[attr-defined]
            is_available=lambda: cuda_avail,
            device_count=lambda: device_count,
            get_device_name=lambda _idx=0: gpu_name,
        )
        mod.backends = types.SimpleNamespace(  # type: ignore[attr-defined]
            mps=types.SimpleNamespace(is_available=lambda: mps_avail)
        )
        return mod

    def test_onnx_providers_priority_and_diagnostics(self) -> None:
        ort_all = self._make_fake_ort(
            [
                "CPUExecutionProvider",
                "CoreMLExecutionProvider",
                "DmlExecutionProvider",
                "CUDAExecutionProvider",
            ]
        )
        with patch.dict(sys.modules, {"onnxruntime": ort_all}):
            selected = get_onnx_providers()
            self.assertEqual(
                selected,
                [
                    "CUDAExecutionProvider",
                    "DmlExecutionProvider",
                    "CoreMLExecutionProvider",
                    "CPUExecutionProvider",
                ],
            )
            sel2, avail2, err2 = get_onnx_provider_diagnostics(log=True)
            self.assertEqual(sel2, selected)
            self.assertEqual(
                avail2,
                [
                    "CPUExecutionProvider",
                    "CoreMLExecutionProvider",
                    "DmlExecutionProvider",
                    "CUDAExecutionProvider",
                ],
            )
            self.assertIsNone(err2)

        ort_dml = self._make_fake_ort(["CPUExecutionProvider", "DmlExecutionProvider"])
        with patch.dict(sys.modules, {"onnxruntime": ort_dml}):
            self.assertEqual(
                get_onnx_providers(),
                ["DmlExecutionProvider", "CPUExecutionProvider"],
            )

        ort_empty = self._make_fake_ort([])
        with patch.dict(sys.modules, {"onnxruntime": ort_empty}):
            self.assertEqual(get_onnx_providers(), ["CPUExecutionProvider"])

        with patch.dict(sys.modules, {"onnxruntime": None}):
            sel_err, avail_err, err_msg = get_onnx_provider_diagnostics()
            self.assertEqual(sel_err, ["CPUExecutionProvider"])
            self.assertEqual(avail_err, [])
            self.assertIsNotNone(err_msg)

    def test_collect_device_diagnostics_variants(self) -> None:
        ort_cpu = self._make_fake_ort(["CPUExecutionProvider"])

        # 1. Windows + discrete RTX 3070 + PyPI CPU-only torch wheel
        torch_cpu = self._make_fake_torch(version="2.15.0", cuda_ver=None, cuda_avail=False)
        env_win_cpu = {
            "JETPACK_COMPUTE_BACKEND": "cuda",
            "JETPACK_GPU_NAME": "NVIDIA GeForce RTX 3070 Laptop GPU",
            "JETPACK_GPU_IS_DISCRETE": "true",
        }
        with patch.dict(os.environ, env_win_cpu, clear=False):
            with patch.dict(sys.modules, {"torch": torch_cpu, "onnxruntime": ort_cpu}):
                diag = collect_device_diagnostics(platform_override="win32")
                self.assertEqual(diag["accelerator"], "cpu")
                self.assertEqual(diag["torch_version"], "2.15.0")
                self.assertIsNone(diag["torch_cuda_version"])
                self.assertFalse(diag["cuda_available"])
                self.assertEqual(diag["gpu_name"], "NVIDIA GeForce RTX 3070 Laptop GPU")
                self.assertEqual(diag["jetpack_compute_backend"], "cuda")
                self.assertTrue(diag["jetpack_gpu_is_discrete"])
                self.assertIn("torch compiled without CUDA", diag["fallback_reason"] or "")

        # 2. CUDA wheel installed, but driver mismatch / cuda_available=False
        torch_mismatch = self._make_fake_torch(
            version="2.15.0+cu132",
            cuda_ver="13.2",
            cuda_avail=False,
            device_count=0,
        )
        with patch.dict(os.environ, env_win_cpu, clear=False):
            with patch.dict(sys.modules, {"torch": torch_mismatch, "onnxruntime": ort_cpu}):
                diag = collect_device_diagnostics(platform_override="win32")
                self.assertEqual(diag["accelerator"], "cpu")
                self.assertEqual(diag["torch_cuda_version"], "13.2")
                self.assertIn("CUDA driver/runtime unavailable", diag["fallback_reason"] or "")

        # 3. Active CUDA GPU on Windows with DirectML ONNX provider
        torch_cuda = self._make_fake_torch(
            version="2.15.0+cu132",
            cuda_ver="13.2",
            cuda_avail=True,
            device_count=1,
            gpu_name="NVIDIA GeForce RTX 3070 Laptop GPU",
        )
        ort_dml = self._make_fake_ort(["DmlExecutionProvider", "CPUExecutionProvider"])
        with patch.dict(os.environ, env_win_cpu, clear=False):
            with patch.dict(sys.modules, {"torch": torch_cuda, "onnxruntime": ort_dml}):
                diag = collect_device_diagnostics(platform_override="win32")
                self.assertEqual(diag["accelerator"], "cuda")
                self.assertTrue(diag["cuda_available"])
                self.assertEqual(diag["gpu_name"], "NVIDIA GeForce RTX 3070 Laptop GPU")
                self.assertEqual(
                    diag["onnx_selected_providers"],
                    ["DmlExecutionProvider", "CPUExecutionProvider"],
                )
                self.assertIsNone(diag["fallback_reason"])

        # 4. macOS with MPS unavailable reports MPS message rather than CUDA message
        env_mac = {
            "JETPACK_COMPUTE_BACKEND": "metal",
            "JETPACK_GPU_NAME": "Apple M1 Pro",
            "JETPACK_GPU_IS_DISCRETE": "false",
        }
        with patch.dict(os.environ, env_mac, clear=False):
            with patch.dict(sys.modules, {"torch": torch_cpu, "onnxruntime": ort_cpu}):
                diag = collect_device_diagnostics(platform_override="darwin")
                self.assertEqual(diag["accelerator"], "cpu")
                self.assertIn("MPS backend unavailable", diag["fallback_reason"] or "")

    def test_worker_startup_diagnostics_get_status_and_list_files(self) -> None:
        mock_diag = {
            "accelerator": "cpu",
            "torch_version": "2.15.0",
            "torch_cuda_version": None,
            "cuda_available": False,
            "mps_available": False,
            "gpu_name": "NVIDIA GeForce RTX 3070 Laptop GPU",
            "onnx_available_providers": ["DmlExecutionProvider", "CPUExecutionProvider"],
            "onnx_selected_providers": ["DmlExecutionProvider", "CPUExecutionProvider"],
            "jetpack_compute_backend": "cuda",
            "jetpack_gpu_name": "NVIDIA GeForce RTX 3070 Laptop GPU",
            "jetpack_gpu_is_discrete": True,
            "fallback_reason": "torch compiled without CUDA (CPU-only PyTorch wheel installed)",
        }
        with patch("pipeline.collect_device_diagnostics", return_value=mock_diag):
            self.pipeline._device_diagnostics = None
            client = _FakeClient()
            worker = PhotoStudioWorker(client, pipeline=self.pipeline)
            self.assertEqual(worker.device_diagnostics["accelerator"], "cpu")
            import contextlib

            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                worker.log_startup_diagnostics()
            log_text = buf.getvalue()
            self.assertIn("Device diagnostics:", log_text)
            self.assertIn("torch compiled without CUDA", log_text)

            worker.dispatch(_FakeFrame("studio.get_status", b"", correlation_id=701))
            self.assertEqual(client.sent[-1].opcode, "studio.get_status.ok")
            status_meta, _ = _decode_envelope(client.sent[-1].payload)
            self.assertEqual(status_meta["accelerator"], "cpu")
            self.assertEqual(
                status_meta["onnx_providers"],
                ["DmlExecutionProvider", "CPUExecutionProvider"],
            )
            self.assertEqual(
                status_meta["device_diagnostics"]["fallback_reason"],
                "torch compiled without CUDA (CPU-only PyTorch wheel installed)",
            )

            worker.dispatch(_FakeFrame("studio.list_files", b"", correlation_id=702))
            self.assertEqual(client.sent[-1].opcode, "studio.list_files.ok")
            list_meta, _ = _decode_envelope(client.sent[-1].payload)
            self.assertEqual(
                list_meta["device_diagnostics"]["gpu_name"],
                "NVIDIA GeForce RTX 3070 Laptop GPU",
            )

    def test_spandrel_oom_fallback_telemetry_and_monotonic_progress(self) -> None:
        self.pipeline.save_uploaded_file("sample.png", _make_png_bytes(16, 16))
        fake_weights = self.cache_dir / "spandrel" / "upscale_x2.pth"
        fake_weights.parent.mkdir(parents=True, exist_ok=True)
        fake_weights.write_bytes(b"weights")

        import torch as real_torch

        class _FakeSpandrelModel:
            scale = 2

            def eval(self) -> None:
                pass

            def __call__(self, tensor_in: Any) -> Any:
                b, c, h, w = tensor_in.shape
                return real_torch.full((b, c, h * 2, w * 2), 0.5, dtype=real_torch.float32)

        class _FakeModelLoader:
            def __init__(self, device: str = "cpu") -> None:
                self.device = device

            def load_from_file(self, _path: str) -> _FakeSpandrelModel:
                if self.device != "cpu":
                    raise RuntimeError("CUDA out of memory while allocating upscaler weights")
                return _FakeSpandrelModel()

        fake_spandrel = types.ModuleType("spandrel")
        fake_spandrel.ModelLoader = _FakeModelLoader  # type: ignore[attr-defined]

        # Ensure torch tensor .to("cuda") is handled gracefully if reached
        orig_to = real_torch.Tensor.to

        def _safe_to(tensor_self: Any, device: Any, *args: Any, **kwargs: Any) -> Any:
            if str(device) == "cuda" and not real_torch.cuda.is_available():
                return tensor_self
            return orig_to(tensor_self, device, *args, **kwargs)

        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)

        with patch.dict(sys.modules, {"spandrel": fake_spandrel}):
            with patch("pipeline.get_torch_device", return_value="cuda"):
                with patch("pipeline.StudioPipeline._download_model_if_needed", return_value=fake_weights):
                    with patch.object(real_torch.Tensor, "to", _safe_to):
                        payload = pack_msgpack(
                            {
                                "filenames": ["sample.png"],
                                "tool": "upscale",
                                "params": {"scale": 2},
                                "output_format": "png",
                                "job_id": "job-spandrel-oom",
                            }
                        )
                        worker.handle_process(1, 710, payload, async_exec=False)

        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")
        ok_meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(ok_meta["actual_device"], "cpu")
        self.assertIn("VRAM out-of-memory fallback", ok_meta["fallback_reason"] or "")

        progress_frames = [
            _decode_envelope(f.payload)[0]
            for f in client.sent
            if f.opcode == "studio.process.progress"
        ]
        self.assertTrue(len(progress_frames) >= 2)
        pcts = [float(p["percent"]) for p in progress_frames]
        self.assertEqual(pcts, sorted(pcts), "Progress must remain monotonic across GPU fallback")
        self.assertEqual(progress_frames[-1]["actual_device"], "cpu")
        self.assertIn("VRAM out-of-memory fallback", progress_frames[-1]["fallback_reason"] or "")

    def test_rembg_gpu_fallback_telemetry_and_non_ai_tool_telemetry(self) -> None:
        self.pipeline.save_uploaded_file("subject.png", _make_png_bytes(24, 24))

        # 1. Non-AI tool (resize) reports cpu with no fallback_reason
        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)
        resize_payload = pack_msgpack(
            {
                "filenames": ["subject.png"],
                "tool": "resize",
                "params": {"width": 16, "height": 16, "keep_aspect": False},
                "output_format": "png",
                "job_id": "job-resize-cpu",
            }
        )
        worker.handle_process(1, 720, resize_payload, async_exec=False)
        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")
        resize_meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(resize_meta["actual_device"], "cpu")
        self.assertIsNone(resize_meta["fallback_reason"])

        # 2. rembg session GPU failure falls back cleanly to CPUExecutionProvider with fallback_reason
        self.pipeline.select_version("subject.png", "original")
        fake_ort = self._make_fake_ort(["DmlExecutionProvider", "CPUExecutionProvider"])
        fake_rembg = types.ModuleType("rembg")

        def _fake_new_session(_name: str, providers: Optional[list[str]] = None) -> str:
            if providers and providers[0] != "CPUExecutionProvider":
                raise RuntimeError("DirectML device removed during session initialization")
            return "cpu-session"

        def _fake_remove(img: Image.Image, session: Any = None, only_mask: bool = False) -> Image.Image:
            if only_mask:
                return Image.new("L", img.size, 255)
            return img.convert("RGBA")

        fake_rembg.new_session = _fake_new_session  # type: ignore[attr-defined]
        fake_rembg.remove = _fake_remove  # type: ignore[attr-defined]

        client2 = _FakeClient()
        worker2 = PhotoStudioWorker(client2, pipeline=self.pipeline)
        with patch.dict(sys.modules, {"onnxruntime": fake_ort, "rembg": fake_rembg}):
            rembg_payload = pack_msgpack(
                {
                    "filenames": ["subject.png"],
                    "tool": "remove_bg",
                    "params": {"bg_mode": "transparent"},
                    "output_format": "png",
                    "job_id": "job-rembg-dml-fail",
                }
            )
            worker2.handle_process(1, 721, rembg_payload, async_exec=False)

        self.assertEqual(client2.sent[-1].opcode, "studio.process.ok")
        rembg_meta, _ = _decode_envelope(client2.sent[-1].payload)
        self.assertEqual(rembg_meta["actual_device"], "cpu")
        self.assertIn("DmlExecutionProvider", rembg_meta["fallback_reason"] or "")

    def test_diffusers_t2i_and_inpaint_gpu_fallback_telemetry(self) -> None:
        import torch as real_torch

        class _FakeDiffusersOut:
            def __init__(self, img: Image.Image) -> None:
                self.images = [img]

        class _FakeT2IPipe:
            def __init__(self, device: str = "cpu") -> None:
                self.device = device

            def to(self, dev: str) -> "_FakeT2IPipe":
                self.device = dev
                return self

            def enable_attention_slicing(self) -> None:
                pass

            def __call__(self, **_kwargs: Any) -> _FakeDiffusersOut:
                if self.device != "cpu":
                    raise RuntimeError("CUDA out of memory during UNet forward")
                return _FakeDiffusersOut(Image.new("RGB", (64, 64), (40, 120, 200)))

        class _FakeAutoT2ICls:
            @classmethod
            def from_pretrained(cls, *_args: Any, **_kwargs: Any) -> _FakeT2IPipe:
                return _FakeT2IPipe("cpu")

        class _FakeInpaintPipe:
            def __init__(self, device: str = "cpu") -> None:
                self.device = device

            def to(self, dev: str) -> "_FakeInpaintPipe":
                if dev != "cpu":
                    raise RuntimeError("CUDA driver mismatch while moving weights to GPU")
                self.device = dev
                return self

            def enable_attention_slicing(self) -> None:
                pass

            def __call__(self, **_kwargs: Any) -> _FakeDiffusersOut:
                return _FakeDiffusersOut(Image.new("RGB", (64, 64), (10, 200, 90)))

        class _FakeInpaintCls:
            @classmethod
            def from_pretrained(cls, *_args: Any, **_kwargs: Any) -> _FakeInpaintPipe:
                return _FakeInpaintPipe("cpu")

        fake_diffusers = types.ModuleType("diffusers")
        fake_diffusers.AutoPipelineForText2Image = _FakeAutoT2ICls  # type: ignore[attr-defined]
        fake_diffusers.StableDiffusionPipeline = _FakeAutoT2ICls  # type: ignore[attr-defined]
        fake_diffusers.StableDiffusionInpaintPipeline = _FakeInpaintCls  # type: ignore[attr-defined]
        fake_diffusers.DPMSolverMultistepScheduler = types.SimpleNamespace(  # type: ignore[attr-defined]
            from_config=lambda cfg: cfg
        )

        client = _FakeClient()
        worker = PhotoStudioWorker(client, pipeline=self.pipeline)

        with patch.dict(sys.modules, {"diffusers": fake_diffusers}):
            with patch("pipeline.get_torch_device", return_value="cuda"):
                with patch.object(real_torch.cuda, "is_available", return_value=False):
                    gen_payload = pack_msgpack(
                        {
                            "prompt": "mountains at sunrise",
                            "model_id": "sd_turbo",
                            "width": 64,
                            "height": 64,
                            "output_format": "png",
                            "job_id": "job-gen-oom",
                        }
                    )
                    worker.handle_generate(1, 730, gen_payload, async_exec=False)

                    self.assertEqual(client.sent[-1].opcode, "studio.generate.ok")
                    gen_meta, _ = _decode_envelope(client.sent[-1].payload)
                    self.assertEqual(gen_meta["actual_device"], "cpu")
                    self.assertIn("VRAM out-of-memory fallback", gen_meta["fallback_reason"] or "")

                    # Now test ai_edit GPU->CPU load fallback
                    gen_fname = gen_meta["file"]["filename"]
                    mask = Image.new("L", (64, 64), 0)
                    for y in range(10, 30):
                        for x in range(10, 30):
                            mask.putpixel((x, y), 255)
                    mask_buf = io.BytesIO()
                    mask.save(mask_buf, format="PNG")
                    edit_payload = (
                        pack_msgpack(
                            {
                                "filenames": [gen_fname],
                                "tool": "ai_edit",
                                "params": {"prompt": "add clouds", "model_id": "sd_15_inpaint"},
                                "output_format": "png",
                                "job_id": "job-inpaint-driver-fail",
                                "has_mask": True,
                                "mask_mime": "image/png",
                            }
                        )
                        + mask_buf.getvalue()
                    )
                    worker.handle_process(1, 731, edit_payload, async_exec=False)

        self.assertEqual(client.sent[-1].opcode, "studio.process.ok")
        edit_meta, _ = _decode_envelope(client.sent[-1].payload)
        self.assertEqual(edit_meta["actual_device"], "cpu")
        self.assertIn("CUDA/driver error", edit_meta["fallback_reason"] or "")


if __name__ == "__main__":
    unittest.main()
