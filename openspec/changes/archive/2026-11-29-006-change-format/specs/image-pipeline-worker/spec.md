# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Browser-Compatible Preview Delivery and Tool Format Compatibility Matrix
Воркер MUST гарантувати відображення у веб-інтерфейсі будь-якої версії файлу (включно з `.tiff`, `.tif`, `.heic` і `.heif`, які браузер не рендерить напряму в `<img>`) через режим прев'ю `studio.get_image` (`for_download = false`) зі збереженням точних сирих байтів диска для `for_download = true` і `studio.download_zip`, а також повертати у `studio.list_files` мапу `tool_supported_formats` (список підтримуваних вхідних форматів для кожного інструмента з урахуванням доступних runtime-кодеків) і відхиляти запуск інструмента на несумісному форматі зрозумілою помилкою з переліком підтримуваних форматів.

#### Scenario: Preview retrieval transcodes non-web-native formats while download returns exact file bytes
- **WHEN** клієнт викликає `studio.get_image` для `.tiff`, `.heic` або `.heif` із `for_download = false` (або без параметра)
- **THEN** воркер повертає браузерно-сумісні байти прев'ю (`image/png` або `image/webp`) з урахуванням EXIF-орієнтації, тоді як при `for_download = true` повертаються точні немодифіковані байти файлу `.tiff`/`.heic`/`.heif` з диска

#### Scenario: File listing reports runtime supported input formats per tool and rejects incompatible tool execution
- **WHEN** клієнт викликає `studio.list_files`
- **THEN** відповідь містить `tool_supported_formats` для кожного інструмента (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`), а при виклику `studio.process` для інструмента з файлом, активний формат якого не входить у `tool_supported_formats[tool]`, воркер повертає `PipelineError` із повідомленням про необхідність попередньої конвертації та переліком підтримуваних форматів
