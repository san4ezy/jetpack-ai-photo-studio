# Tasks

## 1. Backend Pipeline & Worker Contract

- [ ] 1.1 Додати інструмент `"convert"` у `StudioPipeline` (`pipeline.py`): у `_process_file_internal` валідувати, що `output_format` є явним (`png`, `jpg`/`jpeg`, `webp`), а при `"auto"` або порожньому значенні викидати `PipelineError`; виконувати збереження EXIF-орієнтованого зображення через `_save_output_image` без AI- або геометричних трансформацій та повертати `UndoItem(tool="convert", ...)`; додати `"convert"` до CPU-пулу в `process_batch`. Перевірити оглядом `pipeline.py` та проходженням Python unit-тестів.
- [ ] 1.2 Розширити `StudioProcessMeta.tool` у `worker.py` значенням `"convert"` у `Literal[...]` і виконати `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts`). Перевірити, що `src/jetpack-env.d.ts` містить `"convert"` у `StudioProcessMeta["tool"]`.

## 2. Frontend State & Apply Now Action

- [ ] 2.1 Додати в `src/studio-controller.ts` нормалізоване визначення формату поточної активної версії (`getActiveVersionFormat()` із мапінгом `jpeg` -> `jpg`), геттер `canApplyFormatNow` (повертає `true` лише коли `isWorkerRunning && !isBusy && activeFile !== null && outputFormat !== 'auto' && activeFormat !== outputFormat`) та метод `applyFormatNow()`, який викликає `studio.process` із `tool: 'convert'`, `filenames: [activeFile.filename]`, `params: {}` та `output_format: this.outputFormat`, не змінюючи `this.tool`. Перевірити компіляцію TypeScript (`npm run typecheck`).

## 3. Secondary Control Panel UI & Styling

- [ ] 3.1 Додати кнопку `<button id="btn-apply-format" ...>Apply now</button>` поруч із `#file-type-group` у лівій частині `.secondary-control-strip` в `index.html` (у спільному лівому контейнері з групою форматів, без додавання нової вкладки в `#tool-buttons`), а також стилі в `src/styles.css` у стилістиці JetPack Dark Frosted Glass. Перевірити валідність верстки та коректну поведінку `flex-wrap` при звуженні панелі.
- [ ] 3.2 Підключити `#btn-apply-format` у `src/main.ts`: оновлювати `btnApplyFormat.disabled = !controller.canApplyFormatNow` та інформативний `title` у `render()`, і при кліку викликати `await controller.applyFormatNow()` із обробкою помилок через `showToast(..., true)`. Перевірити запуск `npm run build` (`tsc --noEmit && vite build`).

## 4. Automated Tests & Verification

- [ ] 4.1 Додати тести у `tests/test_pipeline.py` для `tool="convert"`: конвертація `original` та проміжної версії `v001` у `png`/`jpg`/`webp` зі створенням монотонної версії та оновленням `active_version_id`, композитинг альфа-каналу на білий фон при конвертації у `jpg`, відхилення `output_format="auto"` з `PipelineError`, та скасування конвертації через `undo_last_action`. Запустити `.venv/bin/pytest tests/test_pipeline.py` і переконатися, що всі тести проходять.
- [ ] 4.2 Додати тести у `tests/studio.test.mjs` для `canApplyFormatNow` і `applyFormatNow()`: перевірка стану `disabled` для `auto`, збігу формату (включно з `.jpeg` та `.JPG`), відсутності файлу або `isBusy`; перевірка ввімкненого стану при відмінному форматі (включно з `.bmp` -> `.PNG`); перевірка, що `applyFormatNow()` відправляє `studio.process` із `tool: 'convert'` лише для `activeFile.filename` навіть за активного мульти-виділення і не змінює `controller.tool`. Запустити `npm test` і переконатися, що всі JS-тести проходять.
- [ ] 4.3 Виконати повну перевірку проєкту: `npm run typecheck`, `npm run build`, `npm test`, `.venv/bin/pytest`, `jetpack validate app.toml` і переконатися, що всі перевірки завершилися успішно без помилок.
