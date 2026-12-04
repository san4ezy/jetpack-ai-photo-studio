# Design

## Context

AI Photo Studio використовує двоколонковий Dark Frosted Glass веб-інтерфейс (`index.html`, `src/main.ts`, `src/studio-controller.ts`, `src/styles.css`), зв'язаний із пісочним Python-воркером (`worker.py`, `pipeline.py`) через типізовані MsgPack + zero-copy бінарні фрейми `@jetpack-desktop/client` (`src/jetpack-env.d.ts`). Робочі файли зберігаються ізольовано в `client.app_home` (`JETPACK_APP_HOME`): оригінали в корені директорії, а оброблені версії — у `output/<stem>/<stem>-v<NNN>.<ext>` із монотонним лічильником та багатокроковим `Undo`. Усі ШІ-ваги кешуються ліниво в `JETPACK_MODEL_CACHE_DIR` (`HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `spandrel`, `lama`) без вбудовування в OCI-образ і запускаються під `_gpu_semaphore` (`Semaphore(1)`).

Деталі мотивації та перелік вимог див. у [proposal.md](./proposal.md) і дельта-специфікаціях у `specs/`.

## Goals / Non-Goals

**Goals:**
- Додати 3 генеративні інструменти (`generate_image`, `ai_edit`, `image_extend`) із мінімальним і консистентним UI поверх існуючих компонентів панелі опцій, тулбара, полотна перегляду та Project Folder.
- Забезпечити повністю автономне локальне виконання на базі HuggingFace `diffusers` (Metal / CUDA / CPU) із кешуванням у `JETPACK_MODEL_CACHE_DIR` (`HF_HOME`) і прозорою декларацією в `[models.*]`.
- Зберегти сувору типізацію контрактів (`npm run codegen --strict`, `tsc --noEmit`), 100% i18n-паритет (`en` / `uk`), недеструктивне версіонування та фізичний `Undo`.

**Non-Goals:**
- Хмарні API генерації зображень (OpenAI, Stability API, Replicate тощо) або UI для API-ключів.
- Розширені параметри семплера (negative prompt, seed picker, LoRA, ControlNet, step/CFG sliders) у першій версії.
- Пакетна генерація кількох зображень за один виклик `studio.generate`.

## Decisions

### 1. Окремий опкод `studio.generate` vs перевантаження `studio.process`
- **Рішення**: Для інструмента `generate_image` ввести окремий типізований опкод `@opcode("studio.generate", request=StudioGenerateMeta, response=StudioGenerateResult, binary=False)`, тоді як `ai_edit` та `image_extend` додати до `studio.process` (`StudioProcessMeta.tool` + `StudioProcessParams`).
- **Обґрунтування**: `studio.process` спроєктований для пакетної обробки існуючих файлів (`filenames: List[str]`) і збереження в `output/<stem>/`. Натомість `generate_image` не має вхідного файлу (працює навіть при порожньому Project Folder) і записує новий файл безпосередньо в корінь `working_dir` як `original`. Окремий `studio.generate` зберігає чисту типізацію без фіктивних `filenames`, використовує спільний потік прогресу `studio.process.progress` за `job_id` і повертає `StudioGenerateResult` із `file: StudioFileEntry` + мініатюрою в бінарному хвості конверта.
- **Альтернатива**: Дозвіл порожнього `filenames` у `studio.process` — відхилено через змішування контрактів пакетної версійної обробки та створення нового кореневого файлу.

### 2. Набір локальних моделей `diffusers` (по 2 моделі для v1) і керування пам'яттю
- **Рішення**:
  - Для `generate_image` (Text-to-Image):
    1. `sd_turbo`: `stabilityai/sd-turbo` (`AutoPipelineForText2Image`, 4 кроки, `guidance_scale = 0.0`) — надшвидка генерація.
    2. `sd_15`: `sd-legacy/stable-diffusion-v1-5` (`StableDiffusionPipeline`, 24 кроки, `guidance_scale = 7.5`, `DPMSolverMultistepScheduler`) — збалансована класична якість.
  - Для `ai_edit` та `image_extend` (Inpainting / Outpainting):
    1. `sd_15_inpaint`: `sd-legacy/stable-diffusion-inpainting` (`StableDiffusionInpaintPipeline`, 25 кроків, `guidance_scale = 7.5`).
    2. `dreamshaper_8_inpaint`: `Lykon/dreamshaper-8-inpainting` (`StableDiffusionInpaintPipeline`, 25 кроків, `guidance_scale = 7.5`).
- **Керування пам'яттю та пристроями**:
  - У кеші `self._diffusers_pipelines` тримається не більше `1` активного завантаженого пайплайна одночасно (`last-used` вивантажується перед завантаженням іншої моделі з викликом `gc.collect()` та `torch.cuda.empty_cache()` / `torch.mps.empty_cache()` за потреби), щоб не перевищувати RAM/VRAM при перемиканні моделей.
  - Використовується `torch.float16` на `cuda` і `mps` (з `enable_attention_slicing()` та перевіркою на `NaN`/чорні кадри з fallback у `float32` або `cpu`), і `torch.float32` на `cpu`.
  - Вимкнення `safety_checker=None, requires_safety_checker=False` зменшує обсяг завантажуваних ваг (~1.2 ГБ) і споживання пам'яті.
  - Для модульного тестування у `StudioPipeline` додаються ін'єктовані хуки `_generate_runner` та `_generative_inpaint_runner` (аналогічно до існуючих `_spandrel_runner`, `_rembg_runner`, `_inpaint_runner`).
- **Альтернатива**: SDXL / SDXL-Turbo (~6–12 ГБ на модель) — відхилено для v1 через високі вимоги до RAM/VRAM на ноутбуках і тривале перше завантаження.

### 3. Узгодження розмірів для дифузійного інференсу та збереження незмінних пікселів
- **Рішення**:
  - `generate_image`: дифузійні UNet вимагають розмірів, кратних `8`. Інференс виконується у кратному `8` розмірі з обмеженням довгої сторони (наприклад, до `1024 px` зі збереженням пропорцій), після чого результат масштабується `Image.Resampling.LANCZOS` до точних запитаних `(width, height)`.
  - `ai_edit`: як і в `_run_inpaint` (LaMa), будується контекстний ROI навколо маски (або повне зображення при великій масці) з обмеженням сторони до `1024 px` і вирівнюванням до кратності `8`, після чого результат композитується назад строго за користувацькою бінарною маскою (`Image.composite(pred_rgb, orig_rgb, strict_mask)`) зі збереженням вихідного альфа-каналу.
  - `image_extend`: створюється розширене полотно (`W + extend_px` для `left`/`right`, `H + extend_px` для `up`/`down`), порожня смуга розширення попередньо заповнюється згладженим edge-extrapolation / `distance_transform_edt` + Gaussian blur для плавної колірної ініціалізації без різких чорних/білих рамок, формується бінарна маска (`255` у зоні розширення + легке 4 px перекриття на стику для безшовного шва), запускається обрана inpainting-модель під `_gpu_semaphore`, а вихідна область зображення повертається незмінною поза зоною розширення.
- **Альтернатива**: Подання порожнього чорного полотна в outpainting — дає темні артефакти на межі розширення.

### 4. Файлова структура `Generate` як `original` і механізм `Undo`
- **Рішення**:
  - `studio.generate` зберігає результат безпосередньо у `working_dir` із безпечним ім'ям `gen-<slug>-<hex6>.<ext>` (де `<ext>` визначається з `output_format` або `png` для `auto`), проходить валідацію шляхів `validate_filename(..., allow_missing=True)` і зчитується `list_files()` як звичайний файл (`version_count = 1`, `active_version_id = "original"`, `is_processed = false`).
  - `UndoItem` доповнюється прапором `is_new_original: bool = False`. Коли `undo_last_action()` скасовує `generate_image`:
    - якщо в `output/<stem>/` уже є нескасовані версії (користувач спочатку редагував, а потім створилася нестандартна ситуація), повертає помилку або очікує LIFO-скасування попередніх кроків;
    - за нормального LIFO-порядку `output/<stem>/` порожній, тож воркер фізично видаляє згенерований кореневий файл із `working_dir`, очищає `output/<stem>/` за наявності і повертає оновлений список файлів.

### 5. Фронтенд UI: авто-розгортання промпту (1 ↔ 8 рядків) та прев'ю `Image Extend`
- **Авто-розгортане поле промпту**:
  - Оформлюється через `<textarea rows="1" class="gen-prompt-input">` на `width: 100%` усередині `#tool-options`.
  - У звичайному стані: фіксована 1-рядкова висота (`line-height: 1.45`, `height: calc(1.45em + 12px)`, `overflow-y: hidden`, `resize: none`).
  - У стані `:focus`: `height: calc(8 * 1.45em + 12px)` (~8 рядків) і `overflow-y: auto` для вертикального скролу, коли текст перевищує 8 рядків.
  - `lastToolOptionsKey` у `renderToolOptions()` не включає текст промпту та значення числових інпутів (`width`, `height`, `extendPx`), тому введення тексту не перестворює DOM і не скидає фокус/каретку.
- **`Image Extend` прев'ю на полотні та блокування ручної маски**:
  - У `StudioController` метод `isManualMaskAllowed()` повертає `false`, коли `this.tool === 'image_extend'`.
  - Вкладка/перемикач `Mask` у режимі `image_extend` стає заблокованим (попередня маска файлу не втрачається в `fileMasks`, лише приховується й блокується на час `image_extend`).
  - У `#single-viewer` рендериться візуальний індикатор зони розширення (`#image-extend-overlay`), який прилягає до обраного краю зображення (`left` / `right` / `up` / `down`), має ширину/висоту пропорційну `extendPx / naturalDim` у поточному масштабі полотна та залитий тим самим напівпрозорим червоним кольором маски з підписом майбутнього розміру (наприклад `+256px → 1280×768`).

## Risks / Trade-offs

- **[Великий розмір ваг `diffusers` (~2–4 ГБ на модель) і тривале перше завантаження]** → Моделі декларуються з `trigger = "on_feature"` і завантажуються виключно при першому використанні обраної моделі з відображенням прогресу через `studio.process.progress`; легка `sd_turbo` дає швидкий старт для першого досвіду.
- **[Споживання RAM/VRAM при роботі на 8 ГБ системах або CPU]** → Одиночний LRU-слот активного `diffusers`-пайплайна в пам'яті, `enable_attention_slicing()`, `float16` на GPU/MPS із fallback на `cpu`, обмеження сторони інференсу до `1024 px` (із точним ресайзом у `generate_image` та ROI-обрізанням у `ai_edit`).
- **[Великий набір табів у верхньому тулбарі (13 табів)]** → `.tool-tabs` використовує компактні лейбли і перенос (`flex-wrap: wrap`), що вже закладено в стилістиці панелі без фіксованої висоти.
- **[Зміна розміру полотна в `Image Extend` при великих `extend_px`]** → Полотно показує візуальну зону розширення із обмеженою максимальною пропорцією або автоматичним масштабуванням wrapper-а у `fit`/`zoom` без спотворення самого зображення.
