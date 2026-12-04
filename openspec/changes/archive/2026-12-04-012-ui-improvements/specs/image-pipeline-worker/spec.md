# image-pipeline-worker Specification Delta

## ADDED Requirements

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

## MODIFIED Requirements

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

### Requirement: Prompt-Guided AI Mask Edit Tool (ai_edit)
Пайплайн MUST підтримувати інструмент `ai_edit` у `studio.process`, який приймає непорожню бінарну маску (через zero-copy payload `has_mask = true`, у тому числі з кількома розірваними зафарбованими областями), непорожній `prompt` і `model_id` (одна з 2 підтримуваних локальних моделей inpainting, наприклад `sd_15_inpaint` або `dreamshaper_8_inpaint`), виконує локальний prompt-guided inpainting під захистом `_gpu_semaphore`, строго зберігає пікселі поза маскою (та альфа-канал джерела за наявності) й записує результат як нову монотонну версію `v<NNN>.<ext>` у `<working_dir>/output/<stem>/` із записом у `Undo`.

#### Scenario: AI Mask Edit modifies strictly the masked region according to prompt and model
- **WHEN** клієнт викликає `studio.process` із `tool = "ai_edit"`, непорожньою бінарною маскою (однією областю або кількома розірваними областями), непорожнім `prompt` та валідним `model_id`
- **THEN** воркер декодує маску під розмір активної версії зображення, запускає обрану модель inpainting під `_gpu_semaphore` для всієї зафарбованої площі включно з усіма розірваними компонентами, композитує результат строго в межах маски зі збереженням пікселів поза маскою та створює нову активну версію `v<NNN>`

#### Scenario: AI Mask Edit rejects missing mask, empty mask, empty prompt, or unknown model
- **WHEN** клієнт викликає `studio.process` із `tool = "ai_edit"` без маски, з порожньою маскою, з порожнім промптом або невідомим `model_id`
- **THEN** воркер відхиляє запит із локалізованою `PipelineError` / `system.error` без створення нового файлу версії
