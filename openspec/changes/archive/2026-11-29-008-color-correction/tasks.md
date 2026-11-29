# Tasks

## 1. Backend Image Pipeline & Worker Contract (`pipeline.py`, `worker.py`)

- [x] 1.1 Додати `"color_correction"` і `"presets"` до `ALL_STUDIO_TOOLS` та списку CPU-інструментів у `process_batch` в `pipeline.py`, і перевірити через `get_tool_supported_formats()`, що обидва інструменти повертають підтримувані формати та виконуються у `_cpu_pool` без захоплення `_gpu_semaphore`.
- [x] 1.2 Реалізувати `_tool_color_correction` у `pipeline.py` зі строгою валідацією діапазонів (`brightness`, `contrast`, `saturation`, `vibrance`, `temperature`, `tint`, `red`, `green`, `blue` у `[-100, 100]`; `sharpness` у `[0, 100]`), фіксованим порядком операцій (`White Balance -> RGB Gains -> Brightness/Contrast -> Saturation/Vibrance -> Unsharp Mask`) і збереженням альфа-каналу; перевірити юніт-тестами на нейтральних, змінених і невалідних параметрах.
- [x] 1.3 Реалізувати `_tool_presets` та декларативну схему 14 пресетів (`sepia`, `monochrome`, `old_photo`, `vintage_film`, `cinematic`, `golden_hour`, `cool_arctic`, `vivid_pop`, `matte_pastel`, `noir`, `bleach_bypass`, `cyberpunk`, `cross_process`, `warm_portrait`) у `pipeline.py` з валідацією `preset_id`, `preset_intensity` (`0..100`), специфічних `preset_options`, детермінованим зерном і збереженням альфа-каналу; перевірити юніт-тестами кожен пресет та інваріант `preset_intensity = 0`.
- [x] 1.4 Оновити `StudioProcessMeta.tool` і `StudioProcessParams` у `worker.py` новими інструментами та параметрами корекції кольору й пресетів, після чого виконати `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts`) та перевірити `npm run typecheck`.

## 2. Shared Live-Preview Color & Preset Engine (`src/color-engine.ts`)

- [x] 2.1 Створити модуль `src/color-engine.ts` із типізованими метаданими, діапазонами та дефолтними значеннями для 10 повзунків `color_correction` і всіх 14 пресетів (включно з їхніми специфічними опціями й підписами), і перевірити компіляцію через `npm run typecheck`.
- [x] 2.2 Реалізувати в `src/color-engine.ts` чисті `Uint8ClampedArray`-функції (`applyColorCorrectionToBuffer`, `applyPresetToBuffer`, `renderLivePreviewImageData`) з математикою, узгодженою з `pipeline.py`, масштабуванням радіуса фільтрів (`previewScale`), детермінованим шумом/зерном і збереженням альфа-каналу; перевірити юніт-тестами у Node.

## 3. Controller State, Preview Lifecycle & Versioning (`src/studio-controller.ts`)

- [x] 3.1 Розширити `StudioTool` типами `'color_correction' | 'presets'`, додати стан контролера (`colorAdjustments`, `selectedPresetId`, `presetIntensity`, `presetOptionsById`, `presetPreviewActive`) та перевірки готовності (`hasColorAdjustments`, `canApplyColorCorrection`, `canApplyPreset`, `canProcessCurrent`, `canProcessAll`), і перевірити поведінку тестами контролера.
- [x] 3.2 Оновити `buildProcessParams()` та post-apply обробку в `src/studio-controller.ts`: після успішного `Apply`/`Process` у `color_correction` скидати всі 10 повзунків у `0`, у `presets` вимикати `presetPreviewActive = false` (із автоматичним увімкненням при виборі пресета чи зміні опцій та ручним перемикачем `togglePresetPreview`) для уникнення подвійного прев'ю, а послідовне застосування пресетів фіксувати як `v001 -> v002`; перевірити тестами у `tests/studio.test.mjs`.

## 4. Toolbar UI, Contextual Options & Live Preview Canvas (`index.html`, `src/styles.css`, `src/main.ts`)

- [x] 4.1 Додати вкладки `Color` (`data-tool="color_correction"`) та `Presets` (`data-tool="presets"`) у `#tool-buttons` в `index.html`, і оновити стилі `.toolbar`, `#tool-options` та `#live-filter-canvas` у `src/styles.css` (адаптивна сітка повзунків, чіпси пресетів, контекстний блок опцій та зняття жорсткого обрізання `max-height: 180px`).
- [x] 4.2 Реалізувати у `src/main.ts` рендеринг панелі `#tool-options` для `Color` (10 повзунків із числовими індикаторами, кнопками `Reset` і `Apply`) та `Presets` (14 кнопок пресетів, повзунок `Intensity`, відображення **виключно** специфічних опцій поточного обраного пресета, перемикач `Preview` і кнопка `Apply`), перевіривши коректне перемикання опцій між пресетами без артефактів.
- [x] 4.3 Інтегрувати `<canvas id="live-filter-canvas">` у `.viewer-frame` у `src/main.ts` поверх `<img>` (під `#mask-canvas`) з кешованим робочим буфером `maxDim = 1280px` і плануванням через `requestAnimationFrame`, перевіривши плавне прев’ю без виклику `studio.process`, сумісність із зумом, мінімапою, маскою та скидання прев’ю після `Apply`.

## 5. Automated Verification & Build Checks

- [x] 5.1 Додати юніт-тести у `tests/test_pipeline.py` для `color_correction` (діапазони, нейтральний пропуск, RGB/яскравість/контраст/різкість, альфа-канал, CPU batch) і `presets` (усі 14 пресетів, специфічні опції, `preset_intensity = 0`, помилки невідомого `preset_id`, послідовне накладання `v001 -> v002` та `Undo`), і переконатися, що `.venv/bin/python -m pytest` проходить без помилок.
- [x] 5.2 Додати тести у `tests/studio.test.mjs` для `src/color-engine.ts` та `StudioController` (блокування нейтрального `Apply`, ізоляція специфічних опцій обраного пресета, скидання подвійного прев’ю після `Apply`, `buildProcessParams()`), і перевірити проходження `npm test`, `npm run typecheck`, `npm run build` та `jetpack validate app.toml`.
