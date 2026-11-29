# Tasks

## 1. Backend Pipeline & Worker Contract (Initial Converter)

- [x] 1.1 Додати інструмент `"convert"` у `StudioPipeline` (`pipeline.py`): у `_process_file_internal` валідувати, що `output_format` є явним (`png`, `jpg`/`jpeg`, `webp`), а при `"auto"` або порожньому значенні викидати `PipelineError`; виконувати збереження EXIF-орієнтованого зображення через `_save_output_image` без AI- або геометричних трансформацій та повертати `UndoItem(tool="convert", ...)`; додати `"convert"` до CPU-пулу в `process_batch`. Перевірити оглядом `pipeline.py` та проходженням Python unit-тестів.
- [x] 1.2 Розширити `StudioProcessMeta.tool` у `worker.py` значенням `"convert"` у `Literal[...]` і виконати `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts`). Перевірити, що `src/jetpack-env.d.ts` містить `"convert"` у `StudioProcessMeta["tool"]`.

## 2. Frontend State & Apply Now Action (Initial Converter)

- [x] 2.1 Додати в `src/studio-controller.ts` нормалізоване визначення формату поточної активної версії (`getActiveVersionFormat()` із мапінгом `jpeg` -> `jpg`), геттер `canApplyFormatNow` (повертає `true` лише коли `isWorkerRunning && !isBusy && activeFile !== null && outputFormat !== 'auto' && activeFormat !== outputFormat`) та метод `applyFormatNow()`, який викликає `studio.process` із `tool: 'convert'`, `filenames: [activeFile.filename]`, `params: {}` та `output_format: this.outputFormat`, не змінюючи `this.tool`. Перевірити компіляцію TypeScript (`npm run typecheck`).

## 3. Secondary Control Panel UI & Styling (Initial Converter)

- [x] 3.1 Додати кнопку `<button id="btn-apply-format" ...>Apply now</button>` поруч із `#file-type-group` у лівій частині `.secondary-control-strip` в `index.html` (у спільному лівому контейнері з групою форматів, без додавання нової вкладки в `#tool-buttons`), а також стилі в `src/styles.css` у стилістиці JetPack Dark Frosted Glass. Перевірити валідність верстки та коректну поведінку `flex-wrap` при звуженні панелі.
- [x] 3.2 Підключити `#btn-apply-format` у `src/main.ts`: оновлювати `btnApplyFormat.disabled = !controller.canApplyFormatNow` та інформативний `title` у `render()`, і при кліку викликати `await controller.applyFormatNow()` із обробкою помилок через `showToast(..., true)`. Перевірити запуск `npm run build` (`tsc --noEmit && vite build`).

## 4. Initial Automated Tests

- [x] 4.1 Додати тести у `tests/test_pipeline.py` для `tool="convert"`: конвертація `original` та проміжної версії `v001` у `png`/`jpg`/`webp` зі створенням монотонної версії та оновленням `active_version_id`, композитинг альфа-каналу на білий фон при конвертації у `jpg`, відхилення `output_format="auto"` з `PipelineError`, та скасування конвертації через `undo_last_action`. Запустити перевірку `tests/test_pipeline.py` і переконатися, що всі тести проходять.
- [x] 4.2 Додати тести у `tests/studio.test.mjs` для `canApplyFormatNow` і `applyFormatNow()`: перевірка стану `disabled` для `auto`, збігу формату (включно з `.jpeg` та `.JPG`), відсутності файлу або `isBusy`; перевірка ввімкненого стану при відмінному форматі (включно з `.bmp` -> `.PNG`); перевірка, що `applyFormatNow()` відправляє `studio.process` із `tool: 'convert'` лише для `activeFile.filename` навіть за активного мульти-виділення і не змінює `controller.tool`. Запустити `npm test` і переконатися, що всі JS-тести проходять.
- [x] 4.3 Виконати перевірку базової реалізації: `npm run typecheck`, `npm run build`, `npm test`, `unittest tests/test_pipeline.py`, `jetpack validate app.toml`.

## 5. Dependencies & Packaging for Expanded Formats

- [x] 5.1 Оновити залежності в `pyproject.toml` і `app.toml` (`pillow>=11.3` для гарантованої нативної підтримки AVIF та `pillow-heif>=0.18` для HEIC/HEIF), синхронізувати `.venv` (включно з встановленням `pillow-heif` у `.venv` та оновленням `uv.lock` за наявності `uv`) і перевірити `jetpack validate app.toml` та імпорт `pillow_heif` у `.venv`.

## 6. Expanded Format Pipeline, Tool Normalization & Preview Contract

- [x] 6.1 У `pipeline.py` зареєструвати `pillow_heif.register_heif_opener()` із відстеженням `_HEIF_AVAILABLE` / `_AVIF_AVAILABLE`, розширити `SUPPORTED_EXTENSIONS` (`.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.tiff`, `.tif`, `.gif`, `.ico`, `.bmp`, `.heic`, `.heif`), `OUTPUT_FORMAT_EXTENSIONS` (`png`, `jpg`/`jpeg`, `webp`, `avif`, `tiff`/`tif`, `gif`, `ico`, `bmp`, `heic`, `heif`), `FORMAT_MIME_TYPES` та `_pil_save_format`. Перевірити відкриття й збереження всіх нових форматів.
- [x] 6.2 Додати нормалізацію режимів вхідного кадру (`_normalize_input_image` для `P`/`PA`/`1`/`CMYK`/`I;16` -> `RGBA`/`RGB`) у `StudioPipeline._process_file_internal`, щоб усі 6 інструментів (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`) і `convert` працювали без помилок на `avif`, `tiff`, `gif`, `ico`, `bmp`, `heic`, `heif`; реалізувати в `_save_output_image` коректне кодування для `AVIF`, `TIFF`, `GIF`, `BMP` (білий фон замість альфи), `ICO` (пропорційний `thumbnail` до `<= 256×256`) та `HEIF`/`HEIC`. Перевірити тестами обробку кожного нового формату.
- [x] 6.3 Реалізувати в `pipeline.py` і `worker.py` параметр `for_download: bool = False` у `StudioGetImageMeta` / `get_image_bytes` (браузерно-сумісне PNG/WEBP прев'ю для `.tiff`/`.tif`/`.heic`/`.heif` при `for_download=False` і точні сирі байти файла при `for_download=True`), а також метод `get_tool_supported_formats()` і поле `tool_supported_formats: Dict[str, List[str]]` у `StudioListFilesResult` + валідацію несумісного формату на вході `_process_file_internal`. Перегенерувати `src/jetpack-env.d.ts` через `npm run codegen` і перевірити контракти.

## 7. Frontend Expanded Formats & Tool Compatibility Warning

- [x] 7.1 Оновити `SUPPORTED_IMAGE_EXTENSIONS` у `src/codec.ts` та атрибут `accept` / текст підказки у `index.html`, щоб приймати `.avif`, `.tiff`, `.tif`, `.gif`, `.ico`, `.bmp`, `.heic`, `.heif`. Розширити `StudioOutputFormat` і `normalizeImageFormat` (`.tif` -> `tiff`, `.jpeg` -> `jpg`) у `src/studio-controller.ts`, оновити `fetchVersionBlob` для передачі `for_download: true` (при завантаженні) та `loadPreview`/`ensureLoupeVersionsLoaded` (`for_download: false`). Перевірити `npm run typecheck`.
- [x] 7.2 Додати у `StudioController` (`src/studio-controller.ts`) збереження `toolSupportedFormats` із `studio.list_files`, метод `getUnsupportedToolFormatInfo(tool, file)` і перевірку сумісності у `canProcessCurrent` та `canProcessAll` (щоб несумісний активний/виділений файл блокував запуск `Process`/`Process All`, але не блокував `Apply now`). Перевірити `npm run typecheck`.
- [x] 7.3 Розширити `#file-type-group` у `index.html` кнопками `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF` поруч із існуючими та `#btn-apply-format`, додати узгоджені кольорові бейджі/кнопки у `src/styles.css` (для `#file-type-group`, Project Folder і `.tool-format-warning`) із компактним `flex-wrap`, і оновити `renderToolOptions()` у `src/main.ts`, щоб у разі несумісності обраного інструмента з форматом активної версії показувати повідомлення про необхідність попередньої конвертації та список підтримуваних форматів. Перевірити `npm run build`.

## 8. Expanded Automated Tests & Final Verification

- [x] 8.1 Розширити `tests/test_pipeline.py` тестами для всіх нових форматів (`avif`, `tiff`, `tif`, `gif`, `ico`, `bmp`, `heic`, `heif`): завантаження, перетворення через `convert`, робота інструментів (`upscale`/`enhance`/`remove_bg`/`blur_bg`/`crop`/`resize`) із палітровими `P`/альфа/`CMYK` зображеннями, обмеження `ICO <= 256×256`, `studio.get_image` (`for_download=False` vs `True`), та `tool_supported_formats` / помилка при недоступному кодеку чи несумісному форматі. Запустити Python-тести і переконатися в 100% проходженні.
- [x] 8.2 Розширити `tests/studio.test.mjs` тестами для `SUPPORTED_IMAGE_EXTENSIONS` / `normalizeImageFormat` (`tif` -> `tiff`, `avif`, `gif`, `ico`, `bmp`, `heic`, `heif`), `canApplyFormatNow` для всіх нових форматів, `fetchVersionBlob` (`for_download: true`), та `getUnsupportedToolFormatInfo` / блокування `canProcessCurrent` і `canProcessAll` при несумісності формату інструмента. Запустити `npm test`.
- [x] 8.3 Виконати повну фінальну перевірку проєкту: `.venv/bin/python -m unittest tests/test_pipeline.py`, `npm test`, `npm run typecheck`, `npm run build`, `jetpack validate app.toml` і переконатися, що всі перевірки завершилися без помилок.
