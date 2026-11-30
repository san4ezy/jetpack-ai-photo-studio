import {
  createI18n,
  normalizeLanguageTag,
  resolveLanguage,
  type TranslationParams,
} from '@jetpack-desktop/client';
import en from '../locales/en.json';
import uk from '../locales/uk.json';

export const SUPPORTED_LOCALES = ['en', 'uk'] as const;
export type StudioLocale = (typeof SUPPORTED_LOCALES)[number];
export type StudioTranslationKey = keyof typeof en;
export type StudioTranslator = (key: StudioTranslationKey, params?: TranslationParams) => string;

export const studioI18n = createI18n({
  catalogs: { en, uk },
  defaultLocale: 'en',
  initialLocale: resolveLanguage({
    supportedLocales: SUPPORTED_LOCALES,
    fallbackLocale: 'en',
  }),
});

export function t(key: StudioTranslationKey, params?: TranslationParams): string {
  return studioI18n.t(key, params);
}

export function tDynamic(key: string, params?: TranslationParams, fallback?: string): string {
  if (Object.prototype.hasOwnProperty.call(en, key)) {
    return studioI18n.t(key as StudioTranslationKey, params);
  }
  return fallback ?? key;
}

export function getActiveLocale(): StudioLocale {
  const norm = normalizeLanguageTag(studioI18n.getLocale());
  return norm === 'uk' ? 'uk' : 'en';
}

export function getDateLocale(): string {
  return getActiveLocale() === 'uk' ? 'uk-UA' : 'en-US';
}

export function applyLanguage(lang?: string | null): StudioLocale {
  const resolved = resolveLanguage({
    preferredLanguage: lang,
    supportedLocales: SUPPORTED_LOCALES,
    fallbackLocale: 'en',
  });
  studioI18n.setLocale(resolved);
  const active = getActiveLocale();
  if (typeof document !== 'undefined') {
    document.documentElement.lang = active;
    document.title = t('app.title');
  }
  return active;
}
