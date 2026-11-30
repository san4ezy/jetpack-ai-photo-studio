# Proposal: 009-jetpack-version-adaptation

## Why

AI Photo Studio was built against an earlier JetPack release (`jetpack` CLI `0.1.2-rc.1`, `@jetpack-desktop/client` `0.1.2-rc.2`, `jetpack-sdk` `0.1.2b2`) and currently carries a temporary dev package ID (`tmp.dev.codingbro.ai-photo-studio`) directly in `app.toml`, a custom `#connection-banner`, hardcoded Ukrainian/English UI copy, and undeclared lazy AI model downloads. Upgrading to the latest JetPack platform architecture aligns the app with DevEnv/ProdEnv separation, unified SDKs and DX scripts, blocking install-gate / unified `Launch`/`Stop` control bar lifecycle, lazy `[models.<name>]` size disclosures, `client.app_home` isolated storage, full `en`/`uk` internationalization (`createI18n`, `jetpack i18n`, `client.language`), and refreshed AI tooling instructions.

## What Changes

- **SDK Upgrades & Unified DX Scripts (`package.json`, `pyproject.toml`, `app.toml`, `vite.config.ts`)**:
  - Upgrade `@jetpack-desktop/client` to the target release containing bundled WASM, `environments`/`env: 'auto'`, `onLaunch`, `createI18n`, `resolveLanguage`, and `onLanguageChanged`; remove obsolete Vite WASM asset overrides (`assetsInclude: ['**/*.wasm']`) if redundant with bundled WASM.
  - Upgrade `jetpack-sdk` in `pyproject.toml` and `app.toml` to the release exposing `client.app_home` and `client.language` (`JETPACK_LANG`), keeping published registry dependencies without `file:` or `sys.path` monorepo coupling.
  - Standardize `package.json` scripts to the JetPack DX contract (`sdk:install`, `sdk:update`, `validate`, `validate:prod`, `env:check`, `i18n:check`, `i18n:sync`, `codegen` with `--strict`, `typecheck`, `install:local`, `dev`, `build`, `package`) while preserving Vite `dev`/`build`/`preview` and project `test` scripts.
- **DevEnv / ProdEnv Separation (`app.toml`, `app.dev.toml`, `.env.development`, `.env.production`)**:
  - Restore canonical ProdEnv `package.id = "dev.codingbro.ai-photo-studio"` in `app.toml` (replacing `tmp.dev.codingbro.ai-photo-studio`).
  - Add `app.dev.toml` (`package.id = "com.dev.ai-photo-studio"`, `[execution.env] JETPACK_ENV = "dev"`) plus `.env.development` and `.env.production` (`VITE_JETPACK_ENV`, `VITE_JETPACK_APP_ID`, `VITE_JETPACK_DAEMON_PORT`), verified by `jetpack env check` and excluded from production OCI bundles.
- **Frontend Connection Lifecycle, Install Gate, & Unified `Launch` / `Stop` (`src/wire.ts`, `src/main.ts`, `src/codec.ts`, `index.html`)**:
  - Update `connectStudioClient` to pass `env` (`'auto'` / `VITE_JETPACK_ENV`), `environments: { dev, prod }`, `posterUrl`, `downloadUrl` (`https://github.com/jetpack-desktop/releases/releases/latest`), `onDaemonReconnect`, `controlBar` (`appName`, `warnOnUnsavedWork`, `onBeforeStop`, `onLaunch`, `onAfterStop`), and subscribe to `onWorkerStopped`.
  - Remove the redundant `#connection-banner` from `index.html` / `src/main.ts` / `src/styles.css` so the SDK's built-in blocking install-gate overlay and pairing modal handle daemon-offline and `jetpack://pair` flows, and handle `DAEMON_NOT_RUNNING` / `APP_IS_RUNNING` cleanly in UI state.
- **Lazy AI Model Declarations & Isolated Worker Storage (`app.toml`, `worker.py`, `pipeline.py`)**:
  - Declare the 5 lazy AI weights (`realesrgan_x2plus`, `realesrgan_x4plus`, `skindiff_enhance_1x`, `big_lama`, `isnet_general_use`) under `[models.<name>]` in `app.toml` with accurate `size_bytes`, `source`, and `trigger` so JetPack Store/catalog size estimates match runtime downloads; retain `permissions.model_cache = true`, `gpu_access = true`, and minimal `network_allowlist`.
  - Anchor worker state strictly to `client.app_home` (`JETPACK_APP_HOME`) rather than `JETPACK_VOL_PROJECT_DIR` or ad-hoc folder overrides, keeping `[volumes]` absent/unused until explicit user folder access is needed.
  - Ensure strict `jetpack codegen --strict` parity with typed `@opcode` handlers and zero-copy binary framing (`Uint8Array` / `memoryview`).
- **Full Internationalization (`locales/en.json`, `locales/uk.json`, frontend + worker)**:
  - Create flat `locales/en.json` and `locales/uk.json` catalogs validated via `jetpack i18n check . --strict`, extracting all hardcoded UI, tool, preset, tooltip, aria-label, and toast strings from `index.html`, `src/main.ts`, `src/studio-controller.ts`, and `src/color-engine.ts`.
  - Wire `createI18n`, `resolveLanguage`, `client.getLanguage()`, and `client.onLanguageChanged` for reactive `en`/`uk` switching without reload glitches.
  - Localize worker user-facing errors and progress/status messages in `worker.py` / `pipeline.py` using `client.language` (`JETPACK_LANG`).
- **AI DX Instructions & Skills Alignment (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/jetpack.mdc`, `.agents/skills/*`)**:
  - Sync project agent instructions and skills (including adding `add-translations/SKILL.md` and updating `CLAUDE.md` as a regular file mirror of `AGENTS.md`) with the latest `jetpack init` conventions covering DevEnv/ProdEnv, `[models]`, `client.app_home`, `i18n`, and `Launch`/`Stop`.

## Capabilities

### New Capabilities
<!-- Covered as requirements added to the existing domain specifications below without fragmenting into extra capability files. -->

### Modified Capabilities

- `jetpack-app-integration`: Enforce DevEnv/ProdEnv separation (`app.toml` + `app.dev.toml` + `.env.*`), unified `package.json` DX scripts, `[models.<name>]` lazy AI weight declarations, `JetPackAppClient.connectAndEnsureApp()` `environments` + `posterUrl`/`downloadUrl` install-gate + `onLaunch` + `onWorkerStopped` + `onDaemonReconnect` lifecycle, removal of redundant `#connection-banner`, strict OCI exclusions, and updated AI DX instructions/skills.
- `studio-web-ui`: Externalize all UI strings into `locales/en.json` and `locales/uk.json` using `createI18n` / `resolveLanguage` / `onLanguageChanged` with strict English fallback, remove the custom `#connection-banner` from the layout, and surface graceful `DAEMON_NOT_RUNNING` / `APP_IS_RUNNING` / worker-stopped state transitions.
- `image-pipeline-worker`: Anchor worker storage directly to `client.app_home` (`JETPACK_APP_HOME`) and `JETPACK_MODEL_CACHE_DIR`, localize user-facing worker errors and status messages via `client.language` (`JETPACK_LANG`), and enforce `jetpack codegen --strict` typed opcode parity.

## Impact

- **Manifests & Environment Config**: `app.toml`, `app.dev.toml` (new), `.env.development` (new), `.env.production` (new), `.gitignore`, `publishing.json`.
- **Dependencies & Build Tooling**: `package.json`, `package-lock.json`, `pyproject.toml`, `uv.lock`, `vite.config.ts`.
- **Frontend (`src/` & `index.html`)**: `index.html`, `src/wire.ts`, `src/codec.ts`, `src/main.ts`, `src/studio-controller.ts`, `src/color-engine.ts`, `src/styles.css`, `src/jetpack-env.d.ts`, `tsconfig.json`.
- **Internationalization (`locales/`)**: `locales/en.json` (new), `locales/uk.json` (new).
- **Worker (`worker.py`, `pipeline.py`)**: `PhotoStudioWorker`, `StudioPipeline`, `resolve_working_dir`, localized `PipelineError` / `send_error` / status messages.
- **Tests & AI Tooling**: `tests/test_pipeline.py`, `tests/studio.test.mjs`, `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/jetpack.mdc`, `.agents/skills/*/SKILL.md`.
- **External Toolchain Precondition**: Applying this change requires the updated `jetpack` CLI (with `env`, `i18n`, `validate --env`, `[models]` schema), `@jetpack-desktop/client` (with `createI18n`, `environments`, `onLaunch`), and `jetpack-sdk` (with `client.app_home` and `client.language`) to be available from the JetPack release registries / installed toolchain (currently staged in sibling `../jetpack` ahead of npm/PyPI publish).
