# Spec Delta: jetpack-app-integration

## MODIFIED Requirements

### Requirement: Standalone Web UI Bundling and Serving
The TypeScript + Vite frontend MUST build cleanly into `ui/` (`ui/index.html`, `ui/assets/*`) with relative asset paths, zero symlinks, and bundled runtime translations (`locales/*.json`), while `npm run package` (`jetpack validate --env prod && jetpack package . --out dist/oci`) MUST produce an OCI Image Layout bundle that includes `app.toml`, `worker.py`, `pipeline.py`, `locales/*.json`, and `ui/` while strictly excluding `app.dev.toml`, `.env*`, `AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.agents/`, `uv.lock`, and cached/local model weights.

#### Scenario: OCI packaging includes built UI assets cleanly
- **WHEN** `npm run build && npm run package` executes
- **THEN** `ui/` contains `index.html` and `assets/*` (including `@jetpack-desktop/client` bundled WASM) with zero symlinks, and the generated OCI bundle in `dist/oci` includes `app.toml`, `worker.py`, `pipeline.py`, `locales/en.json`, `locales/uk.json`, and `ui/` while strictly excluding `app.dev.toml`, `.env*`, `AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.agents/`, `uv.lock`, and `.pth`/`.pt`/`.onnx` weight files

## ADDED Requirements

### Requirement: Platform-Aware GPU Acceleration Dependencies and Lockfile-Free Packaging
The manifest `app.toml` and `pyproject.toml` MUST configure `[python_env.backend_indexes].cuda = "https://download.pytorch.org/whl/cu132"` with `torch>=2.12` and compatible `torchvision`, declare the base `rembg>=2.0` package (without `[cpu]`) paired with mutually exclusive platform-conditional ONNX Runtime packages (`onnxruntime-directml>=1.17` on Windows, `onnxruntime-gpu>=1.17` on Linux, and `onnxruntime>=1.17` on macOS), and MUST NOT ship a PyPI-locked `uv.lock` in the repository or OCI bundle so `jetpack-daemon` resolves platform-specific GPU wheels (`torch+cu132` on CUDA hosts, MPS on Apple Silicon) dynamically at install time.

#### Scenario: Manifest configures cu132 CUDA index and platform-conditional ONNX Runtime packages
- **WHEN** `app.toml` and `pyproject.toml` are validated via `npm run env:check`, `npm run validate`, and `npm run validate:prod`
- **THEN** `[python_env.backend_indexes].cuda` equals `"https://download.pytorch.org/whl/cu132"`, `torch>=2.12` is required without a PyPI-locked `uv.lock` file on disk, `rembg>=2.0` replaces `rembg[cpu]`, and ONNX Runtime uses environment markers selecting `onnxruntime-directml>=1.17` for `win32`, `onnxruntime-gpu>=1.17` for `linux`, and `onnxruntime>=1.17` for `darwin` without conflicting `onnxruntime` package installs

#### Scenario: Local developer SDK sync does not leave uv.lock in packaged bundles
- **WHEN** a developer runs `npm run sdk:install` or `npm run package`
- **THEN** `uv.lock` is ignored in `.gitignore`, absent from the repository root and `dist/oci` tarball, and `jetpack-daemon` provisions Python dependencies via `uv pip install` using `[python_env].requirements` and `[python_env.backend_indexes]`
