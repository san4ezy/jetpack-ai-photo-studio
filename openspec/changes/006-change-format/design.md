# Design

## Context

У поточній архітектурі `ai-photo-studio` глобальний перемикач вихідного формату (`AUTO`, `.PNG`, `.JPG`, `.WEBP`) розміщений у лівій частині Додаткової панелі керування (`.secondary-control-strip`), а всі операції обробки зображень проходять через уніфікований опкод `studio.process` (`worker.py`) -> `StudioPipeline.process_batch` / `_process_file_internal` (`pipeline.py`), який:
- читає поточну активну версію (`original` або `vNNN`);
- застосовує `ImageOps.exif_transpose`;
- зберігає результат через `_save_output_image(...)` у `<working_dir>/output/<stem>/<stem>-v<NNN>.<ext>` із монотонним лічильником та перемиканням `active_version_id`;
- записує дію у стек `Undo` (`studio.undo`) для фізичного відкату.

Мета зміни `006-change-format` (див. `proposal.md`) — додати поруч із кнопками формату кнопку `"Apply now"`, яка миттєво конвертує активну версію поточного файлу у вибраний не-`AUTO` формат без окремої вкладки в панелі інструментів.

## Goals / Non-Goals

**Goals:**
- Реалізувати інструмент `convert` на бекенді через існуючий контракт `studio.process` без введення окремого нового опкоду, щоб зберегти єдину модель прогресу, версіонування (`vNNN`), метаданих та `Undo`.
- Розмістити кнопку `"Apply now"` (`#btn-apply-format`) безпосередньо поруч із `#file-type-group` у `.secondary-control-strip` у стилістиці JetPack Dark Frosted Glass.
- Точно блокувати `"Apply now"` (`disabled`), коли обрано `AUTO`, коли активна версія вже має цільовий формат (включаючи `.jpeg` -> `jpg`), коли немає активного файлу або коли воркер недоступний/зайнятий.
- Конвертувати виключно поточний активний файл (`activeFile`), навіть якщо у Project Folder активний режим мульти-виділення.

**Non-Goals:**
- Додавання окремої вкладки «Converter» у `#tool-buttons` або окремих параметрів стиснення (якості JPEG/WEBP) у тулбарі.
- Пакетна конвертація всіх виділених файлів через `"Apply now"` (для пакетної зміни формату під час обробки вже працює перемикач формату разом із `Process All`).
- Перезапис існуючих файлів на місці або зміна файлу-оригіналу в корені `working_dir`.

## Decisions

1. **Реалізація конвертації як інструмента `"convert"` у `studio.process` замість окремого опкоду `studio.convert`**
   - *Обґрунтування*: В `worker.py` і `pipeline.py` опкод `studio.process` уже інкапсулює завантаження поточної активної версії, EXIF-транспозицію, атомарне збереження через `_save_output_image`, витягування метаданих `StudioFileEntry`, потокові події прогресу `studio.process.progress` та стек `Undo` (`UndoAction`). Додавання `"convert"` до `StudioProcessMeta.tool` та `_process_file_internal` потребує мінімальних змін і гарантує ідентичну поведінку версій та `Undo`.
   - *Альтернативи*: Додати окремий опкод `studio.convert` (`handle_convert`). Відхилено, бо це дублювало б логіку `Undo`, проміжного прогресу та оновлення списку файлів без жодної функціональної переваги.

2. **Окремий метод `StudioController.applyFormatNow()` без зміни обраної вкладки `this.tool`**
   - *Обґрунтування*: Оскільки Конвертер не є вкладкою в `#tool-buttons`, виклик `"Apply now"` не повинен змінювати поточний активний інструмент користувача (`this.tool`, наприклад `upscale` або `crop`) чи перезаписувати параметри `buildProcessParams`. Метод `applyFormatNow()` перевіряє `canApplyFormatNow` і викликає внутрішній запуск `studio.process` з явним параметром `toolOverride: 'convert'`, `filenames: [activeFile.filename]`, `params: {}` та `output_format: this.outputFormat`.
   - *Альтернативи*: Тимчасово перемикати `this.tool`. Відхилено, щоб UI не миготів і не губився контекст активного інструмента (зокрема рамка `Crop`).

3. **Нормалізація формату активної версії на фронтенді для стану `disabled`**
   - *Обґрунтування*: У `StudioFileEntry` активна версія може бути як `original` (з довільним розширенням на кшталт `.jpeg`, `.png`, `.bmp`, `.tiff`), так і проміжною версією `vNNN` у `versions`. Хелпер визначення активного формату бере `extension` активної версії з `versions` (із fallback на `output_filename` / `filename` / `file.extension`), переводить у нижній регістр та нормалізує `"jpeg"` -> `"jpg"`. Якщо `outputFormat === "auto"` або нормалізований формат збігається з `outputFormat`, `canApplyFormatNow` повертає `false`.
   - *Альтернативи*: Залишати кнопку активною для того ж формату і створювати копію версії. Відхилено за рішенням користувача: повторне збереження в той самий формат без змін небажане.

4. **Розміщення та візуальна інтеграція кнопки `"Apply now"` у `.secondary-control-strip`**
   - *Обґрунтування*: `#btn-apply-format` розташовується в лівій частині `.secondary-control-strip` у спільному лівому контейнері поруч із `#file-type-group` (не зливаючись всередину `btn-group` вибору розширень, а як суміжна акцентна кнопка дії з іконкою застосування/конвертації та текстом `Apply now`). Таке розташування логічно відокремлює вибір формату (радіо-групу) від негайної дії, водночас залишаючи їх візуально зв'язаними, а права частина панелі (`#loupe-controls`) лишається вирівняною праворуч.

5. **Обробка на бекенді: відхилення `"auto"` та CPU-пул**
   - *Обґрунтування*: В `StudioPipeline._process_file_internal` для `tool_name == "convert"` перевіряється `fmt = (output_format or "").strip().lower()`; якщо `fmt not in ("png", "jpg", "jpeg", "webp")`, одразу викидається `PipelineError`. Це захищає RPC-контракт незалежно від UI. У `process_batch` `"convert"` належить до CPU-інструментів (`("resize", "crop", "convert")`), тому не блокується GPU-семафором.

## Risks / Trade-offs

- **[Risk] Втрата напівпрозорості при конвертації `.png`/`.webp` -> `.jpg` без попередження** → `_save_output_image` у `pipeline.py` уже стабільно композитує альфа-канал на білий фон (`(255, 255, 255)`), а попередня версія з альфа-каналом зберігається в історії версій і доступна через `Undo` або перемикання версій.
- **[Risk] Розбіжність між `worker.py` і TypeScript-типами `StudioProcessMeta.tool`** → Після оновлення `Literal` у `worker.py` обов'язково виконується `jetpack codegen --worker worker.py --out src/jetpack-env.d.ts` та `npx tsc --noEmit`.
- **[Risk] Переповнення вузької `.secondary-control-strip` на менших вікнах** → `.secondary-control-strip` уже має `flex-wrap: wrap`; кнопка `"Apply now"` робиться компактною (`height: 30px`, `white-space: nowrap`) в одному лівому flex-контейнері з `#file-type-group`.
