# Design

## Context

`AI Photo Studio` поєднує двоколонковий веб-інтерфейс (`index.html`, `src/main.ts`, `src/studio-controller.ts`, `src/styles.css`) із локальним Python-воркером (`worker.py`, `pipeline.py`), з’єднаним через типізований RPC (`@jetpack-desktop/client` + `src/jetpack-env.d.ts`).

Наразі:
- Панель інструментів `.toolbar` має фіксоване обмеження `max-height: 180px`, а `#tool-options` розрахований на один компактний рядок контролів.
- Полотно перегляду `.viewer-frame` рендерить один `<img>` елемент (плюс шари маски та рамки `Crop`).
- Усі операції обробки (`upscale`, `enhance`, `remove_bg`, `blur_bg`, `crop`, `resize`, `convert`, `magic_eraser`, `watermark_remover`) виконуються через `studio.process`, створюючи нову версію `output/<stem>/<stem>-v<NNN>.<ext>` при кожному виклику.

Для нової функціональності (`proposal.md`) необхідно забезпечити **миттєвий відгук на повзунках у браузері** без генерації версій на кожну подію `input` та **точне детерміноване збереження результату на бекенді** лише за явним натисканням `Apply` (або `Process` / `Process All`).

## Goals / Non-Goals

**Goals:**
- Забезпечити плавний (60fps / `requestAnimationFrame`) live-preview на полотні для всіх 10 повзунків `Color Correction` (включно з RGB-балансом, вібрансом, температурою/відтінком і різкістю) та для всіх 14 пресетів `Presets` (включно з інтенсивністю, віньєткою, зерном і тоновим згладжуванням).
- Зберегти єдине джерело правди для файлів, версій, форматів (включно з `.tiff`, `.heic`, `.avif`, альфа-каналом) та `Undo` на Python-воркері, реалізувавши ідентичну математику фільтрів на CPU (`NumPy` / `Pillow` / `SciPy`).
- Залишити інтерфейс компактним, адаптивним і зручним: при виборі пресета показувати **тільки** його власні специфічні опції.
- Інтегрувати live-preview з існуючим зумом, мінімапою, редактором маски та подвійною лупою без артефактів і подвійного накладання фільтра після натискання `Apply`.

**Non-Goals:**
- Неруйнівні параметричні sidecar-рецепти (збереження параметрів повзунків для повторного редагування вже запеченої версії `vNNN` у майбутньому) — кожне застосування фіксує растрову версію у `output/<stem>/` згідно зі сформованою моделлю версіонування.
- Завантаження додаткових нейромережевих ваг для `color_correction` чи `presets` — усі операції математичні/детерміновані й працюють миттєво офлайн на CPU.
- Підтримка малювання 3D LUT `.cube` файлів користувачем (закладено чистий каталог 14 вбудованих пресетів).

## Decisions

### 1. Live Preview Architecture: `<canvas>` Overlay Inside `.viewer-frame` with Downscaled Working Buffer
- **Вибір**: Для живого прев’ю у браузері під час активного режиму `color_correction` або `presets` (коли налаштування не нейтральні / прев’ю увімкнене) поверх `<img>` всередині `.viewer-frame` (але **під** `mask-canvas` та іншими оверлеями) показується `<canvas id="live-filter-canvas">` із синхронним стилем `width: 100%; height: 100%;`.
- **Чому не CSS `filter`?**: Стандартний CSS `filter` (`brightness()`, `contrast()`, `saturate()`, `sepia()`) не підтримує по-канальний RGB-баланс, `Vibrance`, `Temperature/Tint`, `Sharpness` (Unsharp Mask), `Film Grain`, `Vignette`, `Split-Tone` (`Teal & Orange`, `Cyberpunk`) і `Cross Process`. SVG `<filter>` не підтримує стабільну віньєтку та зерно однаковим чином у всіх WebView.
- **Продуктивність**: Для великих фото (наприклад `4000×3000`) попіксельна обробка 12M пікселів на кожен `input` повзунка в JS була б повільною. Тому для live preview клієнт одноразово кешує зменшений робочий буфер (`maxDim = 1280px` по довгій стороні, зі збереженням пропорцій) із завантаженого `<img>`, проганяє чисту TypeScript-функцію обробки (`renderColorAndPresetPreview(...)`) у `requestAnimationFrame` (< 8–15 мс на кадр), а фінальне збереження у **повному оригінальному розширенні** виконується на бекенді в `pipeline.py` при натисканні `Apply`.
- **Альтернатива**: WebGL2 шейдер — швидше для 4K, але потребує підтримки fallback, окремих шейдерів для згладжування/різкості й дублювання логіки, тоді як Canvas2D із 1280px буфером дає 60fps без складності й повністю тестований у Node без браузера (на чистих `Uint8ClampedArray` функціях).

### 2. Avoiding Double-Preview After `Apply`
- **Проблема**: Після натискання `Apply` воркер зберігає `v<NNN>` із уже застосованою корекцією кольору або пресетом. Якби повзунки `Color` чи live-preview `Presets` залишались активними поверх нової версії, користувач бачив би ефект **двічі**.
- **Рішення**:
  - Для `Color Correction`: успішне виконання `Apply` / `Process` автоматично скидає всі 10 повзунків у `0` (`resetColorCorrection()`).
  - Для `Presets`: успішне виконання `Apply` / `Process` вимикає прапор `presetPreviewActive = false` (при цьому обраний пресет і його значення лишаються видимими в панелі, щоб користувач бачив, що щойно застосував, або міг одразу змінити параметри/обрати інший пресет). Будь-який клік по пресету, зміна `Intensity` чи будь-якої специфічної опції автоматично знову вмикає `presetPreviewActive = true`. Також поруч із `Apply` доступна компактна кнопка-тумблер `Preview` для ручного порівняння.

### 3. Standardized Color Correction Parameters & Order of Operations
Набір із 10 стандартних параметрів у `StudioColorCorrectionParams`:
1. `brightness` (`-100..100`, default `0`) — лінійно-експозиційний зсув/множник яскравості;
2. `contrast` (`-100..100`, default `0`) — масштабування навколо середнього тону `0.5`;
3. `saturation` (`-100..100`, default `0`) — лінійне масштабування відхилення від luma (`0.2126 R + 0.7152 G + 0.0722 B`);
4. `vibrance` (`-100..100`, default `0`) — адаптивне підсилення насиченості: `(1 - max_sat) * vibrance`, щоб не перенасичувати вже яскраві кольори й відтінки шкіри;
5. `temperature` (`-100..100`, default `0`) — зсув теплоти (`+R`, легкий `+G`, `-B` для теплого; навпаки для холодного);
6. `tint` (`-100..100`, default `0`) — зелено-пурпуровий баланс (`-G` та `+R/+B` для magenta, навпаки для green);
7. `red`, `green`, `blue` (`-100..100`, default `0`) — по-канальне підсилення `R`, `G`, `B`;
8. `sharpness` (`0..100`, default `0`) — Unsharp Mask (`original + amount * (original - gaussian_blur(original, sigma=1.1))`).

Порядок застосування однаковий у TS live-preview і Python `pipeline.py`:
`White Balance (Temperature/Tint) -> RGB Channel Gains -> Brightness & Contrast -> Saturation & Vibrance -> Unsharp Mask (Sharpness)` із збереженням вхідного альфа-каналу.

### 4. Catalog of 14 Presets & Dynamic Specific Options Schema
Оголошується єдина декларативна специфікація пресетів (на бекенді в `pipeline.py` та у фронтенді в `src/studio-controller.ts` / `src/color-engine.ts`):

| ID | Назва | Специфічні опції (показуються тільки для обраного пресета) |
|---|---|---|
| `sepia` | Sepia | `warmth` (`0..100`, def `50`), `fade` (`0..100`, def `15`) |
| `monochrome` | Monochrome | `contrast` (`-50..50`, def `15`), `channel_filter` (`neutral` \| `red` \| `green` \| `blue`, def `neutral`) |
| `old_photo` | Old Photo | `grain` (`0..100`, def `40`), `vignette` (`0..100`, def `45`), `yellowing` (`0..100`, def `55`) |
| `vintage_film` | Vintage Film | `matte` (`0..100`, def `35`), `grain` (`0..100`, def `25`) |
| `cinematic` | Cinematic | `teal_shadows` (`0..100`, def `55`), `orange_highlights` (`0..100`, def `55`) |
| `golden_hour` | Golden Hour | `sun_glow` (`0..100`, def `50`), `warmth` (`0..100`, def `60`) |
| `cool_arctic` | Cool Arctic | `frost_tint` (`0..100`, def `50`), `crispness` (`0..100`, def `35`) |
| `vivid_pop` | Vivid Pop | `color_boost` (`0..100`, def `60`), `clarity` (`0..100`, def `40`) |
| `matte_pastel` | Matte Pastel | `fade` (`0..100`, def `50`), `softness` (`0..100`, def `30`) |
| `noir` | Dramatic Noir | `shadow_depth` (`0..100`, def `60`), `vignette` (`0..100`, def `55`) |
| `bleach_bypass` | Bleach Bypass | `silver_contrast` (`0..100`, def `60`), `desaturation` (`0..100`, def `55`) |
| `cyberpunk` | Cyberpunk Neon | `magenta_shift` (`0..100`, def `55`), `cyan_shadows` (`0..100`, def `55`) |
| `cross_process` | Cross Process | `color_shift` (`0..100`, def `50`), `contrast` (`0..100`, def `35`) |
| `warm_portrait` | Warm Portrait | `skin_softness` (`0..100`, def `35`), `warmth` (`0..100`, def `45`) |

Кожен пресет також обов’язково має універсальний параметр `preset_intensity` (`0..100`), яким фінальний ефект змішується лінійно з базовим зображенням: `out = base * (1 - t) + styled * t`, де `t = preset_intensity / 100`.
Шум/зерно (`grain`) використовує детермінований PRNG із фіксованим seed (або координатами пікселя), щоб уникнути мерехтіння при переміщенні інших повзунків і забезпечити відтворюваність у тестах.

### 5. RPC Wire Contract & Backward Compatibility (`worker.py`)
Замість створення окремих опкодів використовується існуючий `studio.process` із розширенням:
- `StudioProcessMeta.tool`: додавання `"color_correction"` і `"presets"`.
- `StudioProcessParams`: додавання плоских опціональних полів для `color_correction` (`brightness`, `contrast`, `saturation`, `vibrance`, `temperature`, `tint`, `red`, `green`, `blue`, `sharpness`) та для `presets` (`preset_id: Optional[str]`, `preset_intensity: Optional[int]`, `preset_options: Optional[Dict[str, Any]]`).
- `pipeline.py`: додавання `"color_correction"` та `"presets"` до `ALL_STUDIO_TOOLS` і до CPU-пулу в `process_batch` (`if tool_name in ("resize", "crop", "convert", "color_correction", "presets") and total > 1:`).
- Після зміни `worker.py` обов’язково запускається `npm run codegen` для регенерації `src/jetpack-env.d.ts` та `npm run typecheck`.

### 6. Toolbar & UI Layout Ergonomics
- У `.toolbar` зняти жорстке обмеження `max-height: 180px` (або замінити на адаптивний клас `.toolbar.is-expanded-options`), щоб при виборі `Color` або `Presets` панель зручно вміщувала сітку повзунків (наприклад `grid-template-columns: repeat(auto-fit, minmax(175px, 1fr))` для `Color` і компактні чіпси/картки + рядок інтенсивності та специфічних опцій для `Presets`) без обрізання полотна перегляду на десктопних вікнах.
- В панелі опцій `#tool-options` для обох нових інструментів розміщується кнопка `Apply` (акцентна зелена, поруч із `Reset` / `Preview`), а кнопки `Process` і `Process All` у верхній лівій Панелі керування залишаються синхронізованими з `canProcessCurrent` / `canProcessAll` (зокрема підтримуючи пакетну корекцію чи пресет через `Process All`).

## Risks / Trade-offs

- **[Розбіжність між JS live-preview та Python збереженим результатом]** → Використано ідентичні нормалізовані формули (`[-1..1]` у float32) і однакову послідовність перетворень; прев’ю різкості/згладжування на зменшеному буфері `1280px` може бути дещо м’якшим за повне 4K зображення → Мітигація: масштабування радіуса фільтра пропорційно `previewScale = previewWidth / naturalWidth` (обмежене знизу `0.6px`), щоб візуальна інтенсивність різкості/блюру максимально відповідала 1:1 результату.
- **[Зростання висоти `.toolbar` на малих екранах при 10 повзунках або 14 пресетах]** → Мітигація: використання компактної адаптивної сітки (2–5 колонок залежно від ширини), міні-чіпсів пресетів у 2 компактні рядки або горизонтально-обгорнуту сітку, і обмеження максимальної висоти з внутрішнім скролом лише на екстремально низьких вікнах.
- **[Продуктивність CPU-обробки на великих фото 24MP+]** → Мітигація: векторизований `NumPy` (float32 у `pipeline.py`) + швидкий `ImageFilter.GaussianBlur` / `scipy.ndimage` виконує 24MP кадр за ~150–400 мс у фоновому потоці `_cpu_pool`, не блокуючи IPC-цикл.
