# Spec Delta: studio-web-ui

## MODIFIED Requirements

### Requirement: Two-Column Dark Frosted Glass Layout
The interface MUST maintain the dark frosted-glass two-column layout (`backdrop-filter: blur`, 1/3 left Project Folder + compact control strip, 2/3 right secondary control panel + toolbar + preview canvas + status footer) under the SDK-mounted `JetPackControlBar`, and MUST NOT render a custom `#connection-banner` duplicating the SDK's built-in pairing modal or blocking install-gate overlay; daemon-offline (`DAEMON_NOT_RUNNING`), already-running (`APP_IS_RUNNING`), worker-stopped (`onWorkerStopped`), and reconnect (`onDaemonReconnect`) transitions MUST be reflected cleanly in controller/footer state.

#### Scenario: Desktop layout maintains 1/3 to 2/3 split
- **WHEN** the application opens on a desktop viewport
- **THEN** the left column occupies ~1/3 width (min ~300px) with the compact single-row Control Strip above Project Folder, and the right column occupies 2/3 width with the matching-height Secondary Control Panel above the compact tool toolbar, preview canvas, and bottom status footer

#### Scenario: Redundant connection banner stays hidden during normal startup and connected state
- **WHEN** the application connects, is already connected, awaits `jetpack://pair` approval, or encounters `DAEMON_NOT_RUNNING` / `APP_IS_RUNNING` / `onWorkerStopped`
- **THEN** no custom `#connection-banner` element exists in `index.html` or `src/main.ts`; `@jetpack-desktop/client` renders the built-in blocking install-gate overlay (`posterUrl` + `downloadUrl`) and pairing prompt, while `StudioController` updates worker/client state cleanly across `onWorkerStopped`, `onAfterStop`, `onLaunch`, and `onDaemonReconnect`

## ADDED Requirements

### Requirement: Full Frontend Internationalization (en and uk)
Every user-facing string in the frontend (`index.html`, `src/main.ts`, `src/studio-controller.ts`, `src/color-engine.ts`) — including headings, tool tabs, tool options, preset names/descriptions, tooltips, `aria-label` attributes, file metadata labels, progress stages, and toast/status messages — MUST be externalized into flat `locales/en.json` and `locales/uk.json` catalogs, wired via `@jetpack-desktop/client`'s `createI18n`, `resolveLanguage`, `client.getLanguage()`, and `client.onLanguageChanged(...)`, and pass `jetpack i18n check . --strict` with zero missing keys, orphan keys, or `{placeholder}` mismatches.

#### Scenario: Initial language resolution and reactive desktop language switching
- **WHEN** the app loads with `?lang=uk` (or `?lang=en`, or an unsupported tag) or JetPack emits a language change event via `onLanguageChanged`
- **THEN** `resolveLanguage({ supportedLocales: ['en', 'uk'] })` selects `'uk'` or falls back to `'en'`, `document.documentElement.lang` updates, and the UI re-renders all labels, tooltips, tool options, presets, and status/toast strings in the active language without reloading the page

#### Scenario: Strict i18n parity check validates English and Ukrainian catalogs
- **WHEN** `npm run i18n:sync` and `npm run i18n:check` (`jetpack i18n check . --strict`) are executed
- **THEN** `locales/en.json` and `locales/uk.json` are valid flat JSON objects with identical key sets and matching `{placeholder}` tokens
