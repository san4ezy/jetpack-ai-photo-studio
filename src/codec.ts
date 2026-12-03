export const SUPPORTED_IMAGE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.tiff',
  '.tif',
  '.gif',
  '.ico',
  '.bmp',
  '.heic',
  '.heif',
] as const;

export interface DecodedEnvelope<TMeta> {
  meta: TMeta;
  binary: Uint8Array;
}

export function isSupportedImageFilename(filename: string): boolean {
  const trimmed = filename.trim();
  if (!trimmed || trimmed.startsWith('.')) return false;
  const dot = trimmed.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = trimmed.slice(dot).toLowerCase();
  return (SUPPORTED_IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * Decodes `[4-byte uint32 LE meta_len] + [UTF-8 JSON meta] + [raw binary bytes]`
 * using zero-copy `Uint8Array.subarray` slicing.
 */
export function decodeEnvelope<TMeta>(payload: Uint8Array): DecodedEnvelope<TMeta> {
  if (payload.byteLength < 4) {
    throw new Error(`Corrupt worker envelope: expected >= 4 bytes, got ${payload.byteLength}`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const metaLen = view.getUint32(0, true);
  if (4 + metaLen > payload.byteLength) {
    throw new Error(
      `Corrupt worker envelope: meta length ${metaLen} exceeds payload ${payload.byteLength}`
    );
  }
  const metaSlice = payload.subarray(4, 4 + metaLen);
  const metaJson = new TextDecoder().decode(metaSlice);
  const meta = JSON.parse(metaJson) as TMeta;
  const binary = payload.subarray(4 + metaLen);
  return { meta, binary };
}

export function sliceToUint8Array(
  binary: Uint8Array,
  offset: number,
  length: number
): Uint8Array {
  if (offset < 0 || length < 0 || offset + length > binary.byteLength) {
    throw new Error(
      `Binary slice out of bounds: offset=${offset}, length=${length}, total=${binary.byteLength}`
    );
  }
  return binary.subarray(offset, offset + length);
}

export function uint8ArrayToBlob(bytes: Uint8Array, mimeType: string): Blob {
  const copySafe =
    bytes.buffer instanceof ArrayBuffer
      ? (bytes as Uint8Array<ArrayBuffer>)
      : bytes.slice();
  return new Blob([copySafe], { type: mimeType });
}

export function sliceToBlobUrl(
  binary: Uint8Array,
  offset: number,
  length: number,
  mimeType: string
): string {
  const slice = sliceToUint8Array(binary, offset, length);
  return URL.createObjectURL(uint8ArrayToBlob(slice, mimeType));
}

export const STUDIO_APP_ID = 'dev.codingbro.ai-photo-studio';
export const DEV_STUDIO_APP_ID = 'com.dev.ai-photo-studio';

export function resolveOptionalAppIdOverride(
  pathname?: string,
  search?: string
): string | null {
  const override = resolveStudioAppId(pathname, search, '');
  return override || null;
}

export function resolveStudioAppId(
  pathname?: string,
  search?: string,
  fallbackAppId: string = STUDIO_APP_ID
): string {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  if (rawSearch) {
    try {
      const params = new URLSearchParams(rawSearch);
      const fromQuery = (params.get('app_id') || params.get('appId') || '').trim();
      if (fromQuery) return fromQuery;
    } catch {
      // Ignore malformed query strings
    }
  }

  const rawPath =
    pathname !== undefined
      ? pathname
      : typeof window !== 'undefined'
        ? window.location.pathname
        : '';
  const match = rawPath.match(/^\/apps\/([^/]+)/);
  if (match && match[1]) {
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      if (decoded) return decoded;
    } catch {
      if (match[1].trim()) return match[1].trim();
    }
  }

  return fallbackAppId;
}

export type JetPackEnvironmentMode = 'dev' | 'prod' | 'auto';

export interface EnvironmentPlanInput {
  viteJetPackEnv?: string | null;
  viteDev?: boolean;
  viteProd?: boolean;
  configuredEnvAppId?: string | null;
  urlAppId?: string | null;
}

export interface EnvironmentPlan {
  env: JetPackEnvironmentMode;
  effectiveEnv: 'dev' | 'prod';
  devAppId: string;
  prodAppId: string;
  resolvedAppId: string;
}

export function resolveConfiguredEnvMode(rawEnv?: string | null): JetPackEnvironmentMode {
  const raw = String(rawEnv ?? '').trim().toLowerCase();
  if (raw === 'dev' || raw === 'development') return 'dev';
  if (raw === 'prod' || raw === 'production') return 'prod';
  return 'auto';
}

export function resolveEffectiveEnvMode(
  mode: JetPackEnvironmentMode,
  viteDev?: boolean,
  viteProd?: boolean
): 'dev' | 'prod' {
  if (mode === 'dev' || mode === 'prod') return mode;
  if (viteDev === true && viteProd !== true) {
    return 'dev';
  }
  return 'prod';
}

export function resolveEnvironmentPlan(input: EnvironmentPlanInput): EnvironmentPlan {
  const env = resolveConfiguredEnvMode(input.viteJetPackEnv);
  const effectiveEnv = resolveEffectiveEnvMode(env, input.viteDev, input.viteProd);
  const urlAppId = typeof input.urlAppId === 'string' && input.urlAppId.trim() ? input.urlAppId.trim() : null;
  const configuredEnvAppId = String(input.configuredEnvAppId ?? '').trim();

  const devAppId =
    urlAppId ??
    (env === 'dev' && configuredEnvAppId ? configuredEnvAppId : DEV_STUDIO_APP_ID);
  const prodAppId =
    urlAppId ??
    (env === 'prod' && configuredEnvAppId ? configuredEnvAppId : STUDIO_APP_ID);
  const resolvedAppId = effectiveEnv === 'dev' ? devAppId : prodAppId;

  return {
    env,
    effectiveEnv,
    devAppId,
    prodAppId,
    resolvedAppId,
  };
}

export interface ClientErrorDiagnosticCause {
  name?: string;
  code?: string;
  message: string;
}

export interface ClientErrorDiagnostics {
  code: string | null;
  message: string;
  downloadUrl: string | null;
  causes: ClientErrorDiagnosticCause[];
  summary: string;
}

function readErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const raw = (err as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return null;
}

function readDownloadUrl(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'downloadUrl' in err) {
    const raw = (err as { downloadUrl?: unknown }).downloadUrl;
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return null;
}

export function formatClientErrorDiagnostics(err: unknown): ClientErrorDiagnostics {
  const code = readErrorCode(err);
  const downloadUrl = readDownloadUrl(err);
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err ?? 'Unknown error');

  const causes: ClientErrorDiagnosticCause[] = [];
  const seen = new Set<unknown>();
  if (typeof err === 'object' && err !== null) {
    seen.add(err);
  }
  let current: unknown =
    typeof err === 'object' && err !== null && 'cause' in err
      ? (err as { cause?: unknown }).cause
      : undefined;

  while (current !== undefined && current !== null && causes.length < 8) {
    if (typeof current === 'object') {
      if (seen.has(current)) break;
      seen.add(current);
    }
    const causeCode = readErrorCode(current);
    const causeName =
      current instanceof Error
        ? current.name
        : typeof current === 'object' && current !== null && 'name' in current
          ? String((current as { name?: unknown }).name ?? '') || undefined
          : undefined;
    const causeMessage =
      current instanceof Error
        ? current.message
        : typeof current === 'object' && current !== null && 'message' in current
          ? String((current as { message?: unknown }).message ?? '')
          : String(current);

    causes.push({
      ...(causeName ? { name: causeName } : {}),
      ...(causeCode ? { code: causeCode } : {}),
      message: causeMessage,
    });

    current =
      typeof current === 'object' && current !== null && 'cause' in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }

  const head = code ? `[${code}] ${message}` : message;
  const causeText =
    causes.length > 0
      ? causes
          .map((c) => {
            const prefixParts = [c.name, c.code ? `[${c.code}]` : null].filter(Boolean);
            return prefixParts.length > 0 ? `${prefixParts.join(' ')}: ${c.message}` : c.message;
          })
          .join(' -> ')
      : '';
  const summary = causeText ? `${head} | cause: ${causeText}` : head;

  return {
    code,
    message,
    downloadUrl,
    causes,
    summary,
  };
}
