# Tasks

## 1. Backend Mask Protocol & Inpainting Pipeline

- [ ] 1.1 Перевірити залежності та маніфест (`pyproject.toml`, `app.toml`): за потреби додати відсутні пакети (`scipy`, `scikit-image`) до `requirements`, перевірити `network_allowlist` для завантаження моделі LaMa у `model_cache` та прогнати `jetpack validate app.toml`.
- [ ] 1.2 Оновити контракт `studio.process` у `worker.py`: додати `'magic_eraser'` і `'watermark_remover'` у `StudioProcessMeta.tool`, додати поля `has_mask: bool = False` і `mask_mime: Optional[str] = None`, перевести `@opcode("studio.process", ..., binary=True)` на декодування `(meta, binary_mv)` без base64 і передати байти маски в `pipeline.process_batch`; перевірити регенерацію `src/jetpack-env.d.ts` через `npm run codegen`.
- [ ] 1.3 Додати в `pipeline.py` локальний рушій inpainting на базі LaMa (`model_cache_dir / "lama"` з прогресом `downloading_model`/`loading_model`, GPU-семафором, CPU-fallback і хуком `_inpaint_runner` для юніт-тестів) та декодер бінарної маски (`_decode_mask_bytes`) із нормалізацією розміру під активну версію.
- [ ] 1.4 Реалізувати в `pipeline.py` інструменти `_tool_magic_eraser` (строго з непорожньою маскою, відхилення з `PipelineError` без маски, збереження пікселів поза маскою й альфа-каналу) та `_tool_watermark_remover` (гібридний локальний CV-детектор вотермарок без маски або обмеження зони видалення маскою, коли вона передана), оновити `ALL_STUDIO_TOOLS` і `get_tool_supported_formats()` та перевірити існуючі тести `pytest` / `unittest`.

## 2. Frontend Controller State & Mask Management

- [ ] 2.1 Розширити `StudioController` у `src/studio-controller.ts`: додати тип `SecondaryPanelTab` (`'file_type' | 'loupe' | 'mask'`), значення `loupeMagnification` (`2 | 4 | 8`) та оновити `computeDualLoupeLayout` для довільної кратності `2x/4x/8x`; перевірити через `npx tsc --noEmit`.
- [ ] 2.2 Реалізувати в `StudioController` per-file сховище стану маски (`enabled`, `hasContent`, `width`, `height`, `maskPngBytes` / растровий буфер), вибір форми (`'circle' | 'square' | 'rect'`), розміру курсору, методи ввімкнення/вимкнення без втрати даних, незворотного очищення (`clearMask`) та пропорційного перемасштабування маски при зміні розмірів активної версії (зі збереженням `enabled` після обробки).
- [ ] 2.3 Додати в `StudioController` інструменти `'magic_eraser'` і `'watermark_remover'`, блокування `canProcessCurrent` / `canProcessAll` для `magic_eraser` за відсутності увімкненої непорожньої маски, а також автоматичну передачу активної маски (`Uint8Array` PNG) у `studio.process` для всіх mask-aware інструментів (включно з пофайловою пакетною обробкою `processSelected`); перевірити `npx tsc --noEmit`.

## 3. Tabbed Secondary Control Strip & Interactive Mask Canvas UI

- [ ] 3.1 Переверстати `.secondary-control-strip` у `index.html` і `src/styles.css` на табовану панель керування (`File Type` | `Loupe` | `Mask`) із заголовками-табами зверху, компактними індикаторами активних опцій (`Auto`/`.JPG`, `2x`/`4x`/`8x` або порожньо для `Loupe`, індикатор активності для `Mask`) та панелями налаштувань під табами (`File Type` button group + `"Apply now"`, `Loupe` із селекторами версій + toggle + `2x/4x/8x`, `Mask` із кнопкою toggle, кнопкою стирання, повзунком розміру та кнопками `Circle`/`Square`/`Rectangle`).
- [ ] 3.2 Додати вкладки `Magic Eraser` та `Watermark Remover` у `#tool-buttons` (`index.html`) і реалізувати рендеринг їхніх динамічних опцій/підказок у `renderToolOptions()` (`src/main.ts`) разом із прив'язкою подій табів верхньої панелі, кратності лупи та контролів маски.
- [ ] 3.3 Реалізувати в `src/main.ts` і `src/styles.css` шар полотна маски `<canvas>` поверх `.viewer-frame` із напівпрозорою червоною заливкою, кастомним курсором (коло за діаметром, квадрат, приціл прямокутника), вільним малюванням мишею та розтягуванням прямокутника (`rect`), відновленням заливки при перемиканні `Mask` або файлів, а також узгодженням пріоритету подій із `Crop`, `Zoom/Pan` і подвійною лупою; перевірити візуально та через `npm run build`.

## 4. Automated Tests & End-to-End Verification

- [ ] 4.1 Додати юніт-тести у `tests/test_pipeline.py` для бінарного payload маски в `studio.process`, `magic_eraser` (успіх із маскою, відмова без маски/з порожньою маскою, `Undo` і збереження версій), `watermark_remover` (авторежим без маски та обмеження маскою) і `tool_supported_formats`; запустити `.venv/bin/python -m unittest tests/test_pipeline.py` (або `pytest`).
- [ ] 4.2 Додати тести у `tests/studio.test.mjs` для табів верхньої панелі керування, кратності лупи `2x/4x/8x`, per-file збереження й очищення маски, утримання маски після обробки, блокування `magic_eraser` без маски та передачі zero-copy `Uint8Array` маски в `studio.process`; запустити `npm test`.
- [ ] 4.3 Виконати фінальну перевірку всього проєкту: `npm run codegen`, `npx tsc --noEmit`, `npm run build`, `jetpack validate app.toml`, а також усі юніт-тести (`tests/test_pipeline.py` та `tests/studio.test.mjs`).
