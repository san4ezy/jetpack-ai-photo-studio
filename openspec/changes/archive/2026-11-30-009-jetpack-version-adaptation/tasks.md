# Tasks: 009-jetpack-version-adaptation

## 1. SDK Upgrades & Unified DX Scripts

- [x] 1.1 Verify target `jetpack` CLI (with `env`, `i18n`, `validate --env`, `package --env`), `@jetpack-desktop/client`, and `jetpack-sdk` versions are installed/published, then upgrade `@jetpack-desktop/client` via `npm install @jetpack-desktop/client@latest` and verify `node_modules/@jetpack-desktop/client` exports `createI18n`, `resolveLanguage`, `environments`, and `onLaunch`.
- [x] 1.2 Upgrade `jetpack-sdk` via `uv sync --upgrade-package jetpack-sdk` (updating `pyproject.toml`, `uv.lock`, and `app.toml` `[python_env].requirements`) and verify `client.app_home` and `client.language` import cleanly in `.venv`.
- [x] 1.3 Remove obsolete manual WASM asset overrides (`assetsInclude: ['**/*.wasm']`) from `vite.config.ts` if redundant with bundled WASM, and verify `vite build` bundles cleanly into `ui/`.
- [x] 1.4 Standardize `package.json` `scripts` to include `sdk:install`, `sdk:update`, `validate`, `validate:prod`, `env:check`, `i18n:check`, `i18n:sync`, `codegen` (`--strict`), `typecheck`, `install:local`, `dev`, `build`, `preview`, `package`, and `test`, and verify `npm run` lists all scripts with valid commands.

## 2. DevEnv / ProdEnv Separation & Lazy Model Disclosures

- [x] 2.1 Update `app.toml` to restore canonical ProdEnv `package.id = "dev.codingbro.ai-photo-studio"` and declare all 5 lazy AI weights under `[models.<name>]` (`realesrgan_x2plus`, `realesrgan_x4plus`, `skindiff_enhance_1x`, `big_lama`, `isnet_general_use`) with accurate `size_bytes`, `source`, `trigger`, `permissions.model_cache = true`, `permissions.gpu_access = true`, and minimal `network_allowlist`; verify with `npm run validate:prod`.
- [x] 2.2 Run `jetpack env init .` (or author `app.dev.toml` with `package.id = "com.dev.ai-photo-studio"` and `[execution.env] JETPACK_ENV = "dev"`, `.env.development`, and `.env.production` with `VITE_JETPACK_ENV`, `VITE_JETPACK_APP_ID`, `VITE_JETPACK_DAEMON_PORT=9470`) and verify `npm run env:check` and `npm run validate` pass cleanly.

## 3. Worker Storage Isolation, Localization & Strict Codegen

- [x] 3.1 Update `worker.py` (`PhotoStudioWorker`, `main()`) and `pipeline.py` (`resolve_working_dir`) to bind internal storage directly to `client.app_home` (`JETPACK_APP_HOME`), remove legacy `JETPACK_VOL_PROJECT_DIR` priority, and keep model caches in `JETPACK_MODEL_CACHE_DIR`; verify with `pytest tests/test_pipeline.py`.
- [x] 3.2 Add `en`/`uk` worker message localization (`localize(lang, key, **params)`) driven by `client.language` (`JETPACK_LANG`, with `'en'` fallback) for user-facing `PipelineError` / `send_error` / status messages while preserving machine-readable progress `stage` identifiers; add unit tests covering `en` and `uk` error formatting in `tests/test_pipeline.py`.
- [x] 3.3 Run `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`) and verify `src/jetpack-env.d.ts` regenerates cleanly with zero errors.

## 4. Frontend Connection Lifecycle, Install Gate & Unified Launch/Stop

- [x] 4.1 Update `src/wire.ts` (`connectStudioClient`) and `src/codec.ts` to configure `connectAndEnsureApp` with `env` (`VITE_JETPACK_ENV` / `'auto'`), `environments: { dev, prod }`, `posterUrl`, `downloadUrl` (`https://github.com/jetpack-desktop/releases/releases/latest`), `onDaemonReconnect`, `controlBar` (`appName`, `warnOnUnsavedWork`, `onBeforeStop`, `onLaunch`, `onAfterStop`), and `onWorkerStopped` subscription; verify `npm run typecheck` passes.
- [x] 4.2 Remove redundant `#connection-banner` markup, styles, and handlers from `index.html`, `src/styles.css`, and `src/main.ts`, and handle `DAEMON_NOT_RUNNING`, `APP_IS_RUNNING`, and `onWorkerStopped` cleanly in `StudioController` and footer/toast UI state; verify with `npm run typecheck` and `npm test`.
- [x] 4.3 Verify any external links opened via `ui.open_url` (if present) and `downloadUrl`/`posterUrl` use valid `https://` or safe relative paths and preserve `?lang=<code>` propagation where applicable.

## 5. Full Frontend Internationalization (`en` + `uk`)

- [x] 5.1 Initialize `locales/en.json` and `locales/uk.json` via `jetpack i18n init .` and `jetpack i18n add uk .`, and extract all hardcoded UI copy (headings, tool tabs, tool options, preset names/descriptions, tooltips, `aria-label`s, file inspector labels, progress stages, and toast/status messages) from `index.html`, `src/main.ts`, `src/studio-controller.ts`, and `src/color-engine.ts`.
- [x] 5.2 Add `src/i18n.ts` wiring `createI18n({ catalogs: { en, uk }, initialLocale: resolveLanguage({ supportedLocales: ['en', 'uk'] }) })`, `client.getLanguage()`, and `client.onLanguageChanged(...)` (updating `document.documentElement.lang` and re-rendering static + dynamic DOM without reload), while keeping `StudioController` Node unit tests passing via an injectable translator hook; verify with `npm test` and `npm run typecheck`.
- [x] 5.3 Run `npm run i18n:sync` and `npm run i18n:check` (`jetpack i18n check . --strict`) and verify zero missing keys, orphan keys, or placeholder mismatches.

## 6. AI DX Instructions & Skills Alignment

- [x] 6.1 Update `AGENTS.md`, `CLAUDE.md` (as a regular file mirror of `AGENTS.md`, never a symlink), `.cursor/rules/jetpack.mdc`, and `.agents/skills/{create-jetpack-worker,add-binary-opcode,debug-pairing}/SKILL.md`, and add `.agents/skills/add-translations/SKILL.md` to match the latest `jetpack init` template (`com.dev.*`, `app.dev.toml`, `[models]`, `client.app_home`, `i18n`, `onLaunch`, and unified npm scripts); verify `test ! -L CLAUDE.md && cmp -s AGENTS.md CLAUDE.md`.

## 7. End-to-End Verification & Packaging Audit

- [x] 7.1 Run `npm run env:check`, `npm run validate`, `npm run validate:prod`, `npm run i18n:check`, `npm run codegen`, `npm run typecheck`, `npm run build`, `.venv/bin/pytest`, and `npm test`, and confirm all checks pass with zero errors.
- [x] 7.2 Run `npm run install:local` and test worker startup against `jetpack-daemon` (if running), verifying via `get_daemon_status` / `read_worker_logs` (or daemon logs) that no `403 Forbidden`, `X-Jetpack-Blocked-Target`, import errors, or invalid `app_home` / model cache paths occur.
- [x] 7.3 Run `npm run package` and inspect the resulting archive/OCI layout in `dist/oci` to confirm `app.toml`, `worker.py`, `pipeline.py`, `locales/*.json`, and `ui/` are included while `app.dev.toml`, `.env*`, `AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.agents/`, and model weight files are strictly excluded.
