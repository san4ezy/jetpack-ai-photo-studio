# Spec Delta: studio-web-ui

## MODIFIED Requirements

### Requirement: Icon-First Button Ergonomics, Button Groups, and Native Context Menu Suppression
Усі кнопки дій інтерфейсу MUST використовувати зрозумілі SVG-іконки з інформативними tooltip-підказками (зокрема іконкова кнопка `Undo` без тексту), суміжні кнопки в межах однієї панелі MUST об'єднуватися у візуальні групи (`button groups`), а стандартне контекстне меню браузера/веб-в'ю MUST бути заблоковане на всьому інтерфейсі AI Photo Studio, за винятком змонтованого SDK-контейнера Dev Mode логів (`#jetpack-log-terminal-host`), де нативне виділення та контекстне копіювання залишаються доступними.

#### Scenario: Action buttons render icons with accessible tooltips and connected group styling
- **WHEN** інтерфейс рендерить панелі дій (Панель керування з `Process`/`Process All`, `Undo`, `Restore All`/`Download All` і `Open Folder`, шапку Project Folder, групу дій на зображенні, дії версій і панель масштабу з `Fit`/`100%`)
- **THEN** кожна кнопка дії відображається у вигляді компактної іконки з `title`/`aria-label` (без текстового лейбла на `Undo`), кнопки `Process` і `Process All` мають виразне зелене оформлення, а сусідні кнопки однієї групи візуально з'єднані в суцільну групу кнопок

#### Scenario: Default browser context menu is suppressed globally
- **WHEN** користувач виконує правий клік у будь-якій точці робочого інтерфейсу AI Photo Studio проти правого кліку всередині `#jetpack-log-terminal-host`
- **THEN** у робочому інтерфейсі стандартне контекстне меню браузера не з'являється (а на елементах файлів відкривається лише кастомне напівпрозоре вікно деталей файлу), тоді як події всередині `#jetpack-log-terminal-host` не перехоплюються

## ADDED Requirements

### Requirement: Dev Mode Log Terminal Host Compatibility and Diagnostic Error Logging
The AI Photo Studio host stylesheet and root event handlers MUST NOT obstruct text selection (`user-select: text`), pointer interaction (`pointer-events: auto`), keyboard copy (`Cmd+C`/`Ctrl+C`), or layout offset reservation (`--jetpack-log-terminal-offset`) on `#jetpack-log-terminal-host` / `JetPackLogTerminal`, and connection error handling MUST log structured `JetPackClientError` details including `err.cause` (walking nested causes cleanly) without masking `DAEMON_NOT_RUNNING` or altering the built-in install-gate overlay.

#### Scenario: Host CSS and keyboard handlers allow selecting and copying Dev Mode logs
- **WHEN** `JetPackLogTerminal` is mounted at `#jetpack-log-terminal-host` while `body` enforces `user-select: none` and workspace `keydown` listeners are active
- **THEN** `#jetpack-log-terminal-host` retains `user-select: text` and `pointer-events: auto`, `.studio-shell` subtracts `var(--jetpack-log-terminal-offset, 0px)` from its viewport height, and keyboard shortcuts (`Cmd+C`/`Ctrl+C`, `Space`) inside `#jetpack-log-terminal-host` are never intercepted by studio workspace handlers

#### Scenario: Connection error logging surfaces err.cause without masking DAEMON_NOT_RUNNING
- **WHEN** `connectStudioClient` rejects with `JetPackClientError('DAEMON_NOT_RUNNING', ..., { cause })` or another connection error
- **THEN** the catch handler logs the error code, message, and full `err.cause` diagnostic chain to the console for browser vs WebView troubleshooting while still setting `status.daemonNotRunning` cleanly for `DAEMON_NOT_RUNNING`
