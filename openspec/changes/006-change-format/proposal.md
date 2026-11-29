# Proposal

## Why

У застосунку вже є глобальний перемикач формату вихідного файлу (`AUTO`, `.PNG`, `.JPG`, `.WEBP`) у верхній Додатковій панелі керування, проте зараз він впливає лише на збереження результатів інших інструментів (`Upscale`, `Enhance`, `Remove BG`, `Blur BG`, `Crop`, `Resize`). Якщо користувачу потрібно просто перекодувати поточну активну версію файлу в інший формат (наприклад, `.PNG` -> `.JPG` або `.WEBP`) без повторної AI-обробки чи геометричних змін, доводиться запускати фіктивну операцію іншого інструменту. Додавання кнопки `"Apply now"` безпосередньо біля перемикача формату перетворює цей блок на компактний вбудований інструмент Конвертер без перевантаження панелі вкладок інструментів.

## What Changes

- Додавання нового бекенд-інструменту `convert` у пайплайні (`pipeline.py`) та контракті опкоду `studio.process` (`worker.py` -> `src/jetpack-env.d.ts`), який бере поточну активну версію файлу (`original` або `vNNN`), зберігає її в явно заданому вихідному форматі (`png`, `jpg` або `webp`) як нову монотонну версію `v<NNN>.<ext>` у `output/<stem>/`, робить її активною робочою версією та записує дію в стек `Undo` (`studio.undo`).
- Явна валідація формату для інструменту `convert`: виклик із `output_format = "auto"` відхиляється з помилкою `PipelineError` / `system.error`, оскільки конвертація потребує чітко обраного цільового формату.
- Додавання кнопки `"Apply now"` поруч із групою кнопок вибору формату (`AUTO`, `.PNG`, `.JPG`, `.WEBP`) у лівій частині Додаткової панелі керування (`.secondary-control-strip`) без створення окремої вкладки в панелі інструментів.
- Кнопка `"Apply now"` діє виключно на поточний активний файл (`activeFile`) і залишається неактивною (`disabled`), якщо:
  - воркер не запущений або триває інша операція (`isBusy`),
  - не обрано активний файл,
  - у групі форматів обрано `AUTO`,
  - поточна активна версія активного файлу вже має обраний формат (з нормалізацією `.jpg` і `.jpeg` як одного формату `jpg`).

## Capabilities

### New Capabilities

<!-- Нових окремих спеків не вводиться; функціонал конвертера розширює існуючі спеки пайплайну та веб-інтерфейсу. -->

### Modified Capabilities

- `image-pipeline-worker`: розширення підтримуваних інструментів `studio.process` інструментом `convert` для збереження активної версії зображення у вибраному форматі (`png | jpg | webp`) із формуванням нової версії та підтримкою `studio.undo`.
- `studio-web-ui`: додавання кнопки `"Apply now"` біля групи кнопок формату (`AUTO`, `.PNG`, `.JPG`, `.WEBP`) у Додатковій панелі керування для миттєвої конвертації активної версії поточного файлу без додавання окремої вкладки інструменту.

## Impact

- **Backend (`pipeline.py`, `worker.py`)**:
  - Додавання гілки інструменту `convert` у `StudioPipeline._process_file_internal` (та `StudioPipeline._tool_convert` / прямої нормалізації), валідації `output_format in ("png", "jpg", "webp")` для `convert`, і оновлення `Literal[...]` у `StudioProcessMeta.tool` в `worker.py`.
  - Повторне використання існуючої логіки `_save_output_image`, монотонного версіонування `vNNN`, витягування метаданих та `UndoAction`.
- **Codegen & Types (`src/jetpack-env.d.ts`)**:
  - Регенерація `src/jetpack-env.d.ts` командою `jetpack codegen --worker worker.py --out src/jetpack-env.d.ts`, щоб `StudioProcessMeta["tool"]` містив `"convert"`.
- **Frontend (`index.html`, `src/studio-controller.ts`, `src/main.ts`, `src/styles.css`)**:
  - Додавання `#btn-apply-format` («Apply now») поруч із `#file-type-group` у `.secondary-control-strip`.
  - Додавання обчислюваного геттера `canApplyFormatNow` (перевірка стану воркера, наявності `activeFile`, `outputFormat !== 'auto'`, невідповідності поточного формату активної версії обраному формату) та методу `applyFormatNow()` у `StudioController`.
  - Підписка на клік і оновлення стану `disabled` / `title` у `src/main.ts`, стилізація кнопки у `src/styles.css`.
- **Tests (`tests/test_pipeline.py`, `tests/studio.test.mjs`)**:
  - Додавання unit-тестів Python для `convert` (збереження нової версії, зміна розширення, збереження EXIF-орієнтації, перенесення прозорості у JPG на білий фон, відхилення `auto`, скасування через `undo`) та JS-тестів для `canApplyFormatNow` / нормалізації `.jpeg` vs `.jpg` / `applyFormatNow`.
