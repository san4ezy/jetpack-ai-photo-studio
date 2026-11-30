# JetPack Worker Agent Instructions (dev.codingbro.ai-photo-studio)

Read this file before editing any code in this repository.

## Mandatory Architectural Invariants

1. **Always Connect via `JetPackAppClient.connectAndEnsureApp()`**:
   - In browser/frontend TypeScript code, ALWAYS initialize connections using `JetPackAppClient` from `@jetpack-desktop/client` with explicit two-environment configuration (`env` + `environments: { dev, prod }`):
     ```ts
     await client.connectAndEnsureApp({
       env: 'auto',
       environments: {
         dev: { appId: 'com.dev.ai-photo-studio', daemonPort: 9470 },
         prod: { appId: 'dev.codingbro.ai-photo-studio', daemonPort: 9470 },
       },
     });
     ```
   - Provide `posterUrl` and `downloadUrl` (`https://github.com/jetpack-desktop/releases/releases/latest`) plus `controlBar` (`warnOnUnsavedWork`, `onBeforeStop`, `onLaunch`, `onAfterStop`, `onStopError`) so the SDK `JetPackControlBar` (unified context-aware `Launch` / `Stop` button and blocking install-gate overlay when `jetpack-daemon` is unreachable) manages the full lifecycle. Do NOT use deprecated `onRelaunch` / `triggerRelaunch`.
   - NEVER open raw `WebSocket` connections directly to Python workers or bypass `jetpack://pair` Out-of-Band pairing. `jetpack-daemon` (`127.0.0.1:9470`) is the sole authenticated gatekeeper.

2. **DevEnv (`app.dev.toml`) vs ProdEnv (`app.toml`) Separation**:
   - `app.toml` is the canonical **ProdEnv** manifest (`package.id = "dev.codingbro.ai-photo-studio"`).
   - `app.dev.toml` is the strict **DevEnv** overlay (`package.id = "com.dev.ai-photo-studio"`, `[execution.env] JETPACK_ENV = "dev"`) merged automatically during local development (`npm run validate`, `npm run install:local`, `npm run dev`) so local installs never collide with published `SignedAppCatalog` IDs (`APP_SPOOFING_DETECTED`).
   - `.env.development` and `.env.production` configure `VITE_JETPACK_ENV`, `VITE_JETPACK_APP_ID`, and `VITE_JETPACK_DAEMON_PORT`.
   - `app.dev.toml`, `.env`, and `.env.*` are automatically stripped from CAS tarballs and production OCI bundles (`npm run package` / `jetpack package . --out dist/oci`).

3. **Strict Separation of MsgPack Metadata & Zero-Copy Binary Payloads**:
   - Use `client.request(opcode, meta, binaryPayload)` where `meta` is a structured object (serialized as MsgPack by `@jetpack-desktop/client`'s bundled WASM engine) and `binaryPayload` is a raw `Uint8Array` transferred zero-copy.
   - NEVER JSON-stringify binary buffers (`base64`, `Array.from(bytes)`) inside `meta`, and NEVER send raw JSON over WebSockets.

4. **Frontend-to-Worker Opcode Parity & Type Codegen**:
   - Every `opcode` called via `client.request(...)` or subscribed via `client.onStream(...)` MUST have an exact matching handler in `worker.py`.
   - After changing Python worker opcodes or Pydantic request/response models, run `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`).
   - Parameterize `new JetPackAppClient<JetPackOpcodeMap>()` so `npm run typecheck` (`tsc --noEmit`) catches mismatched opcodes, invalid metadata fields, or missing `Uint8Array` payloads at compile time.

5. **Strict `app.toml` & `app.dev.toml` Constraints**:
   - Both `app.toml` and `app.dev.toml` are parsed with `#[serde(deny_unknown_fields)]` — do NOT invent undocumented keys.
   - Keep `[permissions]` default-deny (`filesystem_scopes = []`, only exact model/API domains or presets like `"preset:huggingface"` in `network_allowlist`, `gpu_access = true` when inference requires GPU, and `model_cache = true` when downloading model weights).
   - For AI weights downloaded lazily at runtime (never during initial `app.pull`), declare `[models.<name>]` (`name`, `size_bytes`, `approximate`, `source`, `trigger`) and set `permissions.model_cache = true` (`JETPACK_MODEL_CACHE_DIR`, `HF_HOME`, `TORCH_HOME`) so Control Center & the App Store disclose initial install size separately from on-demand model weights. AI Photo Studio declares `realesrgan_x2plus`, `realesrgan_x4plus`, `skindiff_enhance_1x`, `big_lama`, and `isnet_general_use`.
   - Store private persistent app data (workspace history, processed versions, caches, settings) in `client.app_home` (`JETPACK_APP_HOME`) rather than prompting users via a `[volumes.<name>]` folder picker.
   - Host folder access belongs in `[volumes.<name>]` (`mode = "read-only"` or `"read-write"`) — never hardcode host paths in `app.toml` or `app.dev.toml`.
   - Never create symlinks inside the worker directory (rejected by OCI packaging and unprivileged Windows environments). Keep `CLAUDE.md` as a regular file mirror of `AGENTS.md`.

6. **Internationalization & Chrome (`locales/en.json`, `locales/uk.json`, `createI18n`, `JETPACK_LANG`)**:
   - Keep English (`"en"`) as the mandatory canonical source (`locales/en.json`) and universal per-key fallback.
   - Externalize user-facing frontend strings in `locales/*.json` and wire `createI18n`, `resolveLanguage`, `client.getLanguage()`, and `client.onLanguageChanged(...)` from `@jetpack-desktop/client` (`src/i18n.ts`).
   - `JetPackControlBar` and `JetPackLogTerminal` auto-localize to `'en'` / `'uk'` from the active session language.
   - In `worker.py` / `pipeline.py`, read `client.language` (`JETPACK_LANG`) whenever producing user-facing status/error text (falling back to `"en"`), while keeping machine-readable progress `stage` identifiers stable.
   - Scaffold, sync, and verify locale parity via `jetpack i18n init`, `jetpack i18n add <lang>`, `npm run i18n:sync`, and `npm run i18n:check` (see `.agents/skills/add-translations/SKILL.md`).

7. **Unified Developer Workflow (`npm` Scripts)**:
   - Install/update SDKs: `npm run sdk:install` / `npm run sdk:update`
   - Generate TS opcode contracts & typecheck: `npm run codegen` / `npm run typecheck`
   - Validate DevEnv / ProdEnv: `npm run validate`, `npm run validate:prod`, `npm run env:check`
   - Check / sync translations: `npm run i18n:check`, `npm run i18n:sync`
   - Install locally & develop: `npm run install:local` / `npm run dev`
   - Build / test / package ProdEnv OCI bundle: `npm run build` / `npm test` / `npm run package`
   - Diagnose worker crashes via MCP `read_worker_logs(app_id="com.dev.ai-photo-studio", lines=100)` or `get_daemon_status()`, and validate via `validate_manifest(path=".", env="dev")`.
