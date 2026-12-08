# Design: bugs-005 — Windows GPU Acceleration, ONNX Runtime Providers, and Fallback Telemetry

## Context

See [proposal.md](./proposal.md) for the root-cause analysis on Windows 11 + NVIDIA RTX 3070 Mobile.
In this repository:
- `jetpack-daemon` installs Python environments using `uv sync --locked` whenever `uv.lock` is present in the unpacked OCI bundle, or `uv pip install` with `--extra-index-url <backend_index>` when `uv.lock` is absent.
- `dist/oci` inspection confirmed that the current OCI tarball includes `uv.lock` (where `torch==2.15.0` is locked to `https://pypi.org/simple` with the 126 MB CPU-only `win_amd64` wheel), overriding `[python_env.backend_indexes].cuda`.
- `app.toml` currently declares `[python_env.backend_indexes].cuda = "https://download.pytorch.org/whl/cu124"` (frozen at `torch==2.6.0+cu124`) and `"rembg[cpu]"` + `"onnxruntime"` (CPU-only on Windows/Linux).
- `pipeline.py` and `worker.py` select devices via `get_torch_device()` and `get_onnx_providers()` without `DmlExecutionProvider`, without startup diagnostics, and with silent GPU-to-CPU retries inside `_get_spandrel_model`, `_run_spandrel_tiled`, `_get_rembg_session`, `_run_rembg`, `_get_lama_model`, `_run_inpaint`, `_get_diffusers_pipeline`, `_run_diffusers_t2i`, and `_run_diffusers_inpaint`.

## Goals / Non-Goals

**Goals:**
- Ensure Windows and Linux NVIDIA hosts resolve CUDA PyTorch wheels (`torch+cu132`) dynamically via `backend_indexes` instead of PyPI CPU wheels locked by `uv.lock`.
- Ensure `rembg` runs on GPU across Windows (`onnxruntime-directml` / `DmlExecutionProvider` for NVIDIA, AMD, and Intel), Linux (`onnxruntime-gpu` / `CUDAExecutionProvider`), and macOS (`onnxruntime` / `CoreMLExecutionProvider`), with zero package namespace conflicts in `site-packages/onnxruntime/`.
- Expose rich startup device diagnostics and explicit per-task fallback telemetry (`actual_device`, `fallback_reason`) across logs, IPC schemas (`studio.list_files`, `studio.get_status`, `studio.process.progress`, `studio.process`, `studio.generate`), and localized frontend UI warnings.

**Non-Goals:**
- Supporting legacy NVIDIA drivers older than R595 via `cu124`/`cu128` pins (the selected strategy targets `cu132` with `torch>=2.12`).
- Rewriting `jetpack-daemon` or `jetpack` CLI itself (changes stay strictly within `ai-photo-studio`).
- Blocking non-AI CPU tools (`crop`, `resize`, `convert`, `color_correction`, `presets`) when GPU acceleration is unavailable.

## Decisions

### 1. PyTorch CUDA Index (`cu132`) & Lockfile-Free Packaging (`uv.lock` Removal)
- **Decision**:
  - Update `[python_env.backend_indexes].cuda` in `app.toml` to `"https://download.pytorch.org/whl/cu132"`, and require `"torch>=2.12"` and `"torchvision>=0.25"` (or `"torchvision"`) in both `app.toml` `[python_env].requirements` and `pyproject.toml` `dependencies` (`cu132` serves `torch>=2.12` through `2.15.0+cu132` for `win_amd64` and `manylinux`).
  - Verify `app.dev.toml` has no conflicting `[python_env]` override (keep `app.toml` as single source of truth).
  - Delete `uv.lock` from the repository, add `uv.lock` to `.gitignore`, update `package.json` `sdk:install` so local `uv sync` does not leave a tracked/packable `uv.lock` (`uv pip install -e .` or `uv sync --no-lock` / removing `uv.lock`), and add a pre-package check in `package.json` (`package` script) or test asserting `uv.lock` does not exist on disk before `jetpack package` runs (since `jetpack package` does not honor `.gitignore` for arbitrary root files).
- **Alternatives Considered**:
  - *Keep `uv.lock` with `[tool.uv.sources]` platform markers*: Rejected because PyTorch index wheels are dynamic per host compute backend (`cuda` vs `cpu` vs `rocm` vs `mps`) selected by `jetpack-daemon`; `uv.lock` locks hashes to a single resolution snapshot and forces `uv sync --locked` instead of `jetpack-daemon`'s backend-aware `uv pip install`.
  - *`cu128` index*: Rejected in favor of `cu132` + `torch>=2.12` per user decision to match current PyTorch `2.15.0` and JetPack defaults.

### 2. Platform-Conditional ONNX Runtime for `rembg`
- **Decision**:
  - Replace `"rembg[cpu]"` and `"onnxruntime"` in both `app.toml` `[python_env].requirements` and `pyproject.toml` `dependencies` with:
    - `"rembg>=2.0"` (base package; avoids pulling `onnxruntime` CPU via `[cpu]` extra)
    - `"onnxruntime-directml>=1.17; sys_platform == 'win32'"`
    - `"onnxruntime-gpu>=1.17; sys_platform == 'linux'"`
    - `"onnxruntime>=1.17; sys_platform == 'darwin'"`
  - Update `get_onnx_providers()` in `pipeline.py` to:
    - Prioritize `["CUDAExecutionProvider", "DmlExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider"]`.
    - Inspect `ort.get_available_providers()` and return `(selected, available)` (or expose helper `get_onnx_provider_diagnostics()` while keeping `get_onnx_providers() -> List[str]` backwards-compatible).
- **Rationale & Alternatives Considered**:
  - Because `onnxruntime`, `onnxruntime-gpu`, and `onnxruntime-directml` all write to `site-packages/onnxruntime/`, only one package may be installed per platform.
  - On Windows 11, `onnxruntime-directml` provides `DmlExecutionProvider` for NVIDIA, AMD, and Intel GPUs out-of-the-box without requiring matching CUDA 13 / cuDNN 9 DLLs in `PATH`, whereas `onnxruntime-gpu` on Linux provides `CUDAExecutionProvider`. Including `"CUDAExecutionProvider"` ahead of `"DmlExecutionProvider"` in `get_onnx_providers()` remains safe and supports environments where `onnxruntime-gpu` is installed manually.
  - Note: verify via `jetpack validate --env dev` and `jetpack validate --env prod` that `[python_env].requirements` accepts PEP 508 `; sys_platform == ...` markers cleanly.

### 3. Startup Device Diagnostics & `studio.get_status` Opcode
- **Decision**:
  - Add `collect_device_diagnostics(accelerator=..., onnx_providers=...)` in `pipeline.py` returning a structured `DeviceDiagnostics` dict/model with:
    - `accelerator`: `"cuda" | "mps" | "cpu"`
    - `torch_version`: `Optional[str]` (`torch.__version__`)
    - `torch_cuda_version`: `Optional[str]` (`torch.version.cuda`)
    - `cuda_available`: `bool`
    - `mps_available`: `bool`
    - `gpu_name`: `Optional[str]` (`torch.cuda.get_device_name(0)` when `cuda_available`, or `JETPACK_GPU_NAME` / Apple Silicon fallback note)
    - `onnx_available_providers`: `List[str]`
    - `onnx_selected_providers`: `List[str]`
    - `jetpack_compute_backend`: `Optional[str]` (`os.environ.get("JETPACK_COMPUTE_BACKEND")`)
    - `jetpack_gpu_name`: `Optional[str]` (`os.environ.get("JETPACK_GPU_NAME")`)
    - `jetpack_gpu_is_discrete`: `Optional[bool]` (parsed from `os.environ.get("JETPACK_GPU_IS_DISCRETE")`)
    - `fallback_reason`: `Optional[str]`
  - Classify `fallback_reason` deterministically when `accelerator == "cpu"`:
    1. If `torch` import failed -> `"torch_import_failed: <exc>"` (or human-readable diagnostic code + detail).
    2. If `torch.version.cuda is None` on Windows/Linux (especially when `JETPACK_COMPUTE_BACKEND == "cuda"` or `JETPACK_GPU_IS_DISCRETE` is true) -> `"torch compiled without CUDA (CPU-only wheel installed)"`.
    3. If `torch.version.cuda` is set, `cuda_available` is `False`, and probing `torch.cuda.device_count()` / `torch.cuda._initialized` / driver check raises -> `"CUDA driver/runtime unavailable or version mismatch (<detail>)"`.
    4. If on non-macOS host with `JETPACK_COMPUTE_BACKEND == "cpu"` -> `None` (intentional CPU mode) unless discrete GPU was advertised.
  - Log full structured diagnostics in `worker.py` startup (`main()` / `PhotoStudioWorker.__init__`).
  - Expose `device_diagnostics: StudioDeviceDiagnostics` in both `StudioListFilesResult` (`studio.list_files`) and a new lightweight `@opcode("studio.get_status", request=None, response=StudioStatusResult, binary=False)` handler in `worker.py` (with `StudioDeviceDiagnostics` and `StudioStatusResult` Pydantic models so `jetpack codegen --strict` generates typed TS contracts).

### 4. Explicit Per-Task Fallback Telemetry (`actual_device`, `fallback_reason`)
- **Decision**:
  - Track per-job execution telemetry cleanly without cross-thread race conditions using a thread-local or per-job context object (`_ExecutionTelemetry`, containing `actual_device: Optional[str]` and `fallback_reason: Optional[str]`) passed/bound during `_process_file_internal`, `process_batch`, and `generate_image`.
  - Update all GPU/ONNX fallback points in `pipeline.py`:
    - `_get_spandrel_model` & `_run_spandrel_tiled`
    - `_get_rembg_session` & `_run_rembg`
    - `_get_lama_model` & `_run_inpaint` (both GPU->CPU LaMa fallback and LaMa->harmonic CV fallback)
    - `_get_diffusers_pipeline`, `_run_diffusers_t2i`, `_run_diffusers_inpaint`
    - `_tool_enhance` (`enhance_1x` -> `upscale_x2` fallback preserves telemetry)
  - Helper `_classify_gpu_fallback_reason(device: str, exc: Exception) -> str` detects VRAM OOM (`OutOfMemoryError` / `"out of memory"`), CUDA driver/DLL errors, NaN/invalid output frames, or generic device failure, formats a clear concise reason, logs it, and records `actual_device = "cpu"` (or `"CPUExecutionProvider"` / `"cpu_harmonic"`) + `fallback_reason` in the active job telemetry.
  - When a task runs directly on CPU from startup because `torch` is CPU-only / `cuda` unavailable, AI tools also report `actual_device = "cpu"` (and startup `fallback_reason` if GPU was expected).
  - Include `actual_device: Optional[str] = None` and `fallback_reason: Optional[str] = None` in:
    - `StudioProcessProgress` (`studio.process.progress`) — emitted immediately on fallback and on subsequent progress updates
    - `StudioProcessResult` (`studio.process.ok`)
    - `StudioGenerateResult` (`studio.generate.ok`)
  - Run `npm run codegen` to update `src/jetpack-env.d.ts`.

### 5. Frontend Diagnostic & Warning UX (`StudioController` + `main.ts` + `locales/`)
- **Decision**:
  - Store `deviceDiagnostics: StudioDeviceDiagnostics | null` and `lastFallbackWarning: string | null` on `StudioController` (populated from `studio.list_files` / `studio.get_status`, `studio.process.progress`, `studio.process`, and `studio.generate`).
  - On startup (once per session when `deviceDiagnostics.accelerator === 'cpu'` and `deviceDiagnostics.fallback_reason` is non-empty), show a non-blocking localized warning toast and display a compact warning indicator/tooltip in the status footer (`#status-line` / `#gpu-warning-badge`) so the user immediately sees why AI tools are running on CPU.
  - On task completion (`studio.process` / `studio.generate`), if `meta.fallback_reason` is set, surface a localized warning toast (e.g. `toast.gpuFallbackUsed`) explaining the fallback instead of a silent normal completion toast, and surface fallback state in the progress subtitle during execution when `studio.process.progress` carries `fallback_reason`.
  - Add matching keys to `locales/en.json` and `locales/uk.json`, verified by `npm run i18n:check`.

## Risks / Trade-offs

- **PEP 508 markers in `app.toml` `[python_env].requirements`**: `jetpack validate` parses `app.toml` with strict rules; if `jetpack` validates requirement strings with a custom regex rather than PEP 508 parser, markers could need checking during `validate`. → *Mitigation*: Validate with `npm run validate` & `npm run validate:prod` immediately when editing `app.toml` (during apply phase) and adjust syntax if needed.
- **CUDA 13.2 Driver Requirement (R595+)**: Windows laptops with older OEM NVIDIA drivers (< R595) cannot run `cu132` CUDA kernels. → *Mitigation*: Startup diagnostics explicitly detect `torch.version.cuda` vs `torch.cuda.is_available()` and surface a clear `"CUDA driver/runtime unavailable or driver update required"` `fallback_reason` in both logs and UI, while `onnxruntime-directml` still accelerates `rembg` via DX12 regardless of CUDA driver version.
- **Developers accidentally recreating `uv.lock`**: Running bare `uv sync` creates `uv.lock` on disk, and `jetpack package` packs untracked root files. → *Mitigation*: Update `package.json` `sdk:install` to use `uv pip install` / `uv sync --no-lock` (or clean `uv.lock`), add `uv.lock` to `.gitignore`, and fail/clean `uv.lock` in `npm run package` before invoking `jetpack package`.
- **Mocked unit tests on macOS**: CI/dev machine is macOS arm64 without Windows/NVIDIA hardware. → *Mitigation*: Unit tests mock `torch` (`version.cuda=None`, `cuda.is_available`, `OutOfMemoryError`), `onnxruntime` (`get_available_providers`), `os.environ` (`JETPACK_COMPUTE_BACKEND`, `JETPACK_GPU_NAME`, `JETPACK_GPU_IS_DISCRETE`), and GPU runners to deterministically verify every branch on any OS.
