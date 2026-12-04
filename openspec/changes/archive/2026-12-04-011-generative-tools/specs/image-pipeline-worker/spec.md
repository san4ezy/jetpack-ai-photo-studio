# Spec Delta: image-pipeline-worker

## MODIFIED Requirements

### Requirement: Undo Last Processing Action With Physical File Cleanup
Воркер MUST підтримувати багатокроковий стек `Undo` (`studio.undo`) для виконаних операцій обробки (`studio.process`) та генерації (`studio.generate`), який при скасуванні останньої дії фізично видаляє з диска всі створені цією дією версійні файли (як для одного файлу, так і для всього пакета `Process All`) або згенерований кореневий файл `original` (разом із порожньою папкою `output/<stem>/`, якщо вона існує) та відновлює попередні активні версії відповідних файлів.

#### Scenario: Undo after single-file processing deletes the created version file and restores prior active version
- **WHEN** користувач виконав `studio.process` для `my-image-1.jpg` (активна була `v001`, створилась `v002`) і викликає `studio.undo`
- **THEN** воркер фізично видаляє `output/my-image-1/my-image-1-v002.<ext>`, відновлює `active_version_id = "v001"` і повертає оновлений список/стан файлів без залишкових файлів на диску

#### Scenario: Undo after batch Process All deletes all versions created in that batch
- **WHEN** користувач виконав `studio.process` для `a.jpg` та `b.png` в одному пакетному запуску (створились `a-v001.jpg` і `b-v002.png`) і викликає `studio.undo`
- **THEN** воркер видаляє обидва створені файли (`a-v001.jpg` і `b-v002.png`), видаляє порожню папку `output/a/` за відсутності інших версій, відновлює попередні активні версії обох файлів та підтримує подальший виклик `studio.undo` для попередньої дії в стеку

#### Scenario: Undo after Image Generation deletes the generated root original file
- **WHEN** користувач виконав `studio.generate`, створивши файл `gen-...png` у корені `working_dir`, і викликає `studio.undo` (доки поверх нього немає нескасованих похідних версій, або після їх скасування)
- **THEN** воркер фізично видаляє згенерований кореневий файл із `working_dir`, очищає запис зі списку файлів та повертає оновлений стан робочої директорії

### Requirement: Browser-Compatible Preview Delivery and Tool Format Compatibility Matrix
Воркер MUST гарантувати відображення у веб-інтерфейсі будь-якої версії файлу (включно з `.tiff`, `.tif`, `.heic` і `.heif`, які браузер не рендерить напряму в `<img>`) через режим прев'ю `studio.get_image` (`for_download = false`) зі збереженням точних сирих байтів диска для `for_download = true` і `studio.download_zip`, а також повертати у `studio.list_files` мапу `tool_supported_formats` (список підтримуваних вхідних форматів для кожного інструмента включно з `magic_eraser`, `watermark_remover`, `color_correction`, `presets`, `ai_edit` і `image_extend` з урахуванням доступних runtime-кодеків) і відхиляти запуск інструмента на несумісному форматі зрозумілою помилкою з переліком підтримуваних форматів.

#### Scenario: Preview retrieval transcodes non-web-native formats while download returns exact file bytes
- **WHEN** клієнт викликає `studio.get_image` для `.tiff`, `.heic` або `.heif` із `for_download = false` (або без параметра)
- **THEN** воркер повертає браузерно-сумісні байти прев'ю (`image/png` або `image/webp`) з урахуванням EXIF-орієнтації, тоді як при `for_download = true` повертаються точні немодифіковані байти файлу `.tiff`/`.heic`/`.heif` з диска

#### Scenario: File listing reports runtime supported input formats per tool and rejects incompatible tool execution
- **WHEN** клієнт викликає `studio.list_files`
- **THEN** відповідь містить `tool_supported_formats` для кожного інструмента (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`, `magic_eraser`, `watermark_remover`, `color_correction`, `presets`, `ai_edit`, `image_extend`), а при виклику `studio.process` для інструмента з файлом, активний формат якого не входить у `tool_supported_formats[tool]`, воркер повертає `PipelineError` із повідомленням про необхідність попередньої конвертації та переліком підтримуваних форматів

## ADDED Requirements

### Requirement: Generative Image Creation Opcode (studio.generate)
Воркер MUST надавати типізований опкод `studio.generate` (`StudioGenerateMeta` -> `StudioGenerateResult`), який приймає непорожній `prompt`, `model_id` (одна з 2 підтримуваних локальних моделей генерації, наприклад `sd_turbo` або `sd_15`), `width`, `height`, `output_format` і опціональний `job_id`, транслює прогрес через `studio.process.progress`, генерує зображення під захистом GPU-семафора (`Semaphore(1)`), зберігає результат безпосередньо в корені `working_dir` із унікальним безпечним ім'ям файлу на рівні інших оригінальних файлів (граючи роль `original` із `version_count = 1`, `active_version_id = "original"`), додає дію в стек `Undo` та повертає `StudioFileEntry` створеного файлу.

#### Scenario: Generating an image creates a root-level original file with standard version structure
- **WHEN** клієнт викликає `studio.generate` із валідним `prompt`, `model_id`, позитивними `width` і `height` та `output_format = "auto"` (або явним форматом)
- **THEN** воркер генерує зображення точного розміру `width × height`, зберігає його у корені `working_dir` (наприклад `gen-<slug>-<id>.png`), повертає `StudioGenerateResult` із `file` (`is_processed = false`, `version_count = 1`, `active_version_id = "original"`) і дозволяє подальшу обробку цього файлу з версіями у `output/<stem>/`

#### Scenario: Generate rejects empty prompt, unknown model_id, or invalid dimensions
- **WHEN** клієнт викликає `studio.generate` із порожнім `prompt`, невідомим `model_id` або непозитивними/позамежними `width` чи `height`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення файлу на диску

### Requirement: Prompt-Guided AI Mask Edit Tool (ai_edit)
Пайплайн MUST підтримувати інструмент `ai_edit` у `studio.process`, який приймає непорожню бінарну маску (через zero-copy payload `has_mask = true`), непорожній `prompt` і `model_id` (одна з 2 підтримуваних локальних моделей inpainting, наприклад `sd_15_inpaint` або `dreamshaper_8_inpaint`), виконує локальний prompt-guided inpainting під захистом `_gpu_semaphore`, строго зберігає пікселі поза маскою (та альфа-канал джерела за наявності) й записує результат як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/` із записом у `Undo`.

#### Scenario: AI Mask Edit modifies strictly the masked region according to prompt and model
- **WHEN** клієнт викликає `studio.process` із `tool = "ai_edit"`, непорожньою бінарною маскою, непорожнім `prompt` та валідним `model_id`
- **THEN** воркер декодує маску під розмір активної версії зображення, запускає обрану модель inpainting під `_gpu_semaphore`, композитує результат строго в межах маски зі збереженням пікселів поза маскою та створює нову активну версію `v<NNN>`

#### Scenario: AI Mask Edit rejects missing mask, empty mask, empty prompt, or unknown model
- **WHEN** клієнт викликає `studio.process` із `tool = "ai_edit"` без маски, з порожньою маскою, з порожнім промптом або невідомим `model_id`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення нового файлу версії

### Requirement: Single-Direction AI Image Extend Tool (image_extend)
Пайплайн MUST підтримувати інструмент `image_extend` у `studio.process`, який приймає `extend_direction` (`"left" | "right" | "up" | "down"`), `extend_px` (додатне ціле число пікселів у допустимих межах), `model_id` (одна з 2 підтримуваних локальних моделей inpainting/outpainting) та опціональний `prompt` (порожній рядок допускається для безшовного продовження контексту), формує розширене полотно й автоматичну маску виключно для нової зони розширення (ігноруючи або не вимагаючи ручної маски), виконує локальний AI outpainting під захистом `_gpu_semaphore`, зберігаючи незмінними оригінальні пікселі зображення, і записує результат як нову монотонну версію `v<NNN>.<ext>` у `output/<stem>/` із записом у `Undo`.

#### Scenario: Image Extend expands canvas in exactly one chosen direction and preserves original content
- **WHEN** клієнт викликає `studio.process` із `tool = "image_extend"`, `extend_direction = "right"`, `extend_px = 256`, валідним `model_id` та опціональним `prompt` для зображення розміром `W × H`
- **THEN** воркер будує полотно `(W + 256) × H`, встановлює автоматичну маску над доданою правою областю, виконує AI outpainting, зберігає вихідні `W × H` пікселі без спотворення й створює нову активну версію розміром `(W + 256) × H`

#### Scenario: Image Extend rejects invalid direction, non-positive extend_px, or unknown model_id
- **WHEN** клієнт викликає `studio.process` із `tool = "image_extend"` та некоректним `extend_direction` (наприклад `"diagonal"`), `extend_px <= 0` (або понад допустимий ліміт) чи невідомим `model_id`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення нового файлу версії

### Requirement: Local HuggingFace Diffusers Generative Engine
Усі генеративні операції (`generate_image`, `ai_edit`, `image_extend`) MUST виконуватися локально через бібліотеку `diffusers` із лінивим завантаженням ваг із HuggingFace (`preset:huggingface`) безпосередньо в `JETPACK_MODEL_CACHE_DIR` (`HF_HOME`), підтримувати `cuda`, `mps` (Apple Silicon Metal) і `cpu` з автоматичним fallback на `cpu` у разі збою GPU-пристрою, застосовувати оптимізації пам'яті (`attention slicing`) та не порушувати чутливість основного IPC-циклу до `app.ping` і `studio.list_files`.

#### Scenario: Generative models download and cache exclusively inside JETPACK_MODEL_CACHE_DIR
- **WHEN** вперше викликається будь-який із генеративних інструментів (`studio.generate`, `ai_edit` або `image_extend`)
- **THEN** `diffusers` / `huggingface_hub` завантажує модель у `$JETPACK_MODEL_CACHE_DIR/huggingface` (`HF_HOME`), не звертаючись до `~/.cache/huggingface` або `/tmp`, і повторно використовує закешовану модель при наступних викликах
