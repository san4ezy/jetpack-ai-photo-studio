# Design

## Context

У поточній архітектурі `ai-photo-studio` глобальний перемикач вихідного формату розміщений у лівій частині Додаткової панелі керування (`.secondary-control-strip`), а всі операції обробки зображень проходять через уніфікований опкод `studio.process` (`worker.py`) -> `StudioPipeline.process_batch` / `_process_file_internal` (`pipeline.py`), який:
- читає поточну активну версію (`original` або `vNNN`);
- застосовує `ImageOps.exif_transpose`;
- зберігає результат через `_save_output_image(...)` у `<working_dir>/output/<stem>/<stem>-v<NNN>.<ext>` із монотонним лічильником та перемиканням `active_version_id`;
- записує дію у стек `Undo` (`studio.undo`) для фізичного відкату.

Мета розширеної зміни `006-change-format` (див. `proposal.md`) — додати кнопку `"Apply now"` з інструментом `convert`, розширити вхідні та вихідні формати до повного набору (`PNG`, `JPG`, `WEBP`, `AVIF`, `TIFF`, `GIF`, `ICO`, `BMP`, `HEIC`, `HEIF`), додати відповідні Python-залежності для JetPack, забезпечити сумісність усіх інструментів із новими форматами та відображати підказку про необхідність конвертації у `#tool-options`, якщо обраний інструмент не підтримує формат поточного файлу.

## Goals / Non-Goals

**Goals:**
- Реалізувати інструмент `convert` на бекенді через існуючий контракт `studio.process` без введення окремого опкоду, щоб зберегти єдину модель прогресу, версіонування (`vNNN`), метаданих та `Undo`.
- Забезпечити повну підтримку 10 вихідних/вхідних форматів (`png`, `jpg`/`jpeg`, `webp`, `avif`, `tiff`/`tif`, `gif`, `ico`, `bmp`, `heic`, `heif`) у `app.toml`, `pyproject.toml`, `pipeline.py`, `worker.py` та фронтенді.
- Гарантувати коректне виконання всіх 6 інструментів (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`) і `convert` на будь-якому з нових форматів, включно з палітровими (`P`/`PA`), бінарними (`1`), `LA`, `CMYK`, прозорістю та браузерним прев'ю `TIFF`/`HEIC`/`HEIF`.
- Розмістити кнопку `"Apply now"` (`#btn-apply-format`) поруч із розширеною групою форматів (`#file-type-group`) у `.secondary-control-strip` у стилістиці JetPack Dark Frosted Glass.
- Точно блокувати `"Apply now"` (`disabled`) для `AUTO`, збігу формату активної версії (включно з `.jpeg` -> `jpg`, `.tif` -> `tiff`), відсутності файлу або зайнятості воркера, і конвертувати виключно активний файл.
- Надати механізм перевірки сумісності формату з кожним інструментом (`tool_supported_formats`) і банер попередження в `#tool-options` із переліком підтримуваних форматів, якщо активний файл несумісний із вибраним інструментом.

**Non-Goals:**
- Додавання окремої вкладки «Converter» у `#tool-buttons` або окремих регуляторів стиснення у тулбарі.
- Підтримка багатокадрової анімації (експорт анімованих GIF/WEBP) — пайплайн обробляє статичний кадр зображення.
- Пакетна конвертація всіх виділених файлів через `"Apply now"`.

## Decisions

1. **Залежності JetPack для AVIF та HEIC/HEIF (`pyproject.toml`, `app.toml`)**
   - *Обґрунтування*: Поточний `Pillow` (13.x) у `.venv` вже має вбудовану підтримку `AVIF`, проте у `pyproject.toml` стояло `pillow>=10.3`, а в `app.toml` версія `pillow` не була зафіксована; для `HEIC`/`HEIF` Pillow потребує `pillow-heif`. Встановлення `pillow>=11.3` та `pillow-heif>=0.18` в обох файлах гарантує, що `jetpack` / `uv` розгорне робочі кодеки `AVIF` і `HEIC`/`HEIF` в ізольованому середовищі.
   - *Ініціалізація в `pipeline.py`*: На старті модуля виконується безпечний `try: from pillow_heif import register_heif_opener; register_heif_opener(); _HEIF_AVAILABLE = True except ImportError: _HEIF_AVAILABLE = False`. Якщо `pillow-heif` відсутній у мінімальному середовищі, воркер не падає при старті, а виключає `heic`/`heif` із `tool_supported_formats` (тоді UI автоматично показує попередження про несумісність).

2. **Реалізація конвертації як інструмента `"convert"` у `studio.process`**
   - *Обґрунтування*: `studio.process` уже інкапсулює версіонування `vNNN`, EXIF-орієнтацію, `UndoAction`, метадані та потоковий прогрес. `StudioProcessMeta.output_format` розширюється до `Literal["auto", "png", "jpg", "webp", "avif", "tiff", "gif", "ico", "bmp", "heic", "heif"]`.
   - *Специфіка форматів у `_save_output_image`*:
     - `PNG`: `RGB` / `RGBA` / `L` / `LA` (`optimize=True`).
     - `JPEG` (`jpg`): композитинг альфа-каналу на білий фон `(255, 255, 255)`, `RGB`, `quality=94, optimize=True`.
     - `WEBP`: `RGB` або `RGBA` (за наявності значущої альфи), `quality=92, method=4`.
     - `AVIF`: `RGB` або `RGBA` (конвертація з `P`/`LA`/`CMYK`), `quality=85`.
     - `TIFF`: `RGB`, `RGBA`, `L`, `LA`, `CMYK` (`compression="tiff_deflate"`).
     - `BMP`: композитинг альфа-каналу на білий RGB-фон (для максимальної сумісності перегляду без артефактів 32-бітних BMP).
     - `GIF`: збереження палітри з альфа-прозорістю (якщо `has_alpha`, конвертація у `RGBA` або квантування `P` зі збереженням прозорості) або `RGB` -> `GIF`.
     - `ICO`: обов'язкове пропорційне зменшення до меж `256×256`, якщо `max(w, h) > 256` (`img.thumbnail((256, 256), Image.Resampling.LANCZOS)`), і збереження у `RGBA`/`RGB` із `sizes=[(w, h)]`.
     - `HEIF` (`heic`, `heif`): конвертація у `RGB` або `RGBA` (за наявності альфи) та збереження через `pillow-heif` (`quality=90`).

3. **Нормалізація режимів зображення перед інструментами в `pipeline.py`**
   - *Обґрунтування*: Деякі нові формати (`GIF`, `ICO`, `TIFF`, `BMP`) часто мають режими `P` (палітра з ключем `transparency`), `PA`, `1` (1-бітна маска), `CMYK` або `I;16`. Хелпер `_normalize_input_image(image)` приводить зображення до чистого `RGBA` (якщо є прозорість) або `RGB` (якщо без прозорості, включно з `CMYK`/`1`/`I;16`), зберігаючи EXIF/DPI-метадані `image.info`. Завдяки цьому `_run_spandrel_tiled`, `_run_rembg`, `_tool_blur_bg`, `_tool_crop` та `_tool_resize` працюють стабільно з усіма 10 форматами без помилок каналу `A` чи неправильної кольоропередачі.

4. **Браузерно-сумісна віддача прев'ю через `studio.get_image` (`for_download`)**
   - *Обґрунтування*: Chromium-based WebView не може рендерити сирі `.tiff`, `.heic`, `.heif` у `<img src="blob:...">`. Якщо `StudioGetImageMeta` має `for_download: bool = False` (за замовчуванням для полотна і лупи), то `get_image_bytes` для розширень `.tiff`, `.tif`, `.heic`, `.heif` перекодує прев'ю-буфер у браузерно-сумісний формат (`image/png` при наявності альфи або `image/webp`/`image/png`), тоді як `fetchVersionBlob` передає `for_download: true` і отримує точні сирі байти `.tiff`/`.heic`/`.heif` із диска.

5. **Контракт сумісності інструмента та формату (`tool_supported_formats` + банер у `#tool-options`)**
   - *Обґрунтування*: `StudioListFilesResult` включає `tool_supported_formats: Dict[str, List[str]]` (обчислене в `StudioPipeline.get_tool_supported_formats()` із урахуванням runtime-кодеків, наприклад доступності `AVIF` / `HEIF`, і можливості декларативних обмежень по кожному інструменту). На клієнті `StudioController.getUnsupportedToolFormatInfo(tool, file)` перевіряє, чи входить нормалізований формат активної версії у `toolSupportedFormats[tool]`.
   - *Поведінка при несумісності*: `canProcessCurrent` (і `canProcessAll`, якщо хоча б один виділений файл несумісний) повертає `false`, а `renderToolOptions()` у `src/main.ts` замість стандартних контролів інструмента рендерить стилізоване попередження `.tool-format-warning` із точним текстом про необхідність попередньої конвертації та списком підтримуваних форматів (`PNG`, `JPG`, `WEBP`, ...), поки `"Apply now"` лишається активною (для не-`AUTO` підтримуваного формату).

6. **Компактне розміщення 11 кнопок форматів і `"Apply now"` у `.secondary-control-strip`**
   - *Обґрунтування*: У `#file-type-group` розміщуються `AUTO`, `.PNG`, `.JPG`, `.WEBP`, `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF` зі зменшеними відступами (`height: 28px`, `padding: 0 7px`, `font-size: 10.5px`) та `flex-wrap: wrap`, з унікальними кольоровими акцентами, узгодженими з `.file-ext-badge.ext-*` у Project Folder. Поряд у `.secondary-control-left` розміщується кнопка `#btn-apply-format` («Apply now»).

## Risks / Trade-offs

- **[Risk] Встановлення `pillow-heif` на різних платформах (`darwin/arm64`, `linux/amd64`, `windows/amd64`)** → `pillow-heif` публікує готові binary wheels для macOS arm64, Linux x86_64 та Windows x86_64; за потреби fallback на runtime `_HEIF_AVAILABLE = False` безпечно ізолює воркер від падіння і показує коректну підказку.
- **[Risk] Транскодування `TIFF`/`HEIC`/`HEIF` у прев'ю на великих зображеннях додає затримку при першому відкритті** → Прев'ю кешується в `StudioController.previewCache` і `versionImageCache` на клієнті, а мініатюри вже генеруються в `WEBP`.
- **[Risk] Зменшення великих фото при конвертації в `.ICO` (`<= 256×256`)** → Це жорстка специфікація формату ICO; пропорційний `thumbnail((256, 256))` запобігає виняткам Pillow й гарантує валідну іконку.
- **[Risk] Переповнення верхньої панелі через 11 кнопок формату** → Компактні бейдж-кнопки та `flex-wrap: wrap` на `.secondary-control-strip` і `.file-type-group` дозволяють панелі охайно адаптуватися без горизонтального скролу.
