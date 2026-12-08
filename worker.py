#!/usr/bin/env python3
"""JetPack AI Photo Studio Worker (dev.codingbro.ai-photo-studio)."""

from __future__ import annotations

import io
import json
import os
import struct
import sys
import threading
import uuid
from typing import Any, Dict, List, Literal, Optional, Tuple

try:
    import msgpack as _msgpack  # type: ignore
except ImportError:  # pragma: no cover - fallback used in minimal host unit tests
    _msgpack = None

try:
    from pydantic import BaseModel
except ImportError:  # pragma: no cover - fallback when pydantic is absent on host test env
    class BaseModel:  # type: ignore[no-redef]
        def __init__(self, **data: Any) -> None:
            for k, v in data.items():
                setattr(self, k, v)

        def model_dump(self) -> Dict[str, Any]:
            return dict(self.__dict__)

from jetpack_sdk import JetPackClient, opcode
from pipeline import (
    JobCancelledError,
    PipelineError,
    StudioFileRecord,
    StudioPipeline,
    collect_device_diagnostics,
    get_onnx_providers,
    get_torch_device,
    localize_message,
    normalize_worker_language,
)


# ---------------------------------------------------------------------------
# Typed Opcode Metadata & Response Contracts (inspected by `jetpack codegen`)
# ---------------------------------------------------------------------------


class StudioDeviceDiagnostics(BaseModel):
    accelerator: str
    torch_version: Optional[str] = None
    torch_cuda_version: Optional[str] = None
    cuda_available: bool = False
    mps_available: bool = False
    gpu_name: Optional[str] = None
    onnx_available_providers: List[str] = []
    onnx_selected_providers: List[str] = []
    jetpack_compute_backend: Optional[str] = None
    jetpack_gpu_name: Optional[str] = None
    jetpack_gpu_is_discrete: Optional[bool] = None
    fallback_reason: Optional[str] = None


class StudioStatusResult(BaseModel):
    working_dir: str
    accelerator: str
    onnx_providers: List[str]
    device_diagnostics: StudioDeviceDiagnostics


class StudioVersionEntry(BaseModel):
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


class StudioFileEntry(BaseModel):
    filename: str
    stem: str
    extension: str
    mime_type: str
    size_bytes: int
    width: int
    height: int
    modified_ms: int
    is_processed: bool
    output_filename: Optional[str] = None
    output_mime_type: Optional[str] = None
    output_size_bytes: Optional[int] = None
    output_width: Optional[int] = None
    output_height: Optional[int] = None
    thumb_offset: int
    thumb_length: int
    thumb_mime: str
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
    versions: List[StudioVersionEntry] = []


class StudioListFilesResult(BaseModel):
    working_dir: str
    processed_count: int
    total_output_versions: int
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []
    accelerator: str
    onnx_providers: List[str]
    device_diagnostics: StudioDeviceDiagnostics
    tool_supported_formats: Dict[str, List[str]]
    files: List[StudioFileEntry]


class StudioUploadMeta(BaseModel):
    filename: str
    overwrite: bool = True


class StudioUploadResult(BaseModel):
    file: StudioFileEntry
    working_dir: str


class StudioGetImageMeta(BaseModel):
    filename: str
    variant: Literal["original", "output", "both"] = "both"
    version_id: Optional[str] = None
    for_download: bool = False


class StudioGetImageResult(BaseModel):
    filename: str
    is_processed: bool
    output_version_id: Optional[str] = None
    original_mime: str
    original_offset: int
    original_length: int
    output_filename: Optional[str] = None
    output_mime: Optional[str] = None
    output_offset: int
    output_length: int


class StudioVersionThumbEntry(BaseModel):
    version_id: str
    thumb_offset: int
    thumb_length: int
    thumb_mime: str


class StudioGetVersionThumbnailsMeta(BaseModel):
    filename: str


class StudioGetVersionThumbnailsResult(BaseModel):
    filename: str
    thumbnails: List[StudioVersionThumbEntry]


class StudioSelectVersionMeta(BaseModel):
    filename: str
    version_id: str


class StudioSelectVersionResult(BaseModel):
    file: StudioFileEntry
    processed_count: int
    total_output_versions: int
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []


class StudioDeleteVersionMeta(BaseModel):
    filename: str
    version_id: str


class StudioDeleteVersionResult(BaseModel):
    file: StudioFileEntry
    deleted_version_id: str
    processed_count: int
    total_output_versions: int
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []


class StudioUndoMeta(BaseModel):
    tool: Optional[str] = None
    filename: Optional[str] = None


class StudioUndoRemovedItem(BaseModel):
    filename: str
    version_id: str


class StudioUndoResult(BaseModel):
    undone_tool: str
    removed: List[StudioUndoRemovedItem]
    files: List[StudioFileEntry]
    processed_count: int
    total_output_versions: int
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []


class StudioCancelMeta(BaseModel):
    job_id: Optional[str] = None


class StudioCancelResult(BaseModel):
    cancelled: bool
    job_ids: List[str] = []


class StudioProcessParams(BaseModel):
    scale: Optional[int] = None
    bg_mode: Optional[Literal["transparent", "color"]] = None
    bg_color: Optional[str] = None
    level: Optional[int] = None
    width: Optional[int] = None
    height: Optional[int] = None
    keep_aspect: Optional[bool] = None
    fit_mode: Optional[Literal["contain", "cover", "stretch"]] = None
    crop_mode: Optional[Literal["keep_aspect", "ratio", "custom"]] = None
    crop_x: Optional[float] = None
    crop_y: Optional[float] = None
    crop_w: Optional[float] = None
    crop_h: Optional[float] = None
    brightness: Optional[float] = None
    contrast: Optional[float] = None
    saturation: Optional[float] = None
    vibrance: Optional[float] = None
    temperature: Optional[float] = None
    tint: Optional[float] = None
    red: Optional[float] = None
    green: Optional[float] = None
    blue: Optional[float] = None
    sharpness: Optional[float] = None
    preset_id: Optional[str] = None
    preset_intensity: Optional[float] = None
    preset_options: Optional[Dict[str, Any]] = None
    prompt: Optional[str] = None
    model_id: Optional[str] = None
    extend_direction: Optional[Literal["left", "right", "up", "down"]] = None
    extend_px: Optional[int] = None


class StudioProcessMeta(BaseModel):
    filenames: List[str]
    tool: Literal[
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
    ]
    params: Optional[StudioProcessParams] = None
    output_format: Literal[
        "auto",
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
    ] = "auto"
    job_id: Optional[str] = None
    has_mask: bool = False
    mask_mime: Optional[str] = None


class StudioProcessProgress(BaseModel):
    job_id: str
    filename: str
    index: int
    total: int
    percent: float
    stage: str
    actual_device: Optional[str] = None
    fallback_reason: Optional[str] = None


class StudioProcessResult(BaseModel):
    job_id: str
    processed_files: List[StudioFileEntry]
    processed_count: int
    total_output_versions: int
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []
    actual_device: Optional[str] = None
    fallback_reason: Optional[str] = None


class StudioGenerateMeta(BaseModel):
    prompt: str
    model_id: Literal["sd_turbo", "sd_15"] = "sd_turbo"
    width: int = 512
    height: int = 512
    output_format: Literal[
        "auto",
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
    ] = "auto"
    job_id: Optional[str] = None


class StudioGenerateResult(BaseModel):
    job_id: str
    file: StudioFileEntry
    working_dir: str
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []
    actual_device: Optional[str] = None
    fallback_reason: Optional[str] = None


class StudioRestoreMeta(BaseModel):
    filename: Optional[str] = None
    restore_all: bool = False


class StudioRestoreResult(BaseModel):
    restored_count: int
    processed_count: int
    total_output_versions: int
    can_undo: bool
    last_undo_tool: Optional[str] = None
    last_undo_filenames: List[str] = []


class StudioDownloadZipResult(BaseModel):
    filename: str
    file_count: int
    total_bytes: int


class StudioOpenFolderResult(BaseModel):
    opened: bool
    path: str
    message: Optional[str] = None


# ---------------------------------------------------------------------------
# Zero-Copy Frame Payload Codecs
# ---------------------------------------------------------------------------


def _unpack_msgpack_stream(stream: io.BytesIO) -> Any:
    b = stream.read(1)
    if not b:
        raise EOFError("Unexpected end of MsgPack payload")
    byte = b[0]

    if byte <= 0x7F:
        return byte
    if 0x80 <= byte <= 0x8F:
        count = byte & 0x0F
        return {str(_unpack_msgpack_stream(stream)): _unpack_msgpack_stream(stream) for _ in range(count)}
    if 0x90 <= byte <= 0x9F:
        count = byte & 0x0F
        return [_unpack_msgpack_stream(stream) for _ in range(count)]
    if 0xA0 <= byte <= 0xBF:
        length = byte & 0x1F
        return stream.read(length).decode("utf-8", errors="replace")
    if byte >= 0xE0:
        return struct.unpack("b", bytes([byte]))[0]

    if byte == 0xC0:
        return None
    if byte == 0xC2:
        return False
    if byte == 0xC3:
        return True
    if byte == 0xC4:
        n = struct.unpack("B", stream.read(1))[0]
        return stream.read(n)
    if byte == 0xC5:
        n = struct.unpack(">H", stream.read(2))[0]
        return stream.read(n)
    if byte == 0xC6:
        n = struct.unpack(">I", stream.read(4))[0]
        return stream.read(n)
    if byte == 0xCA:
        return struct.unpack(">f", stream.read(4))[0]
    if byte == 0xCB:
        return struct.unpack(">d", stream.read(8))[0]
    if byte == 0xCC:
        return struct.unpack("B", stream.read(1))[0]
    if byte == 0xCD:
        return struct.unpack(">H", stream.read(2))[0]
    if byte == 0xCE:
        return struct.unpack(">I", stream.read(4))[0]
    if byte == 0xCF:
        return struct.unpack(">Q", stream.read(8))[0]
    if byte == 0xD0:
        return struct.unpack("b", stream.read(1))[0]
    if byte == 0xD1:
        return struct.unpack(">h", stream.read(2))[0]
    if byte == 0xD2:
        return struct.unpack(">i", stream.read(4))[0]
    if byte == 0xD3:
        return struct.unpack(">q", stream.read(8))[0]
    if byte == 0xD9:
        n = struct.unpack("B", stream.read(1))[0]
        return stream.read(n).decode("utf-8", errors="replace")
    if byte == 0xDA:
        n = struct.unpack(">H", stream.read(2))[0]
        return stream.read(n).decode("utf-8", errors="replace")
    if byte == 0xDB:
        n = struct.unpack(">I", stream.read(4))[0]
        return stream.read(n).decode("utf-8", errors="replace")
    if byte == 0xDC:
        n = struct.unpack(">H", stream.read(2))[0]
        return [_unpack_msgpack_stream(stream) for _ in range(n)]
    if byte == 0xDD:
        n = struct.unpack(">I", stream.read(4))[0]
        return [_unpack_msgpack_stream(stream) for _ in range(n)]
    if byte == 0xDE:
        n = struct.unpack(">H", stream.read(2))[0]
        return {str(_unpack_msgpack_stream(stream)): _unpack_msgpack_stream(stream) for _ in range(n)}
    if byte == 0xDF:
        n = struct.unpack(">I", stream.read(4))[0]
        return {str(_unpack_msgpack_stream(stream)): _unpack_msgpack_stream(stream) for _ in range(n)}

    raise ValueError(f"Unsupported MsgPack tag byte: 0x{byte:02x}")


def decode_request_payload(raw_payload: bytes | memoryview) -> Tuple[Dict[str, Any], memoryview]:
    """Splits a worker hybrid payload into MsgPack metadata dict + zero-copy memoryview."""
    mv = memoryview(raw_payload)
    if len(mv) == 0:
        return {}, mv

    if _msgpack is not None:
        unpacker = _msgpack.Unpacker(raw=False)
        unpacker.feed(mv)
        meta_obj = unpacker.unpack()
        offset = unpacker.tell()
    else:
        stream = io.BytesIO(mv)
        meta_obj = _unpack_msgpack_stream(stream)
        offset = stream.tell()

    if meta_obj is None:
        return {}, mv[offset:]
    if not isinstance(meta_obj, dict):
        raise ValueError("Expected MsgPack map for request metadata.")
    return meta_obj, mv[offset:]


def encode_envelope(meta: Dict[str, Any], binary_payload: bytes | bytearray | memoryview = b"") -> bytes:
    """Encodes `[4-byte LE meta_len] + [UTF-8 JSON meta] + [raw binary bytes]`."""
    meta_bytes = json.dumps(meta, separators=(",", ":")).encode("utf-8")
    header = struct.pack("<I", len(meta_bytes))
    if not binary_payload:
        return header + meta_bytes
    return header + meta_bytes + bytes(binary_payload)


def pack_records_with_thumbnails(records: List[StudioFileRecord]) -> Tuple[List[Dict[str, Any]], bytes]:
    """Packs file metadata alongside concatenated thumbnail bytes for zero-copy slicing."""
    entries: List[Dict[str, Any]] = []
    thumb_buf = bytearray()
    for rec in records:
        offset = len(thumb_buf)
        length = len(rec.thumbnail_bytes)
        thumb_buf.extend(rec.thumbnail_bytes)
        entries.append(rec.to_metadata_dict(offset, length))
    return entries, bytes(thumb_buf)


# ---------------------------------------------------------------------------
# Worker Application Controller
# ---------------------------------------------------------------------------


class PhotoStudioWorker:
    def __init__(self, client: Any, pipeline: Optional[StudioPipeline] = None) -> None:
        self.client = client
        raw_lang = getattr(client, "language", None)
        resolved_lang = normalize_worker_language(
            raw_lang if isinstance(raw_lang, str) else os.environ.get("JETPACK_LANG")
        )
        if pipeline is not None:
            self.pipeline = pipeline
        else:
            resolved_home = None
            try:
                raw_home = getattr(client, "app_home", None)
                resolved_home = raw_home() if callable(raw_home) else raw_home
            except RuntimeError:
                resolved_home = None
            self.pipeline = StudioPipeline(working_dir=resolved_home, language=resolved_lang)
        self.language = self.pipeline.language
        if hasattr(self.pipeline, "get_device_diagnostics"):
            diag = self.pipeline.get_device_diagnostics(refresh=True)
        else:
            diag = collect_device_diagnostics()
        self.device_diagnostics: Dict[str, Any] = dict(diag)
        self.accelerator = str(self.device_diagnostics.get("accelerator") or get_torch_device())
        selected_onnx = self.device_diagnostics.get("onnx_selected_providers")
        self.onnx_providers = (
            list(selected_onnx) if isinstance(selected_onnx, list) and selected_onnx else get_onnx_providers()
        )
        self._send_lock = threading.Lock()

    def log_startup_diagnostics(self) -> None:
        d = self.device_diagnostics
        print(
            "[PhotoStudio] Device diagnostics: "
            f"accelerator={d.get('accelerator')}, "
            f"torch={d.get('torch_version')}, "
            f"torch_cuda={d.get('torch_cuda_version')}, "
            f"cuda_available={d.get('cuda_available')}, "
            f"mps_available={d.get('mps_available')}, "
            f"gpu_name={d.get('gpu_name')!r}, "
            f"onnx_available={d.get('onnx_available_providers')}, "
            f"onnx_selected={d.get('onnx_selected_providers')}, "
            f"jetpack_backend={d.get('jetpack_compute_backend')!r}, "
            f"jetpack_gpu_name={d.get('jetpack_gpu_name')!r}, "
            f"jetpack_gpu_is_discrete={d.get('jetpack_gpu_is_discrete')}, "
            f"fallback_reason={d.get('fallback_reason')!r}",
            flush=True,
        )

    def _get_job_telemetry(self, job_id: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
        getter = getattr(self.pipeline, "get_job_telemetry", None)
        if callable(getter):
            res = getter(job_id)
            if isinstance(res, tuple) and len(res) == 2:
                return res[0], res[1]
        return None, None

    def _send_frame(
        self,
        *,
        opcode: str,
        payload: bytes = b"",
        channel_id: int = 0,
        correlation_id: Optional[int] = None,
    ) -> None:
        with self._send_lock:
            self.client.send_frame(
                opcode=opcode,
                payload=payload,
                channel_id=channel_id,
                correlation_id=correlation_id,
            )

    def send_error(self, channel_id: int, correlation_id: Optional[int], message: str) -> None:
        print(f"[PhotoStudio] Error: {message}", file=sys.stderr, flush=True)
        payload = json.dumps({"error": message}).encode("utf-8")
        self._send_frame(
            opcode="system.error",
            payload=payload,
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    def _undo_summary_fields(self) -> Dict[str, Any]:
        last_tool, last_filenames = self.pipeline.last_undo_meta
        return {
            "last_undo_tool": last_tool,
            "last_undo_filenames": last_filenames,
        }

    @opcode("studio.get_status", request=None, response=StudioStatusResult, binary=False)
    def handle_get_status(self, channel_id: int, correlation_id: Optional[int]) -> None:
        meta = {
            "working_dir": str(self.pipeline.working_dir),
            "accelerator": self.accelerator,
            "onnx_providers": self.onnx_providers,
            "device_diagnostics": self.device_diagnostics,
        }
        self._send_frame(
            opcode="studio.get_status.ok",
            payload=encode_envelope(meta),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.list_files", request=None, response=StudioListFilesResult, binary=False)
    def handle_list_files(self, channel_id: int, correlation_id: Optional[int]) -> None:
        records = self.pipeline.list_files()
        entries, thumb_bytes = pack_records_with_thumbnails(records)
        processed_count = sum(1 for r in records if r.has_outputs)
        total_output_versions = sum(max(0, r.version_count - 1) for r in records)
        meta = {
            "working_dir": str(self.pipeline.working_dir),
            "processed_count": processed_count,
            "total_output_versions": total_output_versions,
            "can_undo": self.pipeline.can_undo,
            **self._undo_summary_fields(),
            "accelerator": self.accelerator,
            "onnx_providers": self.onnx_providers,
            "device_diagnostics": self.device_diagnostics,
            "tool_supported_formats": self.pipeline.get_tool_supported_formats(),
            "files": entries,
        }
        self._send_frame(
            opcode="studio.list_files.ok",
            payload=encode_envelope(meta, thumb_bytes),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.upload_files", request=StudioUploadMeta, response=StudioUploadResult, binary=True)
    def handle_upload_files(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
    ) -> None:
        meta, binary_mv = decode_request_payload(raw_payload)
        filename = str(meta.get("filename") or "")
        overwrite = bool(meta.get("overwrite", True))
        record = self.pipeline.save_uploaded_file(filename, binary_mv, overwrite=overwrite)
        resp_meta = {
            "file": record.to_metadata_dict(0, len(record.thumbnail_bytes)),
            "working_dir": str(self.pipeline.working_dir),
        }
        self._send_frame(
            opcode="studio.upload_files.ok",
            payload=encode_envelope(resp_meta, record.thumbnail_bytes),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.get_image", request=StudioGetImageMeta, response=StudioGetImageResult, binary=False)
    def handle_get_image(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
    ) -> None:
        meta, _ = decode_request_payload(raw_payload)
        filename = str(meta.get("filename") or "")
        variant = str(meta.get("variant") or "both")
        raw_version_id = meta.get("version_id")
        version_id = str(raw_version_id) if raw_version_id is not None else None
        for_download = bool(meta.get("for_download", False))
        if variant not in ("original", "output", "both"):
            raise PipelineError(
                localize_message(self.language, "invalid_image_variant", variant=variant)
            )

        data = self.pipeline.get_image_bytes(
            filename,
            variant=variant,
            version_id=version_id,
            for_download=for_download,
        )
        orig_bytes: bytes = data["original_bytes"]
        out_bytes: bytes = data["output_bytes"]
        combined = orig_bytes + out_bytes
        resp_meta = {
            "filename": data["filename"],
            "is_processed": data["is_processed"],
            "output_version_id": data["output_version_id"],
            "original_mime": data["original_mime"],
            "original_offset": 0,
            "original_length": len(orig_bytes),
            "output_filename": data["output_filename"],
            "output_mime": data["output_mime"],
            "output_offset": len(orig_bytes),
            "output_length": len(out_bytes),
        }
        self._send_frame(
            opcode="studio.get_image.ok",
            payload=encode_envelope(resp_meta, combined),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode(
        "studio.get_version_thumbnails",
        request=StudioGetVersionThumbnailsMeta,
        response=StudioGetVersionThumbnailsResult,
        binary=False,
    )
    def handle_get_version_thumbnails(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
    ) -> None:
        meta, _ = decode_request_payload(raw_payload)
        filename = str(meta.get("filename") or "")
        items = self.pipeline.get_version_thumbnails(filename)
        thumb_entries: List[Dict[str, Any]] = []
        thumb_buf = bytearray()
        for vid, tbytes, tmime in items:
            offset = len(thumb_buf)
            length = len(tbytes)
            thumb_buf.extend(tbytes)
            thumb_entries.append(
                {
                    "version_id": vid,
                    "thumb_offset": offset,
                    "thumb_length": length,
                    "thumb_mime": tmime,
                }
            )
        resp_meta = {
            "filename": filename,
            "thumbnails": thumb_entries,
        }
        self._send_frame(
            opcode="studio.get_version_thumbnails.ok",
            payload=encode_envelope(resp_meta, bytes(thumb_buf)),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode(
        "studio.select_version",
        request=StudioSelectVersionMeta,
        response=StudioSelectVersionResult,
        binary=False,
    )
    def handle_select_version(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
    ) -> None:
        meta, _ = decode_request_payload(raw_payload)
        filename = str(meta.get("filename") or "")
        version_id = str(meta.get("version_id") or "")
        record = self.pipeline.select_version(filename, version_id)
        processed_count, total_output_versions = self.pipeline.get_output_summary()
        resp_meta = {
            "file": record.to_metadata_dict(0, len(record.thumbnail_bytes)),
            "processed_count": processed_count,
            "total_output_versions": total_output_versions,
            "can_undo": self.pipeline.can_undo,
            **self._undo_summary_fields(),
        }
        self._send_frame(
            opcode="studio.select_version.ok",
            payload=encode_envelope(resp_meta, record.thumbnail_bytes),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode(
        "studio.delete_version",
        request=StudioDeleteVersionMeta,
        response=StudioDeleteVersionResult,
        binary=False,
    )
    def handle_delete_version(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
    ) -> None:
        meta, _ = decode_request_payload(raw_payload)
        filename = str(meta.get("filename") or "")
        version_id = str(meta.get("version_id") or "")
        record = self.pipeline.delete_version(filename, version_id)
        processed_count, total_output_versions = self.pipeline.get_output_summary()
        resp_meta = {
            "file": record.to_metadata_dict(0, len(record.thumbnail_bytes)),
            "deleted_version_id": version_id,
            "processed_count": processed_count,
            "total_output_versions": total_output_versions,
            "can_undo": self.pipeline.can_undo,
            **self._undo_summary_fields(),
        }
        self._send_frame(
            opcode="studio.delete_version.ok",
            payload=encode_envelope(resp_meta, record.thumbnail_bytes),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.undo", request=StudioUndoMeta, response=StudioUndoResult, binary=False)
    def handle_undo(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes = b"",
    ) -> None:
        meta: Dict[str, Any] = {}
        if raw_payload:
            meta, _ = decode_request_payload(raw_payload)
        raw_tool = meta.get("tool")
        raw_filename = meta.get("filename")
        expected_tool = str(raw_tool) if raw_tool is not None and str(raw_tool).strip() else None
        expected_filename = (
            str(raw_filename) if raw_filename is not None and str(raw_filename).strip() else None
        )
        undo_res = self.pipeline.undo_last_action(
            expected_tool=expected_tool,
            expected_filename=expected_filename,
        )
        records: List[StudioFileRecord] = undo_res["records"]
        entries, thumb_bytes = pack_records_with_thumbnails(records)
        processed_count = sum(1 for r in records if r.has_outputs)
        total_output_versions = sum(max(0, r.version_count - 1) for r in records)
        resp_meta = {
            "undone_tool": undo_res["undone_tool"],
            "removed": undo_res["removed"],
            "files": entries,
            "processed_count": processed_count,
            "total_output_versions": total_output_versions,
            "can_undo": self.pipeline.can_undo,
            **self._undo_summary_fields(),
        }
        self._send_frame(
            opcode="studio.undo.ok",
            payload=encode_envelope(resp_meta, thumb_bytes),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.cancel", request=StudioCancelMeta, response=StudioCancelResult, binary=False)
    def handle_cancel(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes = b"",
    ) -> None:
        meta: Dict[str, Any] = {}
        if raw_payload:
            meta, _ = decode_request_payload(raw_payload)
        raw_job_id = meta.get("job_id")
        job_id = str(raw_job_id).strip() if raw_job_id is not None and str(raw_job_id).strip() else None
        cancelled_ids = self.pipeline.cancel_job(job_id)
        resp_meta = {
            "cancelled": len(cancelled_ids) > 0,
            "job_ids": cancelled_ids,
        }
        self._send_frame(
            opcode="studio.cancel.ok",
            payload=encode_envelope(resp_meta),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.process.progress", request=None, response=StudioProcessProgress, binary=False, stream=True)
    def emit_process_progress(
        self,
        channel_id: int,
        job_id: str,
        filename: str,
        index: int,
        total: int,
        percent: float,
        stage: str,
    ) -> None:
        actual_device, fallback_reason = self._get_job_telemetry(job_id)
        # Unsolicited stream frame (correlation_id=None) so unary request waits for studio.process.ok
        self._send_frame(
            opcode="studio.process.progress",
            payload=encode_envelope(
                {
                    "job_id": job_id,
                    "filename": filename,
                    "index": index,
                    "total": total,
                    "percent": round(float(percent), 2),
                    "stage": stage,
                    "actual_device": actual_device,
                    "fallback_reason": fallback_reason,
                }
            ),
            channel_id=channel_id,
            correlation_id=None,
        )

    @opcode("studio.process", request=StudioProcessMeta, response=StudioProcessResult, binary=True)
    def handle_process(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
        *,
        async_exec: bool = True,
    ) -> None:
        meta, binary_mv = decode_request_payload(raw_payload)
        filenames = [str(f) for f in (meta.get("filenames") or [])]
        tool = str(meta.get("tool") or "")
        params = dict(meta.get("params") or {})
        output_format = str(meta.get("output_format") or "auto")
        req_job_id = str(meta.get("job_id") or uuid.uuid4().hex)
        has_mask = bool(meta.get("has_mask", False))
        mask_bytes: Optional[bytes] = bytes(binary_mv) if has_mask and len(binary_mv) > 0 else None
        job_id, cancel_event = self.pipeline.register_job(req_job_id)

        def _run_job() -> None:
            try:
                records = self.pipeline.process_batch(
                    filenames,
                    tool,
                    params=params,
                    output_format=output_format,
                    mask_bytes=mask_bytes,
                    job_id=job_id,
                    cancel_event=cancel_event,
                    on_progress=lambda fname, idx, total, pct, stage: self.emit_process_progress(
                        channel_id, job_id, fname, idx, total, pct, stage
                    ),
                )
                entries, thumb_bytes = pack_records_with_thumbnails(records)
                processed_count, total_output_versions = self.pipeline.get_output_summary()
                actual_device, fallback_reason = self._get_job_telemetry(job_id)
                resp_meta = {
                    "job_id": job_id,
                    "processed_files": entries,
                    "processed_count": processed_count,
                    "total_output_versions": total_output_versions,
                    "can_undo": self.pipeline.can_undo,
                    **self._undo_summary_fields(),
                    "actual_device": actual_device,
                    "fallback_reason": fallback_reason,
                }
                self._send_frame(
                    opcode="studio.process.ok",
                    payload=encode_envelope(resp_meta, thumb_bytes),
                    channel_id=channel_id,
                    correlation_id=correlation_id,
                )
            except JobCancelledError as exc:
                self.send_error(channel_id, correlation_id, str(exc))
            except Exception as exc:
                self.send_error(channel_id, correlation_id, str(exc))
            finally:
                self.pipeline.unregister_job(job_id)

        if async_exec:
            t = threading.Thread(target=_run_job, daemon=True, name=f"studio-job-{job_id[:8]}")
            t.start()
        else:
            _run_job()

    @opcode("studio.generate", request=StudioGenerateMeta, response=StudioGenerateResult, binary=False)
    def handle_generate(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
        *,
        async_exec: bool = True,
    ) -> None:
        meta, _ = decode_request_payload(raw_payload)
        prompt = str(meta.get("prompt") or "")
        model_id = str(meta.get("model_id") or "sd_turbo")
        width = meta.get("width", 512)
        height = meta.get("height", 512)
        output_format = str(meta.get("output_format") or "auto")
        req_job_id = str(meta.get("job_id") or uuid.uuid4().hex)
        job_id, cancel_event = self.pipeline.register_job(req_job_id)

        def _run_job() -> None:
            try:
                record = self.pipeline.generate_image(
                    prompt,
                    model_id=model_id,
                    width=width,
                    height=height,
                    output_format=output_format,
                    job_id=job_id,
                    cancel_event=cancel_event,
                    on_progress=lambda stage, pct: self.emit_process_progress(
                        channel_id, job_id, "", 0, 1, pct, stage
                    ),
                )
                actual_device, fallback_reason = self._get_job_telemetry(job_id)
                resp_meta = {
                    "job_id": job_id,
                    "file": record.to_metadata_dict(0, len(record.thumbnail_bytes)),
                    "working_dir": str(self.pipeline.working_dir),
                    "can_undo": self.pipeline.can_undo,
                    **self._undo_summary_fields(),
                    "actual_device": actual_device,
                    "fallback_reason": fallback_reason,
                }
                self._send_frame(
                    opcode="studio.generate.ok",
                    payload=encode_envelope(resp_meta, record.thumbnail_bytes),
                    channel_id=channel_id,
                    correlation_id=correlation_id,
                )
            except JobCancelledError as exc:
                self.send_error(channel_id, correlation_id, str(exc))
            except Exception as exc:
                self.send_error(channel_id, correlation_id, str(exc))
            finally:
                self.pipeline.unregister_job(job_id)

        if async_exec:
            t = threading.Thread(target=_run_job, daemon=True, name=f"studio-gen-{job_id[:8]}")
            t.start()
        else:
            _run_job()

    @opcode("studio.restore", request=StudioRestoreMeta, response=StudioRestoreResult, binary=False)
    def handle_restore(
        self,
        channel_id: int,
        correlation_id: Optional[int],
        raw_payload: bytes,
    ) -> None:
        meta, _ = decode_request_payload(raw_payload)
        restore_all = bool(meta.get("restore_all", False))
        filename = meta.get("filename")

        if restore_all:
            restored = self.pipeline.restore_all()
        elif filename:
            restored = 1 if self.pipeline.restore_file(str(filename)) else 0
        else:
            raise PipelineError(localize_message(self.language, "restore_missing_target"))

        processed_count, total_output_versions = self.pipeline.get_output_summary()
        self._send_frame(
            opcode="studio.restore.ok",
            payload=encode_envelope(
                {
                    "restored_count": restored,
                    "processed_count": processed_count,
                    "total_output_versions": total_output_versions,
                    "can_undo": self.pipeline.can_undo,
                    **self._undo_summary_fields(),
                }
            ),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.download_zip", request=None, response=StudioDownloadZipResult, binary=False)
    def handle_download_zip(self, channel_id: int, correlation_id: Optional[int]) -> None:
        zip_bytes, file_count = self.pipeline.create_output_zip()
        meta = {
            "filename": "ai-photo-studio-output.zip",
            "file_count": file_count,
            "total_bytes": len(zip_bytes),
        }
        self._send_frame(
            opcode="studio.download_zip.ok",
            payload=encode_envelope(meta, zip_bytes),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    @opcode("studio.open_folder", request=None, response=StudioOpenFolderResult, binary=False)
    def handle_open_folder(self, channel_id: int, correlation_id: Optional[int]) -> None:
        result = self.pipeline.open_working_dir()
        self._send_frame(
            opcode="studio.open_folder.ok",
            payload=encode_envelope(result),
            channel_id=channel_id,
            correlation_id=correlation_id,
        )

    def dispatch(self, frame: Any) -> bool:
        opcode_name = frame.opcode
        channel_id = frame.channel_id
        correlation_id = frame.correlation_id
        payload = frame.payload

        try:
            if opcode_name == "studio.get_status":
                self.handle_get_status(channel_id, correlation_id)
                return True

            if opcode_name == "studio.list_files":
                self.handle_list_files(channel_id, correlation_id)
                return True

            if opcode_name == "studio.upload_files":
                self.handle_upload_files(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.get_image":
                self.handle_get_image(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.get_version_thumbnails":
                self.handle_get_version_thumbnails(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.select_version":
                self.handle_select_version(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.delete_version":
                self.handle_delete_version(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.undo":
                self.handle_undo(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.cancel":
                self.handle_cancel(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.process":
                self.handle_process(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.generate":
                self.handle_generate(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.restore":
                self.handle_restore(channel_id, correlation_id, payload)
                return True

            if opcode_name == "studio.download_zip":
                self.handle_download_zip(channel_id, correlation_id)
                return True

            if opcode_name == "studio.open_folder":
                self.handle_open_folder(channel_id, correlation_id)
                return True

            if opcode_name in ("worker.ping", "app.ping"):
                self._send_frame(
                    opcode="worker.pong" if opcode_name == "worker.ping" else "app.pong",
                    payload=payload or b"pong",
                    channel_id=channel_id,
                    correlation_id=correlation_id,
                )
                return True

            if opcode_name in ("app.terminate", "worker.stop"):
                self._send_frame(
                    opcode="app.terminate.ok",
                    payload=b"ok",
                    channel_id=channel_id,
                    correlation_id=correlation_id,
                )
                return False

            self.send_error(
                channel_id,
                correlation_id,
                localize_message(self.language, "unsupported_opcode", opcode=opcode_name),
            )
            return True
        except Exception as exc:
            self.send_error(channel_id, correlation_id, str(exc))
            return True


def main() -> None:
    if "--standalone-test" in sys.argv:
        print("[dev.codingbro.ai-photo-studio] Standalone worker check OK", flush=True)
        return

    with JetPackClient() as client:
        pipeline = StudioPipeline(
            working_dir=client.app_home,
            language=client.language,
        )
        worker = PhotoStudioWorker(client, pipeline=pipeline)
        print(
            f"[dev.codingbro.ai-photo-studio] Connected to JetPack daemon IPC "
            f"(working_dir={worker.pipeline.working_dir}, accelerator={worker.accelerator}, language={worker.language})",
            flush=True,
        )
        worker.log_startup_diagnostics()
        try:
            while True:
                frame = client.read_frame()
                if frame is None:
                    break
                if not worker.dispatch(frame):
                    break
        finally:
            worker.pipeline.close()


if __name__ == "__main__":
    main()
