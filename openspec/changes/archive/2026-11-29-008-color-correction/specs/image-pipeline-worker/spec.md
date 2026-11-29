# Spec Delta

## MODIFIED Requirements

### Requirement: Browser-Compatible Preview Delivery and Tool Format Compatibility Matrix
Воркер MUST гарантувати відображення у веб-інтерфейсі будь-якої версії файлу (включно з `.tiff`, `.tif`, `.heic` і `.heif`, які браузер не рендерить напряму в `<img>`) через режим прев'ю `studio.get_image` (`for_download = false`) зі збереженням точних сирих байтів диска для `for_download = true` і `studio.download_zip`, а також повертати у `studio.list_files` мапу `tool_supported_formats` (список підтримуваних вхідних форматів для кожного інструмента включно з `magic_eraser`, `watermark_remover`, `color_correction` і `presets` з урахуванням доступних runtime-кодеків) і відхиляти запуск інструмента на несумісному форматі зрозумілою помилкою з переліком підтримуваних форматів.

#### Scenario: Preview retrieval transcodes non-web-native formats while download returns exact file bytes
- **WHEN** клієнт викликає `studio.get_image` для `.tiff`, `.heic` або `.heif` із `for_download = false` (або без параметра)
- **THEN** воркер повертає браузерно-сумісні байти прев'ю (`image/png` або `image/webp`) з урахуванням EXIF-орієнтації, тоді як при `for_download = true` повертаються точні немодифіковані байти файлу `.tiff`/`.heic`/`.heif` з диска

#### Scenario: File listing reports runtime supported input formats per tool and rejects incompatible tool execution
- **WHEN** клієнт викликає `studio.list_files`
- **THEN** відповідь містить `tool_supported_formats` для кожного інструмента (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`, `magic_eraser`, `watermark_remover`, `color_correction`, `presets`), а при виклику `studio.process` для інструмента з файлом, активний формат якого не входить у `tool_supported_formats[tool]`, воркер повертає `PipelineError` із повідомленням про необхідність попередньої конвертації та переліком підтримуваних форматів

## ADDED Requirements

### Requirement: CPU Color Correction Tool in Image Pipeline
Пайплайн MUST підтримувати інструмент `color_correction`, який виконується на CPU без блокування GPU-семафора (із підтримкою паралельного пакетного запуску в `process_batch`), приймає налаштування тону, кольору, балансу каналів RGB і різкості (`brightness`, `contrast`, `saturation`, `vibrance`, `temperature`, `tint`, `red`, `green`, `blue`, `sharpness`), застосовує їх до поточної активної версії зі збереженням альфа-каналу (якщо присутній) та зберігає результат як нову монотонну версію `v<NNN>.<ext>` із записом в `Undo`.

#### Scenario: Color correction applies RGB, tone, and sharpness adjustments non-destructively
- **WHEN** клієнт викликає `studio.process` із `tool = "color_correction"` і параметрами налаштування (`brightness`, `contrast`, `saturation`, `vibrance`, `temperature`, `tint`, `red`, `green`, `blue`, `sharpness`)
- **THEN** воркер обробляє активну версію файлу на CPU без захоплення `_gpu_semaphore`, зберігає альфа-канал за наявності, записує нову версію `v<NNN>` у `output/<stem>/`, встановлює її активною версією та додає дію до `Undo`

#### Scenario: Color correction validates numeric bounds and rejects out-of-range or unknown values
- **WHEN** клієнт передає нечислові або позадіапазонні значення параметрів (наприклад `brightness = 500` або `sharpness = -50`) у `color_correction`
- **THEN** воркер відхиляє запит із `PipelineError` / `system.error` без створення нового файлу версії

### Requirement: Curated Photo Presets Tool With Intensity and Specific Options
Пайплайн MUST підтримувати інструмент `presets`, який виконується на CPU без блокування GPU-семафора (із підтримкою паралельного пакетного запуску в `process_batch`), реалізує 14 іменованих пресетів (`sepia`, `monochrome`, `old_photo`, `vintage_film`, `cinematic`, `golden_hour`, `cool_arctic`, `vivid_pop`, `matte_pastel`, `noir`, `bleach_bypass`, `cyberpunk`, `cross_process`, `warm_portrait`) із параметром інтенсивності `preset_intensity` (`0..100`) та специфічними опціями конкретного пресета (`preset_options`), зберігає альфа-канал за наявності та фіксує кожне застосування як окрему нову монотонну версію `v<NNN>.<ext>` із записом в `Undo`.

#### Scenario: Preset tool transforms active image according to preset_id, intensity, and specific options
- **WHEN** клієнт викликає `studio.process` із `tool = "presets"`, валідним `preset_id` (наприклад `"sepia"` або `"old_photo"`), `preset_intensity` у межах `0..100` та `preset_options` для цього пресета
- **THEN** воркер обчислює стилізоване зображення пропорційно `preset_intensity` та переданим `preset_options` (при `preset_intensity = 0` зображення не спотворюється), зберігає результат як нову активну версію `v<NNN>` і додає запис у `Undo`

#### Scenario: Sequential preset applications chain over previous output versions
- **WHEN** користувач послідовно викликає `studio.process` із `tool = "presets"` для пресета A, а потім без зміни активної версії викликає `studio.process` для пресета B
- **THEN** перше застосування створює `v001` на базі оригіналу, друге застосування бере `v001` за вхідну основу і створює `v002`, обидві версії зберігаються в `output/<stem>/`, і кожна доступна для `Undo` або вибору у списку версій

#### Scenario: Unknown preset_id or invalid preset_intensity is rejected
- **WHEN** клієнт викликає `studio.process` із `tool = "presets"` та невідомим `preset_id` (або без `preset_id`, або з `preset_intensity` поза `[0..100]`)
- **THEN** воркер відхиляє запит із `PipelineError` / `system.error` без створення нового файлу версії
