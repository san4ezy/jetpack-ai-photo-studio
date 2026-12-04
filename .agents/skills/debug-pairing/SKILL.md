---
name: debug-pairing
description: Diagnose jetpack://pair authentication, DAEMON_NOT_RUNNING, APP_SPOOFING_DETECTED, APP_IS_RUNNING, proxy blocks, and sandboxed worker crashes.
---

# Debug Pairing & Worker Crashes (com.dev.ai-photo-studio / dev.codingbro.ai-photo-studio)

1. **Check Local Daemon Health & Paired Origins**:
   - Call MCP tool `get_daemon_status()` (or run `jetpack-daemon --list-paired-clients`).
   - Confirm `jetpack-daemon` is reachable on `127.0.0.1:9470` and your frontend `Origin` (e.g. `http://127.0.0.1:5173`) is paired.
   - If the frontend shows the blocking install-gate overlay or rejects with `DAEMON_NOT_RUNNING`, verify `jetpack-daemon` is running and inspect the `posterUrl` option (the download link is always the official `https://github.com/jetpack-desktop/releases/releases/latest`) passed to `connectAndEnsureApp()`.

2. **Check DevEnv vs ProdEnv Identity (`APP_SPOOFING_DETECTED`)**:
   - Run `npm run env:check` (`jetpack env check`) to confirm `app.dev.toml` resolves `com.dev.ai-photo-studio` (`com.dev.*`) separately from ProdEnv `dev.codingbro.ai-photo-studio`.
   - Always install locally via `npm run install:local` (`jetpack install-local . --env dev`).

3. **Verify Local-Dev Origin Rules & Stop Active Workers Before Updates**:
   - Apps installed via `--install-local-app` run in unverified developer mode and only accept loopback origins (`http://127.0.0.1:*` or `http://localhost:*`). Non-loopback origins fail with `ORIGIN_NOT_AUTHORIZED_FOR_APP`.
   - Updating, clearing app cache, or uninstalling returns `APP_IS_RUNNING` while the worker is active; click **Stop** in `JetPackControlBar` / Control Center or run `client.stopApp()` first.

4. **Inspect Worker Logs, Proxy Blocks & Crash Tracebacks**:
   - Call MCP tool `read_worker_logs(app_id="com.dev.ai-photo-studio", lines=100)` to inspect `stdout`, `stderr`, Python `Traceback`s, and daemon sandbox logs (secrets are automatically redacted).
   - If outbound HTTP/HTTPS requests fail with `403 Forbidden` / `X-Jetpack-Blocked-Target`, add the missing domain, redirect CDN wildcard (e.g. `"github.com:443"` + `"*.githubusercontent.com:443"`), or preset (e.g. `"preset:huggingface"`) to `[permissions].network_allowlist` in `app.toml`. On Windows (`AppContainer`) and Linux (`bwrap --unshare-net`), provisioned `.venv`s automatically bridge proxy sockets over `JETPACK_PROXY_PIPE` / `JETPACK_PROXY_UDS` without admin loopback exemptions.
   - If the worker failed during `uv sync` or Python startup, verify `[python_env]` dependencies via `validate_manifest(path=".", env="dev")`.
