"""Non-destructive AI & image processing pipeline for AI Photo Studio."""

from __future__ import annotations

import concurrent.futures
import gc
import io
import json
import math
import os
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import urllib.request
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from PIL import Image, ImageFilter, ImageOps

_HEIF_AVAILABLE = False
try:
    from pillow_heif import register_heif_opener as _register_heif_opener  # type: ignore

    _register_heif_opener()
    _HEIF_AVAILABLE = True
except Exception:
    _HEIF_AVAILABLE = False

try:
    from PIL import features as _pil_features

    _AVIF_AVAILABLE = bool(_pil_features.check("avif"))
except Exception:
    _AVIF_AVAILABLE = "AVIF" in getattr(Image, "SAVE", {})

SUPPORTED_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".avif",
        ".tiff",
        ".tif",
        ".gif",
        ".ico",
        ".bmp",
        ".heic",
        ".heif",
    }
)

OUTPUT_FORMAT_EXTENSIONS: Dict[str, str] = {
    "png": "png",
    "jpg": "jpg",
    "jpeg": "jpg",
    "webp": "webp",
    "avif": "avif",
    "tiff": "tiff",
    "tif": "tiff",
    "gif": "gif",
    "ico": "ico",
    "bmp": "bmp",
    "heic": "heic",
    "heif": "heif",
}

CANONICAL_FORMAT_ORDER: Tuple[str, ...] = (
    "png",
    "jpg",
    "webp",
    "avif",
    "tiff",
    "gif",
    "ico",
    "bmp",
    "heic",
    "heif",
)

ALPHA_CAPABLE_OUTPUT_FORMATS: frozenset[str] = frozenset(
    {"png", "webp", "avif", "tiff", "gif", "ico", "heic", "heif"}
)

BROWSER_UNSAFE_PREVIEW_EXTENSIONS: frozenset[str] = frozenset(
    {".tiff", ".tif", ".heic", ".heif"}
)

ALL_STUDIO_TOOLS: Tuple[str, ...] = (
    "upscale",
    "enhance",
    "remove_bg",
    "blur_bg",
    "crop",
    "resize",
    "convert",
    "magic_eraser",
    "watermark_remover",
    "color_correction",
    "presets",
    "ai_edit",
    "image_extend",
)

FORMAT_MIME_TYPES: Dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".tiff": "image/tiff",
    ".tif": "image/tiff",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".bmp": "image/bmp",
    ".heic": "image/heic",
    ".heif": "image/heif",
}

SPANDREL_MODEL_SPECS: Dict[str, Dict[str, str]] = {
    "upscale_x2": {
        "filename": "RealESRGAN_x2plus.pth",
        "url": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth",
    },
    "upscale_x4": {
        "filename": "RealESRGAN_x4plus.pth",
        "url": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth",
    },
    "enhance_1x": {
        "filename": "1x-ITF-SkinDiffDetail-Lite-v1.pth",
        "url": "https://huggingface.co/uwg/upscaler/resolve/main/ESRGAN/1x-ITF-SkinDiffDetail-Lite-v1.pth",
    },
}

INPAINT_MODEL_SPECS: Dict[str, Dict[str, str]] = {
    "lama": {
        "filename": "big-lama.pt",
        "url": "https://github.com/enesmsahin/simple-lama-inpainting/releases/download/v0.1.0/big-lama.pt",
    },
}

GENERATE_MODEL_SPECS: Dict[str, Dict[str, Any]] = {
    "sd_turbo": {
        "repo_id": "stabilityai/sd-turbo",
        "pipeline_type": "auto_t2i",
        "num_inference_steps": 4,
        "guidance_scale": 0.0,
    },
    "sd_15": {
        "repo_id": "sd-legacy/stable-diffusion-v1-5",
        "pipeline_type": "sd15_t2i",
        "num_inference_steps": 24,
        "guidance_scale": 7.5,
    },
}

INPAINT_GEN_MODEL_SPECS: Dict[str, Dict[str, Any]] = {
    "sd_15_inpaint": {
        "repo_id": "sd-legacy/stable-diffusion-inpainting",
        "pipeline_type": "sd15_inpaint",
        "num_inference_steps": 25,
        "guidance_scale": 7.5,
    },
    "dreamshaper_8_inpaint": {
        "repo_id": "Lykon/dreamshaper-8-inpainting",
        "pipeline_type": "sd15_inpaint",
        "num_inference_steps": 25,
        "guidance_scale": 7.5,
    },
}

EXTEND_DIRECTIONS: Tuple[str, ...] = ("left", "right", "up", "down")
GEN_MIN_DIM = 64
GEN_MAX_DIM = 4096
EXTEND_MIN_PX = 16
EXTEND_MAX_PX = 2048

HEX_COLOR_RE = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
VERSION_ID_RE = re.compile(r"^v(\d+)$", re.IGNORECASE)
THUMBNAIL_MAX_SIZE = (240, 240)
STUDIO_META_FILENAME = ".studio_meta.json"


class PipelineError(ValueError):
    """Domain error raised for invalid paths, formats, or processing options."""


class JobCancelledError(PipelineError):
    """Raised when an active processing or generation job is cooperatively cancelled."""


WORKER_MESSAGES: Dict[str, Dict[str, str]] = {
    "en": {
        "invalid_hex_color": "Invalid hex color '{raw}'. Expected '#RRGGBB'.",
        "filename_must_be_string": "Filename must be a string.",
        "filename_empty": "Filename must not be empty.",
        "filename_path_separators": "Invalid filename '{filename}': path separators are forbidden.",
        "filename_hidden_or_reserved": "Invalid filename '{filename}': hidden or reserved name.",
        "filename_invalid": "Invalid filename '{filename}'.",
        "unsupported_image_format": "Unsupported image format '{suffix}'. Allowed: {allowed}",
        "symlinks_forbidden": "Symlinks are forbidden: '{cleaned}'.",
        "path_traversal_file": "Path traversal rejected for '{filename}'.",
        "image_not_found": "Image '{cleaned}' not found in workspace.",
        "version_id_must_be_string": "version_id must be a string.",
        "invalid_version_id": "Invalid version_id '{version_id}'.",
        "invalid_file_stem": "Invalid file stem '{stem}'.",
        "path_traversal_stem": "Path traversal rejected for stem '{stem}'.",
        "uploaded_file_empty": "Uploaded file '{filename}' is empty.",
        "invalid_image_file": "File '{filename}' is not a valid image: {exc}",
        "version_not_found": "Version '{version_id}' not found for '{filename}'.",
        "original_cannot_be_deleted": "Original version cannot be deleted.",
        "nothing_to_undo": "Nothing to undo.",
        "no_processed_files_zip": "No processed files available in output/.",
        "unsupported_output_format": "Unsupported output format '{requested_format}'. Allowed: {allowed}.",
        "heic_unavailable": "HEIC/HEIF encoder is unavailable. Install 'pillow-heif' to export HEIC/HEIF images.",
        "avif_unavailable": "AVIF encoder is unavailable. Upgrade Pillow (>=11.3) to export AVIF images.",
        "mask_payload_empty": "Mask payload is empty.",
        "invalid_mask_image": "Invalid mask image: {exc}",
        "magic_eraser_requires_mask": "Magic Eraser requires an active non-empty mask.",
        "unsupported_upscale_scale": "Unsupported upscale scale '{scale}'. Expected 2 or 4.",
        "invalid_bg_mode": "Invalid bg_mode '{bg_mode}'. Expected 'transparent' or 'color'.",
        "invalid_blur_level": "Invalid blur level '{raw_level}'.",
        "crop_vals_incomplete": "crop_x, crop_y, crop_w, and crop_h must all be provided together.",
        "crop_coords_not_numbers": "Crop coordinates must be valid numbers.",
        "crop_coords_out_of_range": "Crop coordinates must lie inside [0, 1] with positive size.",
        "crop_region_empty": "Crop region must have positive width and height.",
        "invalid_crop_mode": "crop_mode must be 'keep_aspect', 'ratio', or 'custom'.",
        "width_positive": "Width must be a positive integer.",
        "height_positive": "Height must be a positive integer.",
        "invalid_fit_mode": "fit_mode must be 'contain', 'cover', or 'stretch'.",
        "resize_needs_dimension": "Provide at least one positive dimension (width or height) for resize.",
        "param_not_bool": "Parameter '{name}' must be numeric, not boolean.",
        "param_not_numeric": "Parameter '{name}' must be numeric, got '{raw}'.",
        "param_not_finite": "Parameter '{name}' must be finite.",
        "param_out_of_range": "Parameter '{name}' ({val}) must be within [{lo}, {hi}].",
        "preset_requires_id": "Preset tool requires a valid 'preset_id'.",
        "unknown_preset_id": "Unknown preset_id '{preset_id}'. Allowed: {allowed}",
        "preset_options_dict": "preset_options must be an object/dict.",
        "unknown_preset_options": "Unknown preset option(s) {unknown_keys} for preset '{preset_id}'.",
        "invalid_preset_option_val": "Invalid value '{raw_val}' for '{opt_key}'. Allowed: {constraint}",
        "unsupported_tool": "Unsupported tool '{tool}'.",
        "convert_requires_format": "Format conversion requires an explicit target format ({allowed}), not 'auto'.",
        "tool_unsupported_input": "Tool '{tool}' does not support '.{source_fmt}' input files. Convert the file first to a supported format: {supported}.",
        "no_files_to_process": "No files specified for processing.",
        "invalid_image_variant": "Invalid image variant '{variant}'.",
        "restore_missing_target": "Specify 'filename' or set 'restore_all=true'.",
        "unsupported_opcode": "Unsupported opcode '{opcode}'",
        "original_label": "Original",
        "prompt_required": "Prompt must not be empty.",
        "unknown_generative_model": "Unknown AI model '{model_id}'. Allowed: {allowed}",
        "invalid_gen_dimension": "Dimension '{name}' must be an integer between {lo} and {hi}.",
        "ai_edit_requires_mask": "AI Edit requires an active non-empty mask.",
        "invalid_extend_direction": "extend_direction must be one of {allowed}, got '{direction}'.",
        "invalid_extend_px": "extend_px must be an integer between {lo} and {hi}.",
        "undo_blocked_derived_versions": "Cannot undo generated original '{filename}' while derived versions exist. Undo or delete those versions first.",
        "diffusers_unavailable": "Local diffusers runtime is unavailable ({exc}).",
        "job_cancelled": "Processing cancelled.",
        "undo_tool_mismatch": "Latest action belongs to '{actual_tool}', not '{expected_tool}'.",
        "undo_filename_mismatch": "Latest action does not apply to '{filename}'.",
    },
    "uk": {
        "invalid_hex_color": "Некоректний hex-колір '{raw}'. Очікується '#RRGGBB'.",
        "filename_must_be_string": "Ім'я файлу має бути рядком.",
        "filename_empty": "Ім'я файлу не може бути порожнім.",
        "filename_path_separators": "Некоректне ім'я файлу '{filename}': розділювачі шляхів заборонені.",
        "filename_hidden_or_reserved": "Некоректне ім'я файлу '{filename}': приховане або зарезервоване ім'я.",
        "filename_invalid": "Некоректне ім'я файлу '{filename}'.",
        "unsupported_image_format": "Непідтримуваний формат зображення '{suffix}'. Дозволені: {allowed}",
        "symlinks_forbidden": "Симлінки заборонені: '{cleaned}'.",
        "path_traversal_file": "Вихід за межі робочої папки відхилено для '{filename}'.",
        "image_not_found": "Зображення '{cleaned}' не знайдено у робочій папці.",
        "version_id_must_be_string": "version_id має бути рядком.",
        "invalid_version_id": "Некоректний version_id '{version_id}'.",
        "invalid_file_stem": "Некоректна основа імені файлу '{stem}'.",
        "path_traversal_stem": "Вихід за межі робочої папки відхилено для '{stem}'.",
        "uploaded_file_empty": "Завантажений файл '{filename}' порожній.",
        "invalid_image_file": "Файл '{filename}' не є коректним зображенням: {exc}",
        "version_not_found": "Версію '{version_id}' не знайдено для '{filename}'.",
        "original_cannot_be_deleted": "Базовий оригінал не можна видалити.",
        "nothing_to_undo": "Немає дій для скасування.",
        "no_processed_files_zip": "У папці output/ немає оброблених файлів.",
        "unsupported_output_format": "Непідтримуваний вихідний формат '{requested_format}'. Дозволені: {allowed}.",
        "heic_unavailable": "Кодек HEIC/HEIF недоступний. Встановіть 'pillow-heif' для експорту HEIC/HEIF.",
        "avif_unavailable": "Кодек AVIF недоступний. Оновіть Pillow (>=11.3) для експорту AVIF.",
        "mask_payload_empty": "Дані маски порожні.",
        "invalid_mask_image": "Некоректне зображення маски: {exc}",
        "magic_eraser_requires_mask": "Magic Eraser потребує активної непорожньої маски.",
        "unsupported_upscale_scale": "Непідтримуваний масштаб збільшення '{scale}'. Очікується 2 або 4.",
        "invalid_bg_mode": "Некоректний режим фону '{bg_mode}'. Очікується 'transparent' або 'color'.",
        "invalid_blur_level": "Некоректний рівень розмиття '{raw_level}'.",
        "crop_vals_incomplete": "crop_x, crop_y, crop_w і crop_h мають передаватися разом.",
        "crop_coords_not_numbers": "Координати кадрування мають бути числами.",
        "crop_coords_out_of_range": "Координати кадрування мають бути в межах [0, 1] із додатним розміром.",
        "crop_region_empty": "Область кадрування повинна мати додатну ширину і висоту.",
        "invalid_crop_mode": "crop_mode має бути 'keep_aspect', 'ratio' або 'custom'.",
        "width_positive": "Ширина має бути додатним цілим числом.",
        "height_positive": "Висота має бути додатним цілим числом.",
        "invalid_fit_mode": "fit_mode має бути 'contain', 'cover' або 'stretch'.",
        "resize_needs_dimension": "Вкажіть принаймні один додатний розмір (ширину або висоту) для зміни розміру.",
        "param_not_bool": "Параметр '{name}' має бути числом, не булевим значенням.",
        "param_not_numeric": "Параметр '{name}' має бути числом, отримано '{raw}'.",
        "param_not_finite": "Параметр '{name}' має бути скінченним числом.",
        "param_out_of_range": "Параметр '{name}' ({val}) має бути в межах [{lo}, {hi}].",
        "preset_requires_id": "Інструмент пресетів потребує коректного 'preset_id'.",
        "unknown_preset_id": "Невідомий preset_id '{preset_id}'. Дозволені: {allowed}",
        "preset_options_dict": "preset_options має бути об'єктом/словником.",
        "unknown_preset_options": "Невідомі опції {unknown_keys} для пресета '{preset_id}'.",
        "invalid_preset_option_val": "Некоректне значення '{raw_val}' для '{opt_key}'. Дозволені: {constraint}",
        "unsupported_tool": "Непідтримуваний інструмент '{tool}'.",
        "convert_requires_format": "Конвертація формату потребує явного цільового формату ({allowed}), а не 'auto'.",
        "tool_unsupported_input": "Інструмент '{tool}' не підтримує вхідні файли '.{source_fmt}'. Спершу конвертуйте файл у підтримуваний формат: {supported}.",
        "no_files_to_process": "Не вказано жодного файлу для обробки.",
        "invalid_image_variant": "Некоректний варіант зображення '{variant}'.",
        "restore_missing_target": "Вкажіть 'filename' або встановіть 'restore_all=true'.",
        "unsupported_opcode": "Непідтримувана операція '{opcode}'",
        "original_label": "Оригінал",
        "prompt_required": "Промпт не може бути порожнім.",
        "unknown_generative_model": "Невідома ШІ-модель '{model_id}'. Дозволені: {allowed}",
        "invalid_gen_dimension": "Розмір '{name}' має бути цілим числом від {lo} до {hi}.",
        "ai_edit_requires_mask": "AI Edit потребує активної непорожньої маски.",
        "invalid_extend_direction": "extend_direction має бути одним із {allowed}, отримано '{direction}'.",
        "invalid_extend_px": "extend_px має бути цілим числом від {lo} до {hi}.",
        "undo_blocked_derived_versions": "Неможливо скасувати згенерований оригінал '{filename}', поки існують похідні версії. Спершу скасуйте або видаліть їх.",
        "diffusers_unavailable": "Локальне середовище diffusers недоступне ({exc}).",
        "job_cancelled": "Обробку скасовано.",
        "undo_tool_mismatch": "Остання дія належить '{actual_tool}', а не '{expected_tool}'.",
        "undo_filename_mismatch": "Остання дія не стосується '{filename}'.",
    },
}


def normalize_worker_language(raw: Optional[str]) -> str:
    """Normalizes a BCP-47/POSIX language tag to a supported worker catalog ('en' fallback)."""
    cleaned = (raw or "").strip().lower().replace("_", "-")
    if not cleaned:
        return "en"
    primary = cleaned.split("-", 1)[0].strip()
    return primary if primary in WORKER_MESSAGES else "en"


def localize_message(lang: str, key: str, **params: Any) -> str:
    """Formats a localized worker message with automatic English fallback."""
    norm = normalize_worker_language(lang)
    template = WORKER_MESSAGES.get(norm, {}).get(key) or WORKER_MESSAGES["en"][key]
    return template.format(**params)


@dataclass(frozen=True)
class StudioVersionRecord:
    version_id: str
    version_num: int
    label: str
    filename: str
    extension: str
    mime_type: str
    size_bytes: int
    width: int
    height: int
    modified_ms: int
    is_original: bool
    is_active_work: bool
    can_delete: bool
    dpi_x: Optional[float] = None
    dpi_y: Optional[float] = None
    color_mode: Optional[str] = None

    def to_metadata_dict(self) -> Dict[str, Any]:
        return {
            "version_id": self.version_id,
            "version_num": self.version_num,
            "label": self.label,
            "filename": self.filename,
            "extension": self.extension,
            "mime_type": self.mime_type,
            "size_bytes": self.size_bytes,
            "width": self.width,
            "height": self.height,
            "modified_ms": self.modified_ms,
            "is_original": self.is_original,
            "is_active_work": self.is_active_work,
            "can_delete": self.can_delete,
            "dpi_x": self.dpi_x,
            "dpi_y": self.dpi_y,
            "color_mode": self.color_mode,
        }


@dataclass(frozen=True)
class UndoItem:
    filename: str
    created_version_id: str
    created_path: Path
    previous_active_version_id: str
    is_new_original: bool = False


@dataclass(frozen=True)
class UndoAction:
    tool: str
    items: Tuple[UndoItem, ...]


@dataclass(frozen=True)
class StudioFileRecord:
    filename: str
    stem: str
    extension: str
    mime_type: str
    size_bytes: int
    width: int
    height: int
    modified_ms: int
    is_processed: bool
    output_filename: Optional[str]
    output_mime_type: Optional[str]
    output_size_bytes: Optional[int]
    output_width: Optional[int]
    output_height: Optional[int]
    thumbnail_bytes: bytes
    thumbnail_mime: str
    dpi_x: Optional[float] = None
    dpi_y: Optional[float] = None
    color_mode: Optional[str] = None
    source: str = "workspace"
    output_dpi_x: Optional[float] = None
    output_dpi_y: Optional[float] = None
    output_color_mode: Optional[str] = None
    active_version_id: str = "original"
    version_count: int = 1
    has_outputs: bool = False
    versions: Tuple[StudioVersionRecord, ...] = ()

    def to_metadata_dict(self, thumb_offset: int, thumb_length: int) -> Dict[str, Any]:
        return {
            "filename": self.filename,
            "stem": self.stem,
            "extension": self.extension,
            "mime_type": self.mime_type,
            "size_bytes": self.size_bytes,
            "width": self.width,
            "height": self.height,
            "modified_ms": self.modified_ms,
            "is_processed": self.is_processed,
            "output_filename": self.output_filename,
            "output_mime_type": self.output_mime_type,
            "output_size_bytes": self.output_size_bytes,
            "output_width": self.output_width,
            "output_height": self.output_height,
            "thumb_offset": thumb_offset,
            "thumb_length": thumb_length,
            "thumb_mime": self.thumbnail_mime,
            "dpi_x": self.dpi_x,
            "dpi_y": self.dpi_y,
            "color_mode": self.color_mode,
            "source": self.source,
            "output_dpi_x": self.output_dpi_x,
            "output_dpi_y": self.output_dpi_y,
            "output_color_mode": self.output_color_mode,
            "active_version_id": self.active_version_id,
            "version_count": self.version_count,
            "has_outputs": self.has_outputs,
            "versions": [v.to_metadata_dict() for v in self.versions],
        }


@dataclass
class _ExecutionTelemetry:
    job_id: Optional[str] = None
    actual_device: Optional[str] = None
    fallback_reason: Optional[str] = None
    fallback_triggered: bool = False
    last_pct: float = 0.0
    emit_progress: Optional[Callable[[str, float], None]] = None


def resolve_working_dir(working_dir: Optional[str | Path] = None) -> Path:
    """Resolves the isolated per-app storage directory (JETPACK_APP_HOME by default)."""
    if working_dir is not None:
        base = Path(working_dir)
    else:
        raw = (
            os.environ.get("JETPACK_APP_HOME")
            or os.environ.get("APP_HOME")
            or ""
        ).strip()
        base = Path(raw) if raw else (Path.cwd() / "app_home")
    base.mkdir(parents=True, exist_ok=True)
    (base / "output").mkdir(parents=True, exist_ok=True)
    return base.resolve()


def _is_within_dir(candidate: str | Path, allowed_roots: Iterable[Path]) -> bool:
    raw = str(candidate).strip()
    if not raw:
        return False
    try:
        expanded = Path(raw).expanduser()
        if not expanded.is_absolute():
            return False
        resolved_candidate = expanded.resolve()
    except OSError:
        return False
    for root in allowed_roots:
        try:
            resolved_root = root.expanduser().resolve()
            if resolved_candidate == resolved_root or resolved_candidate.is_relative_to(resolved_root):
                return True
        except OSError:
            continue
    return False


def _resolve_contained_cache_dir(
    env_var: str,
    default_dir: Path,
    allowed_roots: Tuple[Path, ...],
) -> Path:
    existing = (os.environ.get(env_var) or "").strip()
    target = Path(existing).expanduser() if existing and _is_within_dir(existing, allowed_roots) else default_dir
    target.mkdir(parents=True, exist_ok=True)
    os.environ[env_var] = str(target)
    return target


def configure_model_cache(
    working_dir: Path,
    model_cache_dir: Optional[str | Path] = None,
) -> Path:
    """Configures shared AI model, JIT, and temp directories inside JETPACK_MODEL_CACHE_DIR."""
    raw = (
        str(model_cache_dir)
        if model_cache_dir is not None
        else (os.environ.get("JETPACK_MODEL_CACHE_DIR") or "").strip()
    )
    cache_root = Path(raw).expanduser() if raw else (working_dir / ".model_cache")
    cache_root.mkdir(parents=True, exist_ok=True)
    allowed_roots = (cache_root, working_dir)

    spandrel_dir = cache_root / "spandrel"
    lama_dir = cache_root / "lama"
    spandrel_dir.mkdir(parents=True, exist_ok=True)
    lama_dir.mkdir(parents=True, exist_ok=True)

    os.environ["JETPACK_MODEL_CACHE_DIR"] = str(cache_root)
    hf_dir = _resolve_contained_cache_dir("HF_HOME", cache_root / "huggingface", allowed_roots)
    _resolve_contained_cache_dir("HF_HUB_CACHE", hf_dir / "hub", allowed_roots)
    _resolve_contained_cache_dir("DIFFUSERS_CACHE", hf_dir / "diffusers", allowed_roots)
    _resolve_contained_cache_dir("TORCH_HOME", cache_root / "torch", allowed_roots)
    u2net_target = _resolve_contained_cache_dir("U2NET_HOME", cache_root / "u2net", allowed_roots)
    _resolve_contained_cache_dir("REMBG_HOME", u2net_target, allowed_roots)
    _resolve_contained_cache_dir("NUMBA_CACHE_DIR", cache_root / "numba", allowed_roots)
    _resolve_contained_cache_dir("XDG_CACHE_HOME", cache_root / "xdg_cache", allowed_roots)
    _resolve_contained_cache_dir("XDG_DATA_HOME", cache_root / "xdg_data", allowed_roots)
    tmp_dir = _resolve_contained_cache_dir("TMPDIR", cache_root / "tmp", allowed_roots)
    _resolve_contained_cache_dir("TEMP", tmp_dir, allowed_roots)
    _resolve_contained_cache_dir("TMP", tmp_dir, allowed_roots)
    tempfile.tempdir = str(tmp_dir)
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

    try:
        import certifi  # type: ignore

        ca_bundle = certifi.where()
        if ca_bundle and os.path.isfile(ca_bundle):
            os.environ.setdefault("SSL_CERT_FILE", ca_bundle)
            os.environ.setdefault("REQUESTS_CA_BUNDLE", ca_bundle)
    except Exception:
        pass

    numba_cfg = sys.modules.get("numba.core.config")
    if numba_cfg is not None and hasattr(numba_cfg, "reload_config"):
        try:
            numba_cfg.reload_config()
        except Exception:
            pass

    return cache_root


def _build_ssl_context() -> ssl.SSLContext:
    """Builds an SSLContext using certifi's CA bundle inside the .venv when available."""
    try:
        import certifi  # type: ignore

        ca_bundle = certifi.where()
        if ca_bundle and os.path.isfile(ca_bundle):
            return ssl.create_default_context(cafile=ca_bundle)
    except Exception:
        pass
    return ssl.create_default_context()


ONNX_PROVIDER_PRIORITY: Tuple[str, ...] = (
    "CUDAExecutionProvider",
    "DmlExecutionProvider",
    "CoreMLExecutionProvider",
    "CPUExecutionProvider",
)
_LAST_LOGGED_ONNX_PROVIDERS: Optional[Tuple[Tuple[str, ...], Tuple[str, ...]]] = None


def _parse_optional_bool_env(name: str) -> Optional[bool]:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return None
    norm = raw.strip().lower()
    if norm in ("1", "true", "yes", "on"):
        return True
    if norm in ("0", "false", "no", "off"):
        return False
    return None


def get_torch_device() -> str:
    """Selects best available PyTorch accelerator: cuda -> mps -> cpu."""
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            return "cuda"
        mps_backend = getattr(torch.backends, "mps", None)
        if mps_backend is not None and mps_backend.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def get_onnx_provider_diagnostics(log: bool = False) -> Tuple[List[str], List[str], Optional[str]]:
    """Inspects available ONNX Runtime providers and selects GPU-first priority order."""
    global _LAST_LOGGED_ONNX_PROVIDERS
    try:
        import onnxruntime as ort  # type: ignore

        available = [str(p) for p in ort.get_available_providers()]
        avail_set = set(available)
        selected = [p for p in ONNX_PROVIDER_PRIORITY if p in avail_set]
        if not selected:
            selected = ["CPUExecutionProvider"]
        sig = (tuple(available), tuple(selected))
        if log or _LAST_LOGGED_ONNX_PROVIDERS != sig:
            _LAST_LOGGED_ONNX_PROVIDERS = sig
            print(
                f"[PhotoStudio] ONNX Runtime providers available={available}, selected={selected}",
                flush=True,
            )
        return selected, available, None
    except Exception as exc:
        if log:
            print(
                f"[PhotoStudio] ONNX Runtime provider probe failed ({exc}); using CPUExecutionProvider.",
                flush=True,
            )
        return ["CPUExecutionProvider"], [], str(exc)


def get_onnx_providers() -> List[str]:
    """Selects ONNX Runtime execution providers in GPU-first priority order."""
    selected, _, _ = get_onnx_provider_diagnostics()
    return selected


def collect_device_diagnostics(
    *,
    platform_override: Optional[str] = None,
) -> Dict[str, Any]:
    """Collects PyTorch/CUDA/MPS, ONNX Runtime, and JetPack GPU diagnostic metadata."""
    plat = (platform_override or sys.platform).lower()
    jp_backend_raw = os.environ.get("JETPACK_COMPUTE_BACKEND")
    jp_backend = jp_backend_raw.strip().lower() if jp_backend_raw and jp_backend_raw.strip() else None
    jp_gpu_name_raw = os.environ.get("JETPACK_GPU_NAME")
    jp_gpu_name = jp_gpu_name_raw.strip() if jp_gpu_name_raw and jp_gpu_name_raw.strip() else None
    jp_gpu_discrete = _parse_optional_bool_env("JETPACK_GPU_IS_DISCRETE")

    torch_version: Optional[str] = None
    torch_cuda_version: Optional[str] = None
    cuda_available = False
    mps_available = False
    gpu_name: Optional[str] = None
    torch_error: Optional[str] = None
    cuda_error: Optional[str] = None

    try:
        import torch  # type: ignore

        raw_ver = getattr(torch, "__version__", None)
        torch_version = str(raw_ver) if raw_ver else None
        ver_obj = getattr(torch, "version", None)
        raw_cuda = getattr(ver_obj, "cuda", None) if ver_obj is not None else None
        torch_cuda_version = str(raw_cuda) if raw_cuda else None

        try:
            cuda_available = bool(torch.cuda.is_available())
            if cuda_available:
                try:
                    gpu_name = str(torch.cuda.get_device_name(0))
                except Exception:
                    gpu_name = jp_gpu_name
        except Exception as exc:
            cuda_available = False
            cuda_error = str(exc)

        if not cuda_available and torch_cuda_version:
            try:
                cnt = torch.cuda.device_count()
                if cnt == 0 and cuda_error is None:
                    cuda_error = "no CUDA-capable GPU detected by driver"
            except Exception as exc:
                if cuda_error is None:
                    cuda_error = str(exc)

        try:
            mps_backend = getattr(getattr(torch, "backends", None), "mps", None)
            mps_available = bool(mps_backend is not None and mps_backend.is_available())
        except Exception:
            mps_available = False
    except Exception as exc:
        torch_error = str(exc)

    if cuda_available:
        accelerator = "cuda"
        if not gpu_name:
            gpu_name = jp_gpu_name
    elif mps_available:
        accelerator = "mps"
        if not gpu_name:
            gpu_name = jp_gpu_name or "Apple Silicon GPU (MPS)"
    else:
        accelerator = "cpu"
        if not gpu_name:
            gpu_name = jp_gpu_name

    onnx_selected, onnx_available, _onnx_error = get_onnx_provider_diagnostics(log=True)

    fallback_reason: Optional[str] = None
    if accelerator == "cpu":
        gpu_expected = (
            jp_backend in ("cuda", "metal", "mps", "rocm")
            or jp_gpu_discrete is True
            or (plat != "darwin" and jp_backend != "cpu")
        )
        if torch_error:
            fallback_reason = f"PyTorch unavailable: {torch_error}"
        elif torch_cuda_version is None:
            if gpu_expected:
                if plat == "darwin":
                    fallback_reason = "Apple Silicon MPS backend unavailable; running on CPU"
                else:
                    fallback_reason = "torch compiled without CUDA (CPU-only PyTorch wheel installed)"
        else:
            detail = f"; {cuda_error}" if cuda_error else ""
            fallback_reason = (
                f"CUDA driver/runtime unavailable or version mismatch "
                f"(torch CUDA {torch_cuda_version}, cuda_available=False{detail})"
            )

    return {
        "accelerator": accelerator,
        "torch_version": torch_version,
        "torch_cuda_version": torch_cuda_version,
        "cuda_available": cuda_available,
        "mps_available": mps_available,
        "gpu_name": gpu_name,
        "onnx_available_providers": onnx_available,
        "onnx_selected_providers": onnx_selected,
        "jetpack_compute_backend": jp_backend,
        "jetpack_gpu_name": jp_gpu_name,
        "jetpack_gpu_is_discrete": jp_gpu_discrete,
        "fallback_reason": fallback_reason,
    }


def parse_hex_color(raw: str, lang: str = "en") -> Tuple[int, int, int]:
    match = HEX_COLOR_RE.match((raw or "").strip())
    if not match:
        raise PipelineError(localize_message(lang, "invalid_hex_color", raw=raw))
    digits = match.group(1)
    if len(digits) == 3:
        digits = "".join(ch * 2 for ch in digits)
    return (
        int(digits[0:2], 16),
        int(digits[2:4], 16),
        int(digits[4:6], 16),
    )


def _has_meaningful_alpha(image: Image.Image) -> bool:
    if image.mode in ("RGBA", "LA", "PA"):
        extrema = image.getchannel("A").getextrema()
        return extrema[0] < 255
    if image.mode == "P" and "transparency" in image.info:
        rgba = image.convert("RGBA")
        extrema = rgba.getchannel("A").getextrema()
        return extrema[0] < 255
    return False


def normalize_format_name(ext_or_fmt: str) -> str:
    cleaned = (ext_or_fmt or "").strip().lower().lstrip(".")
    if cleaned == "jpeg":
        return "jpg"
    if cleaned == "tif":
        return "tiff"
    return cleaned


def _normalize_input_image(image: Image.Image) -> Image.Image:
    """Normalizes palette, legacy, CMYK, 1-bit, and 16-bit modes to RGB or RGBA."""
    saved_info = dict(getattr(image, "info", {}) or {})
    if image.mode in ("RGB", "RGBA"):
        return image

    if image.mode.startswith("I;16"):
        l_img = image.point(lambda i: i * (1.0 / 256.0)).convert("L")
        normalized = l_img.convert("RGB")
    elif image.mode in ("LA", "PA") or (image.mode == "P" and "transparency" in image.info):
        normalized = image.convert("RGBA")
    else:
        normalized = image.convert("RGB")

    for key in ("dpi", "exif", "icc_profile"):
        if key in saved_info and key not in normalized.info:
            normalized.info[key] = saved_info[key]
    return normalized


def _mime_for_extension(ext: str) -> str:
    return FORMAT_MIME_TYPES.get(ext.lower(), "application/octet-stream")


def _pil_save_format(ext: str) -> str:
    lowered = ext.lower().lstrip(".")
    if lowered in ("jpg", "jpeg"):
        return "JPEG"
    if lowered == "png":
        return "PNG"
    if lowered == "webp":
        return "WEBP"
    if lowered == "avif":
        return "AVIF"
    if lowered in ("tiff", "tif"):
        return "TIFF"
    if lowered == "gif":
        return "GIF"
    if lowered == "ico":
        return "ICO"
    if lowered == "bmp":
        return "BMP"
    if lowered in ("heic", "heif"):
        return "HEIF"
    return "PNG"


class StudioPipeline:
    """Manages non-destructive image storage, chaining, AI inference, and ZIP export."""

    def __init__(
        self,
        working_dir: Optional[str | Path] = None,
        model_cache_dir: Optional[str | Path] = None,
        max_cpu_workers: Optional[int] = None,
        spandrel_runner: Optional[Callable[[Image.Image, str, Callable[[str, float], None]], Image.Image]] = None,
        rembg_runner: Optional[Callable[[Image.Image, bool, Callable[[str, float], None]], Image.Image]] = None,
        inpaint_runner: Optional[
            Callable[[Image.Image, Image.Image, Callable[[str, float], None]], Image.Image]
        ] = None,
        folder_opener: Optional[Callable[[Path], None]] = None,
        tool_format_overrides: Optional[Dict[str, Iterable[str]]] = None,
        language: Optional[str] = None,
        generate_runner: Optional[
            Callable[[str, str, int, int, Callable[[str, float], None]], Image.Image]
        ] = None,
        generative_inpaint_runner: Optional[
            Callable[[Image.Image, Image.Image, str, str, Callable[[str, float], None]], Image.Image]
        ] = None,
    ) -> None:
        self.language = normalize_worker_language(language or os.environ.get("JETPACK_LANG"))
        self.working_dir = resolve_working_dir(working_dir)
        self.output_dir = self.working_dir / "output"
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self._prev_temp_env = {
            "TMPDIR": os.environ.get("TMPDIR"),
            "TEMP": os.environ.get("TEMP"),
            "TMP": os.environ.get("TMP"),
        }
        self._prev_tempfile_tempdir = tempfile.tempdir
        self.model_cache_dir = configure_model_cache(self.working_dir, model_cache_dir)

        self._gpu_semaphore = threading.Semaphore(1)
        self._model_lock = threading.Lock()
        self._version_lock = threading.RLock()
        self._undo_lock = threading.Lock()
        self._undo_stack: List[UndoAction] = []
        self._job_lock = threading.Lock()
        self._active_jobs: Dict[str, threading.Event] = {}
        self._cpu_pool = concurrent.futures.ThreadPoolExecutor(
            max_workers=max_cpu_workers or min(4, os.cpu_count() or 2),
            thread_name_prefix="studio-cpu",
        )
        self._spandrel_models: Dict[str, Any] = {}
        self._inpaint_models: Dict[str, Any] = {}
        self._diffusers_pipelines: Dict[str, Any] = {}
        self._rembg_session: Any = None
        self._rembg_providers: List[str] = []
        self._spandrel_runner = spandrel_runner
        self._rembg_runner = rembg_runner
        self._inpaint_runner = inpaint_runner
        self._generate_runner = generate_runner
        self._generative_inpaint_runner = generative_inpaint_runner
        self._folder_opener = folder_opener
        self._tool_format_overrides: Dict[str, Tuple[str, ...]] = {}
        if tool_format_overrides:
            for k, vals in tool_format_overrides.items():
                self._tool_format_overrides[k.strip().lower()] = tuple(
                    normalize_format_name(v) for v in vals
                )
        self._telemetry_lock = threading.Lock()
        self._job_telemetry: Dict[str, Tuple[Optional[str], Optional[str]]] = {}
        self._last_telemetry: Tuple[Optional[str], Optional[str]] = (None, None)
        self._tls = threading.local()
        self._device_diagnostics: Optional[Dict[str, Any]] = None

    def get_device_diagnostics(self, refresh: bool = False) -> Dict[str, Any]:
        """Returns cached or freshly probed PyTorch/ONNX/JetPack device diagnostics."""
        if refresh or self._device_diagnostics is None:
            self._device_diagnostics = collect_device_diagnostics()
        return dict(self._device_diagnostics)

    def _startup_cpu_reason(self) -> Optional[str]:
        diag = self.get_device_diagnostics(refresh=False)
        if diag.get("accelerator") != "cpu":
            diag = self.get_device_diagnostics(refresh=True)
        reason = diag.get("fallback_reason")
        return str(reason) if reason else None

    def _startup_onnx_cpu_reason(self) -> Optional[str]:
        diag = self.get_device_diagnostics(refresh=False)
        selected = diag.get("onnx_selected_providers") or []
        if selected and selected[0] != "CPUExecutionProvider":
            diag = self.get_device_diagnostics(refresh=True)
            selected = diag.get("onnx_selected_providers") or []
        if selected and selected[0] != "CPUExecutionProvider":
            return None
        plat = sys.platform.lower()
        jp_backend = str(diag.get("jetpack_compute_backend") or "").strip().lower()
        jp_discrete = diag.get("jetpack_gpu_is_discrete")
        if plat != "darwin" or jp_backend == "cuda" or jp_discrete is True:
            avail = diag.get("onnx_available_providers") or []
            return f"ONNX Runtime GPU provider unavailable (available: {avail or ['CPUExecutionProvider']})"
        return None

    @staticmethod
    def _classify_gpu_fallback_reason(source_device: str, exc: Exception, stage: str) -> str:
        detail = str(exc).strip() or type(exc).__name__
        lowered = detail.lower()
        exc_name = type(exc).__name__.lower()
        if "out of memory" in lowered or "oom" in exc_name or "outofmemory" in exc_name:
            return f"VRAM out-of-memory fallback from {source_device} ({stage}): {detail}"
        if "nan" in lowered or "blank" in lowered or "invalid" in lowered:
            return f"Invalid GPU frame on {source_device} ({stage}); fell back to CPU: {detail}"
        if "cuda" in lowered or "cudnn" in lowered or "driver" in lowered or "dll" in lowered:
            return f"CUDA/driver error on {source_device} ({stage}); fell back to CPU: {detail}"
        return f"GPU error on {source_device} ({stage}); fell back to CPU: {detail}"

    def _begin_job_telemetry(self, job_id: Optional[str]) -> Tuple[_ExecutionTelemetry, Any]:
        tel = _ExecutionTelemetry(job_id=job_id.strip() if job_id and job_id.strip() else None)
        prev = getattr(self._tls, "telemetry", None)
        self._tls.telemetry = tel
        if tel.job_id:
            with self._telemetry_lock:
                self._job_telemetry[tel.job_id] = (None, None)
        return tel, prev

    def _end_job_telemetry(self, tel: _ExecutionTelemetry, prev: Any) -> None:
        self._tls.telemetry = prev
        with self._telemetry_lock:
            self._last_telemetry = (tel.actual_device, tel.fallback_reason)
            if tel.job_id:
                self._job_telemetry[tel.job_id] = (tel.actual_device, tel.fallback_reason)

    def get_job_telemetry(self, job_id: Optional[str] = None) -> Tuple[Optional[str], Optional[str]]:
        if job_id and job_id.strip():
            with self._telemetry_lock:
                if job_id.strip() in self._job_telemetry:
                    return self._job_telemetry[job_id.strip()]
        with self._telemetry_lock:
            return self._last_telemetry

    def _wrap_monotonic_progress(
        self, emit_fn: Callable[[str, float], None]
    ) -> Callable[[str, float], None]:
        tel: Optional[_ExecutionTelemetry] = getattr(self._tls, "telemetry", None)
        local_last_pct = 0.0
        if tel is not None:
            tel.last_pct = 0.0

        def _wrapped(stage: str, pct: float) -> None:
            nonlocal local_last_pct
            val = float(pct)
            if val < local_last_pct:
                val = local_last_pct
            else:
                local_last_pct = val
            if tel is not None:
                tel.last_pct = local_last_pct
            emit_fn(stage, val)

        if tel is not None:
            tel.emit_progress = _wrapped
        return _wrapped

    def _record_execution_device(
        self,
        device: str,
        fallback_reason: Optional[str] = None,
        *,
        is_fallback: bool = False,
    ) -> None:
        tel: Optional[_ExecutionTelemetry] = getattr(self._tls, "telemetry", None)
        if tel is None:
            return
        if is_fallback:
            tel.actual_device = device
            tel.fallback_reason = fallback_reason
            tel.fallback_triggered = True
        elif not tel.fallback_triggered:
            tel.actual_device = device
            if fallback_reason is not None and not tel.fallback_reason:
                tel.fallback_reason = fallback_reason
        else:
            return

        with self._telemetry_lock:
            self._last_telemetry = (tel.actual_device, tel.fallback_reason)
            if tel.job_id:
                self._job_telemetry[tel.job_id] = (tel.actual_device, tel.fallback_reason)

        if is_fallback and tel.emit_progress is not None:
            tel.emit_progress("gpu_fallback", tel.last_pct)

    def _msg(self, key: str, **params: Any) -> str:
        return localize_message(self.language, key, **params)

    def get_tool_supported_formats(self) -> Dict[str, List[str]]:
        runtime_formats = [
            fmt
            for fmt in CANONICAL_FORMAT_ORDER
            if (fmt not in ("heic", "heif") or _HEIF_AVAILABLE)
            and (fmt != "avif" or _AVIF_AVAILABLE)
        ]
        result: Dict[str, List[str]] = {}
        for tool_name in ALL_STUDIO_TOOLS:
            if tool_name in self._tool_format_overrides:
                allowed_set = set(self._tool_format_overrides[tool_name])
                result[tool_name] = [f for f in runtime_formats if f in allowed_set]
            else:
                result[tool_name] = list(runtime_formats)
        return result

    @property
    def can_undo(self) -> bool:
        with self._undo_lock:
            return len(self._undo_stack) > 0

    @property
    def last_undo_meta(self) -> Tuple[Optional[str], List[str]]:
        with self._undo_lock:
            if not self._undo_stack:
                return None, []
            top = self._undo_stack[-1]
            seen: List[str] = []
            for item in top.items:
                if item.filename not in seen:
                    seen.append(item.filename)
            return top.tool, seen

    def register_job(self, job_id: Optional[str] = None) -> Tuple[str, threading.Event]:
        jid = (job_id or "").strip() or uuid.uuid4().hex
        with self._job_lock:
            ev = self._active_jobs.get(jid)
            if ev is None:
                ev = threading.Event()
                self._active_jobs[jid] = ev
            return jid, ev

    def cancel_job(self, job_id: Optional[str] = None) -> List[str]:
        with self._job_lock:
            if job_id is not None and job_id.strip():
                jid = job_id.strip()
                ev = self._active_jobs.get(jid)
                if ev is None:
                    return []
                ev.set()
                return [jid]
            cancelled: List[str] = []
            for jid, ev in self._active_jobs.items():
                ev.set()
                cancelled.append(jid)
            return cancelled

    def unregister_job(self, job_id: Optional[str]) -> None:
        if not job_id:
            return
        jid = job_id.strip()
        with self._job_lock:
            self._active_jobs.pop(jid, None)
        with self._telemetry_lock:
            self._job_telemetry.pop(jid, None)

    def _check_cancelled(self, cancel_event: Optional[threading.Event]) -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise JobCancelledError(self._msg("job_cancelled"))

    def _cleanup_model_cache_partials(self) -> int:
        """Removes temporary or incomplete model download files under model_cache_dir."""
        removed = 0
        if not self.model_cache_dir.is_dir():
            return 0
        try:
            for entry in list(self.model_cache_dir.rglob("*")):
                if entry.is_symlink() or not entry.is_file():
                    continue
                name = entry.name
                if (
                    name.startswith(".tmp_")
                    or name.endswith(".incomplete")
                    or name.endswith(".tmp")
                    or name.endswith(".part")
                ):
                    try:
                        entry.unlink(missing_ok=True)
                        removed += 1
                    except OSError:
                        pass
        except OSError:
            pass
        return removed

    def _cleanup_working_temp_files(self) -> int:
        """Removes orphaned .tmp_* artifacts in working_dir and output/ subfolders."""
        removed = 0
        for root in (self.working_dir, self.output_dir):
            if not root.is_dir():
                continue
            try:
                for entry in list(root.rglob(".tmp_*")):
                    if entry.is_symlink() or not entry.is_file():
                        continue
                    try:
                        entry.unlink(missing_ok=True)
                        removed += 1
                    except OSError:
                        pass
            except OSError:
                pass
        return removed

    def _rollback_cancelled_items(self, items: Iterable[UndoItem]) -> None:
        """Deletes any output files already created during a cancelled batch and restores active metadata."""
        item_list = list(items)
        if not item_list:
            return
        with self._version_lock:
            for item in item_list:
                try:
                    if item.created_path.exists():
                        item.created_path.unlink(missing_ok=True)
                except OSError:
                    pass
                stem = Path(item.filename).stem
                if item.is_new_original:
                    try:
                        self._cleanup_empty_version_dir(stem)
                    except PipelineError:
                        pass
                    continue
                try:
                    orig_path = self.validate_filename(item.filename, allow_missing=False)
                except PipelineError:
                    continue
                remaining = self._list_output_versions(orig_path.stem)
                if not remaining:
                    self._cleanup_empty_version_dir(orig_path.stem)
                else:
                    valid_ids = {vid for _, vid, _ in remaining}
                    if (
                        item.previous_active_version_id == "original"
                        or item.previous_active_version_id in valid_ids
                    ):
                        restored_active = item.previous_active_version_id
                    else:
                        restored_active = remaining[-1][1]
                    self._write_active_version_id(orig_path.stem, restored_active)

    def close(self) -> None:
        self._cpu_pool.shutdown(wait=False, cancel_futures=False)
        with self._model_lock:
            self._diffusers_pipelines.clear()
        for key, val in self._prev_temp_env.items():
            if val is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = val
        tempfile.tempdir = self._prev_tempfile_tempdir

    # --- Filename & Path Security ---

    def validate_filename(self, filename: str, *, allow_missing: bool = False) -> Path:
        """Validates a single image filename inside working_dir and blocks traversal."""
        if not isinstance(filename, str):
            raise PipelineError(self._msg("filename_must_be_string"))
        cleaned = filename.strip()
        if not cleaned or "\x00" in cleaned:
            raise PipelineError(self._msg("filename_empty"))
        if "/" in cleaned or "\\" in cleaned or ".." in cleaned:
            raise PipelineError(self._msg("filename_path_separators", filename=filename))
        if cleaned.startswith(".") or cleaned == "output":
            raise PipelineError(self._msg("filename_hidden_or_reserved", filename=filename))

        candidate = self.working_dir / cleaned
        if candidate.name != cleaned:
            raise PipelineError(self._msg("filename_invalid", filename=filename))
        if candidate.suffix.lower() not in SUPPORTED_EXTENSIONS:
            raise PipelineError(
                self._msg(
                    "unsupported_image_format",
                    suffix=candidate.suffix,
                    allowed=sorted(SUPPORTED_EXTENSIONS),
                )
            )
        if candidate.is_symlink():
            raise PipelineError(self._msg("symlinks_forbidden", cleaned=cleaned))

        resolved_parent = candidate.parent.resolve()
        if resolved_parent != self.working_dir:
            raise PipelineError(self._msg("path_traversal_file", filename=filename))

        if not allow_missing:
            if not candidate.exists() or not candidate.is_file():
                raise PipelineError(self._msg("image_not_found", cleaned=cleaned))
        return candidate

    @staticmethod
    def _format_version_id(version_num: int) -> str:
        return f"v{version_num:03d}"

    @staticmethod
    def _normalize_version_id(version_id: str, lang: str = "en") -> str:
        if not isinstance(version_id, str):
            raise PipelineError(localize_message(lang, "version_id_must_be_string"))
        cleaned = version_id.strip()
        if cleaned.lower() == "original":
            return "original"
        match = VERSION_ID_RE.match(cleaned)
        if not match:
            raise PipelineError(localize_message(lang, "invalid_version_id", version_id=version_id))
        num = int(match.group(1))
        if num <= 0:
            raise PipelineError(localize_message(lang, "invalid_version_id", version_id=version_id))
        return f"v{num:03d}"

    def _version_dir(self, stem: str) -> Path:
        if not stem or stem.startswith(".") or "/" in stem or "\\" in stem or ".." in stem:
            raise PipelineError(self._msg("invalid_file_stem", stem=stem))
        candidate = self.output_dir / stem
        if candidate.parent.resolve() != self.output_dir.resolve():
            raise PipelineError(self._msg("path_traversal_stem", stem=stem))
        return candidate

    def _meta_path(self, stem: str) -> Path:
        return self._version_dir(stem) / STUDIO_META_FILENAME

    def _list_output_versions(self, stem: str) -> List[Tuple[int, str, Path]]:
        """Returns sorted [(version_num, version_id, path), ...] from output/<stem>/."""
        vdir = self._version_dir(stem)
        if not vdir.is_dir() or vdir.is_symlink():
            return []
        pattern = re.compile(rf"^{re.escape(stem)}-v(\d+)(\.[^.]+)$")
        items: List[Tuple[int, str, Path]] = []
        for entry in vdir.iterdir():
            if entry.name.startswith(".") or entry.is_symlink() or not entry.is_file():
                continue
            if entry.suffix.lower() not in SUPPORTED_EXTENSIONS:
                continue
            m = pattern.match(entry.name)
            if not m:
                continue
            num = int(m.group(1))
            if num <= 0:
                continue
            items.append((num, self._format_version_id(num), entry))
        items.sort(key=lambda t: (t[0], t[2].name.lower()))
        return items

    def _read_active_version_id(
        self,
        stem: str,
        versions: Optional[List[Tuple[int, str, Path]]] = None,
    ) -> str:
        items = versions if versions is not None else self._list_output_versions(stem)
        if not items:
            return "original"

        valid_ids = {vid for _, vid, _ in items}
        meta_file = self._meta_path(stem)
        if meta_file.is_file() and not meta_file.is_symlink():
            try:
                data = json.loads(meta_file.read_text(encoding="utf-8"))
                raw_active = data.get("active_version_id") if isinstance(data, dict) else None
                if isinstance(raw_active, str):
                    norm = self._normalize_version_id(raw_active, lang=self.language)
                    if norm == "original" or norm in valid_ids:
                        return norm
            except Exception:
                pass
        return items[-1][1]

    def _write_active_version_id(self, stem: str, version_id: str) -> None:
        vdir = self._version_dir(stem)
        if not vdir.is_dir():
            if version_id == "original":
                return
            vdir.mkdir(parents=True, exist_ok=True)
        meta_file = self._meta_path(stem)
        tmp_meta = vdir / f".tmp_meta_{uuid.uuid4().hex}.json"
        try:
            tmp_meta.write_text(
                json.dumps({"active_version_id": version_id}, separators=(",", ":")),
                encoding="utf-8",
            )
            os.replace(tmp_meta, meta_file)
        finally:
            if tmp_meta.exists():
                tmp_meta.unlink(missing_ok=True)

    def _cleanup_empty_version_dir(self, stem: str) -> None:
        vdir = self._version_dir(stem)
        if not vdir.is_dir() or vdir.is_symlink():
            return
        if self._list_output_versions(stem):
            return
        meta_file = self._meta_path(stem)
        if meta_file.exists():
            meta_file.unlink(missing_ok=True)
        for leftover in list(vdir.iterdir()):
            if leftover.name.startswith(".tmp_"):
                leftover.unlink(missing_ok=True)
        try:
            vdir.rmdir()
        except OSError:
            pass

    def _find_output_files_for_stem(self, stem: str) -> List[Path]:
        return [path for _, _, path in self._list_output_versions(stem)]

    def find_output_file(self, stem: str) -> Optional[Path]:
        items = self._list_output_versions(stem)
        if not items:
            return None
        active_id = self._read_active_version_id(stem, items)
        if active_id == "original":
            return None
        for _, vid, path in items:
            if vid == active_id:
                return path
        return items[-1][2]

    def resolve_active_source(self, filename: str) -> Tuple[Path, Path, bool]:
        """Returns (original_path, active_source_path, is_chained_from_output)."""
        orig_path = self.validate_filename(filename, allow_missing=False)
        existing_output = self.find_output_file(orig_path.stem)
        if existing_output is not None:
            return orig_path, existing_output, True
        return orig_path, orig_path, False

    # --- Workspace Operations ---

    @staticmethod
    def _extract_image_meta(im: Image.Image) -> Tuple[Optional[float], Optional[float], Optional[str]]:
        color_mode = str(im.mode) if getattr(im, "mode", None) else None
        raw_dpi = im.info.get("dpi") if isinstance(getattr(im, "info", None), dict) else None
        dpi_x: Optional[float] = None
        dpi_y: Optional[float] = None
        if isinstance(raw_dpi, (tuple, list)) and len(raw_dpi) >= 2:
            try:
                x_val = float(raw_dpi[0])
                y_val = float(raw_dpi[1])
                if x_val > 0 and y_val > 0:
                    dpi_x = round(x_val, 1)
                    dpi_y = round(y_val, 1)
            except (TypeError, ValueError):
                pass
        elif isinstance(raw_dpi, (int, float)) and float(raw_dpi) > 0:
            dpi_x = round(float(raw_dpi), 1)
            dpi_y = dpi_x
        return dpi_x, dpi_y, color_mode

    def _build_file_record(self, orig_path: Path) -> StudioFileRecord:
        stat = orig_path.stat()
        with Image.open(orig_path) as im:
            orig_w, orig_h = im.size
            orig_dpi_x, orig_dpi_y, orig_color_mode = self._extract_image_meta(im)

        with self._version_lock:
            output_items = self._list_output_versions(orig_path.stem)
            active_id = self._read_active_version_id(orig_path.stem, output_items)

        versions: List[StudioVersionRecord] = [
            StudioVersionRecord(
                version_id="original",
                version_num=0,
                label=self._msg("original_label"),
                filename=orig_path.name,
                extension=orig_path.suffix.lower().lstrip("."),
                mime_type=_mime_for_extension(orig_path.suffix),
                size_bytes=stat.st_size,
                width=orig_w,
                height=orig_h,
                modified_ms=int(stat.st_mtime * 1000),
                is_original=True,
                is_active_work=(active_id == "original"),
                can_delete=False,
                dpi_x=orig_dpi_x,
                dpi_y=orig_dpi_y,
                color_mode=orig_color_mode,
            )
        ]

        active_output_path: Optional[Path] = None
        active_output_rec: Optional[StudioVersionRecord] = None
        for num, vid, vpath in output_items:
            vstat = vpath.stat()
            with Image.open(vpath) as vim:
                vw, vh = vim.size
                vdpi_x, vdpi_y, vcolor_mode = self._extract_image_meta(vim)
            is_act = active_id == vid
            vrec = StudioVersionRecord(
                version_id=vid,
                version_num=num,
                label=vid,
                filename=vpath.name,
                extension=vpath.suffix.lower().lstrip("."),
                mime_type=_mime_for_extension(vpath.suffix),
                size_bytes=vstat.st_size,
                width=vw,
                height=vh,
                modified_ms=int(vstat.st_mtime * 1000),
                is_original=False,
                is_active_work=is_act,
                can_delete=True,
                dpi_x=vdpi_x,
                dpi_y=vdpi_y,
                color_mode=vcolor_mode,
            )
            versions.append(vrec)
            if is_act:
                active_output_path = vpath
                active_output_rec = vrec

        is_processed = active_output_rec is not None
        preview_path = active_output_path if active_output_path is not None else orig_path
        thumb_bytes, thumb_mime = self._create_thumbnail(preview_path)

        return StudioFileRecord(
            filename=orig_path.name,
            stem=orig_path.stem,
            extension=orig_path.suffix.lower().lstrip("."),
            mime_type=_mime_for_extension(orig_path.suffix),
            size_bytes=stat.st_size,
            width=orig_w,
            height=orig_h,
            modified_ms=int(stat.st_mtime * 1000),
            is_processed=is_processed,
            output_filename=active_output_rec.filename if active_output_rec else None,
            output_mime_type=active_output_rec.mime_type if active_output_rec else None,
            output_size_bytes=active_output_rec.size_bytes if active_output_rec else None,
            output_width=active_output_rec.width if active_output_rec else None,
            output_height=active_output_rec.height if active_output_rec else None,
            thumbnail_bytes=thumb_bytes,
            thumbnail_mime=thumb_mime,
            dpi_x=orig_dpi_x,
            dpi_y=orig_dpi_y,
            color_mode=orig_color_mode,
            source="workspace",
            output_dpi_x=active_output_rec.dpi_x if active_output_rec else None,
            output_dpi_y=active_output_rec.dpi_y if active_output_rec else None,
            output_color_mode=active_output_rec.color_mode if active_output_rec else None,
            active_version_id=active_id,
            version_count=len(versions),
            has_outputs=len(output_items) > 0,
            versions=tuple(versions),
        )

    def _create_thumbnail(self, image_path: Path) -> Tuple[bytes, str]:
        with Image.open(image_path) as raw_im:
            im = ImageOps.exif_transpose(raw_im)
            im = _normalize_input_image(im)
            im.thumbnail(THUMBNAIL_MAX_SIZE, Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, format="WEBP", quality=82, method=4)
            return buf.getvalue(), "image/webp"

    def get_version_thumbnails(self, filename: str) -> List[Tuple[str, bytes, str]]:
        """Generates WebP thumbnails for original and all saved intermediate versions."""
        orig_path = self.validate_filename(filename, allow_missing=False)
        with self._version_lock:
            output_items = self._list_output_versions(orig_path.stem)
        targets: List[Tuple[str, Path]] = [("original", orig_path)]
        targets.extend((vid, path) for _, vid, path in output_items)
        results: List[Tuple[str, bytes, str]] = []
        for vid, path in targets:
            thumb_bytes, thumb_mime = self._create_thumbnail(path)
            results.append((vid, thumb_bytes, thumb_mime))
        return results

    def list_files(self) -> List[StudioFileRecord]:
        """Scans working_dir for supported images only, ignoring output/, hidden, and non-image files."""
        candidates: List[Path] = []
        for entry in sorted(self.working_dir.iterdir(), key=lambda p: p.name.lower()):
            if entry.name == "output" or entry.name.startswith("."):
                continue
            if entry.is_symlink() or not entry.is_file():
                continue
            if entry.suffix.lower() not in SUPPORTED_EXTENSIONS:
                continue
            candidates.append(entry)

        if not candidates:
            return []

        futures = [self._cpu_pool.submit(self._build_file_record, p) for p in candidates]
        records: List[StudioFileRecord] = []
        for path, fut in zip(candidates, futures):
            try:
                records.append(fut.result())
            except Exception as exc:
                # Skip corrupt/unreadable image files without failing the entire listing
                print(f"[PhotoStudio] Skipping unreadable image '{path.name}': {exc}", flush=True)
        return records

    def save_uploaded_file(
        self,
        filename: str,
        raw_bytes: bytes | memoryview,
        *,
        overwrite: bool = True,
    ) -> StudioFileRecord:
        """Validates raw image bytes and stores them safely inside working_dir."""
        target = self.validate_filename(filename, allow_missing=True)
        if target.exists() and not overwrite:
            # Disambiguate stem if overwrite is disabled
            counter = 1
            while True:
                candidate = self.validate_filename(
                    f"{target.stem}_{counter}{target.suffix.lower()}",
                    allow_missing=True,
                )
                if not candidate.exists():
                    target = candidate
                    break
                counter += 1

        raw_buf = bytes(raw_bytes)
        if not raw_buf:
            raise PipelineError(self._msg("uploaded_file_empty", filename=filename))

        # Validate that payload is a decodable image using Pillow before writing
        try:
            with Image.open(io.BytesIO(raw_buf)) as im:
                im.verify()
        except Exception as exc:
            raise PipelineError(self._msg("invalid_image_file", filename=filename, exc=exc)) from exc

        tmp_path = self.working_dir / f".upload_{uuid.uuid4().hex}{target.suffix.lower()}"
        try:
            tmp_path.write_bytes(raw_buf)
            os.replace(tmp_path, target)
        finally:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)

        return self._build_file_record(target)

    def count_total_output_versions(self) -> int:
        if not self.output_dir.is_dir():
            return 0
        total = 0
        with self._version_lock:
            for subdir in self.output_dir.iterdir():
                if subdir.name.startswith(".") or subdir.is_symlink() or not subdir.is_dir():
                    continue
                total += len(self._list_output_versions(subdir.name))
        return total

    def get_output_summary(self) -> Tuple[int, int]:
        """Returns (files_with_outputs_count, total_output_versions) without decoding images."""
        processed_files = 0
        total_versions = 0
        with self._version_lock:
            for entry in self.working_dir.iterdir():
                if entry.name == "output" or entry.name.startswith("."):
                    continue
                if entry.is_symlink() or not entry.is_file():
                    continue
                if entry.suffix.lower() not in SUPPORTED_EXTENSIONS:
                    continue
                cnt = len(self._list_output_versions(entry.stem))
                if cnt > 0:
                    processed_files += 1
                    total_versions += cnt
        return processed_files, total_versions

    @staticmethod
    def _transcode_preview_bytes(image_path: Path) -> Tuple[bytes, str]:
        with Image.open(image_path) as raw_im:
            im = ImageOps.exif_transpose(raw_im)
            im = _normalize_input_image(im)
            if im.mode == "RGBA" and not _has_meaningful_alpha(im):
                im = im.convert("RGB")
            buf = io.BytesIO()
            im.save(buf, format="PNG", optimize=True)
            return buf.getvalue(), "image/png"

    def get_image_bytes(
        self,
        filename: str,
        variant: str = "both",
        version_id: Optional[str] = None,
        *,
        for_download: bool = False,
    ) -> Dict[str, Any]:
        """Reads raw original and/or specific processed version bytes without modifying files.

        When ``for_download`` is False, formats that Chromium/WebView cannot natively display
        (TIFF, HEIC, HEIF) are transcoded in-memory to PNG with EXIF orientation applied.
        """
        orig_path = self.validate_filename(filename, allow_missing=False)
        with self._version_lock:
            output_items = self._list_output_versions(orig_path.stem)
            output_path: Optional[Path] = None
            output_vid: Optional[str] = None
            if version_id is not None and version_id.strip() != "":
                norm_vid = self._normalize_version_id(version_id, lang=self.language)
                if norm_vid != "original":
                    match = next(((vid, p) for _, vid, p in output_items if vid == norm_vid), None)
                    if match is None:
                        raise PipelineError(
                            self._msg("version_not_found", version_id=norm_vid, filename=orig_path.name)
                        )
                    output_vid, output_path = match
            else:
                active_id = self._read_active_version_id(orig_path.stem, output_items)
                if active_id != "original" and output_items:
                    match = next(((vid, p) for _, vid, p in output_items if vid == active_id), None)
                    if match is None:
                        output_vid, output_path = output_items[-1][1], output_items[-1][2]
                    else:
                        output_vid, output_path = match

        orig_bytes = b""
        orig_mime = _mime_for_extension(orig_path.suffix)
        out_bytes = b""
        out_mime: Optional[str] = None
        out_name: Optional[str] = None

        if variant in ("original", "both"):
            if not for_download and orig_path.suffix.lower() in BROWSER_UNSAFE_PREVIEW_EXTENSIONS:
                orig_bytes, orig_mime = self._transcode_preview_bytes(orig_path)
            else:
                orig_bytes = orig_path.read_bytes()
        if variant in ("output", "both") and output_path is not None and output_path.is_file():
            out_name = output_path.name
            if not for_download and output_path.suffix.lower() in BROWSER_UNSAFE_PREVIEW_EXTENSIONS:
                out_bytes, out_mime = self._transcode_preview_bytes(output_path)
            else:
                out_bytes = output_path.read_bytes()
                out_mime = _mime_for_extension(output_path.suffix)

        return {
            "filename": orig_path.name,
            "is_processed": output_path is not None,
            "output_version_id": output_vid,
            "original_mime": orig_mime,
            "original_bytes": orig_bytes,
            "output_filename": out_name,
            "output_mime": out_mime,
            "output_bytes": out_bytes,
        }

    def select_version(self, filename: str, version_id: str) -> StudioFileRecord:
        """Persists the active working version ('original' or 'vNNN') without deleting history."""
        orig_path = self.validate_filename(filename, allow_missing=False)
        norm_vid = self._normalize_version_id(version_id, lang=self.language)
        with self._version_lock:
            output_items = self._list_output_versions(orig_path.stem)
            if norm_vid != "original":
                valid_ids = {vid for _, vid, _ in output_items}
                if norm_vid not in valid_ids:
                    raise PipelineError(
                        self._msg("version_not_found", version_id=norm_vid, filename=orig_path.name)
                    )
            self._write_active_version_id(orig_path.stem, norm_vid)
        return self._build_file_record(orig_path)

    def _prune_undo_stack(
        self,
        *,
        filename: Optional[str] = None,
        version_id: Optional[str] = None,
    ) -> None:
        with self._undo_lock:
            if filename is None:
                self._undo_stack.clear()
                return
            next_stack: List[UndoAction] = []
            for action in self._undo_stack:
                kept_items = tuple(
                    item
                    for item in action.items
                    if not (
                        item.filename == filename
                        and (version_id is None or item.created_version_id == version_id)
                    )
                )
                if kept_items:
                    next_stack.append(UndoAction(tool=action.tool, items=kept_items))
            self._undo_stack = next_stack

    def delete_version(self, filename: str, version_id: str) -> StudioFileRecord:
        """Deletes a specific intermediate version file and safely updates active fallback."""
        orig_path = self.validate_filename(filename, allow_missing=False)
        norm_vid = self._normalize_version_id(version_id, lang=self.language)
        if norm_vid == "original":
            raise PipelineError(self._msg("original_cannot_be_deleted"))

        with self._version_lock:
            output_items = self._list_output_versions(orig_path.stem)
            prev_active_id = self._read_active_version_id(orig_path.stem, output_items)
            target_entry = next(
                ((num, vid, path) for num, vid, path in output_items if vid == norm_vid),
                None,
            )
            if target_entry is None:
                raise PipelineError(
                    self._msg("version_not_found", version_id=norm_vid, filename=orig_path.name)
                )

            deleted_num, _vid, target_path = target_entry
            target_path.unlink(missing_ok=True)
            self._prune_undo_stack(filename=orig_path.name, version_id=norm_vid)

            remaining = self._list_output_versions(orig_path.stem)
            if not remaining:
                self._cleanup_empty_version_dir(orig_path.stem)
            elif prev_active_id == norm_vid:
                smaller = [(num, vid) for num, vid, _ in remaining if num < deleted_num]
                new_active = smaller[-1][1] if smaller else remaining[-1][1]
                self._write_active_version_id(orig_path.stem, new_active)

        return self._build_file_record(orig_path)

    def undo_last_action(
        self,
        *,
        expected_tool: Optional[str] = None,
        expected_filename: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Reverts the latest processing action, deleting created file(s) from disk."""
        removed: List[Dict[str, str]] = []
        norm_expected_tool = (
            expected_tool.strip().lower()
            if isinstance(expected_tool, str) and expected_tool.strip()
            else None
        )
        norm_expected_file = (
            expected_filename.strip()
            if isinstance(expected_filename, str) and expected_filename.strip()
            else None
        )
        with self._version_lock:
            with self._undo_lock:
                if not self._undo_stack:
                    raise PipelineError(self._msg("nothing_to_undo"))
                top_action = self._undo_stack[-1]
                if norm_expected_tool is not None and top_action.tool != norm_expected_tool:
                    raise PipelineError(
                        self._msg(
                            "undo_tool_mismatch",
                            actual_tool=top_action.tool,
                            expected_tool=norm_expected_tool,
                        )
                    )
                if norm_expected_file is not None and not any(
                    item.filename == norm_expected_file for item in top_action.items
                ):
                    raise PipelineError(
                        self._msg("undo_filename_mismatch", filename=norm_expected_file)
                    )
                for item in top_action.items:
                    if item.is_new_original:
                        try:
                            orig_path = self.validate_filename(item.filename, allow_missing=True)
                        except PipelineError:
                            continue
                        if orig_path.exists() and self._list_output_versions(orig_path.stem):
                            raise PipelineError(
                                self._msg("undo_blocked_derived_versions", filename=item.filename)
                            )
                action = self._undo_stack.pop()

            for item in action.items:
                if item.created_path.exists():
                    item.created_path.unlink(missing_ok=True)
                removed.append(
                    {
                        "filename": item.filename,
                        "version_id": item.created_version_id,
                    }
                )
                if item.is_new_original:
                    try:
                        self._cleanup_empty_version_dir(Path(item.filename).stem)
                    except PipelineError:
                        pass
                    continue
                try:
                    orig_path = self.validate_filename(item.filename, allow_missing=False)
                except PipelineError:
                    continue
                remaining = self._list_output_versions(orig_path.stem)
                if not remaining:
                    self._cleanup_empty_version_dir(orig_path.stem)
                else:
                    valid_ids = {vid for _, vid, _ in remaining}
                    if item.previous_active_version_id == "original" or item.previous_active_version_id in valid_ids:
                        restored_active = item.previous_active_version_id
                    else:
                        restored_active = remaining[-1][1]
                    self._write_active_version_id(orig_path.stem, restored_active)

        records = self.list_files()
        return {
            "undone_tool": action.tool,
            "removed": removed,
            "records": records,
        }

    def restore_file(self, filename: str) -> bool:
        """Removes all processed versions and output/<stem>/ for filename while preserving the original."""
        orig_path = self.validate_filename(filename, allow_missing=False)
        removed = False
        with self._version_lock:
            vdir = self._version_dir(orig_path.stem)
            if vdir.is_dir() and not vdir.is_symlink():
                removed = len(self._list_output_versions(orig_path.stem)) > 0
                shutil.rmtree(vdir, ignore_errors=False)
            self._prune_undo_stack(filename=orig_path.name)
        return removed

    def restore_all(self) -> int:
        """Removes all processed version folders inside output/ without touching originals."""
        with self._version_lock:
            if not self.output_dir.is_dir():
                self._prune_undo_stack()
                return 0
            count = 0
            for entry in list(self.output_dir.iterdir()):
                if entry.name.startswith(".") or entry.is_symlink():
                    continue
                if entry.is_dir():
                    count += len(self._list_output_versions(entry.name))
                    shutil.rmtree(entry, ignore_errors=False)
                elif entry.is_file():
                    entry.unlink(missing_ok=True)
                    count += 1
            self._prune_undo_stack()
            return count

    def create_output_zip(self) -> Tuple[bytes, int]:
        """Packages all processed version files in output/<stem>/ into an in-memory ZIP archive."""
        with self._version_lock:
            if not self.output_dir.is_dir():
                raise PipelineError(self._msg("no_processed_files_zip"))
            entries: List[Tuple[str, Path]] = []
            for subdir in sorted(self.output_dir.iterdir(), key=lambda p: p.name.lower()):
                if subdir.name.startswith(".") or subdir.is_symlink() or not subdir.is_dir():
                    continue
                for _, _, item in self._list_output_versions(subdir.name):
                    entries.append((f"{subdir.name}/{item.name}", item))

        if not entries:
            raise PipelineError(self._msg("no_processed_files_zip"))

        def _build_zip() -> bytes:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
                for arcname, item in entries:
                    zf.write(item, arcname=arcname)
            return buf.getvalue()

        zip_bytes = self._cpu_pool.submit(_build_zip).result()
        return zip_bytes, len(entries)

    def open_working_dir(self) -> Dict[str, Any]:
        """Opens working_dir in the host operating system file manager."""
        self.working_dir.mkdir(parents=True, exist_ok=True)
        path_str = str(self.working_dir)
        try:
            if self._folder_opener is not None:
                self._folder_opener(self.working_dir)
            elif sys.platform == "darwin":
                subprocess.run(
                    ["/usr/bin/open", path_str],
                    check=True,
                    timeout=5,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                )
            elif sys.platform == "win32":
                os.startfile(path_str)  # type: ignore[attr-defined]
            else:
                subprocess.Popen(
                    ["xdg-open", path_str],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            return {"opened": True, "path": path_str, "message": None}
        except subprocess.CalledProcessError as exc:
            stderr_msg = ""
            if exc.stderr:
                if isinstance(exc.stderr, (bytes, bytearray)):
                    stderr_msg = exc.stderr.decode("utf-8", errors="replace").strip()
                else:
                    stderr_msg = str(exc.stderr).strip()
            msg = stderr_msg or str(exc)
            return {"opened": False, "path": path_str, "message": msg}
        except Exception as exc:
            return {"opened": False, "path": path_str, "message": str(exc)}

    # --- Output Format Resolution & Atomic Saving ---

    def _resolve_output_extension(
        self,
        orig_path: Path,
        source_path: Path,
        requested_format: str,
        result_image: Image.Image,
        *,
        force_alpha_if_auto: bool = False,
    ) -> str:
        fmt = (requested_format or "auto").strip().lower()
        has_alpha = _has_meaningful_alpha(result_image)

        if fmt in ("", "auto"):
            src_ext = normalize_format_name(source_path.suffix)
            orig_ext = normalize_format_name(orig_path.suffix)
            candidate = (
                OUTPUT_FORMAT_EXTENSIONS.get(src_ext)
                or OUTPUT_FORMAT_EXTENSIONS.get(orig_ext)
                or "png"
            )
            if force_alpha_if_auto or has_alpha:
                if candidate in ALPHA_CAPABLE_OUTPUT_FORMATS:
                    if candidate in ("heic", "heif") and not _HEIF_AVAILABLE:
                        return "png"
                    if candidate == "avif" and not _AVIF_AVAILABLE:
                        return "png"
                    return candidate
                return "png"
            return candidate

        if fmt not in OUTPUT_FORMAT_EXTENSIONS:
            allowed = ", ".join(
                ["auto", *CANONICAL_FORMAT_ORDER]
            )
            raise PipelineError(
                self._msg(
                    "unsupported_output_format",
                    requested_format=requested_format,
                    allowed=allowed,
                )
            )
        ext = OUTPUT_FORMAT_EXTENSIONS[fmt]
        if ext in ("jpg", "bmp") and has_alpha and force_alpha_if_auto:
            return "png"
        if ext in ("heic", "heif") and not _HEIF_AVAILABLE:
            raise PipelineError(self._msg("heic_unavailable"))
        if ext == "avif" and not _AVIF_AVAILABLE:
            raise PipelineError(self._msg("avif_unavailable"))
        return ext

    def _resolve_generate_extension(self, requested_format: str) -> str:
        fmt = (requested_format or "auto").strip().lower()
        if fmt in ("", "auto"):
            return "png"
        if fmt not in OUTPUT_FORMAT_EXTENSIONS:
            allowed = ", ".join(["auto", *CANONICAL_FORMAT_ORDER])
            raise PipelineError(
                self._msg(
                    "unsupported_output_format",
                    requested_format=requested_format,
                    allowed=allowed,
                )
            )
        ext = OUTPUT_FORMAT_EXTENSIONS[fmt]
        if ext in ("heic", "heif") and not _HEIF_AVAILABLE:
            raise PipelineError(self._msg("heic_unavailable"))
        if ext == "avif" and not _AVIF_AVAILABLE:
            raise PipelineError(self._msg("avif_unavailable"))
        return ext

    @staticmethod
    def _composite_onto_white_rgb(image: Image.Image) -> Image.Image:
        if image.mode in ("RGBA", "LA", "PA") or (
            image.mode == "P" and "transparency" in image.info
        ):
            rgba = image.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.getchannel("A"))
            return bg
        if image.mode != "RGB":
            return image.convert("RGB")
        return image

    def _prepare_image_for_save(
        self,
        image: Image.Image,
        ext: str,
    ) -> Tuple[Image.Image, str, Dict[str, Any]]:
        pil_format = _pil_save_format(ext)
        img_to_save = image
        save_kwargs: Dict[str, Any] = {}
        if pil_format == "JPEG":
            img_to_save = self._composite_onto_white_rgb(img_to_save)
            save_kwargs = {"quality": 94, "optimize": True}
        elif pil_format == "BMP":
            img_to_save = self._composite_onto_white_rgb(img_to_save)
        elif pil_format == "WEBP":
            if img_to_save.mode not in ("RGB", "RGBA"):
                img_to_save = _normalize_input_image(img_to_save)
            if img_to_save.mode == "RGBA" and not _has_meaningful_alpha(img_to_save):
                img_to_save = img_to_save.convert("RGB")
            save_kwargs = {"quality": 92, "method": 4}
        elif pil_format == "PNG":
            if img_to_save.mode not in ("RGB", "RGBA", "L", "LA"):
                img_to_save = _normalize_input_image(img_to_save)
            save_kwargs = {"optimize": True}
        elif pil_format == "AVIF":
            if not _AVIF_AVAILABLE:
                raise PipelineError(self._msg("avif_unavailable"))
            if img_to_save.mode not in ("RGB", "RGBA"):
                img_to_save = _normalize_input_image(img_to_save)
            if img_to_save.mode == "RGBA" and not _has_meaningful_alpha(img_to_save):
                img_to_save = img_to_save.convert("RGB")
            save_kwargs = {"quality": 85}
        elif pil_format == "TIFF":
            if img_to_save.mode not in ("RGB", "RGBA", "L", "LA", "CMYK"):
                img_to_save = _normalize_input_image(img_to_save)
            save_kwargs = {"compression": "tiff_deflate"}
        elif pil_format == "GIF":
            if img_to_save.mode not in ("RGB", "RGBA", "L", "P"):
                img_to_save = _normalize_input_image(img_to_save)
            if img_to_save.mode == "RGBA" and not _has_meaningful_alpha(img_to_save):
                img_to_save = img_to_save.convert("RGB")
        elif pil_format == "ICO":
            if img_to_save.mode not in ("RGB", "RGBA"):
                img_to_save = _normalize_input_image(img_to_save)
            elif img_to_save.mode == "RGBA" and not _has_meaningful_alpha(img_to_save):
                img_to_save = img_to_save.convert("RGB")
            if img_to_save.width > 256 or img_to_save.height > 256:
                img_to_save = img_to_save.copy()
                img_to_save.thumbnail((256, 256), Image.Resampling.LANCZOS)
            save_kwargs = {"sizes": [(img_to_save.width, img_to_save.height)]}
        elif pil_format == "HEIF":
            if not _HEIF_AVAILABLE:
                raise PipelineError(self._msg("heic_unavailable"))
            if img_to_save.mode not in ("RGB", "RGBA"):
                img_to_save = _normalize_input_image(img_to_save)
            elif img_to_save.mode == "RGBA" and not _has_meaningful_alpha(img_to_save):
                img_to_save = img_to_save.convert("RGB")
            save_kwargs = {"quality": 90}
        return img_to_save, pil_format, save_kwargs

    def _save_output_image(
        self,
        orig_path: Path,
        source_path: Path,
        image: Image.Image,
        output_format: str,
        *,
        force_alpha_if_auto: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Tuple[Path, str]:
        ext = self._resolve_output_extension(
            orig_path,
            source_path,
            output_format,
            image,
            force_alpha_if_auto=force_alpha_if_auto,
        )
        img_to_save, pil_format, save_kwargs = self._prepare_image_for_save(image, ext)

        with self._version_lock:
            self._check_cancelled(cancel_event)
            vdir = self._version_dir(orig_path.stem)
            vdir.mkdir(parents=True, exist_ok=True)
            existing = self._list_output_versions(orig_path.stem)
            next_num = max((num for num, _, _ in existing), default=0) + 1
            version_id = self._format_version_id(next_num)
            target = vdir / f"{orig_path.stem}-{version_id}.{ext}"

            tmp_path = vdir / f".tmp_{uuid.uuid4().hex}.{ext}"
            try:
                img_to_save.save(tmp_path, format=pil_format, **save_kwargs)
                self._check_cancelled(cancel_event)
                os.replace(tmp_path, target)
            finally:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)
                self._cleanup_empty_version_dir(orig_path.stem)

            self._write_active_version_id(orig_path.stem, version_id)

        return target, version_id

    # --- Model Loading & AI Runners ---

    def _download_model_if_needed(
        self,
        model_key: str,
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Path:
        spec = SPANDREL_MODEL_SPECS[model_key]
        spandrel_dir = self.model_cache_dir / "spandrel"
        spandrel_dir.mkdir(parents=True, exist_ok=True)
        dest = spandrel_dir / spec["filename"]
        if dest.is_file() and dest.stat().st_size > 0:
            self._check_cancelled(cancel_event)
            return dest

        self._check_cancelled(cancel_event)
        emit_progress("downloading_model", 5.0)
        tmp_dest = spandrel_dir / f".tmp_{uuid.uuid4().hex}_{spec['filename']}"
        req = urllib.request.Request(
            spec["url"],
            headers={"User-Agent": "JetPack-AI-Photo-Studio/0.2.0"},
        )
        try:
            ssl_ctx = _build_ssl_context()
            with urllib.request.urlopen(req, timeout=120, context=ssl_ctx) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                with open(tmp_dest, "wb") as out_f:
                    while True:
                        self._check_cancelled(cancel_event)
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        out_f.write(chunk)
                        downloaded += len(chunk)
                        self._check_cancelled(cancel_event)
                        if total > 0:
                            pct = min(35.0, 5.0 + 30.0 * (downloaded / total))
                            emit_progress("downloading_model", pct)
            self._check_cancelled(cancel_event)
            os.replace(tmp_dest, dest)
        except JobCancelledError:
            self._cleanup_model_cache_partials()
            raise
        finally:
            if tmp_dest.exists():
                tmp_dest.unlink(missing_ok=True)
        return dest

    def _get_spandrel_model(
        self,
        model_key: str,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Tuple[Any, str]:
        device = "cpu" if force_cpu else get_torch_device()
        cache_key = f"{model_key}:{device}"
        with self._model_lock:
            self._check_cancelled(cancel_event)
            cached = self._spandrel_models.get(cache_key)
            if cached is not None:
                if not force_cpu:
                    self._record_execution_device(
                        device, self._startup_cpu_reason() if device == "cpu" else None
                    )
                return cached, device

            model_path = self._download_model_if_needed(
                model_key, emit_progress, cancel_event=cancel_event
            )
            self._check_cancelled(cancel_event)
            emit_progress("loading_model", 40.0)
            import spandrel  # type: ignore

            try:
                model = spandrel.ModelLoader(device=device).load_from_file(str(model_path))
                model.eval()
                self._check_cancelled(cancel_event)
                self._spandrel_models[cache_key] = model
                if not force_cpu:
                    self._record_execution_device(
                        device, self._startup_cpu_reason() if device == "cpu" else None
                    )
                return model, device
            except JobCancelledError:
                raise
            except Exception as exc:
                if device != "cpu":
                    reason = self._classify_gpu_fallback_reason(
                        device, exc, f"spandrel_load:{model_key}"
                    )
                    print(f"[PhotoStudio] {reason}", flush=True)
                    self._record_execution_device("cpu", reason, is_fallback=True)
                    self._check_cancelled(cancel_event)
                    cpu_key = f"{model_key}:cpu"
                    cached_cpu = self._spandrel_models.get(cpu_key)
                    if cached_cpu is None:
                        cached_cpu = spandrel.ModelLoader(device="cpu").load_from_file(str(model_path))
                        cached_cpu.eval()
                        self._spandrel_models[cpu_key] = cached_cpu
                    return cached_cpu, "cpu"
                raise

    def _run_spandrel_tiled(
        self,
        image: Image.Image,
        model_key: str,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        if self._spandrel_runner is not None:
            dev = get_torch_device()
            res = self._spandrel_runner(image, model_key, emit_progress)
            self._check_cancelled(cancel_event)
            self._record_execution_device(
                dev, self._startup_cpu_reason() if dev == "cpu" else None
            )
            return res

        import numpy as np  # type: ignore
        import torch  # type: ignore
        import torch.nn.functional as F  # type: ignore

        model, device = self._get_spandrel_model(
            model_key, emit_progress, force_cpu=force_cpu, cancel_event=cancel_event
        )
        scale = int(getattr(model, "scale", 1) or 1)

        has_alpha = image.mode in ("RGBA", "LA")
        alpha = image.getchannel("A") if has_alpha else None
        rgb = image.convert("RGB")
        w, h = rgb.size

        np_img = np.asarray(rgb, dtype=np.float32) / 255.0
        # [H, W, C] -> [1, C, H, W]
        tensor_in = torch.from_numpy(np.transpose(np_img, (2, 0, 1))).unsqueeze(0)

        tile_size = 512
        tile_pad = 32
        fixed_dim = tile_size + 2 * tile_pad
        tiles_x = max(1, (w + tile_size - 1) // tile_size)
        tiles_y = max(1, (h + tile_size - 1) // tile_size)
        total_tiles = tiles_x * tiles_y

        out_np = np.zeros((h * scale, w * scale, 3), dtype=np.float32)

        try:
            with torch.inference_mode():
                tile_idx = 0
                for y in range(tiles_y):
                    for x in range(tiles_x):
                        self._check_cancelled(cancel_event)
                        ofs_x = x * tile_size
                        ofs_y = y * tile_size
                        in_start_x = max(ofs_x - tile_pad, 0)
                        in_end_x = min(ofs_x + tile_size + tile_pad, w)
                        in_start_y = max(ofs_y - tile_pad, 0)
                        in_end_y = min(ofs_y + tile_size + tile_pad, h)

                        tile_cpu = tensor_in[:, :, in_start_y:in_end_y, in_start_x:in_end_x]
                        th, tw = tile_cpu.shape[2], tile_cpu.shape[3]
                        if device == "mps" and (th < fixed_dim or tw < fixed_dim):
                            # Uniform MPS tile size prevents MPSGraph recompilation on edge tiles
                            tile_cpu = F.pad(
                                tile_cpu,
                                (0, fixed_dim - tw, 0, fixed_dim - th),
                                mode="replicate",
                            )

                        tile = tile_cpu.to(device)
                        pred_t = model(tile).clamp(0.0, 1.0)
                        if device == "mps" and (th < fixed_dim or tw < fixed_dim):
                            pred_t = pred_t[:, :, : th * scale, : tw * scale]
                        pred = pred_t.squeeze(0).cpu().numpy()
                        pred_hwc = np.transpose(pred, (1, 2, 0))

                        out_start_x = ofs_x * scale
                        out_end_x = min(ofs_x + tile_size, w) * scale
                        out_start_y = ofs_y * scale
                        out_end_y = min(ofs_y + tile_size, h) * scale

                        crop_start_x = (ofs_x - in_start_x) * scale
                        crop_end_x = crop_start_x + (out_end_x - out_start_x)
                        crop_start_y = (ofs_y - in_start_y) * scale
                        crop_end_y = crop_start_y + (out_end_y - out_start_y)

                        out_np[out_start_y:out_end_y, out_start_x:out_end_x, :] = pred_hwc[
                            crop_start_y:crop_end_y, crop_start_x:crop_end_x, :
                        ]

                        tile_idx += 1
                        emit_progress("processing", 45.0 + 45.0 * (tile_idx / total_tiles))
        except JobCancelledError:
            raise
        except Exception as exc:
            if device != "cpu" and not force_cpu:
                reason = self._classify_gpu_fallback_reason(
                    device, exc, f"spandrel_infer:{model_key}"
                )
                print(f"[PhotoStudio] {reason}", flush=True)
                self._record_execution_device("cpu", reason, is_fallback=True)
                return self._run_spandrel_tiled(
                    image, model_key, emit_progress, force_cpu=True, cancel_event=cancel_event
                )
            raise

        self._check_cancelled(cancel_event)
        out_u8 = (np.clip(out_np, 0.0, 1.0) * 255.0).round().astype(np.uint8)
        out_rgb = Image.fromarray(out_u8, mode="RGB")

        if alpha is not None:
            resized_alpha = alpha.resize((w * scale, h * scale), Image.Resampling.LANCZOS)
            out_rgba = out_rgb.convert("RGBA")
            out_rgba.putalpha(resized_alpha)
            return out_rgba
        return out_rgb

    def _get_rembg_session(
        self,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Any:
        with self._model_lock:
            self._check_cancelled(cancel_event)
            if self._rembg_session is not None and not force_cpu:
                primary = self._rembg_providers[0] if self._rembg_providers else "CPUExecutionProvider"
                actual_dev = "cpu" if primary == "CPUExecutionProvider" else primary
                self._record_execution_device(
                    actual_dev,
                    self._startup_onnx_cpu_reason() if actual_dev == "cpu" else None,
                )
                return self._rembg_session
            if self._rembg_session is not None and force_cpu and self._rembg_providers == ["CPUExecutionProvider"]:
                return self._rembg_session
            emit_progress("downloading_model", 15.0)
            import rembg  # type: ignore

            providers = ["CPUExecutionProvider"] if force_cpu else get_onnx_providers()
            primary = providers[0] if providers else "CPUExecutionProvider"
            actual_dev = "cpu" if primary == "CPUExecutionProvider" else primary
            emit_progress("loading_model", 35.0)
            try:
                self._check_cancelled(cancel_event)
                session = rembg.new_session("isnet-general-use", providers=providers)
                if cancel_event is not None and cancel_event.is_set():
                    self._cleanup_model_cache_partials()
                    raise JobCancelledError(self._msg("job_cancelled"))
                self._rembg_session = session
                self._rembg_providers = list(providers)
                if not force_cpu:
                    self._record_execution_device(
                        actual_dev,
                        self._startup_onnx_cpu_reason() if actual_dev == "cpu" else None,
                    )
            except JobCancelledError:
                self._cleanup_model_cache_partials()
                raise
            except Exception as exc:
                if cancel_event is not None and cancel_event.is_set():
                    self._cleanup_model_cache_partials()
                    raise JobCancelledError(self._msg("job_cancelled")) from exc
                if providers != ["CPUExecutionProvider"]:
                    reason = self._classify_gpu_fallback_reason(
                        primary, exc, "rembg_session"
                    )
                    print(f"[PhotoStudio] {reason}", flush=True)
                    self._record_execution_device("cpu", reason, is_fallback=True)
                    self._check_cancelled(cancel_event)
                    self._rembg_session = rembg.new_session(
                        "isnet-general-use", providers=["CPUExecutionProvider"]
                    )
                    self._rembg_providers = ["CPUExecutionProvider"]
                else:
                    raise
            return self._rembg_session

    def _run_rembg(
        self,
        image: Image.Image,
        *,
        only_mask: bool,
        emit_progress: Callable[[str, float], None],
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        if self._rembg_runner is not None:
            providers = get_onnx_providers()
            primary = providers[0] if providers else "CPUExecutionProvider"
            actual_dev = "cpu" if primary == "CPUExecutionProvider" else primary
            res = self._rembg_runner(image, only_mask, emit_progress)
            self._check_cancelled(cancel_event)
            self._record_execution_device(
                actual_dev,
                self._startup_onnx_cpu_reason() if actual_dev == "cpu" else None,
            )
            return res

        import rembg  # type: ignore

        session = self._get_rembg_session(emit_progress, cancel_event=cancel_event)
        self._check_cancelled(cancel_event)
        emit_progress("processing", 60.0)
        try:
            result = rembg.remove(image, session=session, only_mask=only_mask)
            self._check_cancelled(cancel_event)
        except JobCancelledError:
            raise
        except Exception as exc:
            if self._rembg_providers != ["CPUExecutionProvider"]:
                primary = self._rembg_providers[0] if self._rembg_providers else "onnx_gpu"
                reason = self._classify_gpu_fallback_reason(primary, exc, "rembg_infer")
                print(f"[PhotoStudio] {reason}", flush=True)
                self._record_execution_device("cpu", reason, is_fallback=True)
                session = self._get_rembg_session(
                    emit_progress, force_cpu=True, cancel_event=cancel_event
                )
                result = rembg.remove(image, session=session, only_mask=only_mask)
                self._check_cancelled(cancel_event)
            else:
                raise
        if not isinstance(result, Image.Image):
            result = Image.open(io.BytesIO(result))
        return result

    def _download_inpaint_model_if_needed(
        self,
        model_key: str,
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Path:
        spec = INPAINT_MODEL_SPECS[model_key]
        lama_dir = self.model_cache_dir / "lama"
        lama_dir.mkdir(parents=True, exist_ok=True)
        dest = lama_dir / spec["filename"]
        if dest.is_file() and dest.stat().st_size > 0:
            self._check_cancelled(cancel_event)
            return dest

        self._check_cancelled(cancel_event)
        emit_progress("downloading_model", 5.0)
        tmp_dest = lama_dir / f".tmp_{uuid.uuid4().hex}_{spec['filename']}"
        req = urllib.request.Request(
            spec["url"],
            headers={"User-Agent": "JetPack-AI-Photo-Studio/0.2.0"},
        )
        try:
            ssl_ctx = _build_ssl_context()
            with urllib.request.urlopen(req, timeout=180, context=ssl_ctx) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                with open(tmp_dest, "wb") as out_f:
                    while True:
                        self._check_cancelled(cancel_event)
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        out_f.write(chunk)
                        downloaded += len(chunk)
                        self._check_cancelled(cancel_event)
                        if total > 0:
                            pct = min(35.0, 5.0 + 30.0 * (downloaded / total))
                            emit_progress("downloading_model", pct)
            self._check_cancelled(cancel_event)
            os.replace(tmp_dest, dest)
        except JobCancelledError:
            self._cleanup_model_cache_partials()
            raise
        finally:
            if tmp_dest.exists():
                tmp_dest.unlink(missing_ok=True)
        return dest

    def _get_lama_model(
        self,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Tuple[Any, str]:
        device = "cpu" if force_cpu else get_torch_device()
        cache_key = f"lama:{device}"
        with self._model_lock:
            self._check_cancelled(cancel_event)
            cached = self._inpaint_models.get(cache_key)
            if cached is not None:
                if not force_cpu:
                    self._record_execution_device(
                        device, self._startup_cpu_reason() if device == "cpu" else None
                    )
                return cached, device

            model_path = self._download_inpaint_model_if_needed(
                "lama", emit_progress, cancel_event=cancel_event
            )
            self._check_cancelled(cancel_event)
            emit_progress("loading_model", 40.0)
            import torch  # type: ignore

            try:
                model = torch.jit.load(str(model_path), map_location=device)
                model.eval()
                self._check_cancelled(cancel_event)
                self._inpaint_models[cache_key] = model
                if not force_cpu:
                    self._record_execution_device(
                        device, self._startup_cpu_reason() if device == "cpu" else None
                    )
                return model, device
            except JobCancelledError:
                raise
            except Exception as exc:
                if device != "cpu":
                    reason = self._classify_gpu_fallback_reason(device, exc, "lama_load")
                    print(f"[PhotoStudio] {reason}", flush=True)
                    self._record_execution_device("cpu", reason, is_fallback=True)
                    self._check_cancelled(cancel_event)
                    cpu_key = "lama:cpu"
                    cached_cpu = self._inpaint_models.get(cpu_key)
                    if cached_cpu is None:
                        cached_cpu = torch.jit.load(str(model_path), map_location="cpu")
                        cached_cpu.eval()
                        self._inpaint_models[cpu_key] = cached_cpu
                    return cached_cpu, "cpu"
                raise

    @staticmethod
    def _decode_mask_bytes(
        mask_bytes: bytes | bytearray | memoryview,
        target_size: Tuple[int, int],
        lang: str = "en",
    ) -> Image.Image:
        """Decodes PNG/image mask bytes into a normalized binary 'L' mask matching target_size."""
        import numpy as np  # type: ignore

        raw = bytes(mask_bytes)
        if not raw:
            raise PipelineError(localize_message(lang, "mask_payload_empty"))
        try:
            with Image.open(io.BytesIO(raw)) as raw_mask:
                raw_mask.load()
                if raw_mask.mode in ("RGBA", "LA", "PA") or (
                    raw_mask.mode == "P" and "transparency" in raw_mask.info
                ):
                    rgba = raw_mask.convert("RGBA")
                    alpha = rgba.getchannel("A")
                    if alpha.getextrema()[0] < 255:
                        mask_l = alpha
                    else:
                        mask_l = rgba.convert("L")
                else:
                    mask_l = raw_mask.convert("L")
        except Exception as exc:
            raise PipelineError(localize_message(lang, "invalid_mask_image", exc=exc)) from exc

        if mask_l.size != target_size:
            mask_l = mask_l.resize(target_size, Image.Resampling.BILINEAR)

        mask_arr = (np.asarray(mask_l, dtype=np.uint8) > 16).astype(np.uint8) * 255
        return Image.fromarray(mask_arr, mode="L")

    @staticmethod
    def _group_mask_rois(
        mask_bin_arr: Any,
        w: int,
        h: int,
        *,
        pad_scale: float = 0.6,
        min_pad: int = 64,
    ) -> List[Tuple[int, int, int, int]]:
        """Computes padded ROI bounding boxes per connected component, merging overlapping ROIs."""
        import numpy as np  # type: ignore

        mask_bool = mask_bin_arr > 0
        if not mask_bool.any():
            return []

        try:
            from scipy.ndimage import label  # type: ignore

            labeled, num_comp = label(mask_bool, structure=np.ones((3, 3), dtype=np.uint8))
        except Exception:
            num_comp = 0
            labeled = None

        boxes: List[List[int]] = []
        if labeled is not None and num_comp > 1:
            for comp_idx in range(1, num_comp + 1):
                ys, xs = np.where(labeled == comp_idx)
                if ys.size == 0:
                    continue
                x0, x1 = int(xs.min()), int(xs.max()) + 1
                y0, y1 = int(ys.min()), int(ys.max()) + 1
                pad = max(min_pad, int(round(max(x1 - x0, y1 - y0) * pad_scale)))
                boxes.append(
                    [
                        max(0, x0 - pad),
                        max(0, y0 - pad),
                        min(w, x1 + pad),
                        min(h, y1 + pad),
                    ]
                )
            # Merge overlapping boxes iteratively until disjoint
            merged = True
            while merged and len(boxes) > 1:
                merged = False
                next_boxes: List[List[int]] = []
                while boxes:
                    cur = boxes.pop(0)
                    did_merge = False
                    for idx, other in enumerate(next_boxes):
                        if not (
                            cur[2] <= other[0]
                            or cur[0] >= other[2]
                            or cur[3] <= other[1]
                            or cur[1] >= other[3]
                        ):
                            next_boxes[idx] = [
                                min(cur[0], other[0]),
                                min(cur[1], other[1]),
                                max(cur[2], other[2]),
                                max(cur[3], other[3]),
                            ]
                            did_merge = True
                            merged = True
                            break
                    if not did_merge:
                        next_boxes.append(cur)
                boxes = next_boxes
        else:
            ys, xs = np.where(mask_bool)
            x0, x1 = int(xs.min()), int(xs.max()) + 1
            y0, y1 = int(ys.min()), int(ys.max()) + 1
            pad = max(min_pad, int(round(max(x1 - x0, y1 - y0) * pad_scale)))
            boxes = [[max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)]]

        total_roi_area = sum((bx1 - bx0) * (by1 - by0) for bx0, by0, bx1, by1 in boxes)
        if total_roi_area >= 0.72 * w * h:
            return [(0, 0, w, h)]
        return [(bx0, by0, bx1, by1) for bx0, by0, bx1, by1 in boxes]

    @staticmethod
    def _cv_harmonic_inpaint(image_rgb: Image.Image, mask_l: Image.Image) -> Image.Image:
        """Pure NumPy/SciPy multi-scale harmonic diffusion fallback when LaMa weights are unavailable."""
        import numpy as np  # type: ignore
        from scipy.ndimage import distance_transform_edt, gaussian_filter  # type: ignore

        arr = np.asarray(image_rgb, dtype=np.float32)
        mask_bin = np.asarray(mask_l, dtype=np.uint8) > 16
        if not mask_bin.any():
            return image_rgb.copy()

        # Initialize masked pixels with nearest valid boundary pixel
        _, nearest_idx = distance_transform_edt(mask_bin, return_indices=True)
        out = arr.copy()
        out[mask_bin] = arr[nearest_idx[0][mask_bin], nearest_idx[1][mask_bin]]

        # Multi-scale iterative Gaussian diffusion keeping unmasked pixels fixed
        for sigma, steps in ((8.0, 6), (4.0, 8), (2.0, 10), (1.0, 8)):
            for _ in range(steps):
                blurred = np.stack(
                    [gaussian_filter(out[:, :, c], sigma=sigma, mode="nearest") for c in range(3)],
                    axis=2,
                )
                out[mask_bin] = blurred[mask_bin]

        out_u8 = np.clip(np.round(out), 0, 255).astype(np.uint8)
        return Image.fromarray(out_u8, mode="RGB")

    def _run_inpaint(
        self,
        image: Image.Image,
        mask: Image.Image,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        """Runs local inpainting strictly inside non-zero pixels of mask while preserving outside pixels and alpha."""
        import numpy as np  # type: ignore

        self._check_cancelled(cancel_event)
        mask_l = mask.convert("L")
        if mask_l.size != image.size:
            mask_l = mask_l.resize(image.size, Image.Resampling.BILINEAR)
        mask_bin_arr = (np.asarray(mask_l, dtype=np.uint8) > 16).astype(np.uint8) * 255
        if mask_bin_arr.max() == 0:
            return image.copy()
        strict_mask = Image.fromarray(mask_bin_arr, mode="L")

        has_alpha = image.mode in ("RGBA", "LA", "PA")
        orig_alpha = image.getchannel("A") if has_alpha else None
        orig_rgb = image.convert("RGB")

        if self._inpaint_runner is not None:
            dev = get_torch_device()
            runner_res = self._inpaint_runner(image, strict_mask, emit_progress)
            self._check_cancelled(cancel_event)
            self._record_execution_device(
                dev, self._startup_cpu_reason() if dev == "cpu" else None
            )
            if not isinstance(runner_res, Image.Image):
                runner_res = Image.open(io.BytesIO(runner_res))
            pred_rgb = runner_res.convert("RGB")
            if pred_rgb.size != orig_rgb.size:
                pred_rgb = pred_rgb.resize(orig_rgb.size, Image.Resampling.LANCZOS)
            composited_rgb = Image.composite(pred_rgb, orig_rgb, strict_mask)
            if orig_alpha is not None:
                out_rgba = composited_rgb.convert("RGBA")
                out_rgba.putalpha(orig_alpha)
                return out_rgba
            return composited_rgb

        w, h = orig_rgb.size
        roi_groups = self._group_mask_rois(mask_bin_arr, w, h)
        full_pred_rgb = orig_rgb.copy()

        for roi_idx, (roi_x0, roi_y0, roi_x1, roi_y1) in enumerate(roi_groups):
            self._check_cancelled(cancel_event)
            roi_rgb = orig_rgb.crop((roi_x0, roi_y0, roi_x1, roi_y1))
            roi_mask = strict_mask.crop((roi_x0, roi_y0, roi_x1, roi_y1))

            # Downscale huge ROIs cleanly to avoid excessive VRAM/RAM spikes during inference
            rw, rh = roi_rgb.size
            max_infer_side = 1536
            scale_down = min(1.0, max_infer_side / max(rw, rh))
            if scale_down < 1.0:
                infer_w = max(8, int(round(rw * scale_down)))
                infer_h = max(8, int(round(rh * scale_down)))
                infer_rgb = roi_rgb.resize((infer_w, infer_h), Image.Resampling.LANCZOS)
                infer_mask = roi_mask.resize((infer_w, infer_h), Image.Resampling.BILINEAR)
            else:
                infer_rgb = roi_rgb
                infer_mask = roi_mask

            # Slightly dilate input mask inside inference ROI so edge halos are cleanly covered
            infer_mask_dilated = infer_mask.filter(ImageFilter.MaxFilter(3))

            device = "cpu" if force_cpu else get_torch_device()
            try:
                import torch  # type: ignore
                import torch.nn.functional as F  # type: ignore

                model, device = self._get_lama_model(
                    emit_progress, force_cpu=force_cpu, cancel_event=cancel_event
                )
                self._check_cancelled(cancel_event)
                roi_pct = 55.0 + 25.0 * (roi_idx / max(1, len(roi_groups)))
                emit_progress("processing", roi_pct)

                np_img = np.asarray(infer_rgb, dtype=np.float32) / 255.0
                np_mask = (np.asarray(infer_mask_dilated, dtype=np.uint8) > 16).astype(np.float32)

                img_t = torch.from_numpy(np.transpose(np_img, (2, 0, 1))).unsqueeze(0)
                mask_t = torch.from_numpy(np_mask).unsqueeze(0).unsqueeze(0)

                ih, iw = img_t.shape[2], img_t.shape[3]
                pad_h = (8 - (ih % 8)) % 8
                pad_w = (8 - (iw % 8)) % 8
                if pad_h > 0 or pad_w > 0:
                    img_t = F.pad(img_t, (0, pad_w, 0, pad_h), mode="reflect")
                    mask_t = F.pad(mask_t, (0, pad_w, 0, pad_h), mode="constant", value=0.0)

                with torch.inference_mode():
                    pred_t = model(img_t.to(device), mask_t.to(device))
                self._check_cancelled(cancel_event)
                pred_t = pred_t[:, :, :ih, :iw].squeeze(0).detach().cpu()
                pred_hwc = np.transpose(pred_t.numpy(), (1, 2, 0))
                if float(pred_hwc.max()) <= 1.5 and float(np_img.max()) > 0.02:
                    pred_hwc = pred_hwc * 255.0
                pred_u8 = np.clip(np.round(pred_hwc), 0, 255).astype(np.uint8)
                pred_roi = Image.fromarray(pred_u8, mode="RGB")
                if pred_roi.size != (rw, rh):
                    pred_roi = pred_roi.resize((rw, rh), Image.Resampling.LANCZOS)
            except JobCancelledError:
                raise
            except Exception as exc:
                if not force_cpu:
                    if device != "cpu":
                        reason = self._classify_gpu_fallback_reason(
                            device, exc, "lama_infer"
                        )
                        print(f"[PhotoStudio] {reason}", flush=True)
                        self._record_execution_device("cpu", reason, is_fallback=True)
                    try:
                        return self._run_inpaint(
                            image,
                            strict_mask,
                            emit_progress,
                            force_cpu=True,
                            cancel_event=cancel_event,
                        )
                    except JobCancelledError:
                        raise
                    except Exception as cpu_exc:
                        exc = cpu_exc
                reason = f"LaMa inference unavailable ({exc}); fell back to local harmonic inpaint."
                print(f"[PhotoStudio] {reason}", flush=True)
                self._record_execution_device("cpu", reason, is_fallback=True)
                emit_progress("processing", 65.0)
                pred_roi = self._cv_harmonic_inpaint(roi_rgb, roi_mask)

            full_pred_rgb.paste(pred_roi, (roi_x0, roi_y0))

        self._check_cancelled(cancel_event)
        emit_progress("compositing", 85.0)
        composited_rgb = Image.composite(full_pred_rgb, orig_rgb, strict_mask)

        if orig_alpha is not None:
            out_rgba = composited_rgb.convert("RGBA")
            out_rgba.putalpha(orig_alpha)
            return out_rgba
        return composited_rgb

    @staticmethod
    def _detect_watermark_mask(
        image: Image.Image,
        roi_mask: Optional[Image.Image] = None,
    ) -> Image.Image:
        """Detects watermark regions using local high-pass, saturation, edge, and spatial priors."""
        import numpy as np  # type: ignore
        from scipy.ndimage import (  # type: ignore
            binary_closing,
            binary_dilation,
            gaussian_filter,
            label,
            sobel,
        )

        rgb = image.convert("RGB")
        w, h = rgb.size
        arr = np.asarray(rgb, dtype=np.float32) / 255.0

        lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
        c_max = arr.max(axis=2)
        c_min = arr.min(axis=2)
        sat = np.where(c_max > 1e-6, (c_max - c_min) / (c_max + 1e-6), 0.0)

        bg_fine = gaussian_filter(lum, sigma=2.2)
        bg_med = gaussian_filter(lum, sigma=6.0)
        res_fine = np.abs(lum - bg_fine)
        res_med = np.abs(lum - bg_med)

        gx = sobel(lum, axis=1)
        gy = sobel(lum, axis=0)
        grad = np.hypot(gx, gy) / 4.0

        if roi_mask is not None:
            roi_l = roi_mask.convert("L")
            if roi_l.size != (w, h):
                roi_l = roi_l.resize((w, h), Image.Resampling.BILINEAR)
            roi_bin = np.asarray(roi_l, dtype=np.uint8) > 16
            if not roi_bin.any():
                return Image.new("L", (w, h), 0)

            stroke_score = (res_fine * 0.65 + res_med * 0.35 + grad * 0.25) * (1.0 - np.clip(sat * 0.6, 0.0, 0.5))
            labeled_roi, num_comp = label(roi_bin, structure=np.ones((3, 3), dtype=np.uint8))
            cand = np.zeros((h, w), dtype=bool)
            for comp_idx in range(1, num_comp + 1):
                comp = labeled_roi == comp_idx
                comp_vals = stroke_score[comp]
                thresh = max(0.025, float(np.percentile(comp_vals, 55)) if comp_vals.size > 0 else 0.025)
                comp_med_lum = float(np.median(lum[comp]))
                comp_cand = comp & (
                    (stroke_score > thresh)
                    | (res_fine > 0.03)
                    | (np.abs(lum - comp_med_lum) > 0.04)
                )
                if int(comp_cand.sum()) < max(4, int(comp.sum() * 0.03)):
                    # User painted a tight mask over a low-contrast watermark -> treat entire component as watermark
                    comp_cand = comp
                else:
                    comp_cand = binary_dilation(binary_closing(comp_cand, iterations=1), iterations=2) & comp
                cand |= comp_cand
            return Image.fromarray((cand.astype(np.uint8) * 255), mode="L")

        # Auto detection mode (no user mask provided)
        neutral_weight = 1.0 - np.clip(sat * 2.2, 0.0, 0.78)
        bright_overlay = np.clip((lum - 0.68) * 2.5, 0.0, 1.0)
        dark_overlay = np.clip((0.28 - lum) * 2.2, 0.0, 1.0)
        overlay_boost = 1.0 + 0.35 * np.maximum(bright_overlay, dark_overlay)

        # Edge/corner prior (typical corner text & edge stamp positions)
        yy, xx = np.mgrid[0:h, 0:w]
        margin_mask = (
            (yy < max(16, int(round(h * 0.22))))
            | (yy >= h - max(16, int(round(h * 0.22))))
            | (xx < max(16, int(round(w * 0.22))))
            | (xx >= w - max(16, int(round(w * 0.22))))
        )
        spatial_prior = np.where(margin_mask, 1.35, 0.85)

        score = (res_fine * 0.75 + res_med * 0.45 + grad * 0.3) * neutral_weight * overlay_boost * spatial_prior
        raw_cand = (score > 0.085) & (res_fine > 0.032)
        closed = binary_closing(raw_cand, iterations=1)

        labeled, num_features = label(closed)
        filtered = np.zeros((h, w), dtype=bool)
        total_area = float(w * h)
        min_comp_area = max(8, int(round(total_area * 0.00012)))
        max_comp_area = max(64, int(round(total_area * 0.22)))

        for comp_idx in range(1, num_features + 1):
            comp = labeled == comp_idx
            area = int(comp.sum())
            if area < min_comp_area or area > max_comp_area:
                continue
            c_ys, c_xs = np.where(comp)
            cy0, cy1 = int(c_ys.min()), int(c_ys.max()) + 1
            cx0, cx1 = int(c_xs.min()), int(c_xs.max()) + 1
            box_area = max(1, (cy1 - cy0) * (cx1 - cx0))
            # Text/logo watermarks have moderate stroke density & high local residual compared to scene patches
            mean_res = float(res_fine[comp].mean())
            mean_sat = float(sat[comp].mean())
            in_margin = bool((comp & margin_mask).any())
            fill_ratio = area / box_area
            if in_margin and mean_res > 0.04 and (mean_sat < 0.38 or fill_ratio < 0.75):
                filtered |= comp
            elif mean_res > 0.065 and mean_sat < 0.26 and 0.08 <= fill_ratio <= 0.72:
                filtered |= comp

        if filtered.any():
            filtered = binary_dilation(filtered, iterations=3)

        return Image.fromarray((filtered.astype(np.uint8) * 255), mode="L")

    # --- Local Diffusers Generative Engine & Generative Tools ---

    @staticmethod
    def _align_diffusers_size(
        width: int,
        height: int,
        *,
        max_side: int = 1024,
        min_side: int = 64,
    ) -> Tuple[int, int]:
        scale = min(1.0, max_side / max(1, width, height))
        sw = width * scale
        sh = height * scale
        aw = max(min_side, min(max_side, int(round(sw / 8.0)) * 8))
        ah = max(min_side, min(max_side, int(round(sh / 8.0)) * 8))
        return aw, ah

    @staticmethod
    def _is_invalid_diffusers_frame(image: Image.Image) -> bool:
        import numpy as np  # type: ignore

        arr = np.asarray(image.convert("RGB"), dtype=np.float32)
        if np.isnan(arr).any() or np.isinf(arr).any():
            return True
        return float(arr.max()) <= 0.0 and float(arr.min()) >= 0.0

    def _get_diffusers_pipeline(
        self,
        task_kind: str,
        model_id: str,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Tuple[Any, Dict[str, Any], str]:
        specs = GENERATE_MODEL_SPECS if task_kind == "generate" else INPAINT_GEN_MODEL_SPECS
        if model_id not in specs:
            raise PipelineError(
                self._msg(
                    "unknown_generative_model",
                    model_id=model_id,
                    allowed=", ".join(specs.keys()),
                )
            )
        spec = specs[model_id]
        device = "cpu" if force_cpu else get_torch_device()
        cache_key = f"{task_kind}:{model_id}:{device}"

        with self._model_lock:
            self._check_cancelled(cancel_event)
            cached = self._diffusers_pipelines.get(cache_key)
            if cached is not None:
                if not force_cpu:
                    self._record_execution_device(
                        device, self._startup_cpu_reason() if device == "cpu" else None
                    )
                return cached, spec, device

            if self._diffusers_pipelines:
                self._diffusers_pipelines.clear()
                gc.collect()
                try:
                    import torch  # type: ignore

                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                    mps_mod = getattr(torch, "mps", None)
                    if mps_mod is not None and hasattr(mps_mod, "empty_cache"):
                        mps_mod.empty_cache()
                except Exception:
                    pass

            emit_progress("downloading_model", 10.0)
            try:
                import torch  # type: ignore
                from diffusers import (  # type: ignore
                    AutoPipelineForText2Image,
                    DPMSolverMultistepScheduler,
                    StableDiffusionInpaintPipeline,
                    StableDiffusionPipeline,
                )
            except Exception as exc:
                raise PipelineError(self._msg("diffusers_unavailable", exc=exc)) from exc

            ptype = spec["pipeline_type"]
            if ptype == "auto_t2i":
                pipe_cls = AutoPipelineForText2Image
            elif ptype == "sd15_t2i":
                pipe_cls = StableDiffusionPipeline
            else:
                pipe_cls = StableDiffusionInpaintPipeline

            cache_dir = str(self.model_cache_dir / "huggingface" / "hub")
            torch_dtype = torch.float16 if device in ("cuda", "mps") else torch.float32

            def _load_for(target_device: str, target_dtype: Any) -> Any:
                self._check_cancelled(cancel_event)
                try:
                    loaded = pipe_cls.from_pretrained(
                        spec["repo_id"],
                        torch_dtype=target_dtype,
                        safety_checker=None,
                        requires_safety_checker=False,
                        cache_dir=cache_dir,
                    )
                except TypeError:
                    loaded = pipe_cls.from_pretrained(
                        spec["repo_id"],
                        torch_dtype=target_dtype,
                        cache_dir=cache_dir,
                    )
                if cancel_event is not None and cancel_event.is_set():
                    self._cleanup_model_cache_partials()
                    raise JobCancelledError(self._msg("job_cancelled"))
                emit_progress("loading_model", 32.0)
                if ptype == "sd15_t2i" and hasattr(loaded, "scheduler"):
                    try:
                        loaded.scheduler = DPMSolverMultistepScheduler.from_config(
                            loaded.scheduler.config
                        )
                    except Exception:
                        pass
                loaded = loaded.to(target_device)
                if hasattr(loaded, "enable_attention_slicing"):
                    try:
                        loaded.enable_attention_slicing()
                    except Exception:
                        pass
                self._check_cancelled(cancel_event)
                return loaded

            try:
                pipe = _load_for(device, torch_dtype)
                self._diffusers_pipelines[cache_key] = pipe
                if not force_cpu:
                    self._record_execution_device(
                        device, self._startup_cpu_reason() if device == "cpu" else None
                    )
                return pipe, spec, device
            except JobCancelledError:
                self._cleanup_model_cache_partials()
                raise
            except Exception as exc:
                if cancel_event is not None and cancel_event.is_set():
                    self._cleanup_model_cache_partials()
                    raise JobCancelledError(self._msg("job_cancelled")) from exc
                if device != "cpu":
                    reason = self._classify_gpu_fallback_reason(
                        device, exc, f"diffusers_load:{model_id}"
                    )
                    print(f"[PhotoStudio] {reason}", flush=True)
                    self._record_execution_device("cpu", reason, is_fallback=True)
                    self._check_cancelled(cancel_event)
                    cpu_key = f"{task_kind}:{model_id}:cpu"
                    pipe = _load_for("cpu", torch.float32)
                    self._diffusers_pipelines[cpu_key] = pipe
                    return pipe, spec, "cpu"
                raise

    def _run_diffusers_t2i(
        self,
        prompt: str,
        model_id: str,
        width: int,
        height: int,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        pipe, spec, device = self._get_diffusers_pipeline(
            "generate",
            model_id,
            emit_progress,
            force_cpu=force_cpu,
            cancel_event=cancel_event,
        )
        steps = int(spec["num_inference_steps"])
        guidance = float(spec["guidance_scale"])
        emit_progress("generating", 45.0)

        def _step_cb(_pipe: Any, step_idx: int, _ts: Any, callback_kwargs: Dict[str, Any]) -> Dict[str, Any]:
            self._check_cancelled(cancel_event)
            pct = 45.0 + 45.0 * min(1.0, float(step_idx + 1) / max(1, steps))
            emit_progress("generating", pct)
            return callback_kwargs

        try:
            self._check_cancelled(cancel_event)
            kwargs: Dict[str, Any] = {
                "prompt": prompt,
                "width": width,
                "height": height,
                "num_inference_steps": steps,
                "guidance_scale": guidance,
            }
            try:
                out = pipe(**kwargs, callback_on_step_end=_step_cb)
            except TypeError:
                out = pipe(**kwargs)
            self._check_cancelled(cancel_event)
            result = out.images[0].convert("RGB")
            if self._is_invalid_diffusers_frame(result):
                raise RuntimeError("Generated frame was invalid (NaN or blank).")
            return result
        except JobCancelledError:
            raise
        except Exception as exc:
            if device != "cpu" and not force_cpu:
                reason = self._classify_gpu_fallback_reason(
                    device, exc, f"diffusers_t2i:{model_id}"
                )
                print(f"[PhotoStudio] {reason}", flush=True)
                self._record_execution_device("cpu", reason, is_fallback=True)
                return self._run_diffusers_t2i(
                    prompt,
                    model_id,
                    width,
                    height,
                    emit_progress,
                    force_cpu=True,
                    cancel_event=cancel_event,
                )
            raise

    def _run_diffusers_inpaint(
        self,
        image_rgb: Image.Image,
        mask_l: Image.Image,
        prompt: str,
        model_id: str,
        emit_progress: Callable[[str, float], None],
        *,
        force_cpu: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        pipe, spec, device = self._get_diffusers_pipeline(
            "inpaint",
            model_id,
            emit_progress,
            force_cpu=force_cpu,
            cancel_event=cancel_event,
        )
        steps = int(spec["num_inference_steps"])
        guidance = float(spec["guidance_scale"])
        emit_progress("generating", 45.0)

        def _step_cb(_pipe: Any, step_idx: int, _ts: Any, callback_kwargs: Dict[str, Any]) -> Dict[str, Any]:
            self._check_cancelled(cancel_event)
            pct = 45.0 + 42.0 * min(1.0, float(step_idx + 1) / max(1, steps))
            emit_progress("generating", pct)
            return callback_kwargs

        try:
            self._check_cancelled(cancel_event)
            kwargs: Dict[str, Any] = {
                "prompt": prompt,
                "image": image_rgb,
                "mask_image": mask_l,
                "width": image_rgb.width,
                "height": image_rgb.height,
                "num_inference_steps": steps,
                "guidance_scale": guidance,
            }
            try:
                out = pipe(**kwargs, callback_on_step_end=_step_cb)
            except TypeError:
                out = pipe(**kwargs)
            self._check_cancelled(cancel_event)
            result = out.images[0].convert("RGB")
            if self._is_invalid_diffusers_frame(result):
                raise RuntimeError("Inpainted frame was invalid (NaN or blank).")
            return result
        except JobCancelledError:
            raise
        except Exception as exc:
            if device != "cpu" and not force_cpu:
                reason = self._classify_gpu_fallback_reason(
                    device, exc, f"diffusers_inpaint:{model_id}"
                )
                print(f"[PhotoStudio] {reason}", flush=True)
                self._record_execution_device("cpu", reason, is_fallback=True)
                return self._run_diffusers_inpaint(
                    image_rgb,
                    mask_l,
                    prompt,
                    model_id,
                    emit_progress,
                    force_cpu=True,
                    cancel_event=cancel_event,
                )
            raise

    @staticmethod
    def _parse_int_bounded(
        name: str,
        raw: Any,
        lo: int,
        hi: int,
        err_key: str,
        lang: str,
    ) -> int:
        if isinstance(raw, bool):
            raise PipelineError(localize_message(lang, err_key, name=name, lo=lo, hi=hi))
        try:
            fval = float(raw)
        except (TypeError, ValueError) as exc:
            raise PipelineError(localize_message(lang, err_key, name=name, lo=lo, hi=hi)) from exc
        if not math.isfinite(fval) or fval != int(fval):
            raise PipelineError(localize_message(lang, err_key, name=name, lo=lo, hi=hi))
        ival = int(fval)
        if ival < lo or ival > hi:
            raise PipelineError(localize_message(lang, err_key, name=name, lo=lo, hi=hi))
        return ival

    def generate_image(
        self,
        prompt: str,
        *,
        model_id: str = "sd_turbo",
        width: int = 512,
        height: int = 512,
        output_format: str = "auto",
        on_progress: Optional[Callable[[str, float], None]] = None,
        job_id: Optional[str] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> StudioFileRecord:
        """Generates a new root-level original image from a text prompt using a local AI model."""
        raw_emit = on_progress or (lambda _stage, _pct: None)
        clean_prompt = str(prompt or "").strip()
        if not clean_prompt:
            raise PipelineError(self._msg("prompt_required"))

        clean_model = str(model_id or "sd_turbo").strip()
        if clean_model not in GENERATE_MODEL_SPECS:
            raise PipelineError(
                self._msg(
                    "unknown_generative_model",
                    model_id=clean_model,
                    allowed=", ".join(GENERATE_MODEL_SPECS.keys()),
                )
            )

        target_w = self._parse_int_bounded(
            "width", width, GEN_MIN_DIM, GEN_MAX_DIM, "invalid_gen_dimension", self.language
        )
        target_h = self._parse_int_bounded(
            "height", height, GEN_MIN_DIM, GEN_MAX_DIM, "invalid_gen_dimension", self.language
        )
        ext = self._resolve_generate_extension(output_format)

        own_job_id: Optional[str] = None
        if cancel_event is None:
            own_job_id, cancel_event = self.register_job(job_id)

        tel, prev_tel = self._begin_job_telemetry(job_id or own_job_id)
        emit = self._wrap_monotonic_progress(raw_emit)

        try:
            self._check_cancelled(cancel_event)
            emit("preparing", 5.0)
            infer_w, infer_h = self._align_diffusers_size(target_w, target_h, max_side=1024, min_side=64)

            with self._gpu_semaphore:
                self._check_cancelled(cancel_event)
                if self._generate_runner is not None:
                    dev = get_torch_device()
                    raw_out = self._generate_runner(clean_prompt, clean_model, target_w, target_h, emit)
                    self._check_cancelled(cancel_event)
                    self._record_execution_device(
                        dev, self._startup_cpu_reason() if dev == "cpu" else None
                    )
                    if not isinstance(raw_out, Image.Image):
                        raw_out = Image.open(io.BytesIO(raw_out))
                    generated = raw_out.convert("RGB")
                else:
                    generated = self._run_diffusers_t2i(
                        clean_prompt,
                        clean_model,
                        infer_w,
                        infer_h,
                        emit,
                        cancel_event=cancel_event,
                    )

            self._check_cancelled(cancel_event)
            if generated.size != (target_w, target_h):
                generated = generated.resize((target_w, target_h), Image.Resampling.LANCZOS)

            emit("saving", 95.0)
            slug = re.sub(r"[^a-z0-9]+", "-", clean_prompt.lower()).strip("-")[:24] or "image"
            filename = f"gen-{slug}-{uuid.uuid4().hex[:6]}.{ext}"
            target = self.validate_filename(filename, allow_missing=True)

            img_to_save, pil_format, save_kwargs = self._prepare_image_for_save(generated, ext)
            with self._version_lock:
                self._check_cancelled(cancel_event)
                tmp_path = self.working_dir / f".tmp_gen_{uuid.uuid4().hex}.{ext}"
                try:
                    img_to_save.save(tmp_path, format=pil_format, **save_kwargs)
                    self._check_cancelled(cancel_event)
                    os.replace(tmp_path, target)
                finally:
                    if tmp_path.exists():
                        tmp_path.unlink(missing_ok=True)

            with self._undo_lock:
                self._undo_stack.append(
                    UndoAction(
                        tool="generate_image",
                        items=(
                            UndoItem(
                                filename=target.name,
                                created_version_id="original",
                                created_path=target,
                                previous_active_version_id="original",
                                is_new_original=True,
                            ),
                        ),
                    )
                )

            record = self._build_file_record(target)
            emit("complete", 100.0)
            return record
        except JobCancelledError:
            self._cleanup_model_cache_partials()
            self._cleanup_working_temp_files()
            raise
        finally:
            self._end_job_telemetry(tel, prev_tel)
            if own_job_id is not None:
                self.unregister_job(own_job_id)

    # --- Tool Implementations ---

    def _tool_ai_edit(
        self,
        image: Image.Image,
        mask_bytes: Optional[bytes | bytearray | memoryview],
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        import numpy as np  # type: ignore

        self._check_cancelled(cancel_event)
        clean_prompt = str(params.get("prompt") or "").strip()
        if not clean_prompt:
            raise PipelineError(self._msg("prompt_required"))

        clean_model = str(params.get("model_id") or "sd_15_inpaint").strip()
        if clean_model not in INPAINT_GEN_MODEL_SPECS:
            raise PipelineError(
                self._msg(
                    "unknown_generative_model",
                    model_id=clean_model,
                    allowed=", ".join(INPAINT_GEN_MODEL_SPECS.keys()),
                )
            )

        if not mask_bytes:
            raise PipelineError(self._msg("ai_edit_requires_mask"))
        strict_mask = self._decode_mask_bytes(mask_bytes, image.size, lang=self.language)
        if strict_mask.getextrema()[1] == 0:
            raise PipelineError(self._msg("ai_edit_requires_mask"))

        has_alpha = image.mode in ("RGBA", "LA", "PA")
        orig_alpha = image.getchannel("A") if has_alpha else None
        orig_rgb = image.convert("RGB")

        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            if self._generative_inpaint_runner is not None:
                dev = get_torch_device()
                runner_res = self._generative_inpaint_runner(
                    image, strict_mask, clean_prompt, clean_model, emit_progress
                )
                self._check_cancelled(cancel_event)
                self._record_execution_device(
                    dev, self._startup_cpu_reason() if dev == "cpu" else None
                )
                if not isinstance(runner_res, Image.Image):
                    runner_res = Image.open(io.BytesIO(runner_res))
                pred_rgb = runner_res.convert("RGB")
                if pred_rgb.size != orig_rgb.size:
                    pred_rgb = pred_rgb.resize(orig_rgb.size, Image.Resampling.LANCZOS)
                emit_progress("compositing", 90.0)
                composited_rgb = Image.composite(pred_rgb, orig_rgb, strict_mask)
            else:
                mask_arr = np.asarray(strict_mask, dtype=np.uint8)
                w, h = orig_rgb.size
                roi_groups = self._group_mask_rois(mask_arr, w, h)
                full_pred_rgb = orig_rgb.copy()
                total_rois = max(1, len(roi_groups))

                for roi_idx, (roi_x0, roi_y0, roi_x1, roi_y1) in enumerate(roi_groups):
                    self._check_cancelled(cancel_event)
                    roi_rgb = orig_rgb.crop((roi_x0, roi_y0, roi_x1, roi_y1))
                    roi_mask = strict_mask.crop((roi_x0, roi_y0, roi_x1, roi_y1))
                    rw, rh = roi_rgb.size
                    infer_w, infer_h = self._align_diffusers_size(rw, rh, max_side=1024, min_side=64)
                    infer_rgb = (
                        roi_rgb.resize((infer_w, infer_h), Image.Resampling.LANCZOS)
                        if (infer_w, infer_h) != (rw, rh)
                        else roi_rgb
                    )
                    infer_mask = (
                        roi_mask.resize((infer_w, infer_h), Image.Resampling.BILINEAR)
                        if (infer_w, infer_h) != (rw, rh)
                        else roi_mask
                    )

                    def _roi_prog(stage: str, pct: float, _idx: int = roi_idx) -> None:
                        if total_rois == 1:
                            emit_progress(stage, pct)
                        else:
                            scaled = (_idx * 100.0 + pct) / total_rois
                            emit_progress(stage, min(88.0, scaled))

                    pred_roi = self._run_diffusers_inpaint(
                        infer_rgb,
                        infer_mask,
                        clean_prompt,
                        clean_model,
                        _roi_prog,
                        cancel_event=cancel_event,
                    )
                    if pred_roi.size != (rw, rh):
                        pred_roi = pred_roi.resize((rw, rh), Image.Resampling.LANCZOS)
                    full_pred_rgb.paste(pred_roi, (roi_x0, roi_y0))

                self._check_cancelled(cancel_event)
                emit_progress("compositing", 90.0)
                composited_rgb = Image.composite(full_pred_rgb, orig_rgb, strict_mask)

        if orig_alpha is not None:
            out_rgba = composited_rgb.convert("RGBA")
            out_rgba.putalpha(orig_alpha)
            return out_rgba
        return composited_rgb

    def _tool_image_extend(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        import numpy as np  # type: ignore
        from scipy.ndimage import distance_transform_edt, gaussian_filter  # type: ignore

        self._check_cancelled(cancel_event)
        direction = str(params.get("extend_direction") or "").strip().lower()
        if direction not in EXTEND_DIRECTIONS:
            raise PipelineError(
                self._msg(
                    "invalid_extend_direction",
                    allowed=", ".join(EXTEND_DIRECTIONS),
                    direction=direction,
                )
            )

        extend_px = self._parse_int_bounded(
            "extend_px",
            params.get("extend_px", 256),
            EXTEND_MIN_PX,
            EXTEND_MAX_PX,
            "invalid_extend_px",
            self.language,
        )

        clean_model = str(params.get("model_id") or "sd_15_inpaint").strip()
        if clean_model not in INPAINT_GEN_MODEL_SPECS:
            raise PipelineError(
                self._msg(
                    "unknown_generative_model",
                    model_id=clean_model,
                    allowed=", ".join(INPAINT_GEN_MODEL_SPECS.keys()),
                )
            )

        user_prompt = str(params.get("prompt") or "").strip()
        w, h = image.size
        has_alpha = _has_meaningful_alpha(image)
        orig_alpha = image.getchannel("A") if has_alpha else None
        orig_rgb = image.convert("RGB")

        if direction == "left":
            new_w, new_h = w + extend_px, h
            ox, oy = extend_px, 0
        elif direction == "right":
            new_w, new_h = w + extend_px, h
            ox, oy = 0, 0
        elif direction == "up":
            new_w, new_h = w, h + extend_px
            ox, oy = 0, extend_px
        else:
            new_w, new_h = w, h + extend_px
            ox, oy = 0, 0

        emit_progress("preparing", 10.0)

        # Build strict mask (255 strictly in extension strip, 0 inside original bounds)
        strict_arr = np.full((new_h, new_w), 255, dtype=np.uint8)
        strict_arr[oy : oy + h, ox : ox + w] = 0
        strict_mask = Image.fromarray(strict_arr, mode="L")

        # Initialize expanded canvas with smooth boundary extrapolation so diffusion has seamless edge priors
        base_canvas = np.zeros((new_h, new_w, 3), dtype=np.float32)
        orig_arr = np.asarray(orig_rgb, dtype=np.float32)
        base_canvas[oy : oy + h, ox : ox + w] = orig_arr
        ext_bin = strict_arr > 0
        if ext_bin.any():
            _, nearest_idx = distance_transform_edt(ext_bin, return_indices=True)
            base_canvas[ext_bin] = base_canvas[nearest_idx[0][ext_bin], nearest_idx[1][ext_bin]]
            for sigma in (12.0, 5.0):
                blurred = np.stack(
                    [gaussian_filter(base_canvas[:, :, c], sigma=sigma, mode="nearest") for c in range(3)],
                    axis=2,
                )
                base_canvas[ext_bin] = blurred[ext_bin]

        expanded_rgb = Image.fromarray(np.clip(np.round(base_canvas), 0, 255).astype(np.uint8), mode="RGB")
        expanded_rgb.paste(orig_rgb, (ox, oy))

        # Slight 4px overlap mask inside original seam improves transition without overwriting original after composite
        seam = min(4, w // 4, h // 4)
        infer_arr = strict_arr.copy()
        if direction == "left" and seam > 0:
            infer_arr[:, ox : ox + seam] = 255
        elif direction == "right" and seam > 0:
            infer_arr[:, max(0, ox + w - seam) : ox + w] = 255
        elif direction == "up" and seam > 0:
            infer_arr[oy : oy + seam, :] = 255
        elif direction == "down" and seam > 0:
            infer_arr[max(0, oy + h - seam) : oy + h, :] = 255
        infer_mask_full = Image.fromarray(infer_arr, mode="L")

        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            if self._generative_inpaint_runner is not None:
                dev = get_torch_device()
                runner_input = expanded_rgb
                if orig_alpha is not None:
                    runner_rgba = expanded_rgb.convert("RGBA")
                    tmp_alpha = Image.new("L", (new_w, new_h), 255)
                    tmp_alpha.paste(orig_alpha, (ox, oy))
                    runner_rgba.putalpha(tmp_alpha)
                    runner_input = runner_rgba
                runner_res = self._generative_inpaint_runner(
                    runner_input, strict_mask, user_prompt, clean_model, emit_progress
                )
                self._check_cancelled(cancel_event)
                self._record_execution_device(
                    dev, self._startup_cpu_reason() if dev == "cpu" else None
                )
                if not isinstance(runner_res, Image.Image):
                    runner_res = Image.open(io.BytesIO(runner_res))
                pred_rgb = runner_res.convert("RGB")
                if pred_rgb.size != (new_w, new_h):
                    pred_rgb = pred_rgb.resize((new_w, new_h), Image.Resampling.LANCZOS)
            else:
                effective_prompt = (
                    user_prompt
                    or "seamless natural continuation of the scene, matching lighting, perspective, colors, and textures"
                )
                infer_w, infer_h = self._align_diffusers_size(new_w, new_h, max_side=1024, min_side=64)
                infer_rgb = (
                    expanded_rgb.resize((infer_w, infer_h), Image.Resampling.LANCZOS)
                    if (infer_w, infer_h) != (new_w, new_h)
                    else expanded_rgb
                )
                infer_mask = (
                    infer_mask_full.resize((infer_w, infer_h), Image.Resampling.BILINEAR)
                    if (infer_w, infer_h) != (new_w, new_h)
                    else infer_mask_full
                )
                pred_rgb = self._run_diffusers_inpaint(
                    infer_rgb,
                    infer_mask,
                    effective_prompt,
                    clean_model,
                    emit_progress,
                    cancel_event=cancel_event,
                )
                if pred_rgb.size != (new_w, new_h):
                    pred_rgb = pred_rgb.resize((new_w, new_h), Image.Resampling.LANCZOS)

        self._check_cancelled(cancel_event)
        emit_progress("compositing", 90.0)
        composited_rgb = Image.composite(pred_rgb, expanded_rgb, strict_mask)

        if orig_alpha is not None:
            out_rgba = composited_rgb.convert("RGBA")
            out_alpha = Image.new("L", (new_w, new_h), 255)
            out_alpha.paste(orig_alpha, (ox, oy))
            out_rgba.putalpha(out_alpha)
            return out_rgba
        return composited_rgb

    def _tool_magic_eraser(
        self,
        image: Image.Image,
        mask_bytes: Optional[bytes | bytearray | memoryview],
        _params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        if not mask_bytes:
            raise PipelineError(self._msg("magic_eraser_requires_mask"))
        mask_img = self._decode_mask_bytes(mask_bytes, image.size, lang=self.language)
        if mask_img.getextrema()[1] == 0:
            raise PipelineError(self._msg("magic_eraser_requires_mask"))
        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            return self._run_inpaint(
                image, mask_img, emit_progress, cancel_event=cancel_event
            )

    def _tool_watermark_remover(
        self,
        image: Image.Image,
        mask_bytes: Optional[bytes | bytearray | memoryview],
        _params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        user_mask: Optional[Image.Image] = None
        if mask_bytes:
            decoded = self._decode_mask_bytes(mask_bytes, image.size, lang=self.language)
            if decoded.getextrema()[1] > 0:
                user_mask = decoded

        emit_progress("detecting_watermark", 20.0)
        self._check_cancelled(cancel_event)
        if user_mask is not None:
            wm_mask = self._detect_watermark_mask(image, roi_mask=user_mask)
            if wm_mask.getextrema()[1] == 0:
                wm_mask = user_mask
        else:
            wm_mask = self._detect_watermark_mask(image, roi_mask=None)
            if wm_mask.getextrema()[1] == 0:
                emit_progress("processing", 90.0)
                return image.copy()

        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            return self._run_inpaint(
                image, wm_mask, emit_progress, cancel_event=cancel_event
            )

    def _tool_upscale(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        scale = int(params.get("scale", 2))
        if scale not in (2, 4):
            raise PipelineError(self._msg("unsupported_upscale_scale", scale=scale))
        model_key = "upscale_x4" if scale == 4 else "upscale_x2"
        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            return self._run_spandrel_tiled(
                image, model_key, emit_progress, cancel_event=cancel_event
            )

    def _tool_enhance(
        self,
        image: Image.Image,
        _params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        orig_size = image.size
        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            try:
                enhanced = self._run_spandrel_tiled(
                    image, "enhance_1x", emit_progress, cancel_event=cancel_event
                )
            except JobCancelledError:
                raise
            except Exception as exc:
                print(
                    f"[PhotoStudio] enhance_1x failed ({exc}); falling back to upscale_x2 + LANCZOS.",
                    flush=True,
                )
                # Fallback to RealESRGAN_x2plus + high-quality LANCZOS downscale back to 1x
                enhanced = self._run_spandrel_tiled(
                    image, "upscale_x2", emit_progress, cancel_event=cancel_event
                )
                tel: Optional[_ExecutionTelemetry] = getattr(self._tls, "telemetry", None)
                if tel is not None and not tel.fallback_triggered and tel.actual_device == "cpu" and not tel.fallback_reason:
                    self._record_execution_device(
                        "cpu", f"enhance_1x unavailable; fell back to upscale_x2 on CPU ({exc})", is_fallback=True
                    )
            self._check_cancelled(cancel_event)
            if enhanced.size != orig_size:
                enhanced = enhanced.resize(orig_size, Image.Resampling.LANCZOS)
            return enhanced

    def _tool_remove_bg(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Tuple[Image.Image, bool]:
        self._check_cancelled(cancel_event)
        bg_mode = str(params.get("bg_mode", "transparent")).strip().lower()
        if bg_mode not in ("transparent", "color"):
            raise PipelineError(self._msg("invalid_bg_mode", bg_mode=bg_mode))

        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            fg_rgba = self._run_rembg(
                image, only_mask=False, emit_progress=emit_progress, cancel_event=cancel_event
            )

        if fg_rgba.mode != "RGBA":
            fg_rgba = fg_rgba.convert("RGBA")

        if bg_mode == "transparent":
            return fg_rgba, True

        rgb = parse_hex_color(str(params.get("bg_color", "#0a84ff")), lang=self.language)
        backdrop = Image.new("RGBA", fg_rgba.size, (*rgb, 255))
        composited = Image.alpha_composite(backdrop, fg_rgba)
        return composited.convert("RGB"), False

    def _tool_blur_bg(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
        *,
        cancel_event: Optional[threading.Event] = None,
    ) -> Image.Image:
        self._check_cancelled(cancel_event)
        raw_level = params.get("level", 40)
        try:
            level = int(round(float(raw_level)))
        except (TypeError, ValueError) as exc:
            raise PipelineError(self._msg("invalid_blur_level", raw_level=raw_level)) from exc
        level = max(1, min(100, level))

        with self._gpu_semaphore:
            self._check_cancelled(cancel_event)
            mask_img = self._run_rembg(
                image, only_mask=True, emit_progress=emit_progress, cancel_event=cancel_event
            )

        self._check_cancelled(cancel_event)
        if mask_img.mode == "RGBA":
            alpha_mask = mask_img.getchannel("A")
        else:
            alpha_mask = mask_img.convert("L")

        if alpha_mask.size != image.size:
            alpha_mask = alpha_mask.resize(image.size, Image.Resampling.LANCZOS)

        # Slightly feather mask edges for smooth portrait-style transition
        alpha_mask = alpha_mask.filter(ImageFilter.GaussianBlur(radius=1.2))
        radius = max(1.0, level * 0.45)

        emit_progress("compositing", 85.0)
        has_alpha = _has_meaningful_alpha(image)
        base_rgb = image.convert("RGB")
        blurred_rgb = base_rgb.filter(ImageFilter.GaussianBlur(radius=radius))
        composited_rgb = Image.composite(base_rgb, blurred_rgb, alpha_mask)

        if has_alpha:
            out_rgba = composited_rgb.convert("RGBA")
            out_rgba.putalpha(image.getchannel("A"))
            return out_rgba
        return composited_rgb

    def _tool_crop(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
    ) -> Image.Image:
        src_w, src_h = image.size
        crop_vals = (
            params.get("crop_x"),
            params.get("crop_y"),
            params.get("crop_w"),
            params.get("crop_h"),
        )
        if any(v is not None for v in crop_vals):
            if any(v is None for v in crop_vals):
                raise PipelineError(self._msg("crop_vals_incomplete"))
            try:
                cx = float(crop_vals[0])
                cy = float(crop_vals[1])
                cw = float(crop_vals[2])
                ch = float(crop_vals[3])
            except (TypeError, ValueError) as exc:
                raise PipelineError(self._msg("crop_coords_not_numbers")) from exc

            if cx < -1e-6 or cy < -1e-6 or cw <= 0.0 or ch <= 0.0 or cx >= 1.0 or cy >= 1.0:
                raise PipelineError(self._msg("crop_coords_out_of_range"))
            cx = max(0.0, min(1.0, cx))
            cy = max(0.0, min(1.0, cy))
            cw = max(0.0, min(1.0 - cx, cw))
            ch = max(0.0, min(1.0 - cy, ch))
            if cw <= 0.0 or ch <= 0.0:
                raise PipelineError(self._msg("crop_region_empty"))

            crop_w_px = max(1, min(src_w, int(round(cw * src_w))))
            crop_h_px = max(1, min(src_h, int(round(ch * src_h))))
            left = max(0, min(src_w - crop_w_px, int(round(cx * src_w))))
            top = max(0, min(src_h - crop_h_px, int(round(cy * src_h))))
            right = left + crop_w_px
            bottom = top + crop_h_px
            emit_progress("cropping", 55.0)
            return image.crop((left, top, right, bottom))

        raw_mode = params.get("crop_mode")
        crop_mode = str(raw_mode).strip().lower() if raw_mode not in (None, "") else ""
        if crop_mode and crop_mode not in ("keep_aspect", "ratio", "custom"):
            raise PipelineError(self._msg("invalid_crop_mode"))

        raw_w = params.get("width")
        raw_h = params.get("height")
        target_w = int(raw_w) if raw_w not in (None, "", 0) else None
        target_h = int(raw_h) if raw_h not in (None, "", 0) else None
        if target_w is not None and target_w <= 0:
            raise PipelineError(self._msg("width_positive"))
        if target_h is not None and target_h <= 0:
            raise PipelineError(self._msg("height_positive"))

        if crop_mode == "ratio":
            rw = target_w or src_w
            rh = target_h or src_h
            src_ratio = src_w / src_h
            target_ratio = rw / rh
            if src_ratio > target_ratio:
                crop_h_px = src_h
                crop_w_px = max(1, min(src_w, int(round(src_h * target_ratio))))
            else:
                crop_w_px = src_w
                crop_h_px = max(1, min(src_h, int(round(src_w / target_ratio))))
        elif crop_mode == "custom":
            crop_w_px = min(src_w, target_w) if target_w is not None else src_w
            crop_h_px = min(src_h, target_h) if target_h is not None else src_h
        else:
            crop_w_px = src_w
            crop_h_px = src_h

        left = (src_w - crop_w_px) // 2
        top = (src_h - crop_h_px) // 2
        emit_progress("cropping", 55.0)
        return image.crop((left, top, left + crop_w_px, top + crop_h_px))

    def _tool_resize(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
    ) -> Image.Image:
        src_w, src_h = image.size
        raw_w = params.get("width")
        raw_h = params.get("height")
        keep_aspect = bool(params.get("keep_aspect", True))
        raw_fit_mode = params.get("fit_mode")
        fit_mode = str(raw_fit_mode).strip().lower() if raw_fit_mode not in (None, "") else ""

        if fit_mode and fit_mode not in ("contain", "cover", "stretch"):
            raise PipelineError(self._msg("invalid_fit_mode"))

        crop_vals = (
            params.get("crop_x"),
            params.get("crop_y"),
            params.get("crop_w"),
            params.get("crop_h"),
        )
        working_image = image
        if any(v is not None for v in crop_vals):
            if any(v is None for v in crop_vals):
                raise PipelineError(self._msg("crop_vals_incomplete"))
            try:
                cx = float(crop_vals[0])
                cy = float(crop_vals[1])
                cw = float(crop_vals[2])
                ch = float(crop_vals[3])
            except (TypeError, ValueError) as exc:
                raise PipelineError(self._msg("crop_coords_not_numbers")) from exc

            if cx < -1e-6 or cy < -1e-6 or cw <= 0.0 or ch <= 0.0 or cx >= 1.0 or cy >= 1.0:
                raise PipelineError(self._msg("crop_coords_out_of_range"))
            cx = max(0.0, min(1.0, cx))
            cy = max(0.0, min(1.0, cy))
            cw = max(0.0, min(1.0 - cx, cw))
            ch = max(0.0, min(1.0 - cy, ch))
            if cw <= 0.0 or ch <= 0.0:
                raise PipelineError(self._msg("crop_region_empty"))

            left = max(0, min(src_w - 1, int(round(cx * src_w))))
            top = max(0, min(src_h - 1, int(round(cy * src_h))))
            right = max(left + 1, min(src_w, int(round((cx + cw) * src_w))))
            bottom = max(top + 1, min(src_h, int(round((cy + ch) * src_h))))
            working_image = image.crop((left, top, right, bottom))

        work_w, work_h = working_image.size

        target_w = int(raw_w) if raw_w not in (None, "", 0) else None
        target_h = int(raw_h) if raw_h not in (None, "", 0) else None

        if target_w is not None and target_w <= 0:
            raise PipelineError(self._msg("width_positive"))
        if target_h is not None and target_h <= 0:
            raise PipelineError(self._msg("height_positive"))
        if target_w is None and target_h is None:
            raise PipelineError(self._msg("resize_needs_dimension"))

        if fit_mode == "cover":
            if target_w is not None and target_h is not None:
                new_w, new_h = target_w, target_h
            elif target_w is not None:
                new_w = target_w
                new_h = max(1, int(round(work_h * (target_w / work_w))))
            else:
                assert target_h is not None
                new_h = target_h
                new_w = max(1, int(round(work_w * (target_h / work_h))))
            emit_progress("resizing", 55.0)
            return ImageOps.fit(working_image, (new_w, new_h), method=Image.Resampling.LANCZOS)

        effective_keep_aspect = (
            True if fit_mode == "contain" else False if fit_mode == "stretch" else keep_aspect
        )

        if effective_keep_aspect:
            if target_w is not None and target_h is not None:
                ratio = min(target_w / work_w, target_h / work_h)
                new_w = max(1, int(round(work_w * ratio)))
                new_h = max(1, int(round(work_h * ratio)))
            elif target_w is not None:
                new_w = target_w
                new_h = max(1, int(round(work_h * (target_w / work_w))))
            else:
                assert target_h is not None
                new_h = target_h
                new_w = max(1, int(round(work_w * (target_h / work_h))))
        else:
            new_w = target_w if target_w is not None else work_w
            new_h = target_h if target_h is not None else work_h

        emit_progress("resizing", 55.0)
        return working_image.resize((new_w, new_h), Image.Resampling.LANCZOS)

    # --- Color Correction & Curated Presets (CPU) ---

    COLOR_CORRECTION_BOUNDS: Dict[str, Tuple[float, float]] = {
        "brightness": (-100.0, 100.0),
        "contrast": (-100.0, 100.0),
        "saturation": (-100.0, 100.0),
        "vibrance": (-100.0, 100.0),
        "temperature": (-100.0, 100.0),
        "tint": (-100.0, 100.0),
        "red": (-100.0, 100.0),
        "green": (-100.0, 100.0),
        "blue": (-100.0, 100.0),
        "sharpness": (0.0, 100.0),
    }

    PRESET_SCHEMAS: Dict[str, Dict[str, Tuple[str, Any, Any]]] = {
        "sepia": {
            "warmth": ("number", (0.0, 100.0), 50.0),
            "fade": ("number", (0.0, 100.0), 15.0),
        },
        "monochrome": {
            "contrast": ("number", (-50.0, 50.0), 15.0),
            "channel_filter": ("enum", ("neutral", "red", "green", "blue"), "neutral"),
        },
        "old_photo": {
            "grain": ("number", (0.0, 100.0), 40.0),
            "vignette": ("number", (0.0, 100.0), 45.0),
            "yellowing": ("number", (0.0, 100.0), 55.0),
        },
        "vintage_film": {
            "matte": ("number", (0.0, 100.0), 35.0),
            "grain": ("number", (0.0, 100.0), 25.0),
        },
        "cinematic": {
            "teal_shadows": ("number", (0.0, 100.0), 55.0),
            "orange_highlights": ("number", (0.0, 100.0), 55.0),
        },
        "golden_hour": {
            "sun_glow": ("number", (0.0, 100.0), 50.0),
            "warmth": ("number", (0.0, 100.0), 60.0),
        },
        "cool_arctic": {
            "frost_tint": ("number", (0.0, 100.0), 50.0),
            "crispness": ("number", (0.0, 100.0), 35.0),
        },
        "vivid_pop": {
            "color_boost": ("number", (0.0, 100.0), 60.0),
            "clarity": ("number", (0.0, 100.0), 40.0),
        },
        "matte_pastel": {
            "fade": ("number", (0.0, 100.0), 50.0),
            "softness": ("number", (0.0, 100.0), 30.0),
        },
        "noir": {
            "shadow_depth": ("number", (0.0, 100.0), 60.0),
            "vignette": ("number", (0.0, 100.0), 55.0),
        },
        "bleach_bypass": {
            "silver_contrast": ("number", (0.0, 100.0), 60.0),
            "desaturation": ("number", (0.0, 100.0), 55.0),
        },
        "cyberpunk": {
            "magenta_shift": ("number", (0.0, 100.0), 55.0),
            "cyan_shadows": ("number", (0.0, 100.0), 55.0),
        },
        "cross_process": {
            "color_shift": ("number", (0.0, 100.0), 50.0),
            "contrast": ("number", (0.0, 100.0), 35.0),
        },
        "warm_portrait": {
            "skin_softness": ("number", (0.0, 100.0), 35.0),
            "warmth": ("number", (0.0, 100.0), 45.0),
        },
    }

    @staticmethod
    def _parse_bounded_number(
        name: str, raw: Any, lo: float, hi: float, default: float, lang: str = "en"
    ) -> float:
        if raw is None:
            return default
        if isinstance(raw, bool):
            raise PipelineError(localize_message(lang, "param_not_bool", name=name))
        try:
            val = float(raw)
        except (TypeError, ValueError) as exc:
            raise PipelineError(localize_message(lang, "param_not_numeric", name=name, raw=raw)) from exc
        if not math.isfinite(val):
            raise PipelineError(localize_message(lang, "param_not_finite", name=name))
        if val < lo or val > hi:
            raise PipelineError(localize_message(lang, "param_out_of_range", name=name, val=val, lo=lo, hi=hi))
        return val

    @staticmethod
    def _gaussian_blur_float32(arr: Any, sigma: float) -> Any:
        if sigma <= 0.05:
            return arr
        try:
            from scipy.ndimage import gaussian_filter  # type: ignore
            import numpy as np  # type: ignore

            return np.stack(
                [gaussian_filter(arr[:, :, c], sigma=sigma, mode="nearest") for c in range(3)],
                axis=2,
            )
        except Exception:
            import numpy as np  # type: ignore

            u8 = np.clip(np.round(arr * 255.0), 0, 255).astype(np.uint8)
            blurred_im = Image.fromarray(u8, mode="RGB").filter(ImageFilter.GaussianBlur(radius=sigma))
            return np.asarray(blurred_im, dtype=np.float32) / 255.0

    @staticmethod
    def _deterministic_grain(height: int, width: int) -> Any:
        import numpy as np  # type: ignore

        with np.errstate(over="ignore"):
            yy = np.arange(height, dtype=np.uint32)[:, None]
            xx = np.arange(width, dtype=np.uint32)[None, :]
            n = (xx * np.uint32(374761393) + yy * np.uint32(668265263)) ^ np.uint32(0x5BF03635)
            n = (n ^ (n >> np.uint32(13))) * np.uint32(1274126177)
            n = n ^ (n >> np.uint32(16))
            return (n.astype(np.float32) / 4294967295.0) * 2.0 - 1.0

    @staticmethod
    def _radial_vignette_mask(height: int, width: int) -> Any:
        import numpy as np  # type: ignore

        ys = np.linspace(-1.0, 1.0, height, dtype=np.float32)[:, None]
        xs = np.linspace(-1.0, 1.0, width, dtype=np.float32)[None, :]
        dist2 = xs * xs + ys * ys
        return np.clip((dist2 - 0.25) / 1.45, 0.0, 1.0)

    def _tool_color_correction(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import numpy as np  # type: ignore

        parsed: Dict[str, float] = {}
        for key, (lo, hi) in self.COLOR_CORRECTION_BOUNDS.items():
            parsed[key] = self._parse_bounded_number(key, params.get(key), lo, hi, 0.0, lang=self.language)

        has_alpha = image.mode in ("RGBA", "LA", "PA")
        orig_alpha = image.getchannel("A") if has_alpha else None

        if all(abs(v) < 1e-6 for v in parsed.values()):
            emit_progress("color_correction", 90.0)
            return image.copy()

        emit_progress("color_correction", 35.0)
        rgb_img = image.convert("RGB")
        arr = np.asarray(rgb_img, dtype=np.float32) / 255.0

        # 1. White Balance (Temperature & Tint)
        temp = parsed["temperature"] / 100.0
        tint = parsed["tint"] / 100.0
        if temp != 0.0 or tint != 0.0:
            r_wb = 1.0 + 0.22 * temp + 0.10 * tint
            g_wb = 1.0 + 0.04 * temp - 0.18 * tint
            b_wb = 1.0 - 0.24 * temp + 0.10 * tint
            arr[:, :, 0] *= r_wb
            arr[:, :, 1] *= g_wb
            arr[:, :, 2] *= b_wb
            arr = np.clip(arr, 0.0, 1.0)

        # 2. RGB Channel Gains
        r_gain = 1.0 + parsed["red"] / 100.0
        g_gain = 1.0 + parsed["green"] / 100.0
        b_gain = 1.0 + parsed["blue"] / 100.0
        if r_gain != 1.0 or g_gain != 1.0 or b_gain != 1.0:
            arr[:, :, 0] *= r_gain
            arr[:, :, 1] *= g_gain
            arr[:, :, 2] *= b_gain
            arr = np.clip(arr, 0.0, 1.0)

        # 3. Brightness & Contrast
        bri = parsed["brightness"] / 100.0
        con = parsed["contrast"] / 100.0
        if bri != 0.0:
            arr = np.clip(arr + bri * 0.35, 0.0, 1.0)
        if con != 0.0:
            c_factor = (1.0 + con) if con < 0.0 else (1.0 + con * 1.5)
            arr = np.clip((arr - 0.5) * c_factor + 0.5, 0.0, 1.0)

        # 4. Saturation & Vibrance
        sat = parsed["saturation"] / 100.0
        vib = parsed["vibrance"] / 100.0
        if sat != 0.0:
            lum = (0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2])[:, :, None]
            arr = np.clip(lum + (arr - lum) * (1.0 + sat), 0.0, 1.0)
        if vib != 0.0:
            lum = (0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2])[:, :, None]
            pix_sat = (arr.max(axis=2) - arr.min(axis=2))[:, :, None]
            boost = 1.0 + vib * (1.0 - pix_sat)
            arr = np.clip(lum + (arr - lum) * boost, 0.0, 1.0)

        # 5. Unsharp Mask (Sharpness)
        sharp = parsed["sharpness"] / 100.0
        if sharp > 0.0:
            emit_progress("sharpening", 72.0)
            blurred = self._gaussian_blur_float32(arr, sigma=1.1)
            amount = sharp * 1.6
            arr = np.clip(arr + amount * (arr - blurred), 0.0, 1.0)

        out_u8 = np.clip(np.round(arr * 255.0), 0, 255).astype(np.uint8)
        out_rgb = Image.fromarray(out_u8, mode="RGB")
        if orig_alpha is not None:
            out_rgba = out_rgb.convert("RGBA")
            out_rgba.putalpha(orig_alpha)
            return out_rgba
        return out_rgb

    def _tool_presets(
        self,
        image: Image.Image,
        params: Dict[str, Any],
        emit_progress: Callable[[str, float], None],
    ) -> Image.Image:
        import numpy as np  # type: ignore

        raw_preset_id = params.get("preset_id")
        if not isinstance(raw_preset_id, str) or not raw_preset_id.strip():
            raise PipelineError(self._msg("preset_requires_id"))
        preset_id = raw_preset_id.strip().lower()
        if preset_id not in self.PRESET_SCHEMAS:
            raise PipelineError(
                self._msg(
                    "unknown_preset_id",
                    preset_id=preset_id,
                    allowed=sorted(self.PRESET_SCHEMAS.keys()),
                )
            )

        intensity = self._parse_bounded_number(
            "preset_intensity", params.get("preset_intensity"), 0.0, 100.0, 100.0, lang=self.language
        )

        raw_options = params.get("preset_options")
        if raw_options is None:
            opts_in: Dict[str, Any] = {}
        elif isinstance(raw_options, dict):
            opts_in = dict(raw_options)
        else:
            raise PipelineError(self._msg("preset_options_dict"))

        schema = self.PRESET_SCHEMAS[preset_id]
        unknown_keys = [k for k in opts_in.keys() if k not in schema]
        if unknown_keys:
            raise PipelineError(
                self._msg(
                    "unknown_preset_options",
                    unknown_keys=unknown_keys,
                    preset_id=preset_id,
                )
            )

        parsed_opts: Dict[str, Any] = {}
        for opt_key, (kind, constraint, default_val) in schema.items():
            raw_val = opts_in.get(opt_key)
            if kind == "number":
                lo, hi = constraint
                parsed_opts[opt_key] = self._parse_bounded_number(
                    opt_key, raw_val, float(lo), float(hi), float(default_val), lang=self.language
                )
            else:
                if raw_val is None:
                    parsed_opts[opt_key] = default_val
                else:
                    sval = str(raw_val).strip().lower()
                    if sval not in constraint:
                        raise PipelineError(
                            self._msg(
                                "invalid_preset_option_val",
                                raw_val=raw_val,
                                opt_key=opt_key,
                                constraint=constraint,
                            )
                        )
                    parsed_opts[opt_key] = sval

        has_alpha = image.mode in ("RGBA", "LA", "PA")
        orig_alpha = image.getchannel("A") if has_alpha else None

        if intensity <= 0.0:
            emit_progress("applying_preset", 90.0)
            return image.copy()

        emit_progress("applying_preset", 40.0)
        rgb_img = image.convert("RGB")
        base = np.asarray(rgb_img, dtype=np.float32) / 255.0
        h, w = base.shape[:2]
        r = base[:, :, 0]
        g = base[:, :, 1]
        b = base[:, :, 2]
        lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
        styled = base.copy()

        if preset_id == "sepia":
            warmth = parsed_opts["warmth"] / 100.0
            fade = parsed_opts["fade"] / 100.0
            sr = np.clip(0.393 * r + 0.769 * g + 0.189 * b, 0.0, 1.0)
            sg = np.clip(0.349 * r + 0.686 * g + 0.168 * b, 0.0, 1.0)
            sb = np.clip(0.272 * r + 0.534 * g + 0.131 * b, 0.0, 1.0)
            styled[:, :, 0] = np.clip(sr * (1.0 + 0.16 * (warmth - 0.5)) + 0.06 * warmth, 0.0, 1.0)
            styled[:, :, 1] = np.clip(sg * (1.0 + 0.04 * (warmth - 0.5)) + 0.02 * warmth, 0.0, 1.0)
            styled[:, :, 2] = np.clip(sb * (1.0 - 0.22 * warmth), 0.0, 1.0)
            if fade > 0.0:
                lift = 0.16 * fade
                styled = np.clip(styled * (1.0 - lift) + lift * 0.92, 0.0, 1.0)

        elif preset_id == "monochrome":
            con = parsed_opts["contrast"] / 100.0
            ch = parsed_opts["channel_filter"]
            weights = {
                "neutral": (0.2126, 0.7152, 0.0722),
                "red": (0.62, 0.30, 0.08),
                "green": (0.15, 0.75, 0.10),
                "blue": (0.10, 0.25, 0.65),
            }[ch]
            mono = np.clip(weights[0] * r + weights[1] * g + weights[2] * b, 0.0, 1.0)
            c_fac = 1.0 + con * 1.4
            mono = np.clip((mono - 0.5) * c_fac + 0.5, 0.0, 1.0)
            styled[:, :, 0] = mono
            styled[:, :, 1] = mono
            styled[:, :, 2] = mono

        elif preset_id == "old_photo":
            grain_amt = parsed_opts["grain"] / 100.0
            vig_amt = parsed_opts["vignette"] / 100.0
            yellow_amt = parsed_opts["yellowing"] / 100.0
            desat = lum[:, :, None] + (base - lum[:, :, None]) * 0.25
            aged = np.empty_like(desat)
            aged[:, :, 0] = np.clip(desat[:, :, 0] * (1.0 + 0.18 * yellow_amt) + 0.09 * yellow_amt, 0.0, 1.0)
            aged[:, :, 1] = np.clip(desat[:, :, 1] * (1.0 + 0.08 * yellow_amt) + 0.05 * yellow_amt, 0.0, 1.0)
            aged[:, :, 2] = np.clip(desat[:, :, 2] * (1.0 - 0.36 * yellow_amt) + 0.01 * yellow_amt, 0.0, 1.0)
            aged = np.clip((aged - 0.5) * 0.88 + 0.54, 0.0, 1.0)
            if grain_amt > 0.0:
                g_noise = self._deterministic_grain(h, w)[:, :, None] * (0.12 * grain_amt)
                aged = np.clip(aged + g_noise, 0.0, 1.0)
            if vig_amt > 0.0:
                vig = self._radial_vignette_mask(h, w)[:, :, None] * (0.68 * vig_amt)
                aged = np.clip(aged * (1.0 - vig), 0.0, 1.0)
            styled = aged

        elif preset_id == "vintage_film":
            matte = parsed_opts["matte"] / 100.0
            grain_amt = parsed_opts["grain"] / 100.0
            faded = lum[:, :, None] + (base - lum[:, :, None]) * 0.82
            faded = np.clip((faded - 0.5) * 1.12 + 0.5, 0.0, 1.0)
            # Subtle cool-green shadow lift + warm highlight bias
            shadow_w = np.clip(1.0 - lum, 0.0, 1.0)
            high_w = np.clip(lum, 0.0, 1.0)
            faded[:, :, 0] = np.clip(faded[:, :, 0] + 0.05 * high_w - 0.02 * shadow_w, 0.0, 1.0)
            faded[:, :, 1] = np.clip(faded[:, :, 1] + 0.025 * shadow_w + 0.02 * high_w, 0.0, 1.0)
            faded[:, :, 2] = np.clip(faded[:, :, 2] + 0.04 * shadow_w - 0.05 * high_w, 0.0, 1.0)
            if matte > 0.0:
                lift = 0.14 * matte
                faded = np.clip(faded * (1.0 - lift) + lift, 0.0, 1.0)
            if grain_amt > 0.0:
                g_noise = self._deterministic_grain(h, w)[:, :, None] * (0.09 * grain_amt)
                faded = np.clip(faded + g_noise, 0.0, 1.0)
            styled = faded

        elif preset_id == "cinematic":
            teal = parsed_opts["teal_shadows"] / 100.0
            orange = parsed_opts["orange_highlights"] / 100.0
            c_arr = np.clip((base - 0.5) * 1.18 + 0.5, 0.0, 1.0)
            sh_w = np.power(np.clip(1.0 - lum, 0.0, 1.0), 1.35)
            hi_w = np.power(np.clip(lum, 0.0, 1.0), 1.25)
            c_arr[:, :, 0] = np.clip(c_arr[:, :, 0] - 0.16 * teal * sh_w + 0.24 * orange * hi_w, 0.0, 1.0)
            c_arr[:, :, 1] = np.clip(c_arr[:, :, 1] + 0.08 * teal * sh_w + 0.09 * orange * hi_w, 0.0, 1.0)
            c_arr[:, :, 2] = np.clip(c_arr[:, :, 2] + 0.22 * teal * sh_w - 0.20 * orange * hi_w, 0.0, 1.0)
            styled = c_arr

        elif preset_id == "golden_hour":
            glow = parsed_opts["sun_glow"] / 100.0
            warmth = parsed_opts["warmth"] / 100.0
            g_arr = base.copy()
            g_arr[:, :, 0] = np.clip(g_arr[:, :, 0] * (1.0 + 0.22 * warmth) + 0.05 * warmth, 0.0, 1.0)
            g_arr[:, :, 1] = np.clip(g_arr[:, :, 1] * (1.0 + 0.08 * warmth) + 0.02 * warmth, 0.0, 1.0)
            g_arr[:, :, 2] = np.clip(g_arr[:, :, 2] * (1.0 - 0.24 * warmth), 0.0, 1.0)
            if glow > 0.0:
                blurred = self._gaussian_blur_float32(g_arr, sigma=4.0)
                bloom = np.clip((blurred - 0.35) / 0.65, 0.0, 1.0)
                bloom[:, :, 0] *= 1.0
                bloom[:, :, 1] *= 0.85
                bloom[:, :, 2] *= 0.55
                g_arr = np.clip(g_arr + bloom * (0.42 * glow), 0.0, 1.0)
            styled = g_arr

        elif preset_id == "cool_arctic":
            frost = parsed_opts["frost_tint"] / 100.0
            crisp = parsed_opts["crispness"] / 100.0
            a_arr = base.copy()
            a_arr[:, :, 0] = np.clip(a_arr[:, :, 0] * (1.0 - 0.22 * frost), 0.0, 1.0)
            a_arr[:, :, 1] = np.clip(a_arr[:, :, 1] * (1.0 + 0.03 * frost) + 0.02 * frost, 0.0, 1.0)
            a_arr[:, :, 2] = np.clip(a_arr[:, :, 2] * (1.0 + 0.26 * frost) + 0.06 * frost, 0.0, 1.0)
            if crisp > 0.0:
                blurred = self._gaussian_blur_float32(a_arr, sigma=1.1)
                a_arr = np.clip(a_arr + (1.25 * crisp) * (a_arr - blurred), 0.0, 1.0)
                a_arr = np.clip((a_arr - 0.5) * (1.0 + 0.16 * crisp) + 0.5, 0.0, 1.0)
            styled = a_arr

        elif preset_id == "vivid_pop":
            boost = parsed_opts["color_boost"] / 100.0
            clarity = parsed_opts["clarity"] / 100.0
            lum3 = lum[:, :, None]
            pix_sat = (base.max(axis=2) - base.min(axis=2))[:, :, None]
            v_arr = np.clip(lum3 + (base - lum3) * (1.0 + 0.65 * boost + 0.35 * boost * (1.0 - pix_sat)), 0.0, 1.0)
            v_arr = np.clip((v_arr - 0.5) * (1.0 + 0.18 * boost) + 0.5, 0.0, 1.0)
            if clarity > 0.0:
                blurred = self._gaussian_blur_float32(v_arr, sigma=2.2)
                v_arr = np.clip(v_arr + (0.9 * clarity) * (v_arr - blurred), 0.0, 1.0)
            styled = v_arr

        elif preset_id == "matte_pastel":
            fade = parsed_opts["fade"] / 100.0
            softness = parsed_opts["softness"] / 100.0
            lum3 = lum[:, :, None]
            p_arr = lum3 + (base - lum3) * (0.76 - 0.16 * fade)
            p_arr = np.clip((p_arr - 0.5) * (0.92 - 0.18 * fade) + 0.5 + 0.14 * fade, 0.0, 1.0)
            if softness > 0.0:
                blurred = self._gaussian_blur_float32(p_arr, sigma=2.4)
                p_arr = np.clip(p_arr * (1.0 - 0.35 * softness) + blurred * (0.35 * softness), 0.0, 1.0)
            styled = p_arr

        elif preset_id == "noir":
            sh_depth = parsed_opts["shadow_depth"] / 100.0
            vig_amt = parsed_opts["vignette"] / 100.0
            mono = np.clip(0.299 * r + 0.587 * g + 0.114 * b, 0.0, 1.0)
            gamma = 1.0 + 0.75 * sh_depth
            mono = np.power(mono, gamma)
            mono = np.clip((mono - 0.5) * (1.25 + 0.65 * sh_depth) + 0.5, 0.0, 1.0)
            if vig_amt > 0.0:
                vig = self._radial_vignette_mask(h, w) * (0.78 * vig_amt)
                mono = np.clip(mono * (1.0 - vig), 0.0, 1.0)
            styled[:, :, 0] = mono
            styled[:, :, 1] = mono
            styled[:, :, 2] = mono

        elif preset_id == "bleach_bypass":
            silver = parsed_opts["silver_contrast"] / 100.0
            desat = parsed_opts["desaturation"] / 100.0
            lum3 = lum[:, :, None]
            mono_hi = np.clip((lum3 - 0.5) * (1.3 + 0.8 * silver) + 0.5, 0.0, 1.0)
            b_arr = lum3 + (base - lum3) * (1.0 - 0.8 * desat)
            # Soft overlay blend of high-contrast silver layer
            overlay = np.where(
                b_arr < 0.5,
                2.0 * b_arr * mono_hi,
                1.0 - 2.0 * (1.0 - b_arr) * (1.0 - mono_hi),
            )
            mix = 0.35 + 0.55 * silver
            styled = np.clip(b_arr * (1.0 - mix) + overlay * mix, 0.0, 1.0)

        elif preset_id == "cyberpunk":
            magenta = parsed_opts["magenta_shift"] / 100.0
            cyan = parsed_opts["cyan_shadows"] / 100.0
            cy_arr = np.clip((base - 0.5) * 1.24 + 0.5, 0.0, 1.0)
            sh_w = np.power(np.clip(1.0 - lum, 0.0, 1.0), 1.3)
            hi_w = np.power(np.clip(lum, 0.0, 1.0), 0.85)
            cy_arr[:, :, 0] = np.clip(cy_arr[:, :, 0] - 0.14 * cyan * sh_w + 0.30 * magenta * hi_w, 0.0, 1.0)
            cy_arr[:, :, 1] = np.clip(cy_arr[:, :, 1] + 0.18 * cyan * sh_w - 0.18 * magenta * hi_w, 0.0, 1.0)
            cy_arr[:, :, 2] = np.clip(cy_arr[:, :, 2] + 0.28 * cyan * sh_w + 0.24 * magenta * hi_w, 0.0, 1.0)
            styled = cy_arr

        elif preset_id == "cross_process":
            shift = parsed_opts["color_shift"] / 100.0
            con = parsed_opts["contrast"] / 100.0
            cp_arr = base.copy()
            # Cross-processed curves: R boosted highlights / crushed shadows, G lifted mids, B lifted shadows / dropped highlights
            cp_arr[:, :, 0] = np.clip(r + shift * (0.16 * r * (1.0 - r) * 4.0 + 0.10 * (r - 0.45)), 0.0, 1.0)
            cp_arr[:, :, 1] = np.clip(g + shift * (0.14 * np.sin(g * math.pi) - 0.04 * (1.0 - g)), 0.0, 1.0)
            cp_arr[:, :, 2] = np.clip(b + shift * (0.18 * (1.0 - b) - 0.16 * b * b), 0.0, 1.0)
            cp_arr = np.clip((cp_arr - 0.5) * (1.0 + 0.65 * con) + 0.5, 0.0, 1.0)
            styled = cp_arr

        elif preset_id == "warm_portrait":
            soft = parsed_opts["skin_softness"] / 100.0
            warmth = parsed_opts["warmth"] / 100.0
            wp_arr = base.copy()
            if soft > 0.0:
                blurred = self._gaussian_blur_float32(wp_arr, sigma=2.2)
                wp_arr = wp_arr * (1.0 - 0.42 * soft) + blurred * (0.42 * soft)
            wp_arr[:, :, 0] = np.clip(wp_arr[:, :, 0] * (1.0 + 0.12 * warmth) + 0.03 * warmth, 0.0, 1.0)
            wp_arr[:, :, 1] = np.clip(wp_arr[:, :, 1] * (1.0 + 0.04 * warmth) + 0.015 * warmth, 0.0, 1.0)
            wp_arr[:, :, 2] = np.clip(wp_arr[:, :, 2] * (1.0 - 0.14 * warmth), 0.0, 1.0)
            styled = wp_arr

        t = intensity / 100.0
        out_arr = np.clip(base * (1.0 - t) + styled * t, 0.0, 1.0)
        emit_progress("applying_preset", 85.0)
        out_u8 = np.clip(np.round(out_arr * 255.0), 0, 255).astype(np.uint8)
        out_rgb = Image.fromarray(out_u8, mode="RGB")
        if orig_alpha is not None:
            out_rgba = out_rgb.convert("RGBA")
            out_rgba.putalpha(orig_alpha)
            return out_rgba
        return out_rgb

    # --- Public Processing Entrypoint ---

    def _process_file_internal(
        self,
        filename: str,
        tool: str,
        params: Optional[Dict[str, Any]] = None,
        output_format: str = "auto",
        on_progress: Optional[Callable[[str, float], None]] = None,
        mask_bytes: Optional[bytes | bytearray | memoryview] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> Tuple[StudioFileRecord, UndoItem]:
        """Processes a single image non-destructively from its active working version."""
        self._check_cancelled(cancel_event)
        opts = dict(params or {})
        tool_name = (tool or "").strip().lower()
        raw_emit = on_progress or (lambda _stage, _pct: None)
        mask_buf = bytes(mask_bytes) if mask_bytes is not None and len(mask_bytes) > 0 else None

        if tool_name not in ALL_STUDIO_TOOLS:
            raise PipelineError(self._msg("unsupported_tool", tool=tool))

        if tool_name == "convert":
            fmt = (output_format or "").strip().lower()
            if fmt not in OUTPUT_FORMAT_EXTENSIONS:
                allowed = ", ".join(CANONICAL_FORMAT_ORDER)
                raise PipelineError(self._msg("convert_requires_format", allowed=allowed))

        with self._version_lock:
            orig_path = self.validate_filename(filename, allow_missing=False)
            output_items = self._list_output_versions(orig_path.stem)
            prev_active_id = self._read_active_version_id(orig_path.stem, output_items)
            if prev_active_id == "original" or not output_items:
                source_path = orig_path
            else:
                source_path = next(
                    (p for _, vid, p in output_items if vid == prev_active_id),
                    orig_path,
                )

        source_fmt = normalize_format_name(source_path.suffix)
        supported_map = self.get_tool_supported_formats()
        allowed_inputs = supported_map.get(tool_name, [])
        if source_fmt not in allowed_inputs:
            supported_display = ", ".join(f".{f.upper()}" for f in allowed_inputs) or "none"
            raise PipelineError(
                self._msg(
                    "tool_unsupported_input",
                    tool=tool_name,
                    source_fmt=source_fmt.upper(),
                    supported=supported_display,
                )
            )

        own_tel: Optional[Tuple[_ExecutionTelemetry, Any]] = None
        if getattr(self._tls, "telemetry", None) is None:
            own_tel = self._begin_job_telemetry(None)

        try:
            emit = self._wrap_monotonic_progress(raw_emit)
            self._check_cancelled(cancel_event)
            emit("loading_image", 5.0)

            with Image.open(source_path) as raw_im:
                image = ImageOps.exif_transpose(raw_im)
                image.load()
                image = _normalize_input_image(image)

            self._check_cancelled(cancel_event)
            force_alpha_if_auto = False
            if tool_name == "upscale":
                result_img = self._tool_upscale(image, opts, emit, cancel_event=cancel_event)
            elif tool_name == "enhance":
                result_img = self._tool_enhance(image, opts, emit, cancel_event=cancel_event)
            elif tool_name == "remove_bg":
                result_img, force_alpha_if_auto = self._tool_remove_bg(
                    image, opts, emit, cancel_event=cancel_event
                )
            elif tool_name == "blur_bg":
                result_img = self._tool_blur_bg(image, opts, emit, cancel_event=cancel_event)
            elif tool_name == "crop":
                self._record_execution_device("cpu", None)
                result_img = self._tool_crop(image, opts, emit)
            elif tool_name == "resize":
                self._record_execution_device("cpu", None)
                result_img = self._tool_resize(image, opts, emit)
            elif tool_name == "magic_eraser":
                result_img = self._tool_magic_eraser(
                    image, mask_buf, opts, emit, cancel_event=cancel_event
                )
            elif tool_name == "watermark_remover":
                result_img = self._tool_watermark_remover(
                    image, mask_buf, opts, emit, cancel_event=cancel_event
                )
            elif tool_name == "color_correction":
                self._record_execution_device("cpu", None)
                result_img = self._tool_color_correction(image, opts, emit)
            elif tool_name == "presets":
                self._record_execution_device("cpu", None)
                result_img = self._tool_presets(image, opts, emit)
            elif tool_name == "ai_edit":
                result_img = self._tool_ai_edit(
                    image, mask_buf, opts, emit, cancel_event=cancel_event
                )
            elif tool_name == "image_extend":
                result_img = self._tool_image_extend(
                    image, opts, emit, cancel_event=cancel_event
                )
            else:
                self._record_execution_device("cpu", None)
                emit("converting", 50.0)
                result_img = image.copy()

            self._check_cancelled(cancel_event)
            emit("saving", 95.0)
            target, new_version_id = self._save_output_image(
                orig_path,
                source_path,
                result_img,
                output_format,
                force_alpha_if_auto=force_alpha_if_auto,
                cancel_event=cancel_event,
            )
            undo_item = UndoItem(
                filename=orig_path.name,
                created_version_id=new_version_id,
                created_path=target,
                previous_active_version_id=prev_active_id,
            )
            record = self._build_file_record(orig_path)
            emit("complete", 100.0)
            return record, undo_item
        finally:
            if own_tel is not None:
                self._end_job_telemetry(own_tel[0], own_tel[1])

    def process_file(
        self,
        filename: str,
        tool: str,
        params: Optional[Dict[str, Any]] = None,
        output_format: str = "auto",
        on_progress: Optional[Callable[[str, float], None]] = None,
        mask_bytes: Optional[bytes | bytearray | memoryview] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> StudioFileRecord:
        """Processes a single image non-destructively and records a single Undo action."""
        tool_name = (tool or "").strip().lower()
        record, undo_item = self._process_file_internal(
            filename,
            tool_name,
            params=params,
            output_format=output_format,
            on_progress=on_progress,
            mask_bytes=mask_bytes,
            cancel_event=cancel_event,
        )
        with self._undo_lock:
            self._undo_stack.append(UndoAction(tool=tool_name, items=(undo_item,)))
        return record

    def process_batch(
        self,
        filenames: Iterable[str],
        tool: str,
        params: Optional[Dict[str, Any]] = None,
        output_format: str = "auto",
        on_progress: Optional[Callable[[str, int, int, float, str], None]] = None,
        mask_bytes: Optional[bytes | bytearray | memoryview] = None,
        job_id: Optional[str] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> List[StudioFileRecord]:
        """Processes one or more files sequentially or concurrently (CPU) as one Undo batch."""
        file_list = list(filenames)
        if not file_list:
            raise PipelineError(self._msg("no_files_to_process"))
        total = len(file_list)
        tool_name = (tool or "").strip().lower()
        mask_buf = bytes(mask_bytes) if mask_bytes is not None and len(mask_bytes) > 0 else None
        results: List[StudioFileRecord] = []

        own_job_id: Optional[str] = None
        if cancel_event is None:
            own_job_id, cancel_event = self.register_job(job_id)

        effective_job_id = (job_id or own_job_id or "").strip() or None
        tel, prev_tel = self._begin_job_telemetry(effective_job_id)

        try:
            self._check_cancelled(cancel_event)

            if tool_name in ("resize", "crop", "convert", "color_correction", "presets") and total > 1:
                self._record_execution_device("cpu", None)
                lock = threading.Lock()
                completed = 0
                max_overall = 0.0
                undo_entries: List[Tuple[int, UndoItem]] = []
                was_cancelled = False

                def _worker(idx: int, fname: str) -> StudioFileRecord:
                    nonlocal completed, max_overall
                    self._check_cancelled(cancel_event)

                    def _item_prog(stage: str, pct: float) -> None:
                        nonlocal max_overall
                        if on_progress is None or stage == "complete":
                            return
                        if cancel_event is not None and cancel_event.is_set():
                            return
                        with lock:
                            raw_overall = ((completed + pct / 100.0) / total) * 100.0
                            max_overall = max(max_overall, min(99.0, raw_overall))
                            display_idx = min(completed, total - 1)
                            on_progress(fname, display_idx, total, max_overall, stage)

                    rec, undo_item = self._process_file_internal(
                        fname,
                        tool_name,
                        params=params,
                        output_format=output_format,
                        on_progress=_item_prog,
                        mask_bytes=mask_buf,
                        cancel_event=cancel_event,
                    )
                    with lock:
                        undo_entries.append((idx, undo_item))
                        completed += 1
                        raw_overall = (completed / total) * 100.0
                        max_overall = max(max_overall, min(100.0, raw_overall))
                        display_idx = completed - 1
                        if on_progress is not None and not (
                            cancel_event is not None and cancel_event.is_set()
                        ):
                            on_progress(fname, display_idx, total, max_overall, "complete")
                    return rec

                futures = [self._cpu_pool.submit(_worker, i, f) for i, f in enumerate(file_list)]
                try:
                    for fut in futures:
                        results.append(fut.result())
                    self._check_cancelled(cancel_event)
                except JobCancelledError:
                    was_cancelled = True
                    for pending_fut in futures:
                        pending_fut.cancel()
                    # Wait for any still-executing CPU tasks before rolling back disk files
                    concurrent.futures.wait(futures, timeout=10.0)
                    with lock:
                        created_so_far = [
                            item for _, item in sorted(undo_entries, key=lambda pair: pair[0])
                        ]
                    self._rollback_cancelled_items(created_so_far)
                    self._cleanup_working_temp_files()
                    raise
                finally:
                    if not was_cancelled:
                        with lock:
                            ordered_items = tuple(
                                item for _, item in sorted(undo_entries, key=lambda pair: pair[0])
                            )
                        if ordered_items:
                            with self._undo_lock:
                                self._undo_stack.append(
                                    UndoAction(tool=tool_name, items=ordered_items)
                                )
                return results

            undo_items: List[UndoItem] = []
            was_cancelled = False
            try:
                for idx, fname in enumerate(file_list):
                    self._check_cancelled(cancel_event)

                    def _item_prog(stage: str, pct: float, _idx: int = idx, _fname: str = fname) -> None:
                        if on_progress is not None and not (
                            cancel_event is not None and cancel_event.is_set()
                        ):
                            overall = ((_idx + pct / 100.0) / total) * 100.0
                            on_progress(_fname, _idx, total, min(100.0, overall), stage)

                    rec, undo_item = self._process_file_internal(
                        fname,
                        tool_name,
                        params=params,
                        output_format=output_format,
                        on_progress=_item_prog,
                        mask_bytes=mask_buf,
                        cancel_event=cancel_event,
                    )
                    undo_items.append(undo_item)
                    results.append(rec)
                self._check_cancelled(cancel_event)
            except JobCancelledError:
                was_cancelled = True
                self._rollback_cancelled_items(undo_items)
                self._cleanup_model_cache_partials()
                self._cleanup_working_temp_files()
                raise
            finally:
                if not was_cancelled and undo_items:
                    with self._undo_lock:
                        self._undo_stack.append(UndoAction(tool=tool_name, items=tuple(undo_items)))
            return results
        finally:
            self._end_job_telemetry(tel, prev_tel)
            if own_job_id is not None:
                self.unregister_job(own_job_id)
