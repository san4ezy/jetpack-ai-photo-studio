# AI Photo Studio (`dev.codingbro.ai-photo-studio`)

Autonomous local AI Photo Studio built for the **JetPack** platform, combining a sandboxed Python AI worker (`jetpack-sdk`, `spandrel`, `rembg`, `torch`, `onnxruntime`, `Pillow`) with a Dark Frosted Glass TypeScript + Vite web interface (`@jetpack-desktop/client` with bundled WASM).

## Features

- **Non-Destructive Pipeline (`pipeline.py`)**: Originals in `JETPACK_APP_HOME` are never modified; all processed outputs are written to `output/<stem>.<ext>`, and sequential tools automatically chain on the latest output version.
- **5 Processing Tools**:
  - `upscale` (`2x` / `4x` Real-ESRGAN via `spandrel` with tiled inference)
  - `enhance` (`1x` neural detail/sharpness via `spandrel`)
  - `remove_bg` (transparent PNG alpha or `#RRGGBB` color fill via `rembg` / ONNX Runtime)
  - `blur_bg` (foreground segmentation mask + smooth Gaussian background blur)
  - `resize` (high-quality `Pillow` `LANCZOS` with optional aspect ratio preservation)
- **Zero-Copy Binary IPC (`worker.py` + `src/codec.ts`)**: Transfers raw image bytes, thumbnails, and ZIP archives via `Uint8Array` and `memoryview` without Base64 overhead.
- **Interactive UI (`ui/`)**: Drag&Drop or folder import, 3-state selection toggle (`Select` → `Select All` → `Reset`), Before/After split slider, multi-selection Time Machine cascade, and `Download` / `Restore` / `Download All` (`.zip`) / `Restore All`.

## Updating Dependencies, Rebuilding & Local Verification

1. Install or update Python and npm SDK packages (`jetpack-sdk` from PyPI, `@jetpack-desktop/client` from npm):
   ```bash
   npm run sdk:install
   # Later, to pull the latest published SDKs:
   npm run sdk:update
   ```

2. Regenerate TypeScript opcode declarations (`JetPackOpcodeMap`) and check types & translations:
   ```bash
   npm run codegen
   npm run typecheck
   npm run i18n:check
   ```

3. Build the frontend bundle into `ui/` (used by Vercel and JetPack OCI packaging):
   ```bash
   npm run build
   ```

4. Run Python and frontend unit tests:
   ```bash
   uv run python -m unittest discover -s tests -v
   npm test
   ```

5. Validate DevEnv & ProdEnv manifests and install locally into a running `jetpack-daemon`:
   ```bash
   npm run env:check
   npm run validate
   npm run validate:prod
   # Stop the active worker first via JetPack Control Bar or Control Center if running, then:
   npm run install:local
   ```

6. Package the production OCI Image Layout bundle (`app.dev.toml` and `.env*` are excluded automatically):
   ```bash
   npm run package
   ```

## Testing Environments: `localhost` (DevEnv) vs Vercel `launch_url` (ProdEnv)

`src/wire.ts` (`connectStudioClient`) selects the target JetPack app ID and environment from Vite's `VITE_JETPACK_ENV` / `VITE_JETPACK_APP_ID` configuration (with URL overrides for `/apps/<appId>/` and `?app_id=`):

| Workflow | Command / URL | Resolved `env` | Target `appId` | Notes |
| --- | --- | --- | --- | --- |
| **Local Dev Server** | `npm run dev` (`http://127.0.0.1:5174`) | `'dev'` (`.env.development`) | `com.dev.ai-photo-studio` | Pairs with `npm run install:local` (`app.dev.toml`) so local changes never collide with published `SignedAppCatalog` signatures (`APP_SPOOFING_DETECTED`). |
| **Daemon-Hosted UI** | `http://127.0.0.1:9470/apps/com.dev.ai-photo-studio/` (or `/apps/dev.codingbro.ai-photo-studio/`) | Path-derived | Matches `/apps/<appId>/` | Serves the built `ui/` bundle directly from `jetpack-daemon`. Rebuild with `npm run build` and re-run `npm run install:local` after UI edits. |
| **Catalog Production (`launch_url`)** | `https://jetpack-ai-photo-studio.vercel.app` | `'prod'` (`.env.production`) | `dev.codingbro.ai-photo-studio` | Matches `app.toml` and `publishing.json` (`launch_url`); pulls and launches the signed OCI bundle from `SignedAppCatalog`. |
| **Local Production Preview** | `npm run preview` | `'prod'` (`.env.production`) | `dev.codingbro.ai-photo-studio` | Vite preview sets `PROD=true` and loads `.env.production`, targeting the published ProdEnv app ID unless `?app_id=com.dev.ai-photo-studio` is passed. |
