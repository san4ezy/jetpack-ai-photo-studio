# Spec Delta

## MODIFIED Requirements

### Requirement: Zero-Copy Binary Opcodes and Streaming Progress
Усі бінарні дані (завантаження файлів через Drag&Drop, отримання оригіналів/результатів для перегляду, передача бінарної маски в `studio.process`, прогрес обробки та ZIP-архів) MUST передаватися через `Uint8Array` / `memoryview` без base64 або JSON-серіалізації байтів усередині метаданих.

#### Scenario: Upload and inspect images via MsgPack metadata plus raw bytes
- **WHEN** фронтенд надсилає `studio.upload_files` з MsgPack-метаданими `{ filename, overwrite }` та бінарним payload `Uint8Array`
- **THEN** воркер декодує MsgPack-заголовок, читає сирі байти через `memoryview(frame.payload)[offset:]`, валідує зображення через `Pillow` і зберігає оригінал у `working_dir`

#### Scenario: Process opcode accepts optional zero-copy binary mask alongside MsgPack metadata
- **WHEN** фронтенд надсилає `studio.process` із MsgPack-метаданими (`has_mask = true`) та бінарним PNG payload маски `Uint8Array`
- **THEN** воркер декодує метадані та читає сирі байти маски через `memoryview` без base64-конвертації, декодує маску та застосовує її як робочу область відповідного інструмента

#### Scenario: Processing emits per-item and overall streaming progress
- **WHEN** викликається `studio.process` для одного або кількох файлів
- **THEN** воркер надсилає потокові фрейми `studio.process.progress` (`job_id`, `filename`, `index`, `total`, `percent`, `stage`) та завершальний фрейм відповіді зі списком оновлених статусів файлів

### Requirement: Browser-Compatible Preview Delivery and Tool Format Compatibility Matrix
Воркер MUST гарантувати відображення у веб-інтерфейсі будь-якої версії файлу (включно з `.tiff`, `.tif`, `.heic` і `.heif`, які браузер не рендерить напряму в `<img>`) через режим прев'ю `studio.get_image` (`for_download = false`) зі збереженням точних сирих байтів диска для `for_download = true` і `studio.download_zip`, а також повертати у `studio.list_files` мапу `tool_supported_formats` (список підтримуваних вхідних форматів для кожного інструмента включно з `magic_eraser` і `watermark_remover` з урахуванням доступних runtime-кодеків) і відхиляти запуск інструмента на несумісному форматі зрозумілою помилкою з переліком підтримуваних форматів.

#### Scenario: Preview retrieval transcodes non-web-native formats while download returns exact file bytes
- **WHEN** клієнт викликає `studio.get_image` для `.tiff`, `.heic` або `.heif` із `for_download = false` (або без параметра)
- **THEN** воркер повертає браузерно-сумісні байти прев'ю (`image/png` або `image/webp`) з урахуванням EXIF-орієнтації, тоді як при `for_download = true` повертаються точні немодифіковані байти файлу `.tiff`/`.heic`/`.heif` з диска

#### Scenario: File listing reports runtime supported input formats per tool and rejects incompatible tool execution
- **WHEN** клієнт викликає `studio.list_files`
- **THEN** відповідь містить `tool_supported_formats` для кожного інструмента (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`, `magic_eraser`, `watermark_remover`), а при виклику `studio.process` для інструмента з файлом, активний формат якого не входить у `tool_supported_formats[tool]`, воркер повертає `PipelineError` із повідомленням про необхідність попередньої конвертації та переліком підтримуваних форматів

## ADDED Requirements

### Requirement: Mask-Aware Inpainting Tools (Magic Eraser and Watermark Remover)
Пайплайн MUST підтримувати інструменти `magic_eraser` та `watermark_remover`, які обробляють поточну активну версію зображення з використанням локального AI inpainting (модель LaMa, завантажувана та кешована в `model_cache` без зовнішніх API) під захистом GPU-семафора (`Semaphore(1)`), приймають опціональну бінарну маску (яку масштабують до розмірів вхідного зображення і трактують як робочу зону для пікселів із ненульовою інтенсивністю) та фіксують результат як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/` із записом в `Undo`.

#### Scenario: Magic Eraser removes objects strictly under the provided mask
- **WHEN** клієнт викликає `studio.process` із `tool = "magic_eraser"` та непорожньою бінарною маскою для активної версії зображення
- **THEN** воркер декодує маску, узгоджує її розміри з активною версією зображення, виконує локальний inpainting лише в межах маскованої області (зі збереженням пікселів поза маскою та альфа-каналу за наявності) і створює нову активну версію файлу

#### Scenario: Magic Eraser rejects requests without a non-empty mask
- **WHEN** клієнт викликає `studio.process` із `tool = "magic_eraser"` без маски або з повністю порожньою (нульовою) маскою
- **THEN** воркер відхиляє запит із `PipelineError` / `system.error` без створення нового файлу версії

#### Scenario: Watermark Remover auto-detects and removes watermarks when no mask is provided
- **WHEN** клієнт викликає `studio.process` із `tool = "watermark_remover"` без маски
- **THEN** воркер запускає локальний автоматичний детектор водяних знаків на зображенні для формування маски підозрілих водяних знаків, виконує локальний inpainting виявлених областей (або без спотворення решти кадру) та зберігає нову активну версію файлу

#### Scenario: Watermark Remover restricts detection and removal to the user mask when provided
- **WHEN** клієнт викликає `studio.process` із `tool = "watermark_remover"` та переданою непорожньою маскою
- **THEN** воркер обмежує обробку/видалення водяних знаків виключно зоною переданої маски (без зміни областей поза маскою) та зберігає результат як нову активну версію файлу
