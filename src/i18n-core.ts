export type LanguageParamValue = string | number | boolean;
export type TranslationParams = Record<string, LanguageParamValue>;

export interface ResolveLanguageOptions {
  url?: string | null;
  search?: string | null;
  daemonLanguage?: string | null;
  preferredLanguage?: string | null;
  supportedLocales?: readonly string[];
  supported?: readonly string[];
  fallbackLocale?: string;
  defaultLocale?: string;
}

export interface CreateI18nOptions<TDict extends Record<string, string>> {
  catalogs: {
    en: TDict;
  } & Record<string, Partial<TDict> | TDict>;
  defaultLocale?: string;
  initialLocale?: string | null;
}

export interface JetPackI18n<TDict extends Record<string, string>> {
  readonly locale: string;
  t(key: keyof TDict & string, params?: TranslationParams): string;
  getLocale(): string;
  setLocale(tag?: string | null): string;
  getSupportedLocales(): string[];
  onChange(listener: (locale: string) => void): () => void;
}

const MAX_LANGUAGE_TAG_LENGTH = 16;
const SAFE_LANGUAGE_TAG_REGEX = /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/;

export function normalizeLanguageTag(tag?: string | null): string | null {
  if (typeof tag !== 'string') {
    return null;
  }
  const trimmed = tag.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LANGUAGE_TAG_LENGTH) {
    return null;
  }
  if (!SAFE_LANGUAGE_TAG_REGEX.test(trimmed)) {
    return null;
  }
  const primary = trimmed.replace(/_/g, '-').split('-', 1)[0]?.toLowerCase() ?? '';
  if (primary.length < 2 || primary.length > 3) {
    return null;
  }
  return primary;
}

function extractLangQueryParam(options: ResolveLanguageOptions): string | null {
  if (typeof options.url === 'string' && options.url.trim().length > 0) {
    try {
      const parsed = new URL(options.url, 'http://127.0.0.1');
      return normalizeLanguageTag(parsed.searchParams.get('lang'));
    } catch {
      return null;
    }
  }
  let search: string | null = null;
  if (options.search !== undefined) {
    search = options.search;
  } else if (typeof globalThis !== 'undefined') {
    const loc = (globalThis as { location?: { search?: unknown } }).location;
    if (loc && typeof loc.search === 'string') {
      search = loc.search;
    }
  }
  if (!search) {
    return null;
  }
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    return normalizeLanguageTag(params.get('lang'));
  } catch {
    return null;
  }
}

export function resolveLanguage(options: ResolveLanguageOptions = {}): string {
  const rawSupported = options.supportedLocales ?? options.supported ?? [];
  const normalizedSupported: string[] = [];
  for (const item of rawSupported) {
    const norm = normalizeLanguageTag(item);
    if (norm && !normalizedSupported.includes(norm)) {
      normalizedSupported.push(norm);
    }
  }
  const fallbackPref =
    normalizeLanguageTag(options.fallbackLocale ?? options.defaultLocale ?? 'en') ?? 'en';
  const fallback =
    normalizedSupported.length === 0 || normalizedSupported.includes('en')
      ? 'en'
      : normalizedSupported.includes(fallbackPref)
        ? fallbackPref
        : (normalizedSupported[0] ?? 'en');

  const candidates = [
    normalizeLanguageTag(options.preferredLanguage),
    extractLangQueryParam(options),
    normalizeLanguageTag(options.daemonLanguage),
  ];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    if (normalizedSupported.length === 0 || normalizedSupported.includes(candidate)) {
      return candidate;
    }
  }
  return fallback;
}

function interpolateParams(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) {
      return match;
    }
    const val = params[name];
    if (val === undefined || val === null) {
      return match;
    }
    return String(val);
  });
}

export function createI18n<TDict extends Record<string, string>>(
  options: CreateI18nOptions<TDict>
): JetPackI18n<TDict> {
  if (!options || !options.catalogs || typeof options.catalogs.en !== 'object' || !options.catalogs.en) {
    throw new Error('createI18n requires catalogs.en to be defined');
  }
  const normalizedCatalogs = new Map<string, Partial<TDict>>();
  const supportedLocales: string[] = [];
  const enNorm = 'en';
  normalizedCatalogs.set(enNorm, options.catalogs.en);
  supportedLocales.push(enNorm);

  for (const [rawCode, dict] of Object.entries(options.catalogs)) {
    const code = normalizeLanguageTag(rawCode);
    if (!code || !dict || typeof dict !== 'object') {
      continue;
    }
    if (code === 'en') {
      normalizedCatalogs.set('en', dict);
      continue;
    }
    if (!normalizedCatalogs.has(code)) {
      supportedLocales.push(code);
    }
    normalizedCatalogs.set(code, dict);
  }

  const resolveForCatalogs = (tag?: string | null): string =>
    resolveLanguage({
      preferredLanguage: tag,
      search: '',
      supportedLocales,
      fallbackLocale: options.defaultLocale ?? 'en',
    });

  let activeLocale =
    options.initialLocale !== undefined
      ? resolveForCatalogs(options.initialLocale)
      : resolveLanguage({
          supportedLocales,
          fallbackLocale: options.defaultLocale ?? 'en',
        });

  const listeners = new Set<(locale: string) => void>();

  return {
    get locale(): string {
      return activeLocale;
    },
    getLocale(): string {
      return activeLocale;
    },
    getSupportedLocales(): string[] {
      return [...supportedLocales];
    },
    setLocale(tag?: string | null): string {
      const next = resolveForCatalogs(tag);
      if (next !== activeLocale) {
        activeLocale = next;
        for (const listener of Array.from(listeners)) {
          listener(activeLocale);
        }
      }
      return activeLocale;
    },
    onChange(listener: (locale: string) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    t(key: keyof TDict & string, params?: TranslationParams): string {
      const activeDict = normalizedCatalogs.get(activeLocale);
      const enDict = normalizedCatalogs.get('en') as TDict;
      const activeVal = activeDict?.[key];
      const fallbackVal = enDict[key];
      const raw =
        typeof activeVal === 'string' && activeVal.length > 0
          ? activeVal
          : typeof fallbackVal === 'string' && fallbackVal.length > 0
            ? fallbackVal
            : String(key);
      return interpolateParams(raw, params);
    },
  };
}
