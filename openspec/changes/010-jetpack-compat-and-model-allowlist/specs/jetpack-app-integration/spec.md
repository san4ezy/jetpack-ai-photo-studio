# Spec Delta: jetpack-app-integration

## MODIFIED Requirements

### Requirement: Shared Model Cache Integration
All lazy AI model weights (`RealESRGAN_x2plus.pth`, `RealESRGAN_x4plus.pth`, `1x-ITF-SkinDiffDetail-Lite-v1.pth`, `big-lama.pt`, and `rembg` `isnet-general-use.onnx`) MUST be omitted from the OCI bundle, declared explicitly under `[models.<name>]` in `app.toml` (`name`, `size_bytes`, optional `approximate`, `source`, `trigger`), and downloaded on demand into `JETPACK_MODEL_CACHE_DIR` (`permissions.model_cache = true`) using strict default-deny `[permissions].network_allowlist` entries (`"preset:huggingface"`, `"github.com:443"`, and `"*.githubusercontent.com:443"`, with no `"*"` wildcard and `filesystem_scopes = []`), never hardcoded `~/.cache/huggingface` or `/tmp` paths.

#### Scenario: Model weights resolve to JETPACK_MODEL_CACHE_DIR subdirectories
- **WHEN** the worker initializes the pipeline with `JETPACK_MODEL_CACHE_DIR` set (`permissions.model_cache = true`)
- **THEN** `HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `REMBG_HOME`, and the `spandrel` / `lama` weight directories resolve to subdirectories of `JETPACK_MODEL_CACHE_DIR` rather than `~/.cache/huggingface` or `/tmp`

#### Scenario: Lazy AI models are disclosed in manifest for store size estimation
- **WHEN** `app.toml` is inspected by `jetpack validate` or JetPack Store catalog sizing (`estimate_catalog_sizes`)
- **THEN** `[models.<name>]` declares all 5 runtime AI weights with accurate `size_bytes`, `source`, and `trigger` (`"on_feature"`), and `permissions.gpu_access = true` matches `[hardware].accelerators`

#### Scenario: GitHub release HTTP-302 redirects succeed under default-deny allowlist
- **WHEN** `rembg`/`pooch` (`isnet-general-use.onnx`), `RealESRGAN`, or `big-lama` downloads from `github.com` and receives HTTP-302 redirects to `release-assets.githubusercontent.com:443` or `objects.githubusercontent.com:443`
- **THEN** `app.toml` `[permissions].network_allowlist` includes `"github.com:443"`, `"*.githubusercontent.com:443"`, and `"preset:huggingface"` (inherited cleanly by `app.dev.toml` under `jetpack validate --env dev` and `jetpack validate --env prod`) without introducing any `"*"` wildcard

### Requirement: Authenticated Client Connection and Typed Opcode Contract
The browser client MUST connect exclusively via `new JetPackAppClient<JetPackOpcodeMap>().connectAndEnsureApp(...)` configured with `env` (`'auto'` or `VITE_JETPACK_ENV`), `environments: { dev, prod }`, `posterUrl`, `downloadUrl` (`https://github.com/jetpack-desktop/releases/releases/latest`), `onDaemonReconnect`, and `controlBar` (`appName`, `warnOnUnsavedWork`, `onBeforeStop`, `onLaunch`, `onAfterStop`), subscribe to `onWorkerStopped`, depend on a `@jetpack-desktop/client` release supporting `JetPackLogTerminal` selection-preserving ring-buffer eviction and `JetPackClientError.cause` diagnostics (once JetPack `bugs-014` ships), surface `err.cause` diagnostics cleanly on connection failure without masking `DAEMON_NOT_RUNNING`, and pass `npm run codegen` (`--strict`) + `tsc --noEmit`.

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
