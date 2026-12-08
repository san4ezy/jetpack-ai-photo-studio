# Proposal: bugs-005 — Windows NVIDIA GPU Execution, ONNX DirectML/CUDA Providers, and Transparent Device Fallback Telemetry

## Why

On Windows 11 systems with a discrete NVIDIA GPU (e.g., NVIDIA RTX 3070 Mobile 16 GB VRAM), AI Photo Studio (`dev.codingbro.ai-photo-studio`) silently runs all heavy AI workloads (Diffusers image generation, AI Edit, Image Extend, LaMa inpainting, Real-ESRGAN/Spandrel upscaling/enhancement, and `rembg` background removal) on CPU instead of GPU, whereas macOS Apple Silicon (M1 Pro) runs on GPU (`mps` / `CoreMLExecutionProvider`).

Root-cause investigation identified three compounding defects:
1. **PyPI-locked `uv.lock` + stale `cu124` backend index**: `uv.lock` pins `torch==2.15.0` to `https://pypi.org/simple`, whose `win_amd64` wheel is the 126 MB CPU-only build; when `jetpack-daemon` runs `uv sync --locked`, `uv` ignores `--extra-index-url` for locked packages and installs CPU-only `torch` on Windows. Additionally, `app.toml` `[python_env.backend_indexes].cuda` points to `https://download.pytorch.org/whl/cu124` (frozen at `torch==2.6.0+cu124`), whereas `torch>=2.12` CUDA wheels (including `2.15.0+cu132`) live on `https://download.pytorch.org/whl/cu132`.
2. **CPU-only ONNX Runtime on Windows/Linux**: `app.toml` and `pyproject.toml` require `"rembg[cpu]"` and `"onnxruntime"`, which install only `CPUExecutionProvider` on Windows/Linux, and `get_onnx_providers()` in `pipeline.py` does not include `"DmlExecutionProvider"`.
3. **Silent GPU-to-CPU fallback and opaque diagnostics**: `worker.py` only logs `accelerator=cpu` at startup without PyTorch/CUDA/ONNX/JetPack diagnostic details or root-cause reasons, and `_get_spandrel_model`, `_run_spandrel_tiled`, `_get_rembg_session`, `_run_rembg`, `_get_lama_model`, `_run_inpaint`, `_get_diffusers_pipeline`, `_run_diffusers_t2i`, and `_run_diffusers_inpaint` catch GPU exceptions and silently retry on CPU (`float32`) with stdout-only prints, leaving both the UI and user unaware of why rendering fell back to CPU.

## What Changes

- **PyTorch CUDA Index & Lockfile Strategy (`app.toml`, `app.dev.toml`, `pyproject.toml`, `package.json`, `.gitignore`, remove `uv.lock`)**:
  - Update `[python_env.backend_indexes].cuda` in `app.toml` from `https://download.pytorch.org/whl/cu124` to `https://download.pytorch.org/whl/cu132` and require `torch>=2.12` (and compatible `torchvision`) so Windows/Linux NVIDIA systems resolve `torch+cu132` wheels.
  - Remove `uv.lock` from the repository and ensure `uv.lock` is neither generated into nor included in packaged OCI bundles (`npm run sdk:install` uses `--no-lock` / `uv pip install` or cleans lockfiles, and `package` verifies exclusion), allowing `jetpack-daemon` to resolve platform-specific GPU wheels dynamically from `[python_env].requirements` + `[python_env.backend_indexes]`.
- **Cross-Platform GPU ONNX Runtime for `rembg` (`app.toml`, `pyproject.toml`, `pipeline.py`)**:
  - Replace `"rembg[cpu]"` and `"onnxruntime"` with base `"rembg>=2.0"` plus platform-conditional ONNX Runtime dependencies (without conflicting packages in `site-packages/onnxruntime`):
    - Windows (`sys_platform == 'win32'`): `"onnxruntime-directml>=1.17"` (`DmlExecutionProvider`, works across NVIDIA, AMD, and Intel DX12 GPUs without CUDA/cuDNN DLL mismatches).
    - Linux (`sys_platform == 'linux'`): `"onnxruntime-gpu>=1.17"` (`CUDAExecutionProvider`).
    - macOS (`sys_platform == 'darwin'`): `"onnxruntime>=1.17"` (`CoreMLExecutionProvider`).
  - Update `get_onnx_providers()` in `pipeline.py` to prioritize `["CUDAExecutionProvider", "DmlExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider"]` and log all providers reported by `ort.get_available_providers()`.
- **Startup Device Diagnostics & Explicit Fallback Telemetry (`pipeline.py`, `worker.py`, `src/jetpack-env.d.ts`)**:
  - Add structured startup device/environment inspection (`collect_device_diagnostics()`) logging and exposing `torch_version`, `torch_cuda_version`, `cuda_available`, `mps_available`, `gpu_name`, `onnx_available_providers`, `onnx_selected_providers`, JetPack env hints (`JETPACK_COMPUTE_BACKEND`, `JETPACK_GPU_NAME`, `JETPACK_GPU_IS_DISCRETE`), and `fallback_reason` (e.g., `torch compiled without CUDA`, `CUDA driver/runtime unavailable`, `VRAM OOM fallback`, `ONNX provider fallback`) when CPU is selected.
  - Propagate structured device telemetry (`device_diagnostics` in `studio.list_files` and a dedicated `studio.get_status` opcode; `actual_device` and `fallback_reason` on `studio.process.progress`, `studio.process`, and `studio.generate` responses) instead of silent stdout-only CPU fallback.
  - Regenerate `src/jetpack-env.d.ts` via strict `npm run codegen`.
- **Transparent UI Warning & Localization (`src/studio-controller.ts`, `src/main.ts`, `locales/en.json`, `locales/uk.json`)**:
  - Surface clear, localized warnings in the UI (status/toast/tool info) when the worker starts in CPU fallback mode despite GPU expectations or when an AI task falls back from GPU to CPU mid-execution (`actual_device`, `fallback_reason`).
- **Unit Tests (`tests/test_pipeline.py`, `tests/studio.test.mjs`)**:
  - Add unit tests covering GPU-first provider/device priority (`CUDAExecutionProvider` -> `DmlExecutionProvider` -> `CoreMLExecutionProvider` -> `CPUExecutionProvider`), diagnostic reporting for CPU-only `torch` vs CUDA driver mismatch vs JetPack env vars, per-task `actual_device` + `fallback_reason` propagation when GPU fails/OOMs, and frontend controller/UI fallback warning handling.

## Capabilities

### New Capabilities
- None (all behavioral additions extend existing capabilities cleanly).

### Modified Capabilities
- `jetpack-app-integration`: Update `[python_env]` CUDA backend index (`cu132`), `torch>=2.12`, platform-specific ONNX Runtime markers (`onnxruntime-directml` on Windows, `onnxruntime-gpu` on Linux, `onnxruntime` on macOS) with `rembg` base package, and `uv.lock`-free OCI bundle packaging.
- `image-pipeline-worker`: Add `DmlExecutionProvider` support in `get_onnx_providers()`, comprehensive startup GPU/ONNX/JetPack diagnostics, `studio.get_status` opcode, and explicit `actual_device` / `fallback_reason` telemetry across pipeline execution, progress frames, and OPC responses without silent CPU fallback.
- `studio-web-ui`: Display localized user-visible warnings and diagnostic status in `StudioController` and UI components when AI execution runs on or falls back to CPU with `fallback_reason`.

## Impact

- **Manifest & Python Dependencies**: `app.toml`, `app.dev.toml` (verified for overrides), `pyproject.toml`, `package.json`, `.gitignore`, removal of `uv.lock`.
- **Backend Worker & Pipeline**: `pipeline.py`, `worker.py`.
- **Frontend & Contracts**: `src/jetpack-env.d.ts`, `src/studio-controller.ts`, `src/main.ts`, `src/styles.css` (if warning badge/banner styling needed), `locales/en.json`, `locales/uk.json`.
- **Tests**: `tests/test_pipeline.py`, `tests/studio.test.mjs`.
