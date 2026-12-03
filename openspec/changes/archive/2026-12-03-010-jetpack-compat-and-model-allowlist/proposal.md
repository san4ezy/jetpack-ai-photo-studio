# Proposal: 010-jetpack-compat-and-model-allowlist

## Why

Integration testing against JetPack across macOS (`Seatbelt`), Windows (`AppContainer`), and Linux (`bwrap`) surfaced three app-side compatibility follow-ups alongside the host-side `bugs-014` fixes (WebView mixed-content loopback bridging, selectable Dev Mode log terminal DOM fixes, and Windows AppContainer Named Pipe proxy tunneling):

1. GitHub release downloads for `RealESRGAN`, `big-lama`, and `rembg`/`pooch` (`isnet-general-use.onnx`) HTTP-302 redirect across `githubusercontent.com` CDN subdomains (`release-assets.githubusercontent.com:443`, `objects.githubusercontent.com:443`), requiring `"github.com:443"` and `"*.githubusercontent.com:443"` in `[permissions].network_allowlist` plus strict sandbox containment checks for `U2NET_HOME`, `HF_HOME`, and `TORCH_HOME` inside `$JETPACK_MODEL_CACHE_DIR` / `$JETPACK_APP_HOME`.
2. AI Photo Studio's global `body` `user-select: none` and `document`-level `contextmenu` suppression can obstruct text selection or right-click copying inside `#jetpack-log-terminal-host`, while `src/main.ts` currently swallows `JetPackClientError` diagnostic details (including the upcoming `bugs-014` `err.cause` on `DAEMON_NOT_RUNNING`).
3. Developers need clear verification and documentation of how `VITE_JETPACK_ENV` and `src/wire.ts` resolve `env: 'dev'` (`com.dev.ai-photo-studio` on `npm run dev`) versus `env: 'prod'` (`dev.codingbro.ai-photo-studio` on the catalog Vercel deployment `https://jetpack-ai-photo-studio.vercel.app`).

## What Changes

- **Network Allowlist & Cross-Platform Model Cache Containment (`app.toml`, `pipeline.py`)**:
  - Update `app.toml` `[permissions].network_allowlist` to explicitly declare `"preset:huggingface"`, `"github.com:443"`, and `"*.githubusercontent.com:443"` (replacing enumerated `objects.githubusercontent.com:443` and `release-assets.githubusercontent.com:443`) while keeping default-deny (`filesystem_scopes = []`, no `"*"` wildcard). Confirm `app.dev.toml` inherits these permissions cleanly under `jetpack validate --env dev`.
  - Harden `configure_model_cache()` in `pipeline.py` so `U2NET_HOME`, `REMBG_HOME`, `HF_HOME`, `TORCH_HOME`, `NUMBA_CACHE_DIR`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, and `TMPDIR`/`TEMP`/`TMP` are verified to sit inside `$JETPACK_MODEL_CACHE_DIR` or `$JETPACK_APP_HOME` (preserving daemon-supplied paths inside those roots while overriding any stray host/home paths), preventing blocked home/system writes across Windows (`AppContainer`), macOS (`Seatbelt`), and Linux (`bwrap`).
- **Dev Mode Log Terminal Compatibility & SDK Diagnostics (`src/styles.css`, `src/main.ts`, `package.json`)**:
  - Add explicit `#jetpack-log-terminal-host` CSS safeguards (`user-select: text`, `pointer-events: auto`) and verify `--jetpack-log-terminal-offset` layout offsets on `.studio-shell`.
  - Exempt `#jetpack-log-terminal-host` (via `composedPath()`) from AI Photo Studio's global `document` `contextmenu` suppression and workspace `keydown` (`Space`) interception in `src/main.ts`, ensuring `Cmd+C`/`Ctrl+C` and right-click selection/copy work uninterrupted.
  - Plan upgrading `@jetpack-desktop/client` once JetPack releases its `bugs-014` SDK update (adding `user-select: text` + selection-preserving ring-buffer eviction in `JetPackLogTerminal` and `cause` on `JetPackClientError('DAEMON_NOT_RUNNING')`).
  - Surface `err.cause` (walking nested causes cleanly) and structured error details in `src/main.ts` connection error logging without masking `DAEMON_NOT_RUNNING` or altering the built-in install-gate overlay.
- **Environment Clarity & Developer Testing Docs (`src/wire.ts`, `tests/studio.test.mjs`, `README.md`)**:
  - Verify with unit tests that `src/wire.ts` resolves `env: 'prod'` (`dev.codingbro.ai-photo-studio`) for production builds deployed at `https://jetpack-ai-photo-studio.vercel.app` and `env: 'dev'` (`com.dev.ai-photo-studio`) for `npm run dev` on `localhost:5174`.
  - Document in `README.md` how developers test locally on `localhost` (`npm run dev` + `npm run install:local`), daemon-hosted `/apps/<appId>/`, `vite preview`, and the catalog-configured Vercel `launch_url`.

## Capabilities

### New Capabilities
<!-- None; all changes extend existing integration, worker, and UI capabilities. -->

### Modified Capabilities

- `jetpack-app-integration`: Require `"github.com:443"`, `"*.githubusercontent.com:443"`, and `"preset:huggingface"` in `[permissions].network_allowlist` without `"*"`, plan the `@jetpack-desktop/client` `bugs-014` upgrade with `err.cause` diagnostic logging, and verify/document DevEnv (`com.dev.ai-photo-studio`) vs Vercel ProdEnv (`dev.codingbro.ai-photo-studio`) environment resolution.
- `image-pipeline-worker`: Require `configure_model_cache()` to validate and confine `U2NET_HOME`, `REMBG_HOME`, `HF_HOME`, `TORCH_HOME`, `NUMBA_CACHE_DIR`, `XDG_*`, and temp directories strictly within `$JETPACK_MODEL_CACHE_DIR` or `$JETPACK_APP_HOME` across launches on Windows (`AppContainer`), macOS (`Seatbelt`), and Linux (`bwrap`).
- `studio-web-ui`: Require host CSS and global document event listeners to preserve text selection, keyboard copy (`Cmd+C`/`Ctrl+C`), native context-menu copy, and `--jetpack-log-terminal-offset` layout clearance for `#jetpack-log-terminal-host`, and emit structured `err.cause` diagnostics on connection failures without masking `DAEMON_NOT_RUNNING`.

## Impact

- **Manifests**: `app.toml` (verified against `app.dev.toml` via `npm run validate`, `npm run validate:prod`, `npm run env:check`).
- **Python Worker**: `pipeline.py` (`configure_model_cache` path containment) and `tests/test_pipeline.py`.
- **Frontend & SDK**: `package.json` / `package-lock.json` (`@jetpack-desktop/client` post-`bugs-014` release), `src/styles.css`, `src/main.ts`, `src/wire.ts`, `tests/studio.test.mjs`.
- **Documentation**: `README.md` (local `localhost` vs catalog Vercel `launch_url` testing guide and current `0.2.0` DX commands).
- **External Dependency**: Upgrading `@jetpack-desktop/client` depends on JetPack publishing the `bugs-014` SDK release to npm; host CSS, event-exemption, `err.cause` logging, `network_allowlist`, model cache hardening, and env tests/docs can be applied immediately and are forward-compatible with `bugs-014`.
