---
name: add-translations
description: Externalize JetPack app copy into locales/*.json, add languages (e.g. uk) with jetpack i18n, wire createI18n and client.language (JETPACK_LANG), and verify strict English (en) fallback parity.
---

# Add & Verify JetPack App Translations

**Golden Rule:** English (`"en"`) is ALWAYS the canonical source catalog (`locales/en.json`), the default runtime language, and the automatic per-key / per-locale fallback whenever a requested language is missing or partial.

## 1. Frontend Internationalization (`@jetpack-desktop/client`)

1. **Scaffold or initialize `locales/en.json`**:
   ```bash
   jetpack i18n init .
   ```
   Move every hardcoded user-facing heading, button, badge, and status string into flat key-value pairs inside `locales/en.json` (using `{name}` tokens for dynamic placeholders).

2. **Add a target language catalog (e.g., Ukrainian `uk`)**:
   ```bash
   jetpack i18n add uk .
   ```
   Translate values in `locales/uk.json` while keeping every key name and `{placeholder}` token identical to `locales/en.json`.

3. **Wire `createI18n` + `resolveLanguage` + `JetPackAppClient`**:
   ```ts
   import { createI18n, JetPackAppClient, resolveLanguage } from '@jetpack-desktop/client';
   import en from '../locales/en.json' with { type: 'json' };
   import uk from '../locales/uk.json' with { type: 'json' };

   const i18n = createI18n({
     catalogs: { en, uk },
     initialLocale: resolveLanguage({ supportedLocales: ['en', 'uk'] }),
   });

   const client = new JetPackAppClient();
   client.onLanguageChanged((lang) => {
     i18n.setLocale(lang);
     document.documentElement.lang = i18n.getLocale();
   });
   ```
   JetPack automatically forwards `?lang=<code>` in the launch URL and exposes the user's selected language via `client.getLanguage()` and `JetPackControlBar`. Unsupported tags fall back cleanly to `'en'`.

## 2. Python Worker Localization (`jetpack_sdk`)

When your Python worker emits user-facing status or error strings, read `client.language` (populated automatically by `jetpack-daemon` via `JETPACK_LANG`, defaulting to `"en"`):

```python
from jetpack_sdk import JetPackClient

MESSAGES = {
    "en": {"done": "Processed {count} item(s)."},
    "uk": {"done": "Оброблено елементів: {count}."},
}

def localize(client: JetPackClient, key: str, **params: object) -> str:
    lang = client.language if client.language in MESSAGES else "en"
    template = MESSAGES[lang].get(key) or MESSAGES["en"][key]
    return template.format(**params)
```

## 3. Sync & Verify Parity

Whenever you add, rename, or remove translation keys in `locales/en.json`:

```bash
npm run i18n:sync
npm run i18n:check
jetpack i18n check . --strict
```

`jetpack i18n check` guarantees valid flat UTF-8 JSON, detects orphan keys, and fails on `{placeholder}` mismatches before packaging (`npm run package`). Keep runtime `locales/*.json` in your app assets (never inside `.agents/` or `.cursor/`, which are excluded from OCI bundles).
