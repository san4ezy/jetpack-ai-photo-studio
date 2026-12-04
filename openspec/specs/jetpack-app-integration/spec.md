# jetpack-app-integration Specification

## Purpose
Визначає правила інтеграції застосунку AI Photo Studio (`dev.codingbro.ai-photo-studio`) із маніфестом `app.toml`, пісочницею JetPack, кешем моделей `JETPACK_MODEL_CACHE_DIR`, роздачею фронтенду з `ui/` та типізованим RPC-з'єднанням через `@jetpack/client`.

## Requirements

### Requirement: Validated Sandboxed Manifest Configuration
The production manifest `app.toml` MUST contain only canonical production metadata with `package.id = "dev.codingbro.ai-photo-studio"`, Python 3.12 in an isolated `uv` environment, and minimal default-deny permissions, while local development MUST use a separate `app.dev.toml` overlay (`package.id = "com.dev.ai-photo-studio"`, `[execution.env] JETPACK_ENV = "dev"`) paired with `.env.development` and `.env.production` (`VITE_JETPACK_ENV`, `VITE_JETPACK_APP_ID`, `VITE_JETPACK_DAEMON_PORT`), verified cleanly by `jetpack env check .`, `jetpack validate . --env dev`, and `jetpack validate . --env prod`.

#### Scenario: Manifest validation succeeds with AI dependencies and model cache
- **WHEN** a developer runs `npm run env:check`, `npm run validate`, and `npm run validate:prod`
- **THEN** `app.toml` validates under `--env prod` (`package.id = "dev.codingbro.ai-photo-studio"`, `[python_env]` with `python_version = "3.12"` and `isolated = true`, `[permissions]` with `gpu_access = true`, `model_cache = true`, `filesystem_scopes = []`, and minimal `network_allowlist`, and `[execution]` with `entrypoint = "worker.py"`), the merged DevEnv (`app.toml` + `app.dev.toml`) validates under `--env dev` with `package.id = "com.dev.ai-photo-studio"` and `JETPACK_ENV = "dev"`, and `jetpack env check` passes with zero unknown fields or package ID collisions

#### Scenario: Worker launches immediately without blocking on host folder picker
- **WHEN** `jetpack-daemon` launches the app in either DevEnv (`com.dev.ai-photo-studio`) or ProdEnv (`dev.codingbro.ai-photo-studio`)
- **THEN** neither `app.toml` nor `app.dev.toml` declares `[volumes]`, so worker startup is never blocked by a host folder picker and internal state persists inside `JETPACK_APP_HOME` (`client.app_home`)

### Requirement: Shared Model Cache Integration
All lazy AI model weights — including existing restoration/segmentation models (`RealESRGAN_x2plus.pth`, `RealESRGAN_x4plus.pth`, `1x-ITF-SkinDiffDetail-Lite-v1.pth`, `big-lama.pt`, and `rembg` `isnet-general-use.onnx`) and generative `diffusers` models (`sd_turbo`, `sd_15`, `sd_15_inpaint`, `dreamshaper_8_inpaint`) — MUST be omitted from the OCI bundle, declared explicitly under `[models.<name>]` in `app.toml` (`name`, `size_bytes`, optional `approximate`, `source`, `trigger`) and `publishing.json`, and downloaded on demand into `JETPACK_MODEL_CACHE_DIR` (`permissions.model_cache = true`) using strict default-deny `[permissions].network_allowlist` entries (`"preset:huggingface"`, `"github.com:443"`, and `"*.githubusercontent.com:443"`, with no `"*"` wildcard and `filesystem_scopes = []`), never hardcoded `~/.cache/huggingface` or `/tmp` paths.

#### Scenario: Model weights resolve to JETPACK_MODEL_CACHE_DIR subdirectories
- **WHEN** the worker initializes the pipeline with `JETPACK_MODEL_CACHE_DIR` set (`permissions.model_cache = true`)
- **THEN** `HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `REMBG_HOME`, and the `spandrel` / `lama` weight directories resolve to subdirectories of `JETPACK_MODEL_CACHE_DIR` rather than `~/.cache/huggingface` or `/tmp`

#### Scenario: Lazy AI models are disclosed in manifest for store size estimation
- **WHEN** `app.toml` is inspected by `jetpack validate` or JetPack Store catalog sizing (`estimate_catalog_sizes`)
- **THEN** `[models.<name>]` declares all runtime AI weights (existing 5 models plus generative `sd_turbo`, `sd_15`, `sd_15_inpaint`, `dreamshaper_8_inpaint`) with `size_bytes`, `approximate`, `source`, and `trigger = "on_feature"`, `[python_env].requirements` includes `diffusers`, `transformers`, `accelerate`, and `safetensors`, and `permissions.gpu_access = true` matches `[hardware].accelerators`

#### Scenario: GitHub release HTTP-302 redirects succeed under default-deny allowlist
- **WHEN** `rembg`/`pooch` (`isnet-general-use.onnx`), `RealESRGAN`, `big-lama`, or HuggingFace `diffusers` models download from `github.com` or `huggingface.co` and receive HTTP-302 redirects to `release-assets.githubusercontent.com:443` or `objects.githubusercontent.com:443`
- **THEN** `app.toml` `[permissions].network_allowlist` includes `"github.com:443"`, `"*.githubusercontent.com:443"`, and `"preset:huggingface"` (inherited cleanly by `app.dev.toml` under `jetpack validate --env dev` and `jetpack validate --env prod`) without introducing any `"*"` wildcard

### Requirement: Standalone Web UI Bundling and Serving
The TypeScript + Vite frontend MUST build cleanly into `ui/` (`ui/index.html`, `ui/assets/*`) with relative asset paths, zero symlinks, and bundled runtime translations (`locales/*.json`), while `npm run package` (`jetpack validate --env prod && jetpack package . --out dist/oci`) MUST produce an OCI Image Layout bundle that includes `app.toml`, `worker.py`, `pipeline.py`, `locales/*.json`, and `ui/` while strictly excluding `app.dev.toml`, `.env*`, `AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.agents/`, and cached/local model weights.

#### Scenario: OCI packaging includes built UI assets cleanly
- **WHEN** `npm run build && npm run package` executes
- **THEN** `ui/` contains `index.html` and `assets/*` (including `@jetpack-desktop/client` bundled WASM) with zero symlinks, and the generated OCI bundle in `dist/oci` includes `app.toml`, `worker.py`, `pipeline.py`, `locales/en.json`, `locales/uk.json`, and `ui/` while strictly excluding `app.dev.toml`, `.env*`, `AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.agents/`, and `.pth`/`.pt`/`.onnx` weight files

### Requirement: Authenticated Client Connection and Typed Opcode Contract
The browser client MUST connect exclusively via `new JetPackAppClient<JetPackOpcodeMap>().connectAndEnsureApp(...)` configured with `env` (`'auto'` or `VITE_JETPACK_ENV`), `environments: { dev, prod }`, `posterUrl`, `downloadUrl` (`https://github.com/jetpack-desktop/releases/releases/latest`), `onDaemonReconnect`, and `controlBar` (`appName`, `warnOnUnsavedWork`, `onBeforeStop`, `onLaunch`, `onAfterStop`), subscribe to `onWorkerStopped`, depend on a `@jetpack-desktop/client` release supporting `JetPackLogTerminal` selection-preserving ring-buffer eviction and `JetPackClientError.cause` diagnostics (`>=0.1.3-rc.5` with `bugs-014`), surface `err.cause` diagnostics cleanly on connection failure without masking `DAEMON_NOT_RUNNING`, and pass `npm run codegen` (`--strict`) + `tsc --noEmit`.

#### Scenario: Codegen and TypeScript check enforce opcode parity
- **WHEN** Pydantic models or `@opcode` handlers in `worker.py` change and `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`) and `npm run typecheck` (`tsc --noEmit`) run
- **THEN** all `studio.*` opcodes are emitted strictly and every `client.request(...)` and `client.onStream(...)` call matches worker contracts at compile time

#### Scenario: Control bar warns before stopping during active processing
- **WHEN** a user clicks `Stop` in `JetPackControlBar` while image processing is active
- **THEN** `warnOnUnsavedWork` returns `true` and `JetPackControlBar` displays a confirmation dialog before stopping the worker via `onBeforeStop` / `onAfterStop`, and `onLaunch` (migrated from deprecated `onRelaunch`) handles re-launching from the unified `Launch` / `Stop` control

#### Scenario: Zero-config WASM initialization via @jetpack-desktop/client
- **WHEN** `connectStudioClient` calls `client.connectAndEnsureApp(...)` and `vite build` runs
- **THEN** the client passes no external `wasmModule`, `wasmModulePath`, or `wasmBinaryOrUrl` overrides and `vite.config.ts` requires no manual `.wasm` copy hooks, relying on `@jetpack-desktop/client`'s bundled WASM

#### Scenario: Environment-aware connection switches seamlessly between DevEnv and ProdEnv
- **WHEN** the frontend runs via `npm run dev` on `localhost` (`VITE_JETPACK_ENV=dev` from `.env.development`) or production (`VITE_JETPACK_ENV=prod` / `'auto'`, including the Vercel deployment at `https://jetpack-ai-photo-studio.vercel.app`)
- **THEN** `connectAndEnsureApp` targets `com.dev.ai-photo-studio` (`env: 'dev'`) in DevEnv (preventing `APP_SPOOFING_DETECTED`) and `dev.codingbro.ai-photo-studio` (`env: 'prod'`) in ProdEnv (matching `publishing.json` `launch_url`), supports `/apps/<appId>/` or `?app_id=` overrides, passes `posterUrl` and `downloadUrl` for the built-in blocking install-gate overlay, and handles `onWorkerStopped`, `onDaemonReconnect`, `DAEMON_NOT_RUNNING` (with `err.cause` console diagnostics), and `APP_IS_RUNNING` cleanly

### Requirement: Published Registry SDK Dependencies Without Monorepo Coupling
The project MUST depend solely on published `@jetpack-desktop/client` and `jetpack-sdk` packages (never `file:` monorepo paths or `sys.path` overrides) and expose the unified JetPack DX scripts in `package.json` (`sdk:install`, `sdk:update`, `validate`, `validate:prod`, `env:check`, `i18n:check`, `i18n:sync`, `codegen`, `typecheck`, `install:local`, `dev`, `build`, `package`).

#### Scenario: Frontend builds cleanly in standalone checkout using npm registry SDK
- **WHEN** no local `../../jetpack` directory is referenced and `npm ci` (or `npm install`) and `npm run build` run
- **THEN** `package.json` depends only on registry `@jetpack-desktop/client` and exposes all standard JetPack DX scripts (`sdk:install`, `sdk:update`, `validate`, `validate:prod`, `env:check`, `i18n:check`, `i18n:sync`, `codegen`, `typecheck`, `install:local`, `dev`, `build`, `package`), compiling cleanly into `ui/`

#### Scenario: Worker imports published PyPI jetpack-sdk without local path override
- **WHEN** `worker.py` runs or Python unit tests execute in `.venv` even when `../../jetpack/sdks/python` exists on disk
- **THEN** `worker.py` never modifies `sys.path` with local monorepo paths and imports `jetpack_sdk` exclusively from the registry package pinned consistently in `pyproject.toml` and `app.toml`

### Requirement: Synchronized AI Developer Instructions and Skills
The repository's AI guidance files (`AGENTS.md`, `CLAUDE.md` as a regular file mirror rather than a symlink, `.cursor/rules/jetpack.mdc`, and `.agents/skills/{create-jetpack-worker,add-binary-opcode,add-translations,debug-pairing}/SKILL.md`) MUST reflect the current JetPack DevEnv/ProdEnv, `[models]`, `client.app_home`, `i18n`, `Launch`/`Stop`, and strict codegen conventions.

#### Scenario: Agent instructions document updated DevEnv, i18n, and model cache rules
- **WHEN** an AI coding agent reads `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/jetpack.mdc`, or `.agents/skills/*/SKILL.md`
- **THEN** `CLAUDE.md` is a regular file matching `AGENTS.md`, `add-translations/SKILL.md` is present, and all instructions reference `com.dev.ai-photo-studio`, `app.dev.toml`, `[models.<name>]`, `client.app_home`, `client.language`, `onLaunch`, and the unified `npm run` DX commands

