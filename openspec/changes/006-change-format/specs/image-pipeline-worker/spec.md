# Spec Delta

## MODIFIED Requirements

### Requirement: Six Image Processing Tools and Format Control
Пайплайн MUST підтримувати інструменти `upscale` (`scale: 2 | 4`), `enhance`, `remove_bg` (`bg_mode: "transparent" | "color"`, `bg_color`), `blur_bg` (`level: 1..100`), `crop` (`crop_mode: "keep_aspect" | "ratio" | "custom"`, `crop_x`, `crop_y`, `crop_w`, `crop_h`, `width`, `height`), `resize` (`width`, `height`, `keep_aspect`, `fit_mode`) і `convert` (пряме перекодування поточної активної версії без AI- або геометричних трансформацій) із вибором вихідного формату `png | jpg | webp`.

#### Scenario: Transparent background forces PNG when source or selection lacks alpha
- **WHEN** виконується `remove_bg` із `bg_mode = "transparent"` без явного формату з підтримкою альфа-каналу (наприклад, оригінал `.jpg`)
- **THEN** результат кодується у `png` зі збереженням прозорості

#### Scenario: GPU inference concurrency is bounded while CPU crop and resize scale
- **WHEN** паралельно надходять задачі обробки або клієнт опитує список файлів під час інференсу
- **THEN** GPU/ONNX-задачі (`upscale`, `enhance`, `remove_bg`, `blur_bg`) обмежуються семафором (`Semaphore(1)`), `crop`, `resize` і `convert` виконуються на CPU без захоплення GPU-семафора, а основний IPC-цикл лишається чутливим до `app.ping` та `studio.list_files`

#### Scenario: Direct format conversion saves active version in target format without transformation
- **WHEN** клієнт викликає `studio.process` із `tool = "convert"` та явним `output_format` (`"png"`, `"jpg"` або `"webp"`)
- **THEN** воркер читає поточну активну робочу версію файлу (`original` або `vNNN`) з урахуванням EXIF-орієнтації, не змінює піксельні розміри чи вміст зображення, зберігає файл у вибраному форматі як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/`, встановлює її активною версією та додає запис у стек `studio.undo`

#### Scenario: Direct format conversion rejects auto output format
- **WHEN** клієнт викликає `studio.process` із `tool = "convert"` та `output_format = "auto"` (або без явного формату)
- **THEN** воркер відхиляє операцію з `PipelineError` / `system.error` без створення нового файлу версії

#### Scenario: Direct format conversion from transparent image to JPG composites alpha over white
- **WHEN** клієнт викликає `studio.process` із `tool = "convert"` та `output_format = "jpg"` для активної версії з альфа-каналом (наприклад, `.png` або `.webp`)
- **THEN** воркер композитує прозорі області на білий RGB-фон та зберігає коректний `.jpg` файл нової версії
