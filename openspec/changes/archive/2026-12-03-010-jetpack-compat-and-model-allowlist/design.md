# Design: 010-jetpack-compat-and-model-allowlist

## Context

See `proposal.md` for motivation and scope. Relevant observed state in the repository:

- **`app.toml` & `app.dev.toml`**:
  - `app.toml` currently allows `["preset:huggingface", "github.com:443", "objects.githubusercontent.com:443", "release-assets.githubusercontent.com:443"]` with `filesystem_scopes = []`, `gpu_access = true`, and `model_cache = true`.
  - `app.dev.toml` overrides only `[package]` (`id = "com.dev.ai-photo-studio"`) and `[execution.env]` (`JETPACK_ENV = "dev"`), inheriting `[permissions]` from `app.toml`.
- **`pipeline.py` (`configure_model_cache`)**:
  - Uses `os.environ.setdefault(...)` for `HF_HOME`, `TORCH_HOME`, `REMBG_HOME`, `XDG_CACHE_HOME`, and `XDG_DATA_HOME`, while unconditionally setting `os.environ["U2NET_HOME"] = str(cache_root / "u2net")` and `TMPDIR`/`TEMP`/`TMP`.
  - Under `rembg`, `BaseSession.rembg_home()` checks `U2NET_HOME` first (which leads to `<U2NET_HOME>/models/<name>/` in `pooch.retrieve()`), or falls back to `REMBG_HOME` / `XDG_DATA_HOME/rembg` / `~/.rembg`.
- **`src/styles.css` & `src/main.ts`**:
  - `src/styles.css` sets `user-select: none` on `body` and subtracts `var(--jetpack-log-terminal-offset, 0px)` on `.studio-shell` (desktop `height`, responsive `min-height`).
  - `src/main.ts` registers a global `document.addEventListener('contextmenu', (ev) => ev.preventDefault())` and a `document.addEventListener('keydown', ...)` handler for `Escape` and `Space`.
  - `src/main.ts` currently catches `connectStudioClient` errors and handles `DAEMON_NOT_RUNNING` / `APP_IS_RUNNING` UI status without logging `err` or `err.cause` to the console.
- **`src/wire.ts` & `.env.*` & `publishing.json`**:
  - `.env.development` sets `VITE_JETPACK_ENV=dev`, `VITE_JETPACK_APP_ID=com.dev.ai-photo-studio`.
  - `.env.production` sets `VITE_JETPACK_ENV=prod`, `VITE_JETPACK_APP_ID=dev.codingbro.ai-photo-studio`.
  - `publishing.json` publishes `app_id = "dev.codingbro.ai-photo-studio"` and `launch_url = "https://jetpack-ai-photo-studio.vercel.app"`.
  - `src/wire.ts` passes `env`, `environments: { dev: { appId: devAppId, ... }, prod: { appId: prodAppId, ... } }` to `JetPackAppClient.connectAndEnsureApp()`.

## Goals / Non-Goals

**Goals:**
- Ensure all runtime AI model downloads (including GitHub release HTTP-302 redirects and HuggingFace weights) succeed under strict default-deny `[permissions]` without `"*"` wildcards.
- Ensure `U2NET_HOME`, `REMBG_HOME`, `HF_HOME`, `TORCH_HOME`, `NUMBA_CACHE_DIR`, `XDG_*`, and temp dirs always stay strictly inside `$JETPACK_MODEL_CACHE_DIR` or `$JETPACK_APP_HOME` across macOS (`Seatbelt`), Windows (`AppContainer`), and Linux (`bwrap`), while preserving daemon-provided subpaths inside `$JETPACK_MODEL_CACHE_DIR`.
- Guarantee host CSS and document-level listeners in AI Photo Studio never interfere with `JetPackLogTerminal` (`#jetpack-log-terminal-host`) selection, copy, context menu, or offset layout, and prepare clean `err.cause` diagnostic logging for the `@jetpack-desktop/client` `bugs-014` update.
- Verify and document local DevEnv (`localhost:5174`, `com.dev.ai-photo-studio`) vs ProdEnv (`https://jetpack-ai-photo-studio.vercel.app`, `dev.codingbro.ai-photo-studio`) environment resolution.

**Non-Goals:**
- Re-implementing JetPack host-side `bugs-014` changes (WebView mixed-content loopback proxy, `JetPackLogTerminal` internal Shadow DOM ring-buffer/selection fixes, or Windows AppContainer Named Pipe proxy tunneling) inside AI Photo Studio.
- Changing canonical reverse-DNS app identifiers (`dev.codingbro.ai-photo-studio` for ProdEnv, `com.dev.ai-photo-studio` for DevEnv).

## Decisions

1. **Wildcard `*.githubusercontent.com:443` in `app.toml` `[permissions].network_allowlist`**
   - *Decision*: Replace explicit subdomains `objects.githubusercontent.com:443` and `release-assets.githubusercontent.com:443` with `"*.githubusercontent.com:443"` alongside `"github.com:443"` and `"preset:huggingface"`. Keep `app.dev.toml` inheriting `[permissions]` from `app.toml` rather than duplicating the list.
   - *Rationale*: GitHub Releases HTTP-302 redirect across rotating `*.githubusercontent.com` CDN hosts; a scoped wildcard on `githubusercontent.com:443` prevents breakages if GitHub introduces another release-asset CDN subdomain while keeping default-deny sandbox semantics (`no "*"`).
   - *Alternative considered*: Enumerating individual subdomains in `app.toml` — rejected because CDN redirects already shifted between `objects.` and `release-assets.` and break when GitHub adds edge hostnames.

2. **Containment-Checked `configure_model_cache()` in `pipeline.py`**
   - *Decision*: Add a path-containment helper `_is_within_dir(candidate, root)` in `pipeline.py` so `configure_model_cache()` checks any pre-existing `U2NET_HOME`, `REMBG_HOME`, `HF_HOME`, `TORCH_HOME`, `NUMBA_CACHE_DIR`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `TMPDIR`, `TEMP`, and `TMP` against `cache_root` (`$JETPACK_MODEL_CACHE_DIR`) and `working_dir` (`$JETPACK_APP_HOME`). If a pre-existing value resolves inside either allowed root, preserve and `mkdir(parents=True, exist_ok=True)` it; otherwise force it to the corresponding subdirectory under `cache_root`.
   - *Rationale*: Previously, `os.environ.setdefault` for `HF_HOME`/`TORCH_HOME`/`XDG_*` would trust an inherited host path like `~/.cache` (blocked on `AppContainer`/`Seatbelt`/`bwrap`), while `os.environ["U2NET_HOME"] = ...` would clobber a daemon-provided `$JETPACK_MODEL_CACHE_DIR/models/u2net` path. Containment checking solves both failure modes deterministically across launches.
   - *Alternative considered*: Always overwriting every variable unconditionally — rejected because it breaks reuse if `jetpack-daemon` pre-seeds `$JETPACK_MODEL_CACHE_DIR/models/u2net` or shares a cache layout across launches.

3. **Event-Path Exemption & Host CSS Safeguards for `#jetpack-log-terminal-host`**
   - *Decision*:
     - In `src/styles.css`, add explicit `#jetpack-log-terminal-host, #jetpack-log-terminal-host * { -webkit-user-select: text; user-select: text; pointer-events: auto; }` rules after `body`'s `user-select: none` rule, and keep `.studio-shell` height/min-height wired to `var(--jetpack-log-terminal-offset, 0px)`.
     - In `src/main.ts`, add a small `isInsideJetPackTerminal(ev: Event)` helper inspecting `ev.composedPath()` (plus `.closest('#jetpack-log-terminal-host, [data-jetpack-log-terminal]')` fallback) so `document`'s `contextmenu` suppression and workspace `keydown` handler skip events originating inside the SDK log terminal.
   - *Rationale*: `contextmenu` and `keydown` are composed events that cross open Shadow DOM boundaries and reach `document`. Even with `JetPackLogTerminal` `bugs-014` CSS fixes inside Shadow DOM, host `document` `ev.preventDefault()` on `contextmenu` would still block right-click Copy inside the log drawer unless exempted.
   - *Alternative considered*: Moving `contextmenu` suppression onto `.studio-shell` only — viable, though `#toast-container` and popovers sit outside `.studio-shell`; exempting `#jetpack-log-terminal-host` on `document` preserves exact existing studio behavior while leaving SDK chrome untouched.

4. **Structured `err.cause` Diagnostic Formatting & Deferred `@jetpack-desktop/client` Bump**
   - *Decision*: Add a pure helper `formatClientErrorDiagnostics(err)` (exported from `src/wire.ts` so `tests/studio.test.mjs` can unit-test nested `Error.cause` chains without DOM) and invoke `console.warn` / `console.error` in `src/main.ts`'s `connectStudioClient` `catch` block—logging `code`, `message`, and the `cause` chain for `DAEMON_NOT_RUNNING` and unexpected errors while leaving UI state (`status.daemonNotRunning` + SDK install-gate overlay) unchanged. Plan the `@jetpack-desktop/client` npm dependency upgrade as a gated task once JetPack publishes the `bugs-014` SDK release.
   - *Rationale*: Preserves clean UX while making WebView vs browser probe failures immediately inspectable in DevTools/logs, and avoids blocking app-side hardening on the external npm publish.

5. **Environment Verification & Developer Documentation**
   - *Decision*: Confirm `resolveConfiguredEnv()` / `resolveEffectiveEnv()` in `src/wire.ts` using `.env.development` (`VITE_JETPACK_ENV=dev`, `com.dev.ai-photo-studio`) and `.env.production` (`VITE_JETPACK_ENV=prod`, `dev.codingbro.ai-photo-studio`), add unit tests in `tests/studio.test.mjs` covering `dev` (`localhost:5174`), `prod` (Vercel `https://jetpack-ai-photo-studio.vercel.app`), and daemon `/apps/<appId>/` resolution, and update `README.md` to document `localhost` vs `vite preview` vs Vercel `launch_url` workflows.
   - *Note*: The prompt referenced `ai-photo-studio` (prod) and `dev.codingbro.ai-photo-studio` (dev); verified repository manifests (`app.toml`, `app.dev.toml`, `publishing.json`, `.env.*`) establish `dev.codingbro.ai-photo-studio` as ProdEnv and `com.dev.ai-photo-studio` as DevEnv (`npm run env:check` passes).

## Risks / Trade-offs

- **External `bugs-014` SDK Timing** → Host CSS, event exemptions, `err.cause` logging, `network_allowlist`, and `configure_model_cache` are self-contained and forward-compatible; the `@jetpack-desktop/client` version bump in `package.json` / `package-lock.json` is isolated as an explicit gated task until JetPack publishes the `bugs-014` release.
- **`jetpack validate` Wildcard Support** → `jetpack` CLI `0.1.3-rc.4` must accept `"*.githubusercontent.com:443"` in `[permissions].network_allowlist`; `tasks.md` verifies this immediately with `npm run validate`, `npm run validate:prod`, and `npm run env:check`.
- **Cross-Platform Sandbox Path Normalization** → Windows drive/case differences or symlinks (`/var` -> `/private/var` on macOS) can break naive string prefix checks; `_is_within_dir` will use `Path.resolve()` and `os.path.normcase()` / `Path.is_relative_to()` safely.
