# Spec Delta: jetpack-app-integration

## MODIFIED Requirements

### Requirement: Shared Model Cache Integration
All lazy AI model weights — including existing restoration/segmentation models (`RealESRGAN_x2plus.pth`, `RealESRGAN_x4plus.pth`, `1x-ITF-SkinDiffDetail-Lite-v1.pth`, `big-lama.pt`, and `rembg` `isnet-general-use.onnx`) and generative `diffusers` models (`sd_turbo`, `sd_15`, `sd_15_inpaint`, `dreamshaper_8_inpaint`) — MUST be omitted from the OCI bundle, declared explicitly under `[models.<name>]` in `app.toml` (`name`, `size_bytes`, optional `approximate`, `source`, `trigger`) and `publishing.json`, and downloaded on demand into `JETPACK_MODEL_CACHE_DIR` (`permissions.model_cache = true`) using strict default-deny `[permissions].network_allowlist` entries (`"preset:huggingface"`, `"github.com:443"`, and `"*.githubusercontent.com:443"`, with no `"*"` wildcard and `filesystem_scopes = []`), never hardcoded `~/.cache/huggingface` or `/tmp` paths.

#### Scenario: Model weights resolve to JETPACK_MODEL_CACHE_DIR subdirectories
- **WHEN** the worker initializes the pipeline with `JETPACK_MODEL_CACHE_DIR` set (`permissions.model_cache = true`)
- **THEN** `HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `REMBG_HOME`, and the `spandrel` / `lama` weight directories resolve to subdirectories of `JETPACK_MODEL_CACHE_DIR` rather than `~/.cache/huggingface` or `/tmp`

#### Scenario: Lazy AI models are disclosed in manifest for store size estimation
- **WHEN** `app.toml` is inspected by `jetpack validate` or JetPack Store catalog sizing (`estimate_catalog_sizes`)
- **THEN** `[models.<name>]` declares all runtime AI weights (existing 5 models plus generative `sd_turbo`, `sd_15`, `sd_15_inpaint`, `dreamshaper_8_inpaint`) with `size_bytes`, `approximate`, `source`, and `trigger = "on_feature"`, `[python_env].requirements` includes `diffusers`, `transformers`, `accelerate`, and `safetensors`, and `permissions.gpu_access = true` matches `[hardware].accelerators`

#### Scenario: GitHub release HTTP-302 redirects succeed under default-deny allowlist
- **WHEN** `rembg`/`pooch` (`isnet-general-use.onnx`), `RealESRGAN`, `big-lama`, or HuggingFace `diffusers` models download from `github.com` or `huggingface.co` and receive HTTP-302 redirects
- **THEN** `app.toml` `[permissions].network_allowlist` includes `"github.com:443"`, `"*.githubusercontent.com:443"`, and `"preset:huggingface"` (inherited cleanly by `app.dev.toml` under `jetpack validate --env dev` and `jetpack validate --env prod`) without introducing any `"*"` wildcard
