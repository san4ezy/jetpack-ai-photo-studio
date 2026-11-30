# Spec Delta: image-pipeline-worker

## MODIFIED Requirements

### Requirement: Non-Destructive File Storage and Processing Chaining
The worker MUST anchor internal project files, `output/` versioned subfolders, metadata, and scratch state inside `client.app_home` (`JETPACK_APP_HOME`) rather than `JETPACK_VOL_PROJECT_DIR` or ad-hoc host folder selectors, keep originals immutable in the root of `app_home`, store processed results in `<app_home>/output/<stem>/<stem>-v<NNN>.<ext>` using a monotonic counter (`001`, `002`, `003`, ...), chain from the selected active version, and keep `[volumes.<name>]` reserved solely for explicit user-selected photo input/output folders.

#### Scenario: Worker resolves isolated storage from client.app_home
- **WHEN** `worker.py` initializes `PhotoStudioWorker` with a connected `JetPackClient`
- **THEN** `working_dir` resolves from `client.app_home` (`JETPACK_APP_HOME`) and AI model caches resolve from `JETPACK_MODEL_CACHE_DIR` (`HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `spandrel`, `lama`), without reading `JETPACK_VOL_PROJECT_DIR` or writing to `~/.cache/huggingface` or `/tmp`

#### Scenario: Sequential tool chaining preserves original and updates output
- **WHEN** a user processes `my-image-1.jpg` with `remove_bg` and then runs `blur_bg` or `resize`
- **THEN** `my-image-1.jpg` in `app_home` remains unmodified, the first operation creates `<app_home>/output/my-image-1/my-image-1-v001.png`, and the second reads `my-image-1-v001.png` and creates `<app_home>/output/my-image-1/my-image-1-v002.<ext>`, updating the active output while keeping `v001` on disk

#### Scenario: Switching output format replaces stale output for the same stem
- **WHEN** the active output for `photo.png` is `<app_home>/output/photo/photo-v001.png` and the next operation uses `output_format = "webp"`
- **THEN** the worker creates `<app_home>/output/photo/photo-v002.webp`, switches active output from `v001` (`png`) to `v002` (`webp`), and retains `photo-v001.png` in version history

#### Scenario: Processing from an earlier version or original appends next monotonic version without overwriting sibling versions
- **WHEN** `my-image-1.jpg` has versions `v001`, `v002`, and `v003`, and the user activates `v001` (or `original`) and runs a new processing operation
- **THEN** the worker reads the selected version, creates `my-image-1-v004.<ext>`, marks `v004` as active, and leaves `v001`, `v002`, and `v003` untouched

#### Scenario: Version counter remains monotonic after intermediate version deletion
- **WHEN** `my-image-1.jpg` has `v001`, `v002`, and `v003`, the user deletes `v002`, and then runs a new processing operation
- **THEN** the worker creates `my-image-1-v004.<ext>` without reusing deleted `v002` or overwriting `v003`

#### Scenario: Restore removes processed files without touching originals
- **WHEN** `studio.restore` is called for a single file or with `restore_all = true`
- **THEN** all intermediate versions and `<app_home>/output/<stem>/` (or all folders in `output/`) are deleted, `version_count` becomes `1`, `is_processed` becomes `false`, and original files remain untouched

## ADDED Requirements

### Requirement: Localized Worker Messages and Strict Opcode Codegen
User-facing error messages (`PipelineError`, `system.error`) and status/notification strings emitted by `worker.py` and `pipeline.py` MUST respect `client.language` (`JETPACK_LANG`, supporting `en` and `uk` with automatic `'en'` fallback), and all worker `@opcode` handlers and Pydantic schemas MUST generate a valid `src/jetpack-env.d.ts` under `jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`.

#### Scenario: Worker formats user-facing errors in active locale
- **WHEN** `JETPACK_LANG` is `"uk"` vs `"en"` (or an unsupported tag) and a `PipelineError` or invalid opcode error occurs
- **THEN** `worker.py` / `pipeline.py` formats the user-facing error message in Ukrainian when `client.language == "uk"` and falls back to English otherwise, while keeping machine-readable progress `stage` identifiers stable for frontend localization

#### Scenario: Strict codegen verifies all studio opcodes
- **WHEN** `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`) runs
- **THEN** all `studio.*` request/response/stream opcodes and Pydantic contracts are emitted with zero warnings or empty-discovery failures
