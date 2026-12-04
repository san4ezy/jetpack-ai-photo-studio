# Design

## Context

Ця зміна охоплює 8 скоординованих покращень UI та клієнт-воркерної взаємодії у [index.html](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/index.html), [src/main.ts](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/src/main.ts), [src/studio-controller.ts](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/src/studio-controller.ts), [src/styles.css](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/src/styles.css), [src/wire.ts](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/src/wire.ts), [worker.py](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/worker.py) і [pipeline.py](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/pipeline.py). Мотивацію та перелік вимог наведено в `proposal.md` та delta-спеках `specs/studio-web-ui/spec.md` і `specs/image-pipeline-worker/spec.md`.

Під час інспекції кодової бази виявлено ключову першопричину багу маски: `StudioController.setFileMaskData` ([src/studio-controller.ts](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/src/studio-controller.ts#L1954-L1958)) зберігає старий `existing.maskPngBytes` після першого штриха, коли `commitActiveMaskStroke` передає новий `alphaBuffer` із `maskPngBytes = undefined`, тому на полотні малюються всі штрихи, а на воркер відправляється лише перший штрих. Крім того, у `pipeline.py` `_detect_watermark_mask` та `_run_inpaint` використовують єдиний глобальний ROI/поріг, що потребує покомпонентної обробки для віддалених розірваних областей.

## Goals / Non-Goals

**Goals:**
- Забезпечити зручну прокрутку будь-якого переповненого горизонтального тулбара/каталогу для миші (vertical wheel → horizontal scroll + кнопки-стрілки + edge fade) й тачпада (`deltaX`).
- Усунути розсинхронізацію між `alphaBuffer` та `maskPngBytes` при мультиштриховому/розірваному малюванні маски й гарантувати покомпонентну обробку на бекенді.
- Перевести `Loupe`, `Mask` та майбутні toggle-інструменти додаткової панелі на tab-driven активацію без окремих кнопок увімкнення/вимкнення, зберігаючи намальовану маску при перемиканні вкладок.
- Стандартизувати запуск і відкат у правому нижньому кутку кожної панелі інструменту (`[Reset] [Apply]`), прибрати `#btn-process` і `#btn-undo` з лівої контрольної смуги й додати tool-scoped undo в бекенді.
- Перемкнути `Project Folder` на дефолтний режим `grid`, додати кнопку прокрутки до активного файлу перед перемикачем `View` і додати прелоадер на час відкриття проєкту / завантаження файлів.
- Реалізувати кнопку `Cancel` у `#progress-overlay` та кооперативний опкод `studio.cancel` із гарантованим очищенням тимчасових файлів і недокачаних ваг моделей.

**Non-Goals:**
- Зміна поведінки або розташування пакетної кнопки `#btn-process-all` (`Process all selected files`) та кнопки `"Apply now"` у вкладці `File Type`.
- Повне відновлення файлу до оригіналу через per-tool `Reset` (цю роль і надалі виконують canvas `#btn-img-restore` та batch `#btn-restore-all`).
- Переписування архітектури pairing/controlBar (`JetPackAppClient.connectAndEnsureApp`) чи збереження view-налаштувань у `localStorage`.

## Decisions

### 1. Універсальний горизонтальний скрол тулбарів (Wheel + Scroll Chevrons + Edge Fade)
- **Рішення**: Створити перевикористовуваний DOM-хелпер `attachHorizontalScrollController(container)` (для `.secondary-tabs`, `.presets-catalog` і будь-яких `overflow-x: auto` рядків на кшталт `.resize-options-row`, `.extend-directions-group`, `.crop-aspect-group`, якщо вікно звужується).
  - Обгортати чи доповнювати контейнер обгорткою `.hscroll-wrap` із компактними кнопками `<button class="hscroll-btn hscroll-btn-prev">` і `<button class="hscroll-btn hscroll-btn-next">` поверх лівого/правого країв та CSS-маскою/градієнтом `.has-overflow-left` / `.has-overflow-right`.
  - На `wheel`: якщо `scrollWidth > clientWidth`, `!e.ctrlKey && !e.metaKey`, і `Math.abs(e.deltaY) > Math.abs(e.deltaX)` та `e.deltaX === 0` (вертикальне колесо миші), викликати `e.preventDefault()` і додавати `e.deltaY` (нормуючи `deltaMode === 1` рядки у px) до `container.scrollLeft`; якщо присутній `deltaX` (тачпад або горизонтальне колесо), дозволяти нативний горизонтальний скрол.
  - `ResizeObserver` + `scroll` оновлюють видимість стрілок і крайових тіней лише коли є переповнення у відповідний бік.
- **Альтернативи**: Перенос елементів у кілька рядків розтягує висоту верхніх панелей і краде місце в полотна; самі лише edge-fade без стрілок менш очевидні при першому погляді для користувачів миші.

### 2. Виправлення багатоштрихових і розірваних масок (Frontend + Backend)
- **Root-cause fix (`src/studio-controller.ts`)**: У `StudioController.setFileMaskData`:
  - Коли `data.alphaBuffer !== undefined` і `data.maskPngBytes === undefined`, примусово інвалідувати старий `existing?.maskPngBytes` (`maskPngBytes = null`), щоб за умови `hasContent` відбулося перекодування `this.encodeMaskPngHook(alphaBuffer, width, height)`. Якщо `!hasContent`, скидати `maskPngBytes = null`.
  - Також переконатися, що при зміні `width`/`height` у `syncMaskDimensionsForFile` (`maskPngBytes` перекодовується або обнуляється при ресайзі буфера) і при кожному виклику `commitActiveMaskStroke` надсилається свіжий PNG.
- **Backend multi-component handling (`pipeline.py`)**:
  - У `_detect_watermark_mask` (коли передано `roi_mask`): замість обчислення єдиної 50-ї перцентилі яскравості (`np.percentile(roi_pixels, 50)`) на всьому `roi_bin`, розділяти `roi_bin` на зв'язані компоненти (`scipy.ndimage.label` або BFS-компоненти по 8-сусідству без нових залежностей, наприклад простим OpenCV `cv2.connectedComponents` / NumPy-BFS, хоча `cv2`/`scipy` — перевіряти імпорт із fallback на локальні підмасиви `mask`). Для кожної окремої зв'язаної компоненти `roi_mask` обчислювати власну оцінку фону/порогу та об'єднувати виявлені пікселі по всіх компонентах.
  - У `_run_inpaint` і `_tool_ai_edit`: коли маска складається з кількох широко рознесених зв'язаних компонент (наприклад, сумарний bounding box охоплює майже весь великий кадр, але площа кожної компоненти мала та відстань між ними велика), або виконувати покомпонентне ROI-кропування + inpaint + композитинг для кожної окремої ROI-групи (об'єднуючи перетинні/близькі бокси), або перевіряти, щоб жодна компонента не втрачала роздільну здатність і щоб кожен піксель `strict_mask > 0` проходив композитинг. Оскільки `Image.composite(full_pred_rgb, orig_rgb, strict_mask)` зрештою зливає всі області, покомпонентний прохід для рознесених областей ще й значно покращує якість LaMa/Diffusers при високій роздільності!

### 3. Tab-Driven Toggle Architecture у верхній Додатковій панелі
- **Рішення**: Увести декларативну конфігурацію вторинних табів (наприклад `SECONDARY_TAB_CONFIG = { file_type: { toggleMode: false }, loupe: { toggleMode: true }, mask: { toggleMode: true } }`), щоб майбутні інструменти цього рівня легко наслідували ту саму поведінку.
- При кліку на таб `targetTab` у `controller.setSecondaryTab(targetTab)`:
  - Перемикається `activeSecondaryTab = targetTab`.
  - Якщо `targetTab === 'loupe'`: автоматично вмикати `loupeEnabled = true` (якщо `canUseLoupe`), і вимикати режим малювання `mask` на полотні (без очищення `alphaBuffer`/`maskPngBytes` і без зміни `maskHidden`).
  - Якщо `targetTab === 'mask'`: автоматично вимикати `loupeEnabled = false` і вмикати інтерактивний режим вкладки `mask` (якщо дозволено контекстом, наприклад не `image_extend` та не multi-selection).
  - Якщо `targetTab === 'file_type'`: автоматично вимикати `loupeEnabled = false` і вимикати режим малювання/оверлей `mask` на полотні.
- Прибрати `#btn-loupe-toggle` та `#btn-mask-toggle` із `index.html`, `#loupe-controls` та `#mask-controls`.
- **Розділення видимості вкладки та тимчасового вимкнення `Hide` (`maskHidden`)**:
  - У `#mask-controls` об'єднати кнопку `#btn-mask-hide` (`Hide`, `aria-pressed`) та кнопку `#btn-mask-clear` (`Clear`) у спільну `.btn-group`.
  - **Видимість оверлею й малювання на полотні**: активні лише коли `activeSecondaryTab === 'mask' && isManualMaskAllowed() && !isMaskHidden(filename)`. Поки `Hide` увімкнений (`hidden: true`), `#mask-canvas` та `#mask-cursor-preview` сховані й малювання заблоковане, щоб користувач не малював наосліп.
  - **Передача маски та індикація `"Mask applied"`**: `hasActiveApplicableMask(filename, tool)` повертає `true`, коли файл має непорожній буфер маски (`hasContent === true`), `!isMaskHidden(filename)`, `isMaskAwareTool(tool)` (`magic_eraser`, `watermark_remover`, `ai_edit`) та `isManualMaskAllowed()`. У цьому стані:
    - `getMaskPayloadForFile` кодує та передає повну маску навіть якщо зараз відкрито вкладку `File Type` або `Loupe` (і оверлей на полотні сховано).
    - На панелі інструменту `#tool-options` завжди відображається виразний червоний лейбл `"Mask applied"` (`.tool-mask-badge.is-active` / `.tool-mask-applied-badge`), щоб користувач бачив, що обробка вестиметься з маскою.
    - Якщо користувач вмикає `Hide`, `hidden = true` тимчасово вимикає і видимість, і передачу маски без стирання `alphaBuffer`/`maskPngBytes`: червоний лейбл `"Mask applied"` зникає, `Watermark Remover` переходить на `Auto detection`, а `Magic Eraser` та `AI Edit` блокують `Apply` / `Process All` із підказкою показати (вимкнути `Hide`) або намалювати маску. Повторний клік `Hide` повертає маску без повторного малювання; `Clear` стирає `alphaBuffer` та `maskPngBytes` і скидає `hidden = false`.

### 4. Видалення `#btn-process` / `#btn-undo` та стандартизація `[Reset] [Apply]`
- **Left Control Strip (`index.html`)**: Видалити `#btn-process` та `#btn-undo`; першою кнопкою у `.control-strip-left` залишається `#btn-process-all` у тому ж `.btn-group` або поряд з `.btn-group` (`#btn-restore-all`, `#btn-download-all`) та `#btn-open-folder`.
- **Per-Tool Footer (`src/main.ts` + `src/styles.css`)**:
  - Винести рендеринг футера панелі інструменту в єдиний хелпер `renderToolPanelFooter(options)` у `src/main.ts`, який формує `.tool-panel-footer` з вирівнюванням праворуч (`margin-left: auto; justify-content: flex-end`) у нижньому рядку/правому нижньому кутку кожної з 13 панелей `#tool-options`.
  - Кнопки мають однаковий вигляд скрізь: `#btn-tool-reset` (`.btn.btn-ghost.btn-toolbar-action`, label `Reset`) та `#btn-tool-apply` (`.btn.btn-process-primary.btn-toolbar-action`, label `Apply` — включно для `Generate` замість старого `"Generate"`, та прибрати окремі `#btn-color-apply`/`#btn-color-reset`, `#btn-preset-apply`/`#btn-preset-reset`, `#btn-gen-run`, `#btn-ai-edit-apply`, `#btn-extend-apply`, уніфікувавши їх під спільний footer).
  - Зберегти `#btn-apply-format` ("Apply now") у верхньому вторинному табі `File Type` як окрему кнопку конвертації формату.
- **Per-Tool `Reset` + Backend `studio.undo` / `last_undo_*` metadata**:
  - У `worker.py` розширити `StudioListFilesResult`, `StudioProcessResult`, `StudioGenerateResult`, `StudioSelectVersionResult`, `StudioDeleteVersionResult`, `StudioUndoResult`, `StudioRestoreResult` двома полями:
    - `last_undo_tool: Optional[str] = None`
    - `last_undo_filenames: List[str] = []`
    (заповнюються з `pipeline.last_undo_meta`, який читає вершину `self._undo_stack` під lock).
  - У `StudioUndoMeta` (раніше `request=None`) додати опціональні поля:
    - `tool: Optional[str] = None`
    - `filename: Optional[str] = None`
    (якщо не передані — зберігається повна сумісність з безумовним `studio.undo`; якщо передані — `undo_last_action(expected_tool=..., expected_filename=...)` перевіряє, що `top_action.tool == expected_tool` і `expected_filename` входить до `top_action.items`, інакше кидає локалізований `PipelineError`).
  - У `StudioController`:
    - `hasToolDirtyState(tool)`: повертає `true`, якщо поточний інструмент має незбережені зміни відносно дефолту (наприклад: `color_correction` ненульові слайдери, `presets` обраний пресет або змінена інтенсивність/опції чи активний preview, `crop`/`resize`/`upscale`/`remove_bg`/`blur_bg`/`generate_image`/`ai_edit`/`image_extend` змінені порівняно зі стартовими дефолтами інструменту або введений промпт).
    - `canUndoLastToolAction(tool, filename)`: повертає `true`, коли `isWorkerRunning && !isBusy && canUndo && lastUndoTool === tool` і (для файлових інструментів `tool !== 'generate_image'` за наявності `filename`: `lastUndoFilenames.includes(filename)`; для `generate_image`: `lastUndoFilenames.length > 0 && (!filename || lastUndoFilenames.includes(filename))`).
    - `canResetActiveTool()`: `hasToolDirtyState(tool) || canUndoLastToolAction(tool, activeFilename)` (якщо `!isBusy`).
    - `resetActiveTool()`:
      1. Якщо `hasToolDirtyState(tool)` — локально скидає параметри/прев'ю цього інструменту до дефолтних значень (для `presets` також вимикає preview).
      2. Якщо `canUndoLastToolAction(tool, activeFilename)` — викликає `studio.undo({ tool, filename: activeFilename ?? undefined })`, видаляючи останню версію (або згенерований оригінал) цього інструменту та повертаючи попередню активну версію.

### 5. Default Grid View + Scroll-to-Active + Project Folder Preloader
- **Default `grid`** ([src/studio-controller.ts](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/src/studio-controller.ts#L1028), [index.html](file:///Users/alexander/development/projects/jetpack-apps/ai-photo-studio/index.html#L68-L109)):
  - `projectViewMode: ProjectViewMode = 'grid'`.
  - В `index.html` `#btn-view-grid` отримує `.active` і `aria-pressed="true"`, `#btn-view-list` — без `.active` і `aria-pressed="false"`, а `#file-list` починає з `class="file-list view-grid"`.
- **Scroll-to-Active (`#btn-scroll-active`)**:
  - У `.panel-header-actions` (`index.html`) перед `.btn-group` перемикача `View` додати компактну іконкову кнопку `#btn-scroll-active` (`.btn.btn-ghost.btn-icon-sm`, SVG-іконка прицілу/переходу до активного елемента, `disabled`, коли `!controller.activeFilename || controller.files.length === 0`).
  - При кліку знаходити `#file-list .file-item.active` (або `[data-filename="..."]`) і викликати `el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })` всередині `#dropzone-area`.
- **Preloader (`#project-preloader`)**:
  - Розмістити всередині `.left-panel` / `#dropzone-area` неінвазивний напівпрозорий оверлей `#project-preloader` (спінер + локалізований підпис стану: «Відкриття проєкту…» під час `isConnecting` / старту воркера, «Завантаження файлів…» під час `isLoadingFiles` / `isUploading`).
  - Поки `!hasLoadedInitialFiles && (isConnecting || isLoadingFiles)`, приховувати `#empty-drop-hint`, щоб уникнути миготіння «Drop images here» до завершення першого `studio.list_files`.
  - Як тільки `studio.list_files` успішно завершується, `hasLoadedInitialFiles = true` і прелоадер зникає; під час подальших `uploadFiles()` або ручного оновлення прелоадер знову показується поверх списку файлів.

### 6. Кооперативне скасування обробки (`studio.cancel` + Cancel у `#progress-overlay`)
- **Frontend**:
  - Всередині `#progress-overlay .progress-card` додати кнопку `#btn-progress-cancel` (`.btn.btn-ghost` або небезпечна стилізація при hover, текст/aria-label `Cancel`).
  - Контролер зберігає `activeJobId` і прапор `isCancelling`; клік по `Cancel` встановлює `isCancelling = true` (кнопка стає `disabled` із текстом `"Cancelling..."`) та надсилає `client.request('studio.cancel', { job_id: this.activeJobId })`.
  - Поки основний запит `studio.process` / `studio.generate` завершується з помилкою/статусом скасування (або `cancelled = true`), контролер ловить скасування як штатне завершення (не як аварійний краш), викликає `refreshFiles()` для синхронізації чистого стану, очищає `progress` і `isProcessing`/`isCancelling` і показує інформаційний тост «Обробку скасовано».
- **Backend (`worker.py` + `pipeline.py`)**:
  - У `pipeline.py` підтримувати потокобезпечний реєстр `self._active_jobs: Dict[str, threading.Event]` (разом із `self._job_lock`) та `JobCancelledError(PipelineError)`.
  - `register_job(job_id) -> threading.Event`, `cancel_job(job_id: Optional[str]) -> List[str]`, `unregister_job(job_id)`.
  - Передавати `cancel_event` і `cleanup_registry` у всі етапи:
    1. `process_batch`: перевірка `cancel_event.is_set()` перед кожним файлом та перед фіксацією результатів; при скасуванні в середині батча відкотити вже створені у цьому самому `job_id` вихідні файли (через `created_paths` цього джобу, не торкаючись попередніх операцій) і очистити порожні підпапки `output/<stem>/`.
    2. `_download_model_if_needed` (Spandrel) та `_download_inpaint_model_if_needed` (LaMa): перевірка `cancel_event.is_set()` на кожному 256 KB чанку; при виході з `JobCancelledError` блок `finally` видаляє `.tmp_*` негайно.
    3. `_get_rembg_session` та `_get_diffusers_pipeline`: після/під час завантаження (плюс сканування та видалення `*.incomplete` / `*.tmp*` / часткових файлів у `U2NET_HOME` або `HF_HOME` створених після старту завантаження чи тимчасових `.incomplete` файлів `huggingface_hub`) при `cancel_event.is_set()` піднімати `JobCancelledError` і зачищати недокачані тимчасові файли в `self.model_cache_dir`.
    4. `_run_spandrel_tiled`: перевірка `cancel_event.is_set()` на кожному тайлі.
    5. `_run_diffusers_t2i` та `_run_diffusers_inpaint`: у `_step_cb` перевірка `cancel_event.is_set()` -> `raise JobCancelledError(...)`.
    6. `_save_output_image` / `generate_image`: фінальна перевірка `cancel_event.is_set()` перед `os.replace`, щоб жоден новий файл не фіксувався після натискання Cancel; очищення `.tmp_*` у `working_dir` та `output/<stem>/`.
  - У `worker.py` додати `@opcode("studio.cancel", request=StudioCancelMeta, response=StudioCancelResult, binary=False)`, який миттєво виставляє `cancel_event.set()` у головному IPC-циклі (без очікування GPU-семафора!) та повертає `{ cancelled: bool, job_ids: [...] }`.
  - Обов'язково виконати `npm run codegen` (`jetpack codegen --worker worker.py --out src/jetpack-env.d.ts --strict`) після оновлення Pydantic-моделей у `worker.py`.

## Risks / Trade-offs

- **Перекодування PNG маски на кожному штриху** → При інтенсивному малюванні пензлем перекодування виконується лише в `commitActiveMaskStroke` (на `pointerup` / завершення штриха), а не на кожному `pointermove`, тому UI не гальмує навіть на 4K зображеннях.
- **Скасування під час блокуючого `hf_hub` / `pooch` виклику** → `huggingface_hub.from_pretrained` і `rembg.new_session` самі не приймають `threading.Event`. *Мітигація*: запускати перевірку `cancel_event` одразу після повернення (до завантаження у VRAM/збереження) та очищати `.incomplete` / `.tmp*` артефакти в `model_cache_dir`, а для потокових `urlopen` (Spandrel / LaMa), тайлів Spandrel, кроків Diffusers і черги файлів `process_batch` скасування спрацьовує на кожній ітерації з мінімальною затримкою (< 1 сек). Також клієнт при отриманні `studio.cancel.ok` чи завершенні скасованого запиту розблоковує UI одразу після фінішу worker-потоку без зависання.
- **Стан `Reset` для інструментів без власних параметрів (наприклад `enhance`)** → Оскільки `enhance` не має повзунків чи опцій, його кнопка `Reset` активна лише тоді, коли остання застосована дія активного файлу належить `enhance`. Це повністю відповідає узгодженій логіці tool-scoped undo і виключає плутанину.
- **Оновлення існуючих тестів у `tests/studio.test.mjs`** → Тести, що перевіряють `#btn-process`, `#btn-undo`, `#btn-loupe-toggle`, `#btn-mask-toggle` або `projectViewMode === 'list'`, потрібно оновити синхронно з реалізацією змін.
