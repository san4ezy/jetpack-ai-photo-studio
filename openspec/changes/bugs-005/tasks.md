# Tasks

## 1. PyTorch CUDA Index, ONNX Runtime Platform Markers & Lockfile Removal

- [x] 1.1 Update `[python_env.backend_indexes].cuda` in `app.toml` to `"https://download.pytorch.org/whl/cu132"`, update `torch>=2.12` / `torchvision` in `app.toml` and `pyproject.toml`, verify `app.dev.toml` has no stale overrides, and verify `npm run validate`, `npm run validate:prod`, and `npm run env:check` pass.
- [x] 1.2 Replace `"rembg[cpu]"` and `"onnxruntime"` in `app.toml` and `pyproject.toml` with `"rembg>=2.0"` plus platform-conditional ONNX Runtime requirements (`"onnxruntime-directml>=1.17; sys_platform == 'win32'"`, `"onnxruntime-gpu>=1.17; sys_platform == 'linux'"`, `"onnxruntime>=1.17; sys_platform == 'darwin'"`), and verify `npm run validate` and `npm run validate:prod` accept the manifest cleanly.
- [x] 1.3 Remove `uv.lock` from the repository, add `uv.lock` to `.gitignore`, update `package.json` (`sdk:install` / `package` scripts) so local installs and `npm run package` never leave or pack `uv.lock`, and verify `npm run build && npm run package -- --no-push --allow-existing-version` (or inspect `dist/oci` tarball) confirms `uv.lock` is absent.

## 2. Pipeline GPU Provider Priority, Diagnostics & Fallback Telemetry

- [x] 2.1 Update `get_onnx_providers()` (and add `get_onnx_provider_diagnostics()`) in `pipeline.py` to prioritize `["CUDAExecutionProvider", "DmlExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider"]`, log all providers reported by `ort.get_available_providers()`, and verify via unit tests with mocked `onnxruntime` modules.
- [x] 2.2 Implement `collect_device_diagnostics()` in `pipeline.py` capturing `torch_version`, `torch_cuda_version`, `cuda_available`, `mps_available`, `gpu_name`, `onnx_available_providers`, `onnx_selected_providers`, `jetpack_compute_backend`, `jetpack_gpu_name`, `jetpack_gpu_is_discrete`, and deterministic `fallback_reason` classification (`torch compiled without CUDA`, CUDA driver/runtime mismatch, etc.), and log full diagnostics on worker startup in `worker.py`.
- [x] 2.3 Replace silent GPU-to-CPU fallback prints in `pipeline.py` (`_get_spandrel_model`, `_run_spandrel_tiled`, `_get_rembg_session`, `_run_rembg`, `_get_lama_model`, `_run_inpaint`, `_get_diffusers_pipeline`, `_run_diffusers_t2i`, `_run_diffusers_inpaint`, and `_tool_enhance`) with structured per-job telemetry (`actual_device`, `fallback_reason`) propagated into progress callbacks, `process_batch`, and `generate_image`, and verify via `pytest`/`unittest`.

## 3. Worker IPC Contracts, Codegen & Frontend Warnings

- [x] 3.1 Add `StudioDeviceDiagnostics` and `StudioStatusResult` Pydantic models plus `@opcode("studio.get_status")` in `worker.py`, include `device_diagnostics` in `studio.list_files` and `actual_device` / `fallback_reason` in `StudioProcessProgress`, `StudioProcessResult`, and `StudioGenerateResult`, and run `npm run codegen` to regenerate `src/jetpack-env.d.ts` with zero warnings.
- [x] 3.2 Update `src/studio-controller.ts`, `src/main.ts`, `index.html` / `src/styles.css` (if warning badge styling is added), `locales/en.json`, and `locales/uk.json` to store `deviceDiagnostics` and surface localized startup CPU diagnostic warnings and per-task GPU-to-CPU `fallback_reason` notifications; verify with `npm run i18n:check` and `npm run typecheck`.

## 4. Automated Unit Tests & Full Verification

- [x] 4.1 Add Python unit tests in `tests/test_pipeline.py` covering `get_onnx_providers()` priority (`CUDAExecutionProvider` > `DmlExecutionProvider` > `CoreMLExecutionProvider` > `CPUExecutionProvider`), startup `collect_device_diagnostics()` across CPU-only `torch`, CUDA driver failure, active CUDA GPU, and `JETPACK_*` env vars, `studio.get_status` / `studio.list_files` diagnostics, and per-task `actual_device` + `fallback_reason` telemetry on simulated GPU/OOM failure; run `.venv/bin/python -m unittest discover -s tests`.
- [x] 4.2 Add TypeScript controller/UI tests in `tests/studio.test.mjs` verifying startup CPU diagnostic warning handling and task-level `actual_device` / `fallback_reason` warning emission, and run full verification (`npm test`, `npm run build`, `npm run i18n:check`, `npm run validate`, `npm run validate:prod`, `npm run env:check`).
