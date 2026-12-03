# Spec Delta: image-pipeline-worker

## ADDED Requirements

### Requirement: Cross-Platform Model Cache and Temp Containment
The worker MUST validate and confine all AI model cache, JIT cache, XDG, and temporary directories (`U2NET_HOME`, `REMBG_HOME`, `HF_HOME`, `TORCH_HOME`, `NUMBA_CACHE_DIR`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `TMPDIR`, `TEMP`, `TMP`, and `tempfile.tempdir`) inside `$JETPACK_MODEL_CACHE_DIR` (or `$JETPACK_APP_HOME/.model_cache` when `JETPACK_MODEL_CACHE_DIR` is unset), preserving daemon-provided cache paths already rooted inside `$JETPACK_MODEL_CACHE_DIR` or `$JETPACK_APP_HOME` while overriding any stray paths pointing to blocked user-home or system locations across launches on Windows (`AppContainer`), macOS (`Seatbelt`), and Linux (`bwrap`).

#### Scenario: Pre-seeded daemon cache paths inside JETPACK_MODEL_CACHE_DIR persist across launches
- **WHEN** `jetpack-daemon` launches the worker with `JETPACK_MODEL_CACHE_DIR` set and pre-populates `U2NET_HOME`, `HF_HOME`, or `TORCH_HOME` inside `$JETPACK_MODEL_CACHE_DIR` (for example `$JETPACK_MODEL_CACHE_DIR/models/u2net`)
- **THEN** `configure_model_cache` preserves those paths inside `$JETPACK_MODEL_CACHE_DIR` across relaunches without resetting them or triggering redundant downloads

#### Scenario: Stray host environment variables outside sandbox roots are overridden
- **WHEN** `HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `XDG_CACHE_HOME`, or `XDG_DATA_HOME` is inherited pointing outside `$JETPACK_MODEL_CACHE_DIR` and `$JETPACK_APP_HOME` (such as `~/.cache` or a system temp folder)
- **THEN** `configure_model_cache` redirects those variables to subdirectories inside `$JETPACK_MODEL_CACHE_DIR` (or `$JETPACK_APP_HOME/.model_cache`) and creates the directories before lazy model libraries (`rembg`/`pooch`, `spandrel`, `torch`, `numba`) are imported or executed
