# Spec Delta: image-pipeline-worker

## ADDED Requirements

### Requirement: GPU-First Execution Provider Selection (CUDA, DirectML, CoreML, CPU)
The pipeline MUST select PyTorch devices in `cuda` → `mps` → `cpu` priority order and MUST select ONNX Runtime execution providers in GPU-first priority order (`CUDAExecutionProvider` → `DmlExecutionProvider` → `CoreMLExecutionProvider` → `CPUExecutionProvider`) based on `onnxruntime.get_available_providers()`, logging the full list of available and selected providers at startup.

#### Scenario: Windows DirectML provider is selected when CUDAExecutionProvider is unavailable
- **WHEN** `onnxruntime.get_available_providers()` returns `["DmlExecutionProvider", "CPUExecutionProvider"]` (for example on Windows 11 with `onnxruntime-directml`)
- **THEN** `get_onnx_providers()` returns `["DmlExecutionProvider", "CPUExecutionProvider"]` rather than dropping `DmlExecutionProvider`

#### Scenario: CUDAExecutionProvider takes precedence over DirectML when both are available
- **WHEN** `onnxruntime.get_available_providers()` returns `["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]`
- **THEN** `get_onnx_providers()` returns `["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]` in GPU-first priority order

### Requirement: Transparent Startup Device Diagnostics and Status Opcode
On startup and in both `studio.list_files` and a dedicated `studio.get_status` opcode (`StudioStatusResult`), the worker MUST collect, log, and expose structured device diagnostics (`torch_version`, `torch_cuda_version`, `cuda_available`, `mps_available`, `gpu_name`, `onnx_available_providers`, `onnx_selected_providers`, `jetpack_compute_backend`, `jetpack_gpu_name`, `jetpack_gpu_is_discrete`, and `fallback_reason` when CPU is active despite GPU expectations or missing CUDA/GPU support).

#### Scenario: Startup diagnostics explain CPU-only PyTorch build on CUDA host
- **WHEN** the worker starts with `JETPACK_COMPUTE_BACKEND=cuda` (or a discrete GPU reported by `JETPACK_GPU_NAME`) while `torch.version.cuda` is `None` (`+cpu` PyTorch wheel) and `torch.cuda.is_available()` is `False`
- **THEN** startup logs, `studio.list_files`, and `studio.get_status` report `accelerator = "cpu"` alongside `device_diagnostics` showing `torch_version`, `torch_cuda_version = None`, `cuda_available = False`, JetPack GPU environment variables, and a concrete `fallback_reason` (identifying `torch compiled without CUDA`)

#### Scenario: Startup diagnostics report CUDA GPU device name when CUDA is active
- **WHEN** `torch.cuda.is_available()` is `True` (for example NVIDIA RTX 3070 Mobile)
- **THEN** startup logs, `studio.list_files`, and `studio.get_status` report `accelerator = "cuda"`, `gpu_name` from `torch.cuda.get_device_name(0)`, `torch_cuda_version`, `onnx_available_providers`, and `fallback_reason = None`

### Requirement: Explicit Per-Task GPU-to-CPU Fallback Telemetry
Whenever an AI operation (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `magic_eraser`, `watermark_remover`, `generate`, `ai_edit`, `image_extend`) falls back from a GPU accelerator or GPU ONNX provider to CPU (or CPU harmonic fallback) during model loading or inference (such as CUDA driver mismatch, VRAM OOM, or invalid/NaN GPU output), the worker MUST record and emit `actual_device` and `fallback_reason` in `studio.process.progress` stream frames and in `studio.process` (`StudioProcessResult`) and `studio.generate` (`StudioGenerateResult`) responses rather than falling back silently to stdout only.

#### Scenario: VRAM OOM or GPU inference failure emits explicit fallback telemetry
- **WHEN** a GPU task (`upscale`, `remove_bg`, `magic_eraser`, `studio.generate`, `ai_edit`, or `image_extend`) raises an error on `cuda` or `mps` (for example `CUDA out of memory`) and succeeds on CPU retry
- **THEN** the worker logs the failure, emits `actual_device = "cpu"` and a descriptive `fallback_reason` (e.g. VRAM OOM or runtime error summary) in `studio.process.progress` and in the final `studio.process.ok` / `studio.generate.ok` response payload

#### Scenario: Normal GPU execution reports actual GPU device with no fallback reason
- **WHEN** an AI task completes on `cuda`, `mps`, `CUDAExecutionProvider`, `DmlExecutionProvider`, or `CoreMLExecutionProvider` without falling back to CPU
- **THEN** the response reports the active GPU `actual_device` and `fallback_reason = None`
