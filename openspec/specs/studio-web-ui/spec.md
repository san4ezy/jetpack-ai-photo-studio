# studio-web-ui Specification

## Purpose
Визначає користувацький інтерфейс AI Photo Studio (`src/` -> `ui/`) у стилістиці JetPack Dark Frosted Glass: ліву панель віртуальної папки проєкту (1/3 ширини), верхній тулбар інструментів, інтерактивне полотно зі слайдером «До / Після» та каскадом мульти-виділення, і панель завантаження/відновлення результатів.

## Requirements

### Requirement: Two-Column Dark Frosted Glass Layout
The interface MUST maintain the dark frosted-glass two-column layout (`backdrop-filter: blur`, 1/3 left Project Folder + compact control strip, 2/3 right secondary control panel + toolbar + preview canvas + status footer) under the SDK-mounted `JetPackControlBar`, and MUST NOT render a custom `#connection-banner` duplicating the SDK's built-in pairing modal or blocking install-gate overlay; daemon-offline (`DAEMON_NOT_RUNNING`), already-running (`APP_IS_RUNNING`), worker-stopped (`onWorkerStopped`), and reconnect (`onDaemonReconnect`) transitions MUST be reflected cleanly in controller/footer state.

#### Scenario: Desktop layout maintains 1/3 to 2/3 split
- **WHEN** the application opens on a desktop viewport
- **THEN** the left column occupies ~1/3 width (min ~300px) with the compact single-row Control Strip above Project Folder, and the right column occupies 2/3 width with the matching-height Secondary Control Panel above the compact tool toolbar, preview canvas, and bottom status footer

#### Scenario: Redundant connection banner stays hidden during normal startup and connected state
- **WHEN** the application connects, is already connected, awaits `jetpack://pair` approval, or encounters `DAEMON_NOT_RUNNING` / `APP_IS_RUNNING` / `onWorkerStopped`
- **THEN** no custom `#connection-banner` element exists in `index.html` or `src/main.ts`; `@jetpack-desktop/client` renders the built-in blocking install-gate overlay (`posterUrl` + `downloadUrl`) and pairing prompt, while `StudioController` updates worker/client state cleanly across `onWorkerStopped`, `onAfterStop`, `onLaunch`, and `onDaemonReconnect`

### Requirement: Virtual Project Folder Panel and Three-State Selection Toggle
Ліва панель MUST підтримувати завантаження зображень усіх підтримуваних форматів (`.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.tiff`, `.tif`, `.gif`, `.ico`, `.bmp`, `.heic`, `.heif`) через Drag&Drop або клік по порожньому місцю, перемикач режимів огляду «Список / Плитки» (3 плитки по ширині зі збільшеними превью), кольорові іконки розширень файлів, іконку-галочку статусу обробки без тексту, індикатор кількості усіх версій у правому нижньому кутку превью з popup-вікном керування всіма версіями, спливаюче напівпрозоре вікно деталей файлу по правому кліку та компактну кнопку-перемикач станів виділення.

#### Scenario: Drag and drop or click empty space uploads images
- **WHEN** користувач перетягує зображення будь-якого підтримуваного формату (`PNG`, `JPG`, `WEBP`, `AVIF`, `TIFF`, `GIF`, `ICO`, `BMP`, `HEIC`, `HEIF`) на ліву панель або клікає по її порожній області та обирає файли
- **THEN** фронтенд валідує розширення, надсилає зображення через `studio.upload_files` і оновлює список/плитки мініатюр із відповідними кольоровими бейджами розширень

#### Scenario: Selection toggle cycles Select -> Select All -> Reset
- **WHEN** користувач послідовно натискає кнопку режиму виділення у шапці лівої панелі
- **THEN** цикл перемикає стан виділення `Select` → `Select All` → `Reset` (із відповідною зміною іконки та tooltip), дозволяючи мульти-виділення та вибір усіх файлів

#### Scenario: List and Tiles view toggle switches Project Folder layout
- **WHEN** користувач натискає перемикач режиму огляду в шапці Project Folder
- **THEN** відображення файлів перемикається між компактним списком і сіткою з 3 плиток по ширині зі збільшеними превью, кольоровими іконками розширень та іконкою-галочкою статусу обробки без тексту

#### Scenario: Version count badge opens version management popup above Project Folder
- **WHEN** користувач клікає на число версій у правому нижньому кутку превью файлу (`1` для лише оригіналу, `1 + N` за наявності `N` збережених проміжних версій у `output/<stem>/`)
- **THEN** над панеллю Project Folder відкривається popup зі збільшеними клікабельними превью оригіналу та **усіх** збережених проміжних версій (`v001`, `v002`, …), індикатором поточної активної версії «В роботі» та кнопками-іконками «Скачати» і «Видалити» (вимкнена лише для оригіналу) для кожної версії

#### Scenario: Version actions switch working base, download, or delete any intermediate version
- **WHEN** користувач у popup-вікні версій клікає безпосередньо на зображення в превью версії або натискає «Скачати» чи «Видалити»
- **THEN** клік по превью встановлює цю версію (включно з `Оригінал` або довільною `vNNN`) як активну основу «В роботі» для перегляду та наступної операції без видалення інших версій; «Скачати» завантажує файл саме цієї версії; «Видалити» видаляє відповідну проміжну версію з диска та оновлює список версій і лічильник на бейджі

#### Scenario: Right-click on file item shows translucent metadata popover
- **WHEN** користувач натискає праву кнопку миші на будь-якому файлі у Project Folder
- **THEN** стандартне контекстне меню не відкривається, а натомість показується напівпрозоре спливаюче вікно з відомими подробицями файлу (ім'я, розміри в пікселях, обсяг, розширення/MIME, DPI, колірний режим, джерело, дата зміни та статус обробки)

### Requirement: Top Horizontal Toolbar and Processing Actions
Верхня панель інструментів правої робочої області MUST бути організована вертикально з рядком табів інструментів (`Upscale`, `Enhance`, `Remove BG`, `Blur BG`, `Crop`, `Resize`, `Magic Eraser`, `Watermark Remover`, `Color`, `Presets`, `Generate`, `AI Edit`, `Image Extend`) зверху (без окремої вкладки для конвертера) та блоком динамічних налаштувань обраного інструменту під табами без жорсткої надлишкової висоти (дозволяючи розширення для багаторядкових повзунків `Color`, каталогу `Presets` і 8-рядкового поля промпту генеративних інструментів). Додаткова панель керування над панеллю інструментів MUST бути побудована за аналогічною табованою логікою: зверху містити рядок табів-заголовків із виразними іконками та компактними лейблами поточного обраного стану (`File Type`, `Loupe`, `Mask`), де один із табів завжди відкритий (за замовчуванням `File Type`) і по кліку перемикає відповідну панель параметрів під табами:
- таб `File Type` показує іконку та малий лейбл поточного обраного формату (`Auto`, `.PNG`, `.JPG`, …), а в його відкритій панелі відображається повний перелік доступних форматів (`AUTO`, `.PNG`, `.JPG`, `.WEBP`, `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF`) у компактній button group (кольори якої збігаються з лейблами у Project Folder) та кнопка `"Apply now"` поруч для негайної конвертації поточної активної версії активного файлу;
- таб лупи (`Loupe`) показує іконку лупи та малий лейбл обраної кратності (`2x`, `4x` або `8x`), коли лупу ввімкнено, або не показує лейбл режиму, коли лупу вимкнено; у його відкритій панелі розміщуються кнопка-перемикач активації/деактивації лупи, селектори двох версій («Попередня» та «Оброблена») і вибір кратності збільшення (`2x`, `4x`, `8x`);
- таб маски (`Mask`) показує іконку маски та малий індикатор активності, коли режим маски ввімкнено (або порожньо, коли вимкнено), а в його відкритій панелі розміщуються кнопка-перемикач маски (`toggled`), кнопка повного стирання маски без можливості відновлення, повзунок розміру курсора/пензля та вибір форми маски (`Circle`, `Square`, `Rectangle`).
Якщо обраний інструмент не підтримує формат поточної активної версії файлу (відповідно до матриці `tool_supported_formats`), вимагає активної непорожньої маски (`Magic Eraser` або `AI Edit` без увімкненої та намальованої маски), вимагає непорожнього промпту (`Generate` або `AI Edit` з порожнім промптом), або в `Color` усі повзунки перебувають у нейтральному стані (`0`) / у `Presets` не обрано жодного пресета, на панелі опцій обраного інструменту (`#tool-options`) MUST відображатися відповідний статус/підказка, а фіксація версії (`Apply`, `Generate`, `Process`, `Process All`) MUST блокуватися; кнопки запуску `Process` і `Process All` у виразному зеленому кольорі та іконкова кнопка `Undo` (без тексту) MUST розміщуватися поряд у тонкій Панелі керування над Project Folder разом із кнопками групових дій та відкриття робочої папки на ПК.

#### Scenario: Secondary Control Panel renders tabbed headers with live state badges and opens matching subpanel
- **WHEN** користувач переглядає або перемикає вкладки у верхній Додатковій панелі керування (`File Type`, `Loupe`, `Mask`)
- **THEN** зверху відображаються таби з іконками та малими лейблами поточного стану (наприклад `Auto` або `.JPG` на `File Type`, `2x`/`4x`/`8x` на `Loupe` лише коли увімкнено, і порожньо коли вимкнено), один із табів завжди активний і відкриває відповідну панель налаштувань безпосередньо під рядком табів, а навіть при відкритому іншому табі користувач бачить поточні обрані режими на сусідніх табах

#### Scenario: Secondary Control Panel hosts color-matched File Type button group without label
- **WHEN** у Додатковій панелі керування відкрито таб `File Type`
- **THEN** під табами відображається універсальна група кнопок вибору формату (`AUTO`, `.PNG`, `.JPG`, `.WEBP`, `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF`) без текстового підпису `File Type`, де кольори кнопок розширень збігаються з кольорами відповідних лейблів у Project Folder і зберігаються незалежно від обраного інструменту, а поруч розміщується кнопка `"Apply now"` без додавання окремої вкладки інструменту в рядку табів Інструментів

#### Scenario: Apply now button stays disabled for Auto, matching active format, missing file, or busy state
- **WHEN** воркер не запущений або зайнятий, не обрано активний файл, обрано формат `AUTO`, або поточна активна версія активного файлу вже має обраний формат (включно з нормалізацією `.jpeg` як `.JPG` та `.tif` як `.TIFF`)
- **THEN** кнопка `"Apply now"` перебуває у неактивному стані (`disabled`)

#### Scenario: Apply now button becomes enabled when non-Auto format differs from active version format
- **WHEN** воркер запущений і вільний, обрано активний файл, а в групі `File Type` обрано будь-який не-`AUTO` формат (`.PNG`, `.JPG`, `.WEBP`, `.AVIF`, `.TIFF`, `.GIF`, `.ICO`, `.BMP`, `.HEIC`, `.HEIF`), що відрізняється від формату поточної активної версії файлу
- **THEN** кнопка `"Apply now"` стає активною (`enabled`)

#### Scenario: Clicking Apply now converts only the current active file into a new version
- **WHEN** користувач натискає активну кнопку `"Apply now"` (навіть якщо в Project Folder увімкнено мульти-виділення)
- **THEN** фронтенд викликає `studio.process` із `tool = "convert"` лише для поточного активного файлу та обраного `output_format`, створює нову активну версію файлу у вибраному форматі, оновлює список файлів, версій, полотно та робить доступною дію `Undo`

#### Scenario: Incompatible input format displays conversion guidance notice in tool options panel
- **WHEN** обрано файловий інструмент (не `Generate`) і активний файл має формат поточної версії, який відсутній у списку підтримуваних форматів обраного інструмента (`tool_supported_formats[tool]`)
- **THEN** на панелі опцій обраного інструменту (`#tool-options`) відображається попередження про те, що цей інструмент не може працювати з форматом поточного файлу, із закликом спершу виконати конвертацію в підтримуваний формат та точним переліком доступних підтримуваних форматів, кнопка `Process` стає неактивною (`disabled`), а кнопка `"Apply now"` залишається доступною для конвертації

#### Scenario: Secondary Control Panel hosts 2x Loupe toggle and version pair selectors
- **WHEN** у Project Folder обрано активний файл із 2 або більше версіями (наприклад `Оригінал` та `v001`, `v002`) і відкрито таб `Loupe`
- **THEN** у панелі табу `Loupe` активні два компактні селектори версій («Попередня» та «Оброблена», які за замовчуванням обирають попередника та поточну активну версію), кнопка ввімкнення/вимкнення лупи та перемикач кратності (`2x`, `4x`, `8x`); коли лупу ввімкнено, на табі `Loupe` показується лейбл обраної кратності (`2x`/`4x`/`8x`), коли вимкнено — лейбл прихований; якщо файл має менше 2 версій або відкрито каскад мульти-виділення, перемикач лупи та селектори версій є неактивними (`disabled`)

#### Scenario: Selecting each tool updates dynamic option controls
- **WHEN** користувач перемикає таб інструменту в панелі інструментів (і формат активного файлу сумісний із цим інструментом або обрано `Generate`)
- **THEN** під рядком табів відображаються параметри лише активного інструменту (`2x / 4x` для `Upscale`; статус для `Enhance`; `Transparent / Color` + color picker для `Remove BG`; повзунок `Level` для `Blur BG`; у `Crop` — взаємно виключна група кнопок із `Keep aspect` першим, далі пресети `1:1`, `4:5`, `9:16`, `16:9`, `4:3`, `3:2` і `Custom` останнім; у `Resize` — взаємно виключна група кнопок `Keep aspect` та `Custom`; у `Magic Eraser` — статус готовності маски або підказка намалювати маску; у `Watermark Remover` — режим `Auto detection` або `Restricted to Mask`; у `Color` — стандартні повзунки корекції кольору та деталізації з кнопками `Apply` і `Reset`; у `Presets` — каталог пресетів, повзунок інтенсивності, специфічні опції обраного пресета та кнопка `Apply`; у `Generate` — вибір розміру в стилі `Resize`, селектор ШІ-моделі з 2 доступних, 1-рядкове авто-розгортане поле промпту та кнопка генерації; у `AI Edit` — статус маски, селектор ШІ-моделі з 2 доступних, 1-рядкове авто-розгортане поле промпту та кнопка застосування; у `Image Extend` — вибір 1 з 4 напрямків, розмір розширення в `px`, селектор ШІ-моделі з 2 доступних, 1-рядкове авто-розгортане поле промпту та кнопка застосування), причому в обох інструментах (`Crop` і `Resize`) компактні поля `<input>` ширини та висоти завжди відображаються в одному рядку з групою кнопок (у `Crop` для всіх режимів крім `Custom` зміна однієї сторони автоматично підганяє іншу під співвідношення в межах активного зображення, а в `Crop: Custom` обидві сторони редагуються незалежно в межах зображення; у `Resize: Keep aspect` зміна однієї сторони пропорційно перераховує іншу, а в `Resize: Custom` обидві сторони редагуються незалежно із дозволеним розтягуванням)

#### Scenario: Magic Eraser blocks processing without an enabled non-empty mask
- **WHEN** обрано інструмент `Magic Eraser`, а для активного файлу режим маски вимкнений або маска не містить зафарбованих пікселів
- **THEN** у панелі опцій `#tool-options` відображається підказка про необхідність увімкнути та намалювати маску, а кнопка `Process` (і `Process All`) лишається неактивною (`disabled`)

#### Scenario: Process and Process All respect active and selected state
- **WHEN** у режимі `Select` не виділено жодного файлу
- **THEN** зелені кнопки `Process` і `Process All` розміщуються на початку Панелі керування над Project Folder, кнопка `Process All` є неактивною (`disabled`), а кнопка `Process` обробляє поточний активний файл (або запускає генерацію у `Generate` при валідному промпті)

#### Scenario: Icon-only Undo button sits beside processing buttons and reverts last action
- **WHEN** користувач виконав одну або кілька операцій обробки (`Process`, `Process All`, `Apply`, `Apply now` або `Generate`)
- **THEN** іконкова кнопка `Undo` (без текстового підпису, з відповідною іконкою та tooltip) поруч із `Process` / `Process All` стає активною, а при натисканні скасовує останню дію обробки (включно з фізичним видаленням створеного файла чи файлів пакетної операції та поверненням попередніх активних версій)

#### Scenario: Undo button stays disabled when undo stack is empty or worker is busy
- **WHEN** стек скасування порожній, воркер відключений або триває операція обробки/завантаження
- **THEN** кнопка `Undo` перебуває у неактивному стані (`disabled`)

#### Scenario: Open Folder button in Control Panel opens workspace directory on PC
- **WHEN** користувач натискає кнопку відкриття папки у Панелі керування
- **THEN** фронтенд викликає опкод `studio.open_folder`; якщо системне відкриття виконалось (`opened = true`), папка відкривається у файловому менеджері, а якщо системний sandbox обмежує запуск файлового менеджера (`opened = false`), фронтенд автоматично копіює точний шлях `working_dir` у буфер обміну та показує підказку (`Cmd+Shift+G` у Finder)

### Requirement: Interactive Preview Canvas with Dual Loupe and Time Machine Cascade
Полотно перегляду MUST автоматично масштабувати активну версію зображення (вписувати у доступну область, якщо воно більше за viewport, і показувати у масштабі `1:1`, якщо воно менше за доступну область) у чистому одношаровому перегляді без слайдера «До / Після», підтримувати live-рендер прев'ю на льоту під час налаштування `Color` або `Presets` без мутації файлів на диску, підтримувати опціональну плаваючу подвійну лупу з обраною кратністю (`2x`, `4x` або `8x` відносно поточного масштабу відображення на полотні) із двома синхронізованими віконцями для двох обраних версій (попередньої та обробленої), яка слідує за курсором поверх зображення, підтримувати інтерактивний шар напівпрозорої червоної маски поверх актуального зображення (коли режим маски увімкнений), у режимі `Crop` показувати поверх зображення інтерактивну білу рамку кадрування з напівпрозорим білим затіненням зовні (приховану в інших інструментах, включно з `Resize`), підтримувати центрований перспективний каскад у стилі Apple Time Machine при мульти-виділенні (5–7 передніх карток зі збільшеним вертикальним кроком і відходом назад у темряву), кнопки масштабування (`Zoom Out`, `Fit`, `100%`, `Zoom In`) у правому нижньому кутку полотна та умовне вікно навігації («пошукач» / minimap), розташоване **над** кнопками масштабування. Під час будь-якого масштабування чи прокрутки положення й розмір рамки пошукача MUST точно відповідати тій частині зображення, яку фактично бачить користувач у viewport (зі збереженням фокусної точки при зумі), а сам пошукач MUST завжди використовувати поточну активну версію зображення (активну оброблену версію або оригінал, якщо обрано `Оригінал`).

#### Scenario: Crop tool displays movable white crop frame with white outer veil over image
- **WHEN** обрано інструмент `Crop` і на полотні відкрито одиночне зображення
- **THEN** поверх зображення відображається біла рамка розміру та співвідношення сторін обраного режиму (центрирована за замовчуванням у межах поточної активної версії, наприклад `540×540` для `1:1` на `1080×540`), а область поза межами рамки затінюється напівпрозорим білим шаром; користувач може переміщати рамку в межах зображення та змінювати її розмір полями ширини/висоти для точного піксельного кадрування без масштабування (у режимі `Resize` рамка прихована)

#### Scenario: Initial canvas scaling respects image dimensions vs viewport
- **WHEN** на полотні відкривається одиночне зображення (оригінал або активна оброблена версія)
- **THEN** зображення займає максимум доступного простору полотна, якщо його натуральні розміри перевищують доступну область, або відображається в оригінальному масштабі 100% (`1:1`), якщо воно менше за доступну область

#### Scenario: Bottom-right zoom controls scale active image and reveal minimap navigator
- **WHEN** користувач натискає кнопки масштабування (`Zoom Out`, `Fit` — розгортання на всю робочу область, `100%` — оригінальний розмір `1:1`, `Zoom In`) або використовує `Ctrl/Cmd + Wheel` над полотном
- **THEN** активне зображення плавно масштабується зі збереженням поточної фокусної точки (центру видимої області або позиції курсора при колесі миші), і щойно масштабоване зображення перевищує видимі межі полотна, **над** кнопками масштабу з'являється пошукач, який показує мініатюру зображення з рамкою видимої області та дозволяє перетягуванням/кліком точно переміщати область перегляду

#### Scenario: Minimap viewport frame always matches visible image region across zoom and pan
- **WHEN** зображення збільшене (понад межі viewport по горизонталі та/або вертикалі) і користувач масштабує його (`Zoom In`, `Zoom Out`, `100%`, `Ctrl/Cmd + Wheel`), панорамує, змінює розмір вікна або взаємодіє з пошукачем
- **THEN** центр і межі рамки пошукача завжди точно співпадають із фактично видимою користувачем часткою зображення (зокрема, коли користувач бачить центр зображення, рамка пошукача розташована по центру мініатюри, а не зміщена у бік; на краях рамка не виходить за межі мініатюри навіть при мінімальному розмірі рамки, нестандартних співвідношеннях сторін чи наявності скролбарів)

#### Scenario: Minimap navigator always uses latest processed image when available
- **WHEN** активний файл має оброблену версію, обрану в роботу (включно з перемиканням між `v001`, `v002` чи повторною обробкою), або користувач перемкнув основу на `Оригінал`
- **THEN** пошукач відображає мініатюру саме поточної активної версії та обчислює пропорції й рамку видимої області відносно її актуальних розмірів; після вибору `Оригінал` або очищення результатів пошукач автоматично перемикається на оригінал

#### Scenario: Single processed image renders clean active version view without Before/After slider
- **WHEN** обрано один файл, для якого активною є оброблена версія (`is_processed = true`)
- **THEN** полотно завантажує активну оброблену версію та відображає її в чистому одношаровому перегляді без вертикального слайдера «До / Після» (із можливістю ввімкнути подвійну лупу для порівняння)

#### Scenario: Single file with Original selected as active base renders single original view
- **WHEN** користувач бере в роботу версію `Оригінал` для файлу, що вже має збережені версії в `output/`
- **THEN** полотно відображає одиночний перегляд оригіналу, а інструменти `Crop` / `Resize` оновлюють розміри під оригінал, зберігаючи всі існуючі проміжні версії в списку версій

#### Scenario: Active 2x Dual Loupe follows cursor and magnifies identical normalized zones of two selected versions
- **WHEN** кнопка лупи у Додатковій панелі керування активована з обраною кратністю (`2x`, `4x` або `8x`) і користувач переміщує курсор над одиночним зображенням на полотні
- **THEN** біля курсора (з автоматичним зміщенням від країв полотна, щоб не виходити за його межі) відображаються два поруч розташовані віконця лупи з підписами обраної попередньої та обробленої версій; обидва віконця синхронно збільшують однакову нормалізовану зону `(normX, normY)` під курсором із обраною кратністю (`2x`, `4x` або `8x`) відносно поточного масштабу відображення на полотні (навіть якщо дві версії мають різні піксельні розміри після `Upscale`, `Crop` або `Resize`), а при виході курсора за межі зображення або вимкненні кнопки лупи віконця приховуються

#### Scenario: Changing loupe version selectors updates comparison pair immediately
- **WHEN** лупа активна і користувач змінює версію в селекторі «Попередня» / «Оброблена» або перемикає кратність (`2x`, `4x`, `8x`) у Додатковій панелі керування
- **THEN** контролер завантажує байти обраної версії (через `studio.get_image` із `version_id` та кешуванням на клієнті) і оновлює відповідне віконце лупи з актуальною кратністю без зміни поточної активної версії «В роботі»

#### Scenario: Multi-selection renders Apple Time Machine cascade
- **WHEN** у режимі виділення обрано 2 або більше файлів
- **THEN** відображаються до 5–7 передніх карток без зміщення вправо (`translateX = 0`), зі збільшеним вертикальним відступом, зменшенням масштабу та затемненням/зникненням у темряву при відході назад (`translateZ`), із використанням легких прев'ю (`thumbUrl`) для задніх карток та повного перегляду активної версії для передньої картки

### Requirement: Interactive Per-File Mask Editor and Tool Mask Passing
Інтерфейс MUST надавати наскрізний редактор маски у вкладці `Mask` верхньої Додаткової панелі керування та інтерактивний шар заливки поверх актуального зображення на полотні перегляду. Маска MUST зберігатися окремо для кожного файлу проєкту, підтримувати тимчасове вимкнення/повторне ввімкнення без втрати намальованої області, повне незворотне очищення, налаштування розміру курсора, перемикання форми малювання (кругла кисть, квадратна кисть, заливка прямокутником), залишатися увімкненою після створення нової версії обробки та автоматично передаватися в усі інструменти, що підтримують ручну маску (`Magic Eraser`, `Watermark Remover`, `AI Edit`), коли вона увімкнена. Під час активного інструмента `Image Extend` ручне малювання й відображення користувацької маски MUST блокуватися, оскільки маска автоматично визначається зоною розширення.

#### Scenario: Toggling Mask enables painting cursor and semi-transparent red overlay over active image
- **WHEN** користувач активує кнопку-перемикач маски у панелі табу `Mask` (при відкритому одиночному зображенні на полотні та активному інструменті, відмінному від `Image Extend`)
- **THEN** поверх актуального зображення відображається збережена для цього файлу напівпрозора червона заливка маски, а курсор над зображенням набуває форми обраного інструмента малювання (`circle` — коло відповідного діаметра, `square` — квадрат відповідного розміру, `rect` — приціл/прямокутне виділення), дозволяючи зафарбовувати довільні зони прямо поверх зображення (зокрема з урахуванням поточного масштабу полотна)

#### Scenario: Deactivating and re-activating Mask hides overlay without losing mask data
- **WHEN** користувач намалював маску на зображенні, деактивує кнопку-перемикач маски, а згодом знову її активує
- **THEN** при деактивації напівпрозора червона заливка зникає з полотна, режим малювання вимикається, але намальована маска не стирається, і при повторній активації заливка повністю відновлюється у попередньому вигляді

#### Scenario: Clear Mask button permanently erases mask without undo recovery
- **WHEN** користувач натискає кнопку очищення маски у панелі табу `Mask`
- **THEN** уся намальована заливка маски для поточного файлу повністю стирається без можливості відновлення (включно з очищенням збереженого буфера маски для цього файлу)

#### Scenario: Brush size slider and shape selector control mask painting geometry
- **WHEN** користувач змінює значення повзунка розміру або обирає форму маски (`Кругла кисть`, `Квадратна кисть`, `Заливка прямокутником`)
- **THEN** при виборі круглої чи квадратної кисті розмір індикатора курсора та слід малювання оновлюються відповідно до заданого діаметра/сторони, а при виборі «Заливка прямокутником» затискання і перетягування курсора по зображенню малює прямокутну область із попереднім контуром, яка при відпусканні кнопки миші заповнюється напівпрозорою червоною заливкою маски

#### Scenario: Mask persists per file across file switching and remains enabled after processing
- **WHEN** користувач перемикається між різними файлами у Project Folder або запускає обробку інструментом (`Magic Eraser`, `Watermark Remover`, `AI Edit` чи іншим інструментом) для файлу з активною маскою
- **THEN** кожен файл зберігає власну окрему маску (як дані заливки, так і стан тумблера), а після створення нової версії обробки активного файлу маска цього файлу залишається увімкненою та видимою поверх нової версії (з пропорційним узгодженням координат за потреби)

#### Scenario: Mask-capable tools receive active mask automatically via zero-copy binary payload
- **WHEN** маска увімкнена і містить зафарбовану область, а користувач запускає обробку інструментом, що підтримує ручну маску (`Magic Eraser`, `Watermark Remover`, `AI Edit`)
- **THEN** фронтенд кодує маску у бінарний PNG `Uint8Array` (без base64 чи JSON-серіалізації пікселів) і передає її разом із запитом `studio.process`, а для `Watermark Remover` при вимкненій або порожній масці запит виконується без маски в режимі автоматичного пошуку вотермарок

#### Scenario: Image Extend disables manual mask painting and preserves prior mask state when switching back
- **WHEN** користувач активує вкладку `Image Extend` для файлу, у якого була увімкнена або намальована маска, та пробує малювати на полотні або змінювати ручну маску
- **THEN** ручне малювання по зображенню і показ/редагування ручної маски заблоковані (попередня намальована маска файлу не втрачається й відновлюється після переходу на інший інструмент)

### Requirement: Individual and Batch Result Controls
Користувач MUST мати змогу завантажити поточну активну оброблену версію або повністю очистити всі оброблені версії файлу (іконкові кнопки `Download` і `Restore` на полотні), а також експортувати всі проміжні результати чи очистити всю папку `output/` (іконкові кнопки `Restore All` і `Download All`, розміщені у Панелі керування після блоку запуску обробки та `Undo`), об'єднані у відповідні button groups з підказками при наведенні.

#### Scenario: Per-image Download and Restore appear on processed image
- **WHEN** активна робоча версія на полотні є обробленою версією (`is_processed = true`)
- **THEN** поверх зображення відображається згрупована панель іконкових кнопок `Download` (скачує саме поточну активну версію) та `Restore` (видаляє всі збережені версії цього файлу з `output/` і повертає до оригіналу) з підказками (`title`)

#### Scenario: Bottom-right Download All and Restore All reflect processed count and busy state
- **WHEN** у `output/` немає жодної збереженої проміжної версії або триває обробка
- **THEN** кнопки `Restore All` і `Download All`, розташовані у Панелі керування після `Process`/`Process All` та `Undo`, є неактивними (`disabled`), а за наявності збережених версій і простою `Download All` скачує `.zip` архів з усіма проміжними версіями у структурі `<stem>/<stem>-vNNN.<ext>` через `studio.download_zip`, тоді як `Restore All` видаляє всі версії та підпапки в `output/`

### Requirement: Icon-First Button Ergonomics, Button Groups, and Native Context Menu Suppression
Усі кнопки дій інтерфейсу MUST використовувати зрозумілі SVG-іконки з інформативними tooltip-підказками (зокрема іконкова кнопка `Undo` без тексту), суміжні кнопки в межах однієї панелі MUST об'єднуватися у візуальні групи (`button groups`), а стандартне контекстне меню браузера/веб-в'ю MUST бути заблоковане на всьому інтерфейсі AI Photo Studio, за винятком змонтованого SDK-контейнера Dev Mode логів (`#jetpack-log-terminal-host`), де нативне виділення та контекстне копіювання залишаються доступними.

#### Scenario: Action buttons render icons with accessible tooltips and connected group styling
- **WHEN** інтерфейс рендерить панелі дій (Панель керування з `Process`/`Process All`, `Undo`, `Restore All`/`Download All` і `Open Folder`, шапку Project Folder, групу дій на зображенні, дії версій і панель масштабу з `Fit`/`100%`)
- **THEN** кожна кнопка дії відображається у вигляді компактної іконки з `title`/`aria-label` (без текстового лейбла на `Undo`), кнопки `Process` і `Process All` мають виразне зелене оформлення, а сусідні кнопки однієї групи візуально з'єднані в суцільну групу кнопок

#### Scenario: Default browser context menu is suppressed globally
- **WHEN** користувач виконує правий клік у будь-якій точці робочого інтерфейсу AI Photo Studio проти правого кліку всередині `#jetpack-log-terminal-host`
- **THEN** у робочому інтерфейсі стандартне контекстне меню браузера не з'являється (а на елементах файлів відкривається лише кастомне напівпрозоре вікно деталей файлу), тоді як події всередині `#jetpack-log-terminal-host` не перехоплюються

### Requirement: Live Color Correction Tool with Explicit Apply Commit
Інтерфейс MUST надавати інструмент `Color` (`color_correction`) зі стандартними фотографічними повзунками (`Brightness`, `Contrast`, `Saturation`, `Vibrance`, `Temperature`, `Tint`, `Red`, `Green`, `Blue`, `Sharpness`), які миттєво (на льоту) відображають зміну кольорів і різкості на поточному зображенні в полотні перегляду без звернення до воркера й без створення проміжних версій. Нова версія файлу MUST фіксуватися виключно після натискання кнопки `Apply` (або `Process` / `Process All`), після чого повзунки повертаються до нейтральних значень (`0`).

#### Scenario: Adjusting color sliders updates canvas preview live without creating versions
- **WHEN** користувач обирає вкладку `Color` і пересуває один або кілька повзунків (`Brightness`, `Contrast`, `Saturation`, `Vibrance`, `Temperature`, `Tint`, `Red`, `Green`, `Blue`, `Sharpness`)
- **THEN** полотно перегляду негайно оновлює візуалізацію активної версії зображення відповідно до значень усіх повзунків, не викликаючи `studio.process` і не збільшуючи лічильник версій файлу на диску

#### Scenario: Apply button stays disabled when all color sliders are neutral
- **WHEN** усі повзунки `Color` перебувають у початковому нейтральному положенні (`0`), або воркер зайнятий/відключений, або відсутній активний файл
- **THEN** кнопка `Apply` (та `Reset`, а також `Process` / `Process All` для `color_correction`) є неактивними (`disabled`)

#### Scenario: Clicking Apply commits a single new version and resets sliders
- **WHEN** користувач налаштував один або кілька повзунків `Color` і натискає `Apply` (або `Process`)
- **THEN** фронтенд викликає `studio.process` із `tool = "color_correction"` і поточними параметрами повзунків, створює рівно одну нову монотонну версію `v<NNN>`, додає її до `Undo`, оновлює активну версію на полотні та скидає всі повзунки `Color` у нейтральний стан (`0`), щоб уникнути подвійного накладання живого прев'ю

#### Scenario: Reset button restores neutral slider values and original active preview
- **WHEN** користувач натискає кнопку `Reset` у панелі `Color`
- **THEN** усі повзунки повертаються до `0`, а полотно одразу відображає незмінену поточну активну версію без звернення до воркера

### Requirement: Curated Photo Presets Tool with Context-Sensitive Options and Sequential Versioning
Інтерфейс MUST надавати інструмент `Presets` (`presets`) із каталогом 14 популярних пресетів (`Sepia`, `Monochrome`, `Old Photo`, `Vintage Film`, `Cinematic`, `Golden Hour`, `Cool Arctic`, `Vivid Pop`, `Matte Pastel`, `Dramatic Noir`, `Bleach Bypass`, `Cyberpunk Neon`, `Cross Process`, `Warm Portrait`). Для обраного пресета MUST відображатися повзунок інтенсивності (`Intensity`) та **лише специфічні опції саме цього пресета** (специфічні опції інших пресетів не повинні відображатися). Кожне застосування пресета через кнопку `Apply` (або `Process` / `Process All`) MUST створювати нову активну версію `v<NNN>`, дозволяючи послідовно застосовувати кілька пресетів один за одним.

#### Scenario: Selecting a preset reveals intensity slider and strictly its own specific options
- **WHEN** користувач обирає пресет у вкладці `Presets` (наприклад `Old Photo`, а потім перемикається на `Monochrome`)
- **THEN** у панелі `#tool-options` відображається повзунок `Intensity` (`0..100%`) і лише специфічні контролі обраного пресета (`Grain`, `Vignette`, `Yellowing` для `Old Photo`; після перемикання на `Monochrome` попередні опції зникають і відображаються лише `Contrast` та `Channel Filter`), а на полотні в реальному часі відображається живе прев'ю обраного пресета

#### Scenario: Applying presets sequentially stacks new versions without overwriting earlier steps
- **WHEN** користувач обирає пресет (наприклад `Vintage Film`), налаштовує `Intensity` та специфічні опції й натискає `Apply`, а потім обирає інший пресет (наприклад `Old Photo`) і знову натискає `Apply`
- **THEN** перше застосування створює версію `v001` і встановлює її активною основою (вимикаючи дубльоване живе прев'ю на полотні), а друге застосування бере вхід із `v001` і створює `v002`, зберігаючи обидві версії в історії файлу та підтримуючи `Undo`

### Requirement: Full Frontend Internationalization (en and uk)
Every user-facing string in the frontend (`index.html`, `src/main.ts`, `src/studio-controller.ts`, `src/color-engine.ts`) — including headings, tool tabs, tool options, preset names/descriptions, tooltips, `aria-label` attributes, file metadata labels, progress stages, and toast/status messages — MUST be externalized into flat `locales/en.json` and `locales/uk.json` catalogs, wired via `@jetpack-desktop/client`'s `createI18n`, `resolveLanguage`, `client.getLanguage()`, and `client.onLanguageChanged(...)`, and pass `jetpack i18n check . --strict` with zero missing keys, orphan keys, or `{placeholder}` mismatches.

#### Scenario: Initial language resolution and reactive desktop language switching
- **WHEN** the app loads with `?lang=uk` (or `?lang=en`, or an unsupported tag) or JetPack emits a language change event via `onLanguageChanged`
- **THEN** `resolveLanguage({ supportedLocales: ['en', 'uk'] })` selects `'uk'` or falls back to `'en'`, `document.documentElement.lang` updates, and the UI re-renders all labels, tooltips, tool options, presets, and status/toast strings in the active language without reloading the page

#### Scenario: Strict i18n parity check validates English and Ukrainian catalogs
- **WHEN** `npm run i18n:sync` and `npm run i18n:check` (`jetpack i18n check . --strict`) are executed
- **THEN** `locales/en.json` and `locales/uk.json` are valid flat JSON objects with identical key sets and matching `{placeholder}` tokens

### Requirement: Dev Mode Log Terminal Host Compatibility and Diagnostic Error Logging
The AI Photo Studio host stylesheet and root event handlers MUST NOT obstruct text selection (`user-select: text`), pointer interaction (`pointer-events: auto`), keyboard copy (`Cmd+C`/`Ctrl+C`), or layout offset reservation (`--jetpack-log-terminal-offset`) on `#jetpack-log-terminal-host` / `JetPackLogTerminal`, and connection error handling MUST log structured `JetPackClientError` details including `err.cause` (walking nested causes cleanly) without masking `DAEMON_NOT_RUNNING` or altering the built-in install-gate overlay.

#### Scenario: Host CSS and keyboard handlers allow selecting and copying Dev Mode logs
- **WHEN** `JetPackLogTerminal` is mounted at `#jetpack-log-terminal-host` while `body` enforces `user-select: none` and workspace `keydown` listeners are active
- **THEN** `#jetpack-log-terminal-host` retains `user-select: text` and `pointer-events: auto`, `.studio-shell` subtracts `var(--jetpack-log-terminal-offset, 0px)` from its viewport height, and keyboard shortcuts (`Cmd+C`/`Ctrl+C`, `Space`) inside `#jetpack-log-terminal-host` are never intercepted by studio workspace handlers

#### Scenario: Connection error logging surfaces err.cause without masking DAEMON_NOT_RUNNING
- **WHEN** `connectStudioClient` rejects with `JetPackClientError('DAEMON_NOT_RUNNING', ..., { cause })` or another connection error
- **THEN** the catch handler logs the error code, message, and full `err.cause` diagnostic chain to the console for browser vs WebView troubleshooting while still setting `status.daemonNotRunning` cleanly for `DAEMON_NOT_RUNNING`

### Requirement: Auto-Expanding Full-Width Prompt Input Control
Усі три генеративні інструменти (`Generate`, `AI Edit`, `Image Extend`) MUST використовувати уніфіковане поле вводу промпту на всю ширину панелі `#tool-options`, яке у стані без фокуса має компактну висоту в `1` рядок, а при отриманні фокуса плавно розгортається до висоти `8` рядків із вертикальним скролом (`overflow-y: auto`), якщо текст перевищує `8` рядків, без скидання позиції курсора чи втрати фокуса при перемальовуванні панелі.

#### Scenario: Prompt field stays 1 row tall at full panel width when unfocused
- **WHEN** користувач відкриває вкладку `Generate`, `AI Edit` або `Image Extend`, і поле промпту не має фокуса
- **THEN** поле `<textarea>` займає всю доступну ширину панелі опцій і має висоту рівно в `1` рядок

#### Scenario: Prompt field expands to 8 rows with vertical scroll on focus
- **WHEN** поле промпту отримує фокус (`focus`)
- **THEN** воно розгортається у висоту на `8` рядків (зберігаючи ширину на всю панель), і при введенні тексту, що перевищує `8` рядків, з'являється вертикальний скрол усередині поля без втрати фокуса чи каретки

#### Scenario: Prompt field collapses back to 1 row when focus leaves
- **WHEN** фокус виходить із поля промпту (`blur`)
- **THEN** поле повертається до компактної висоти в `1` рядок, зберігаючи введений текст промпту

### Requirement: Generative Image Creation Tool (Generate)
Інтерфейс MUST надавати інструмент `Generate` (`generate_image`), який не вимагає відкритого або виділеного файлу в Project Folder, дозволяє обрати розмір зображення за інтерфейсом, аналогічним до `Resize` (`Keep aspect` із пропорційним перерахунком або `Custom` із незалежними полями `W × H`), обрати одну з `2` доступних ШІ-моделей, ввести обов'язковий текстовий промпт у 1→8-рядковому полі й запустити генерацію кнопкою генерації в панелі опцій (або кнопкою `Process` у Панелі керування). Згенероване зображення MUST додаватися до Project Folder як повноцінний базовий файл `original` (на тому самому рівні, що й завантажені файли) та одразу відкриватися на полотні.

#### Scenario: Generate tool works even when Project Folder is empty
- **WHEN** у Project Folder немає жодного файлу, а користувач обирає вкладку `Generate`, вводить непорожній промпт, обирає модель і розмір (`W × H`) та натискає кнопку генерації
- **THEN** кнопка генерації (і кнопка `Process`) активна, клік запускає `studio.generate`, показує прогрес і додає згенерований файл до Project Folder як новий `original` (`version_count = 1`, `active_version_id = "original"`) з автоматичним відкриттям на полотні

#### Scenario: Generate size selector mirrors Resize mode behavior and validates non-empty prompt
- **WHEN** користувач у `Generate` перемикає `Keep aspect` / `Custom` і змінює `W` або `H`, або залишає поле промпту порожнім
- **THEN** у режимі `Keep aspect` зміна однієї сторони пропорційно перераховує іншу, у `Custom` обидві сторони редагуються незалежно, а при порожньому промпті кнопка генерації та кнопка `Process` залишаються неактивними (`disabled`)

#### Scenario: Generated original supports subsequent versioned editing and Undo
- **WHEN** користувач генерує зображення через `Generate`, а далі застосовує до нього будь-який інший інструмент (або натискає `Undo` одразу після генерації)
- **THEN** подальші редагування створюють версії `v001`, `v002` у `output/<stem>/` ідентично до звичайних файлів, а `Undo` одразу після генерації видаляє створений `original`-файл із робочої папки й Project Folder

### Requirement: Prompt-Guided AI Mask Edit Tool (AI Edit)
Інтерфейс MUST надавати інструмент `AI Edit` (`ai_edit`), панель опцій якого містить вибір з `2` доступних ШІ-моделей inpainting, статус активної маски зі швидким переходом до вкладки `Mask`, авто-розгортане поле промпту (`1` → `8` рядків) та кнопку запуску (разом із `Process` / `Process All`). Інструмент MUST вимагати як увімкненої непорожньої маски, так і непорожнього промпту, і створювати нову монотонну версію `v<NNN>` для кожного запуску.

#### Scenario: AI Edit blocks execution until both mask and prompt are present
- **WHEN** обрано `AI Edit`, але для активного файлу маска вимкнена/порожня АБО поле промпту порожнє
- **THEN** панель `#tool-options` показує відповідну підказку, а кнопки запуску (`Apply`, `Process`, `Process All`) є неактивними (`disabled`)

#### Scenario: AI Edit submits binary mask, prompt, and model_id and creates new version
- **WHEN** активний файл має увімкнену непорожню маску, введено непорожній промпт і обрано одну з двох моделей, а користувач натискає кнопку запуску (`Apply` або `Process`)
- **THEN** фронтенд надсилає `studio.process` із `tool = "ai_edit"`, `params = { prompt, model_id }` та zero-copy бінарним PNG маски, створює нову активну версію `v<NNN>` у `output/<stem>/` й оновлює полотно

### Requirement: AI Image Extend Tool with Automatic Expansion Mask (Image Extend)
Інтерфейс MUST надавати інструмент `Image Extend` (`image_extend`), який дозволяє обрати рівно **один** із чотирьох напрямків розширення за раз (`Left`, `Right`, `Up`, `Down`), задати величину розширення в пікселях (`extend_px`), обрати одну з `2` доступних ШІ-моделей, опціонально ввести промпт у 1→8-рядковому полі й запустити генерацію. На полотні перегляду MUST відображатися зона розширення в обраному напрямку з напівпрозорим червоним накладанням автоматичної маски, а ручне зафарбовування додаткової маски MUST бути вимкнене.

#### Scenario: Selecting direction and pixel amount previews expansion zone with automatic mask on canvas
- **WHEN** на полотні відкрито одиночне зображення, обрано `Image Extend`, обрано один із чотирьох напрямків (`Left`, `Right`, `Up` або `Down`) і задано розмір розширення в пікселях (наприклад `256 px`)
- **THEN** кнопка обраного напрямку стає активною (взаємно виключно з іншими трьома напрямками), панель показує очікувані нові розміри зображення, а полотно перегляду показує зону розширення біля відповідного краю зображення з автоматичним напівпрозорим червоним підсвічуванням маски

#### Scenario: Image Extend runs with optional prompt and creates a new expanded version
- **WHEN** користувач обрав напрямок, величину розширення та модель у `Image Extend` (із введеним промптом або з порожнім промптом) і запускає обробку
- **THEN** фронтенд надсилає `studio.process` із `tool = "image_extend"`, `params = { extend_direction, extend_px, model_id, prompt }` без ручної маски (`has_mask = false`), створює нову версію `v<NNN>` зі збільшеним у вибраному напрямку полотном, оновлює перегляд та підтримує `Undo`

