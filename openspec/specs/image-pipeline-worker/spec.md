# image-pipeline-worker Specification

## Purpose
Визначає бекенд-конвеєр воркера `worker.py` і `pipeline.py`: недеструктивну роботу з файлами в `JETPACK_APP_HOME` та `output/`, ланцюжкову обробку результатів, zero-copy бінарний протокол обміну, конкурентний GPU/CPU-інференс і пакетне завантаження у ZIP.

## Requirements

### Requirement: Non-Destructive File Storage and Processing Chaining
The worker MUST anchor internal project files, `output/` versioned subfolders, metadata, and scratch state inside `client.app_home` (`JETPACK_APP_HOME`) rather than `JETPACK_VOL_PROJECT_DIR` or ad-hoc host folder selectors, keep originals immutable in the root of `app_home`, store processed results in `<app_home>/output/<stem>/<stem>-v<NNN>.<ext>` using a monotonic counter (`001`, `002`, `003`, ...), chain from the selected active version, and keep `[volumes.<name>]` reserved solely for explicit user-selected photo input/output folders.

#### Scenario: Worker resolves isolated storage from client.app_home
- **WHEN** `worker.py` initializes `PhotoStudioWorker` with a connected `JetPackClient`
- **THEN** `working_dir` resolves from `client.app_home` (`JETPACK_APP_HOME`) and AI model caches resolve from `JETPACK_MODEL_CACHE_DIR` (`HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `spandrel`, `lama`), without reading `JETPACK_VOL_PROJECT_DIR` or writing to `~/.cache/huggingface` or `/tmp`

#### Scenario: Sequential tool chaining preserves original and updates output
- **WHEN** користувач обробляє файл `my-image-1.jpg` інструментом `remove_bg`, а потім застосовує `blur_bg` або `resize`
- **THEN** оригінальний `my-image-1.jpg` у робочій директорії залишається незмінним, перша операція створює `<working_dir>/output/my-image-1/my-image-1-v001.png`, а друга бере на вхід `my-image-1-v001.png` і створює `<working_dir>/output/my-image-1/my-image-1-v002.<ext>`, оновлюючи активний вихідний результат і зберігаючи `v001` на диску

#### Scenario: Switching output format replaces stale output for the same stem
- **WHEN** для `photo.png` активним результатом є `<working_dir>/output/photo/photo-v001.png`, а наступна операція записується з `output_format = "webp"`
- **THEN** воркер створює `<working_dir>/output/photo/photo-v002.webp`, перемикає активний вихідний результат із `v001` (`png`) на `v002` (`webp`) і водночас зберігає попередню версію `photo-v001.png` в історії версій

#### Scenario: Processing from an earlier version or original appends next monotonic version without overwriting sibling versions
- **WHEN** для `my-image-1.jpg` існують версії `v001`, `v002` і `v003`, а користувач обирає активною версією `v001` (або `original`) і запускає нову операцію обробки
- **THEN** воркер бере на вхід обрану версію, створює новий файл `my-image-1-v004.<ext>`, встановлює `v004` новою активною версією та залишає `v001`, `v002` і `v003` недоторканими

#### Scenario: Version counter remains monotonic after intermediate version deletion
- **WHEN** для `my-image-1.jpg` існують `v001`, `v002` і `v003`, користувач видаляє `v002`, а потім виконує нову обробку
- **THEN** воркер створює `my-image-1-v004.<ext>` (не перевикористовуючи видалений номер `v002` і не перезаписуючи `v003`)

#### Scenario: Restore removes processed files without touching originals
- **WHEN** викликається `studio.restore` для одного файлу або з прапором `restore_all = true`
- **THEN** усі проміжні версії та підпапка `<working_dir>/output/<stem>/` (або всі підпапки в `output/`) видаляються, `version_count` стає `1`, `is_processed` стає `false`, а файли-оригінали залишаються недоторканими

### Requirement: Strict Image Filtering and Path Traversal Protection
Сканер робочої директорії MUST повертати лише підтримувані формати зображень (`.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.tiff`, `.tif`, `.gif`, `.ico`, `.bmp`, `.heic`, `.heif`), ігноруючи `output/`, приховані файли та інші типи, а всі файлові операції MUST блокувати вихід за межі `working_dir`.

#### Scenario: Directory scanner ignores output directory, hidden files, and non-images
- **WHEN** у `working_dir` містяться `photo.jpg`, `.DS_Store`, `notes.txt`, `output/photo.png` і підпапка `tmp/`
- **THEN** `studio.list_files` повертає лише запис для `photo.jpg` із `is_processed = true`

#### Scenario: Directory scanner and upload accept expanded formats including AVIF, TIFF, GIF, ICO, BMP, HEIC, and HEIF
- **WHEN** у `working_dir` завантажуються або зберігаються валідні зображення у форматах `.avif`, `.tiff`, `.tif`, `.gif`, `.ico`, `.bmp`, `.heic` або `.heif`
- **THEN** `studio.upload_files` і `studio.list_files` коректно розпізнають їх, витягують розміри, MIME-тип, DPI/колірний режим та генерують мініатюри без помилок

#### Scenario: Malicious filenames cannot escape working directory
- **WHEN** запит містить ім'я файлу на кшталт `../../secret.png` або абсолютний шлях
- **THEN** воркер нормалізує/відхиляє шлях і повертає `system.error` без доступу до файлової системи поза `working_dir`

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

### Requirement: Six Image Processing Tools and Format Control
Пайплайн MUST підтримувати інструменти `upscale` (`scale: 2 | 4`), `enhance`, `remove_bg` (`bg_mode: "transparent" | "color"`, `bg_color`), `blur_bg` (`level: 1..100`), `crop` (`crop_mode: "keep_aspect" | "ratio" | "custom"`, `crop_x`, `crop_y`, `crop_w`, `crop_h`, `width`, `height`), `resize` (`width`, `height`, `keep_aspect`, `fit_mode`) і `convert` (пряме перекодування поточної активної версії без AI- або геометричних трансформацій) із вибором вихідного формату `png | jpg | webp | avif | tiff | gif | ico | bmp | heic | heif` (або `auto` для всіх інструментів, окрім `convert`), та коректно працювати з вхідними зображеннями всіх підтримуваних форматів і колірних режимів (`RGB`, `RGBA`, `L`, `LA`, `P`, `PA`, `1`, `CMYK`).

#### Scenario: Transparent background forces PNG when source or selection lacks alpha
- **WHEN** виконується `remove_bg` із `bg_mode = "transparent"` без явного формату з підтримкою альфа-каналу (наприклад, оригінал `.jpg` або `.bmp`)
- **THEN** результат кодується у `png` зі збереженням прозорості (а якщо джерело вже має альфа-підтримуваний формат на кшталт `webp`, `avif`, `tiff`, `gif`, `ico`, `heic`, `heif`, допускається його збереження або `png`)

#### Scenario: GPU inference concurrency is bounded while CPU crop and resize scale
- **WHEN** паралельно надходять задачі обробки або клієнт опитує список файлів під час інференсу
- **THEN** GPU/ONNX-задачі (`upscale`, `enhance`, `remove_bg`, `blur_bg`) обмежуються семафором (`Semaphore(1)`), `crop`, `resize` і `convert` виконуються на CPU без захоплення GPU-семафора, а основний IPC-цикл лишається чутливим до `app.ping` та `studio.list_files`

#### Scenario: All processing tools normalize palette and legacy image modes from new formats
- **WHEN** будь-який інструмент (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`) обробляє зображення у форматі `.avif`, `.tiff`, `.gif`, `.ico`, `.bmp`, `.heic` або `.heif` (зокрема з режимом `P` із прозорістю, `LA`, `1` чи `CMYK`)
- **THEN** пайплайн нормалізує вхідний кадр перед виконанням інструмента без падінь на каналах або режимах кольору та формує нову версію файлу

#### Scenario: Saving as ICO enforces 256px maximum icon bounds while preserving aspect ratio
- **WHEN** зображення розміром понад `256×256` зберігається або конвертується у формат `ico`
- **THEN** воркер пропорційно зменшує кадр так, щоб обидві сторони не перевищували `256px`, і записує валідний `.ico` файл

#### Scenario: Direct format conversion saves active version in target format without transformation
- **WHEN** клієнт викликає `studio.process` із `tool = "convert"` та явним `output_format` (`png`, `jpg`, `webp`, `avif`, `tiff`, `gif`, `ico`, `bmp`, `heic` або `heif`)
- **THEN** воркер читає поточну активну робочу версію файлу (`original` або `vNNN`) з урахуванням EXIF-орієнтації, не змінює піксельні розміри (крім обмеження `<= 256×256` для `.ico`) чи вміст зображення, зберігає файл у вибраному форматі як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/`, встановлює її активною версією та додає запис у стек `studio.undo`

#### Scenario: Direct format conversion rejects auto output format
- **WHEN** клієнт викликає `studio.process` із `tool = "convert"` та `output_format = "auto"` (або без явного формату)
- **THEN** воркер відхиляє операцію з `PipelineError` / `system.error` без створення нового файлу версії

#### Scenario: Direct format conversion from transparent image to JPG or BMP composites alpha over white
- **WHEN** клієнт викликає `studio.process` із `tool = "convert"` та `output_format = "jpg"` або `"bmp"` для активної версії з альфа-каналом
- **THEN** воркер композитує прозорі області на білий RGB-фон та зберігає коректний `.jpg` або `.bmp` файл нової версії

### Requirement: Batch ZIP Export from Output Directory
Опкод `studio.download_zip` MUST рекурсивно архівувати всі проміжні оброблені версії з усіх підпапок `<working_dir>/output/<stem>/<stem>-v<NNN>.<ext>` у `.zip` зі збереженням структури папок `<stem>/<stem>-v<NNN>.<ext>` і повертати бінарний payload напряму.

#### Scenario: Download ZIP packages all processed images
- **WHEN** у `output/` містяться `my-image-1/my-image-1-v001.jpg`, `my-image-1/my-image-1-v002.png` і `hero/hero-v001.webp`, та клієнт викликає `studio.download_zip`
- **THEN** воркер формує валідний ZIP-архів із записами `my-image-1/my-image-1-v001.jpg`, `my-image-1/my-image-1-v002.png` та `hero/hero-v001.webp` (`file_count = 3`) і повертає його байти бінарним фреймом

### Requirement: Rich Image Metadata Extraction for File Inspection
Воркер MUST витягувати з файлів зображень у робочій директорії та `output/` додаткові технічні метадані (DPI по осях X/Y, колірний режим зображення та джерело файлу) і повертати їх у структурі `StudioFileEntry` для відображення в інспекторі деталей файлу.

#### Scenario: File listing and processing include DPI, color mode, and source metadata
- **WHEN** клієнт викликає `studio.list_files`, `studio.upload_files` або `studio.process`
- **THEN** кожен `StudioFileEntry` містить `dpi_x`, `dpi_y` (якщо присутні у метаданих зображення), `color_mode`, `source` (`"workspace"` для файлів у корені робочої директорії), а для оброблених файлів також `output_dpi_x`, `output_dpi_y` та `output_color_mode`

### Requirement: Open Workspace Folder in Host File Manager
Воркер MUST надавати опкод `studio.open_folder`, який намагається відкрити робочу директорію файлів проєкту (`working_dir`) у системному файловому менеджері користувача та безпечно повертає `StudioOpenFolderResult` (`opened`, `path`, `message`), дозволяючи клієнту показати або скопіювати шлях у буфер обміну, якщо системний sandbox обмежує прямий запуск.

#### Scenario: Worker opens working directory via OS file manager
- **WHEN** клієнт викликає `studio.open_folder`
- **THEN** воркер запускає системну команду відкриття директорії (`open` на macOS, `os.startfile` на Windows або `xdg-open` на Linux) для `working_dir` або безпечно повертає `opened = false` зі шляхом `working_dir`, якщо запуск заблокований

### Requirement: Dedicated Pixel Crop Tool and Stretch/Proportional Resize Tool
Інструмент `crop` MUST вирізати пікселі в межах вказаної прямокутної області (`crop_x`, `crop_y`, `crop_w`, `crop_h` у діапазоні `[0..1]`) або пакетно центрованого кадрування (`crop_mode: "keep_aspect" | "ratio" | "custom"`) без будь-якого масштабування чи спотворення, повертаючи фактичний розмір вирізаної області; тоді як інструмент `resize` MUST підтримувати пропорційну зміну розміру (`keep_aspect = true`, `fit_mode = "contain"`) та незалежну довільну зміну обох сторін (`keep_aspect = false`, `fit_mode = "stretch"`).

#### Scenario: Crop tool cuts exact region without scaling or distortion
- **WHEN** клієнт викликає `studio.process` із `tool = "crop"` та `crop_x`, `crop_y`, `crop_w`, `crop_h` (наприклад, квадрат `540×540` на зображенні `1080×540`)
- **THEN** воркер вирізає лише пікселі всередині рамки (`image.crop`) без масштабування і зберігає результат фактичного розміру (`540×540`)

#### Scenario: Batch crop applies ratio or custom bounds per image without scaling
- **WHEN** клієнт викликає `studio.process` із `tool = "crop"` без `crop_x`/`crop_y`/`crop_w`/`crop_h` для пакетної обробки
- **THEN** у режимі `crop_mode = "ratio"` воркер центровано обрізає кожне зображення під максимальний розмір заданого співвідношення сторін (`width / height`), а у `crop_mode = "custom"` — центровано обрізає в межах `min(src_w, width) × min(src_h, height)` без масштабування

#### Scenario: Resize tool distinguishes Keep aspect (contain) from Custom (stretch)
- **WHEN** клієнт викликає `studio.process` із `tool = "resize"`
- **THEN** при `keep_aspect = true` (`fit_mode = "contain"`) зображення масштабується пропорційно без спотворення, а при `keep_aspect = false` (`fit_mode = "stretch"`) зображення точно масштабується до `width × height` (включно з навмисним розтягуванням/стисненням)

### Requirement: Infinite Version Listing, Retrieval, Deletion, and Active Base Selection
Воркер MUST повертати повний список версій для кожного файлу (від `original` та всіх `vNNN` у `output/<stem>/`) із зазначенням поточної активної робочої версії, підтримувати завантаження байтів і прев'ю будь-якої конкретної версії через `studio.get_image`, перемикання активної версії без видалення історії та видалення будь-якої довільної проміжної версії.

#### Scenario: File listing includes all intermediate versions and persisted active version
- **WHEN** у `output/my-image-1/` збережено `my-image-1-v001.jpg` та `my-image-1-v002.png` і активною версією обрано `v001`
- **THEN** `studio.list_files` повертає для `my-image-1.jpg` список `versions` з усіх наявних версій (`original`, `v001`, `v002`) з їхніми розмірами, форматом, обсягом та технічними метаданими, `active_version_id = "v001"`, а також актуальний стан `is_processed` і розміри активної версії

#### Scenario: Get image retrieves specific version or active version bytes
- **WHEN** клієнт викликає `studio.get_image` із параметром `version_id` (наприклад `"v001"`) або без нього
- **THEN** воркер повертає бінарні байти запитаної версії (або поточної активної обробленої версії, якщо `version_id` не вказано) разом з оригіналом у єдиному zero-copy фреймі

#### Scenario: Selecting active version persists across list refreshes without deleting other versions
- **WHEN** клієнт викликає опкод вибору активної версії (`studio.select_version`) з `version_id = "original"` або `"v001"`
- **THEN** воркер оновлює активну версію для файлу без видалення жодних файлів у `output/<stem>/` і повертає оновлений запис файлу

#### Scenario: Deleting an intermediate version removes only that file and updates active pointer safely
- **WHEN** клієнт викликає видалення версії (`studio.delete_version`) для `v002`, коли існують `v001`, `v002` і `v003`
- **THEN** воркер видаляє лише файл `my-image-1-v002.<ext>`, а якщо видалена версія була активною — перемикає активну версію на найближчу попередню/останню наявну версію (або на `original`, якщо інших оброблених версій не залишилося, видаляючи порожню папку `output/<stem>/`)

#### Scenario: Deleting the base original version is rejected
- **WHEN** клієнт намагається видалити версію `original` через `studio.delete_version`
- **THEN** воркер відхиляє запит з `system.error` та залишає оригінал недоторканим

### Requirement: Undo Last Processing Action With Physical File Cleanup
Воркер MUST підтримувати багатокроковий стек `Undo` (`studio.undo`) для виконаних операцій обробки (`studio.process`) та генерації (`studio.generate`), який повертає клієнту метадані верхньої доступної дії (`last_undo_tool`, `last_undo_filenames`) у відповідях стану, підтримує опціональну інструментно-орієнтовану перевірку (`tool`, `filename`) у `studio.undo` (відхиляючи запит, якщо верхня дія стека не відповідає вказаному інструменту чи файлу), та при скасуванні фізично видаляє з диска всі створені цією дією версійні файли (як для одного файлу, так і для всього пакета `Process All`) або згенерований кореневий файл `original` (разом із порожньою папкою `output/<stem>/`, якщо вона існує) й відновлює попередні активні версії відповідних файлів.

#### Scenario: Undo metadata exposes last action tool and affected files for per-tool Reset gating
- **WHEN** користувач виконує `studio.process`, `studio.generate`, `studio.list_files`, `studio.select_version`, `studio.delete_version`, `studio.restore` або `studio.undo`
- **THEN** відповідь містить `can_undo` разом із `last_undo_tool` і `last_undo_filenames` (або порожні значення, якщо стек порожній), що дозволяє клієнту точно визначити, чи відповідає остання застосована версія активного файлу поточному відкритому інструменту

#### Scenario: Tool-scoped undo reverts only when latest action matches the requested tool
- **WHEN** клієнт викликає `studio.undo` з параметром `tool` (та опціонально `filename`), і верхня дія стека `Undo` була створена цим самим `tool` (і зачіпає вказаний `filename`, якщо переданий)
- **THEN** воркер фізично видаляє створені цією дією версійні або згенеровані файли, відновлює попередні активні версії та повертає оновлений стан; якщо верхня дія належить іншому інструменту або іншому файлу, воркер відхиляє операцію локалізованою помилкою без зміни файлів на диску

#### Scenario: Undo after single-file processing deletes the created version file and restores prior active version
- **WHEN** користувач виконав `studio.process` для `my-image-1.jpg` (активна була `v001`, створилась `v002`) і викликає `studio.undo`
- **THEN** воркер фізично видаляє `output/my-image-1/my-image-1-v002.<ext>`, відновлює `active_version_id = "v001"` і повертає оновлений список/стан файлів без залишкових файлів на диску

#### Scenario: Undo after batch Process All deletes all versions created in that batch
- **WHEN** користувач виконав `studio.process` для `a.jpg` та `b.png` в одному пакетному запуску (створились `a-v001.jpg` і `b-v002.png`) і викликає `studio.undo`
- **THEN** воркер видаляє обидва створені файли (`a-v001.jpg` і `b-v002.png`), видаляє порожню папку `output/a/` за відсутності інших версій, відновлює попередні активні версії обох файлів та підтримує подальший виклик `studio.undo` для попередньої дії в стеку

#### Scenario: Undo after Image Generation deletes the generated root original file
- **WHEN** користувач виконав `studio.generate`, створивши файл `gen-...png` у корені `working_dir`, і викликає `studio.undo` (доки поверх нього немає нескасованих похідних версій, або після їх скасування)
- **THEN** воркер фізично видаляє згенерований кореневий файл із `working_dir`, очищає запис зі списку файлів та повертає оновлений стан робочої директорії

### Requirement: Browser-Compatible Preview Delivery and Tool Format Compatibility Matrix
Воркер MUST гарантувати відображення у веб-інтерфейсі будь-якої версії файлу (включно з `.tiff`, `.tif`, `.heic` і `.heif`, які браузер не рендерить напряму в `<img>`) через режим прев'ю `studio.get_image` (`for_download = false`) зі збереженням точних сирих байтів диска для `for_download = true` і `studio.download_zip`, а також повертати у `studio.list_files` мапу `tool_supported_formats` (список підтримуваних вхідних форматів для кожного інструмента включно з `magic_eraser`, `watermark_remover`, `color_correction`, `presets`, `ai_edit` і `image_extend` з урахуванням доступних runtime-кодеків) і відхиляти запуск інструмента на несумісному форматі зрозумілою помилкою з переліком підтримуваних форматів.

#### Scenario: Preview retrieval transcodes non-web-native formats while download returns exact file bytes
- **WHEN** клієнт викликає `studio.get_image` для `.tiff`, `.heic` або `.heif` із `for_download = false` (або без параметра)
- **THEN** воркер повертає браузерно-сумісні байти прев'ю (`image/png` або `image/webp`) з урахуванням EXIF-орієнтації, тоді як при `for_download = true` повертаються точні немодифіковані байти файлу `.tiff`/`.heic`/`.heif` з диска

#### Scenario: File listing reports runtime supported input formats per tool and rejects incompatible tool execution
- **WHEN** клієнт викликає `studio.list_files`
- **THEN** відповідь містить `tool_supported_formats` для кожного інструмента (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`, `magic_eraser`, `watermark_remover`, `color_correction`, `presets`, `ai_edit`, `image_extend`), а при виклику `studio.process` для інструмента з файлом, активний формат якого не входить у `tool_supported_formats[tool]`, воркер повертає `PipelineError` із повідомленням про необхідність попередньої конвертації та переліком підтримуваних форматів

### Requirement: Mask-Aware Inpainting Tools (Magic Eraser and Watermark Remover)
Пайплайн MUST підтримувати інструменти `magic_eraser` та `watermark_remover`, які обробляють поточну активну версію зображення з використанням локального AI inpainting (модель LaMa, завантажувана та кешована в `model_cache` без зовнішніх API) під захистом GPU-семафора (`Semaphore(1)`), приймають опціональну бінарну маску (яку масштабують до розмірів вхідного зображення і трактують як єдину маску робочої зони для всіх пікселів із ненульовою інтенсивністю, незалежно від того, чи утворює маска одну суцільну область, чи кілька розірваних неперетинних компонент) та фіксують результат як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/` із записом в `Undo`.

#### Scenario: Magic Eraser removes objects strictly under the provided mask
- **WHEN** клієнт викликає `studio.process` із `tool = "magic_eraser"` та непорожньою бінарною маскою (суцільною або складеною з кількох розірваних компонент) для активної версії зображення
- **THEN** воркер декодує маску, узгоджує її розміри з активною версією зображення, виконує локальний inpainting по всій зафарбованій площі включно з усіма розірваними компонентами (зі збереженням роздільної здатності при далеких компонентах та збереженням пікселів поза маскою й альфа-каналу за наявності) і створює нову активну версію файлу

#### Scenario: Magic Eraser rejects requests without a non-empty mask
- **WHEN** клієнт викликає `studio.process` із `tool = "magic_eraser"` без маски або з повністю порожньою (нульовою) маскою
- **THEN** воркер відхиляє запит із `PipelineError` / `system.error` без створення нового файлу версії

#### Scenario: Watermark Remover auto-detects and removes watermarks when no mask is provided
- **WHEN** клієнт викликає `studio.process` із `tool = "watermark_remover"` без маски
- **THEN** воркер запускає локальний автоматичний детектор водяних знаків на зображенні для формування маски підозрілих водяних знаків, виконує локальний inpainting виявлених областей (без спотворення решти кадру) та зберігає нову активну версію файлу

#### Scenario: Watermark Remover restricts detection and removal to the user mask when provided
- **WHEN** клієнт викликає `studio.process` із `tool = "watermark_remover"` та переданою непорожньою маскою (однією суцільною або кількома розірваними областями різної яскравості/контрасту)
- **THEN** воркер виконує аналіз і видалення водяних знаків окремо для кожної зв'язаної компоненти в межах переданої маски (щоб одна область не пригнічувала детекцію іншої), не змінює області поза маскою та зберігає результат як нову активну версію файлу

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

### Requirement: Localized Worker Messages and Strict Opcode Codegen
User-facing error messages (`PipelineError`, `system.error`) and status/notification strings emitted by `worker.py` and `pipeline.py` MUST respect `client.language` (`JETPACK_LANG`, supporting `en` and `uk` with automatic `'en'` fallback), and all worker `@opcode` handlers and Pydantic schemas MUST generate a valid `src/jetpack-env.d.ts` under `jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`.

#### Scenario: Worker formats user-facing errors in active locale
- **WHEN** `JETPACK_LANG` is `"uk"` vs `"en"` (or an unsupported tag) and a `PipelineError` or invalid opcode error occurs
- **THEN** `worker.py` / `pipeline.py` formats the user-facing error message in Ukrainian when `client.language == "uk"` and falls back to English otherwise, while keeping machine-readable progress `stage` identifiers stable for frontend localization

#### Scenario: Strict codegen verifies all studio opcodes
- **WHEN** `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`) runs
- **THEN** all `studio.*` request/response/stream opcodes and Pydantic contracts are emitted with zero warnings or empty-discovery failures

### Requirement: Cross-Platform Model Cache and Temp Containment
The worker MUST validate and confine all AI model cache, JIT cache, XDG, and temporary directories (`U2NET_HOME`, `REMBG_HOME`, `HF_HOME`, `TORCH_HOME`, `NUMBA_CACHE_DIR`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `TMPDIR`, `TEMP`, `TMP`, and `tempfile.tempdir`) inside `$JETPACK_MODEL_CACHE_DIR` (or `$JETPACK_APP_HOME/.model_cache` when `JETPACK_MODEL_CACHE_DIR` is unset), preserving daemon-provided cache paths already rooted inside `$JETPACK_MODEL_CACHE_DIR` or `$JETPACK_APP_HOME` while overriding any stray paths pointing to blocked user-home or system locations across launches on Windows (`AppContainer`), macOS (`Seatbelt`), and Linux (`bwrap`).

#### Scenario: Pre-seeded daemon cache paths inside JETPACK_MODEL_CACHE_DIR persist across launches
- **WHEN** `jetpack-daemon` launches the worker with `JETPACK_MODEL_CACHE_DIR` set and pre-populates `U2NET_HOME`, `HF_HOME`, or `TORCH_HOME` inside `$JETPACK_MODEL_CACHE_DIR` (for example `$JETPACK_MODEL_CACHE_DIR/models/u2net`)
- **THEN** `configure_model_cache` preserves those paths inside `$JETPACK_MODEL_CACHE_DIR` across relaunches without resetting them or triggering redundant downloads

#### Scenario: Stray host environment variables outside sandbox roots are overridden
- **WHEN** `HF_HOME`, `TORCH_HOME`, `U2NET_HOME`, `XDG_CACHE_HOME`, or `XDG_DATA_HOME` is inherited pointing outside `$JETPACK_MODEL_CACHE_DIR` and `$JETPACK_APP_HOME` (such as `~/.cache` or a system temp folder)
- **THEN** `configure_model_cache` redirects those variables to subdirectories inside `$JETPACK_MODEL_CACHE_DIR` (or `$JETPACK_APP_HOME/.model_cache`) and creates the directories before lazy model libraries (`rembg`/`pooch`, `spandrel`, `torch`, `numba`) are imported or executed

### Requirement: Generative Image Creation Opcode (studio.generate)
Воркер MUST надавати типізований опкод `studio.generate` (`StudioGenerateMeta` -> `StudioGenerateResult`), який приймає непорожній `prompt`, `model_id` (одна з 2 підтримуваних локальних моделей генерації, наприклад `sd_turbo` або `sd_15`), `width`, `height`, `output_format` і опціональний `job_id`, транслює прогрес через `studio.process.progress`, генерує зображення під захистом GPU-семафора (`Semaphore(1)`), зберігає результат безпосередньо в корені `working_dir` із унікальним безпечним ім'ям файлу на рівні інших оригінальних файлів (граючи роль `original` із `version_count = 1`, `active_version_id = "original"`), додає дію в стек `Undo` та повертає `StudioFileEntry` створеного файлу.

#### Scenario: Generating an image creates a root-level original file with standard version structure
- **WHEN** клієнт викликає `studio.generate` із валідним `prompt`, `model_id`, позитивними `width` і `height` та `output_format = "auto"` (або явним форматом)
- **THEN** воркер генерує зображення точного розміру `width × height`, зберігає його у корені `working_dir` (наприклад `gen-<slug>-<id>.png`), повертає `StudioGenerateResult` із `file` (`is_processed = false`, `version_count = 1`, `active_version_id = "original"`) і дозволяє подальшу обробку цього файлу з версіями у `output/<stem>/`

#### Scenario: Generate rejects empty prompt, unknown model_id, or invalid dimensions
- **WHEN** клієнт викликає `studio.generate` із порожнім `prompt`, невідомим `model_id` або непозитивними/позамежними `width` чи `height`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення файлу на диску

### Requirement: Prompt-Guided AI Mask Edit Tool (ai_edit)
Пайплайн MUST підтримувати інструмент `ai_edit` у `studio.process`, який приймає непорожню бінарну маску (через zero-copy payload `has_mask = true`, у тому числі з кількома розірваними зафарбованими областями), непорожній `prompt` і `model_id` (одна з 2 підтримуваних локальних моделей inpainting, наприклад `sd_15_inpaint` або `dreamshaper_8_inpaint`), виконує локальний prompt-guided inpainting під захистом `_gpu_semaphore`, строго зберігає пікселі поза маскою (та альфа-канал джерела за наявності) й записує результат як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/` із записом у `Undo`.

#### Scenario: AI Mask Edit modifies strictly the masked region according to prompt and model
- **WHEN** клієнт викликає `studio.process` із `tool = "ai_edit"`, непорожньою бінарною маскою (однією областю або кількома розірваними областями), непорожнім `prompt` та валідним `model_id`
- **THEN** воркер декодує маску під розмір активної версії зображення, запускає обрану модель inpainting під `_gpu_semaphore` для всієї зафарбованої площі включно з усіма розірваними компонентами, композитує результат строго в межах маски зі збереженням пікселів поза маскою та створює нову активну версію `v<NNN>`

#### Scenario: AI Mask Edit rejects missing mask, empty mask, empty prompt, or unknown model
- **WHEN** клієнт викликає `studio.process` із `tool = "ai_edit"` без маски, з порожньою маскою, з порожнім промптом або невідомим `model_id`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення нового файлу версії

### Requirement: Single-Direction AI Image Extend Tool (image_extend)
Пайплайн MUST підтримувати інструмент `image_extend` у `studio.process`, який приймає `extend_direction` (`"left" | "right" | "up" | "down"`), `extend_px` (додатне ціле число пікселів у допустимих межах), `model_id` (одна з 2 підтримуваних локальних моделей inpainting/outpainting) та опціональний `prompt` (порожній рядок допускається для безшовного продовження контексту), формує розширене полотно й автоматичну маску виключно для нової зони розширення (ігноруючи або не вимагаючи ручної маски), виконує локальний AI outpainting під захистом `_gpu_semaphore`, зберігаючи незмінними оригінальні пікселі зображення, і записує результат як нову монотонну версію `v<NNN>.<ext>` у `output/<stem>/` із записом у `Undo`.

#### Scenario: Image Extend expands canvas in exactly one chosen direction and preserves original content
- **WHEN** клієнт викликає `studio.process` із `tool = "image_extend"`, `extend_direction = "right"`, `extend_px = 256`, валідним `model_id` та опціональним `prompt` для зображення розміром `W × H`
- **THEN** воркер будує полотно `(W + 256) × H`, встановлює автоматичну маску над доданою правою областю, виконує AI outpainting, зберігає вихідні `W × H` пікселі без спотворення й створює нову активну версію розміром `(W + 256) × H`

#### Scenario: Image Extend rejects invalid direction, non-positive extend_px, or unknown model_id
- **WHEN** клієнт викликає `studio.process` із `tool = "image_extend"` та некоректним `extend_direction` (наприклад `"diagonal"`), `extend_px <= 0` (або понад допустимий ліміт) чи невідомим `model_id`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення нового файлу версії

### Requirement: Local HuggingFace Diffusers Generative Engine
Усі генеративні операції (`generate_image`, `ai_edit`, `image_extend`) MUST виконуватися локально через бібліотеку `diffusers` із лінивим завантаженням ваг із HuggingFace (`preset:huggingface`) безпосередньо в `JETPACK_MODEL_CACHE_DIR` (`HF_HOME`), підтримувати `cuda`, `mps` (Apple Silicon Metal) і `cpu` з автоматичним fallback на `cpu` у разі збою GPU-пристрою, застосовувати оптимізації пам'яті (`attention slicing`) та не порушувати чутливість основного IPC-циклу до `app.ping` і `studio.list_files`.

#### Scenario: Generative models download and cache exclusively inside JETPACK_MODEL_CACHE_DIR
- **WHEN** вперше викликається будь-який із генеративних інструментів (`studio.generate`, `ai_edit` або `image_extend`)
- **THEN** `diffusers` / `huggingface_hub` завантажує модель у `$JETPACK_MODEL_CACHE_DIR/huggingface` (`HF_HOME`), не звертаючись до `~/.cache/huggingface` або `/tmp`, і повторно використовує закешовану модель при наступних викликах

### Requirement: Cooperative Job Cancellation and Artifact Cleanup
Воркер MUST надавати типізований опкод `studio.cancel` (`StudioCancelMeta` -> `StudioCancelResult`), який приймає опціональний `job_id` (або скасовує поточну активну операцію обробки/генерації за відсутності конкретного `job_id`), негайно встановлює прапор кооперативного скасування без блокування основного циклу IPC й перериває виконання на всіх тривалих ділянках (`process_batch` між файлами й потоками, завантаження ваг моделей Spandrel / LaMa / rembg / HuggingFace Hub, тайловий інференс та дифузійні кроки), після чого MUST очистити всі проміжні або тимчасові файли цієї скасованої операції в `working_dir` та `output/`, видалити частково завантажені тимчасові файли з `$JETPACK_MODEL_CACHE_DIR` і відкотити часткові результати перерваної пакетної операції, залишаючи попередні версії файлів неушкодженими.

#### Scenario: Cancelling a running job during processing or generation aborts before committing output
- **WHEN** виконується `studio.process` або `studio.generate` (включно з тайловим інференсом чи дифузійним циклом) і клієнт надсилає `studio.cancel` із відповідним `job_id`
- **THEN** поточна задача кооперативно зупиняється до атомарного запису вихідного файлу (або видаляє часткові результати, вже створені в межах цієї самої пакетної операції), очищає тимчасові файли `.tmp_*` у `working_dir` та `output/`, не додає запис до стека `Undo` і повертає оновлений чистий стан без пошкодження попередніх версій

#### Scenario: Cancelling during model download deletes partial model cache files immediately
- **WHEN** триває ліниве завантаження ваг моделі (`Spandrel`, `LaMa`, `rembg` або `diffusers`/`huggingface_hub`) у межах активного завдання і клієнт викликає `studio.cancel`
- **THEN** потік завантаження переривається, часткові або `.tmp_*` / `.incomplete` файли цієї моделі всередині `$JETPACK_MODEL_CACHE_DIR` видаляються з диска, а наступний запуск інструменту завантажує модель заново без пошкодженого кешу

#### Scenario: Cancel when no active job is running completes safely
- **WHEN** клієнт викликає `studio.cancel` за відсутності активної задачі (або для вже завершеного `job_id`)
- **THEN** воркер безпечно повертає `StudioCancelResult` (`cancelled = false`) без генерації помилки та без зміни стану файлів

