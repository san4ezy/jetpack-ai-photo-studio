# Proposal

## Why

У застосунку вже є глобальний перемикач формату вихідного файлу у верхній Додатковій панелі керування, проте раніше він підтримував лише обмежений набір (`AUTO`, `.PNG`, `.JPG`, `.WEBP`) і впливав тільки на збереження результатів інших інструментів (`Upscale`, `Enhance`, `Remove BG`, `Blur BG`, `Crop`, `Resize`). Щоб користувач міг миттєво конвертувати активну версію файлу без окремої вкладки Конвертера, а також вільно працювати з усіма поширеними растровими й сучасними фотоформатами (`AVIF`, `TIFF`, `GIF`, `ICO`, `BMP`, `HEIC`, `HEIF`), потрібно додати кнопку `"Apply now"`, розширити вхідні та вихідні формати у фронтенді, пайплайні й залежностях JetPack, а також забезпечити сумісність усіх інструментів із кожним форматом і зрозумілу підказку в панелі опцій інструмента, якщо формат потребує попередньої конвертації.

## What Changes

- Додавання нового бекенд-інструменту `convert` у пайплайні (`pipeline.py`) та контракті опкоду `studio.process` (`worker.py` -> `src/jetpack-env.d.ts`), який бере поточну активну версію файлу (`original` або `vNNN`), зберігає її в явно заданому вихідному форматі як нову монотонну версію `v<NNN>.<ext>` у `output/<stem>/`, робить її активною робочою версією та записує дію в стек `Undo` (`studio.undo`).
- Явна валідація формату для інструменту `convert`: виклик із `output_format = "auto"` відхиляється з помилкою `PipelineError` / `system.error`.
- Розширення переліку підтримуваних вхідних і вихідних форматів до повного набору: `png`, `jpg`/`jpeg`, `webp`, `avif`, `tiff`/`tif`, `gif`, `ico`, `bmp`, `heic`, `heif` (плюс `auto` для вибору автоматичного формату збереження).
- Додавання необхідних Python-залежностей у `pyproject.toml` і `app.toml` (`pillow>=11.3` для нативного AVIF, `pillow-heif>=0.18` для декодування/кодування HEIC/HEIF), щоб `jetpack` / `uv` автоматично встановлювали всі потрібні кодеки в ізольованому середовищі воркера.
- Забезпечення повної сумісності всіх інструментів обробки (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`) з новими форматами (нормалізація режимів кольору `P`/`PA`/`1`/`CMYK`/`I;16`, безпечне збереження `ICO` у межах `256×256`, композитинг альфи на білий фон для `JPG`/`BMP`, браузерно-сумісна віддача прев'ю в `studio.get_image` для `TIFF`/`HEIC`/`HEIF`).
- Додавання контракту сумісності форматів по інструментах (`tool_supported_formats` у `StudioListFilesResult`) та відображення попередження на панелі опцій обраного інструменту (`#tool-options`), якщо інструмент не може обробити формат активної версії файлу — із поясненням, що спершу потрібно виконати конвертацію у підтримуваний формат, та переліком підтримуваних форматів.
- Додавання кнопки `"Apply now"` поруч із розширеною групою кнопок вибору формату (`AUTO`, `.PNG`, `.JPG`, `.WEBP`, `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF`) у лівій частині Додаткової панелі керування (`.secondary-control-strip`) без створення окремої вкладки в панелі інструментів.
- Кнопка `"Apply now"` діє виключно на поточний активний файл (`activeFile`) і залишається неактивною (`disabled`), якщо:
  - воркер не запущений або триває інша операція (`isBusy`),
  - не обрано активний файл,
  - у групі форматів обрано `AUTO`,
  - поточна активна версія активного файлу вже має обраний формат (з нормалізацією `.jpeg` -> `jpg`, `.tif` -> `tiff`).

## Capabilities

### New Capabilities

<!-- Нових окремих спеків не вводиться; функціонал конвертера та розширення форматів розширюють існуючі спеки пайплайну та веб-інтерфейсу. -->

### Modified Capabilities

- `image-pipeline-worker`: розширення підтримуваних вхідних/вихідних форматів (`png`, `jpg`/`jpeg`, `webp`, `avif`, `tiff`/`tif`, `gif`, `ico`, `bmp`, `heic`, `heif`), додавання інструмента `convert`, коректна обробка всіх форматів у всіх інструментах, браузерно-сумісне прев'ю для `tiff`/`heic`/`heif`, а також публікація матриці `tool_supported_formats` і валідація несумісних вхідних форматів.
- `studio-web-ui`: розширення групи вибору формату в Додатковій панелі керування та завантаження файлів до `AUTO`, `.PNG`, `.JPG`, `.WEBP`, `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF`, кнопка `"Apply now"` поруч із ними без окремої вкладки, та відображення попередження у `#tool-options` при виборі інструмента, несумісного з форматом поточного файлу.

## Impact

- **Dependencies & Manifest (`pyproject.toml`, `app.toml`, `uv.lock`)**:
  - Оновлення вимог `pillow>=11.3` і додавання `pillow-heif>=0.18` у `[project].dependencies` (`pyproject.toml`) та `[python_env].requirements` (`app.toml`), перевірка `jetpack validate app.toml`.
- **Backend (`pipeline.py`, `worker.py`)**:
  - Реєстрація `pillow_heif.register_heif_opener()` при ініціалізації та відстеження runtime-доступності кодеків.
  - Розширення `SUPPORTED_EXTENSIONS`, `OUTPUT_FORMAT_EXTENSIONS`, `FORMAT_MIME_TYPES`, `_pil_save_format`, `_save_output_image`, нормалізація режимів зображень у `_process_file_internal`, `for_download` у `studio.get_image` та `tool_supported_formats` у `StudioListFilesResult`.
- **Codegen & Types (`src/jetpack-env.d.ts`)**:
  - Регенерація `src/jetpack-env.d.ts` командою `npm run codegen` після оновлення Pydantic-моделей у `worker.py`.
- **Frontend (`index.html`, `src/codec.ts`, `src/studio-controller.ts`, `src/main.ts`, `src/styles.css`)**:
  - Оновлення `SUPPORTED_IMAGE_EXTENSIONS`, `accept` у `#file-input-multi`, кнопок і кольорів у `#file-type-group` та Project Folder, перевірки сумісності формату інструмента у `StudioController` і банера попередження в `renderToolOptions()`.
- **Tests (`tests/test_pipeline.py`, `tests/studio.test.mjs`)**:
  - Тести для нових форматів (уключно з `avif`, `tiff`, `gif`, `ico`, `bmp`, `heic`/`heif`), усіх інструментів на нових форматах, `for_download` прев'ю, `tool_supported_formats`, `canApplyFormatNow` і попередження в панелі опцій.
