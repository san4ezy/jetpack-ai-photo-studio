---
name: create-jetpack-worker
description: Step-by-step workflow for configuring, validating DevEnv/ProdEnv, and locally installing a sandboxed JetPack Python worker (dev.codingbro.ai-photo-studio).
---

# Create & Verify a JetPack Worker

1. **Configure `app.toml` (ProdEnv) & `app.dev.toml` (DevEnv)**:
   - `app.toml` holds the canonical production manifest (`package.id = "dev.codingbro.ai-photo-studio"`).
   - `app.dev.toml` overrides only dev differences (`package.id = "com.dev.ai-photo-studio"`, `[execution.env] JETPACK_ENV = "dev"`).
   - Declare `[python_env]` (`python_version = "3.12"`, `requirements = ["jetpack-sdk"]`, `isolated = true`).
   - Declare only required `[permissions]` (`gpu_access`, `model_cache`, `network_allowlist`, e.g. `["preset:huggingface"]` when downloading models) and user-directed `[volumes.<name>]` (`mode = "read-only" | "read-write"`).
   - If the worker downloads AI weights lazily at runtime, disclose them in `[models.<name>]` (`name`, `size_bytes`, `approximate`, `source`, `trigger`) and set `permissions.model_cache = true` (`JETPACK_MODEL_CACHE_DIR`, `HF_HOME`, `TORCH_HOME`) so initial install size vs. lazy model size is shown accurately in the App Store.
   - Never add unknown fields (`#[serde(deny_unknown_fields)]` rejects them in both `app.toml` and `app.dev.toml`).

2. **Implement `worker.py`**:
   - Connect via `with JetPackClient() as client:`.
   - Persist internal app state/caches in `client.app_home` (`JETPACK_APP_HOME`) without needing a host `[volumes.<name>]` prompt, and read `client.language` (`JETPACK_LANG`) for user-facing strings.
   - Read frames via `client.read_frame()` and reply via `client.send_frame(opcode=..., payload=..., channel_id=frame.channel_id, correlation_id=frame.correlation_id)`.
   - Handle `app.terminate` / `worker.stop` cleanly so graceful shutdown exits with code `0`.

3. **Validate & Install Locally (DevEnv)**:
   ```bash
   npm run sdk:install
   npm run env:check
   npm run dev
   ```
   Or invoke the `validate_manifest(path=".", env="dev")` MCP tool. Keep SDKs and project conventions current with `npm run sdk:update` (`jetpack update .`).

4. **Package & Publish ProdEnv for JetPack Store**:
   ```bash
   jetpack package 0.1.0 --launch-url https://your-app.example.com
   ```
   `app.dev.toml`, `.env*`, `publishing.json`, and `.jetpack/` are automatically excluded from `./dist/oci`. Send the generated `publishing.json` payload to JetPack maintainers for inclusion in the JetPack Store catalog.
