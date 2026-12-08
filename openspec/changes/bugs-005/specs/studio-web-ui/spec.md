# Spec Delta: studio-web-ui

## ADDED Requirements

### Requirement: Transparent GPU Diagnostic and CPU Fallback Warning Surface
When the connected worker reports startup `device_diagnostics` running on `cpu` with a `fallback_reason` (such as PyTorch compiled without CUDA, CUDA driver mismatch, or missing GPU ONNX providers), or when any `studio.process` / `studio.generate` / `studio.process.progress` payload reports a task fallback (`actual_device = "cpu"` with non-empty `fallback_reason`), `StudioController` and the web UI MUST expose the diagnostic state and display a localized warning (`locales/en.json` and `locales/uk.json`) explaining why the render ran on CPU instead of GPU.

#### Scenario: Startup CPU fallback diagnostic surfaces localized warning in UI
- **WHEN** `StudioController.refreshFiles()` or `studio.get_status` receives `accelerator = "cpu"` with a non-empty `device_diagnostics.fallback_reason`
- **THEN** `StudioController` stores `deviceDiagnostics` and surfaces a localized warning banner/toast (without blocking CPU-capable tools or workspace access) describing the detected GPU/runtime issue

#### Scenario: Task-level GPU-to-CPU fallback warns user after completion
- **WHEN** `studio.process` or `studio.generate` completes with `fallback_reason` set (for example VRAM OOM fallback to CPU)
- **THEN** `StudioController` shows a localized warning toast/notice containing the tool result and `fallback_reason` instead of only a generic success toast
