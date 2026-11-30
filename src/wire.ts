import {
  JetPackAppClient,
  type AppPullProgress,
  type AppWorkerStoppedEvent,
  type ConnectAndEnsureAppOptions,
  type JetPackControlBarOptions,
} from '@jetpack-desktop/client';
import type { JetPackOpcodeMap } from './jetpack-env';

import {
  DEV_STUDIO_APP_ID,
  resolveOptionalAppIdOverride,
  STUDIO_APP_ID,
} from './codec';

export * from './codec';

export const JETPACK_DOWNLOAD_URL = 'https://github.com/jetpack-desktop/releases/releases/latest';

export type JetPackEnvironmentMode = 'dev' | 'prod' | 'auto';

export interface DaemonEndpointConfig {
  daemonPort: number;
  wsUrl: string;
  host: string;
}

function parseConfiguredDaemonPort(fallbackPort: number): number {
  const raw = import.meta.env?.VITE_JETPACK_DAEMON_PORT;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw.trim());
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return fallbackPort;
}

export function resolveConfiguredEnv(): JetPackEnvironmentMode {
  const raw = String(import.meta.env?.VITE_JETPACK_ENV ?? '').trim().toLowerCase();
  if (raw === 'dev' || raw === 'development') return 'dev';
  if (raw === 'prod' || raw === 'production') return 'prod';
  return 'auto';
}

function resolveEffectiveEnv(mode: JetPackEnvironmentMode): 'dev' | 'prod' {
  if (mode === 'dev' || mode === 'prod') return mode;
  if (import.meta.env?.DEV === true && import.meta.env?.PROD !== true) {
    return 'dev';
  }
  return 'prod';
}

export function getClientLanguage(client: JetPackAppClient<JetPackOpcodeMap>): string | null {
  const candidate = client as unknown as { getLanguage?: () => string };
  return typeof candidate.getLanguage === 'function' ? candidate.getLanguage() : null;
}

export function resolvePosterUrl(): string {
  if (typeof window !== 'undefined' && window.location?.href) {
    try {
      return new URL('./poster.webp', window.location.href).toString();
    } catch {
      // Fallback below
    }
  }
  return '/poster.webp';
}

export function resolveDaemonEndpoint(): DaemonEndpointConfig {
  if (typeof window === 'undefined') {
    const daemonPort = parseConfiguredDaemonPort(9470);
    return {
      daemonPort,
      host: '127.0.0.1',
      wsUrl: `ws://127.0.0.1:${daemonPort}`,
    };
  }
  const isLoopback =
    window.location.protocol === 'http:' &&
    (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
  const isViteDev = window.location.port === '5174' || window.location.port === '5173';
  const inferredPort = isLoopback && !isViteDev ? Number(window.location.port || 9470) : 9470;
  const daemonPort =
    isLoopback && !isViteDev ? inferredPort : parseConfiguredDaemonPort(inferredPort);
  const host = isLoopback ? window.location.hostname : '127.0.0.1';
  return {
    daemonPort,
    host,
    wsUrl: `ws://${host}:${daemonPort}`,
  };
}

export interface ConnectStudioClientOptions {
  isProcessing: () => boolean;
  language?: string;
  stopConfirmTitle?: string;
  stopConfirmMessage?: string;
  onPairingUri?: (uri: string) => void;
  onProgress?: (progress: AppPullProgress) => void;
  onBeforeStop?: () => Promise<boolean> | boolean;
  onLaunch?: () => Promise<unknown>;
  onAfterStop?: () => Promise<void> | void;
  onStopError?: (error: Error) => void;
  onWorkerStopped?: (event: AppWorkerStoppedEvent) => void;
  onWorkerStarted?: (event: { app_id: string }) => void;
  onDaemonReconnect?: (client: JetPackAppClient<JetPackOpcodeMap>) => void | Promise<void>;
  onLanguageChanged?: (language: string) => void;
}

export async function connectStudioClient(
  options: ConnectStudioClientOptions
): Promise<{
  client: JetPackAppClient<JetPackOpcodeMap>;
  cleanup: () => void;
}> {
  const endpoint = resolveDaemonEndpoint();
  const env = resolveConfiguredEnv();
  const effectiveEnv = resolveEffectiveEnv(env);
  const urlAppId = resolveOptionalAppIdOverride();
  const configuredEnvAppId = String(import.meta.env?.VITE_JETPACK_APP_ID ?? '').trim();

  const devAppId =
    urlAppId ??
    (env === 'dev' && configuredEnvAppId ? configuredEnvAppId : DEV_STUDIO_APP_ID);
  const prodAppId =
    urlAppId ??
    (env === 'prod' && configuredEnvAppId ? configuredEnvAppId : STUDIO_APP_ID);
  const resolvedAppId = effectiveEnv === 'dev' ? devAppId : prodAppId;

  const client = new JetPackAppClient<JetPackOpcodeMap>();
  const unsubscribers: Array<() => void> = [];

  if (options.onWorkerStopped) {
    unsubscribers.push(client.onWorkerStopped(options.onWorkerStopped));
  }
  if (options.onWorkerStarted) {
    unsubscribers.push(client.onWorkerStarted(options.onWorkerStarted));
  }
  const langAwareClient = client as unknown as {
    onLanguageChanged?: (cb: (language: string) => void) => () => void;
  };
  if (options.onLanguageChanged && typeof langAwareClient.onLanguageChanged === 'function') {
    unsubscribers.push(langAwareClient.onLanguageChanged(options.onLanguageChanged));
  }

  const baseControlBar: JetPackControlBarOptions = {
    appName: 'AI Photo Studio',
    ...(endpoint.host !== '127.0.0.1'
      ? {
          controlCenterUrl: `http://${endpoint.host}:${endpoint.daemonPort}/${
            options.language && options.language !== 'en'
              ? `?lang=${encodeURIComponent(options.language)}`
              : ''
          }#apps`,
        }
      : {}),
    warnOnUnsavedWork: () => options.isProcessing(),
    stopConfirmTitle: options.stopConfirmTitle,
    stopConfirmMessage: options.stopConfirmMessage,
    onBeforeStop: options.onBeforeStop,
    onRelaunch: options.onLaunch,
    onAfterStop: options.onAfterStop,
    onStopError: options.onStopError,
  };
  const controlBar = {
    ...baseControlBar,
    ...(options.language ? { language: options.language } : {}),
    ...(options.onLaunch ? { onLaunch: options.onLaunch } : {}),
  } as JetPackControlBarOptions;

  const baseConnectOptions: ConnectAndEnsureAppOptions = {
    appId: resolvedAppId,
    daemonPort: endpoint.daemonPort,
    wsUrl: endpoint.wsUrl,
    posterUrl: resolvePosterUrl(),
    downloadUrl: JETPACK_DOWNLOAD_URL,
    controlBar,
    onPairingUri: options.onPairingUri,
    onProgress: options.onProgress,
    onDaemonReconnect: options.onDaemonReconnect
      ? async (reconnected) => {
          await options.onDaemonReconnect?.(reconnected as JetPackAppClient<JetPackOpcodeMap>);
        }
      : undefined,
  };

  const connectOptions = {
    ...baseConnectOptions,
    env,
    environments: {
      dev: {
        appId: devAppId,
        daemonPort: endpoint.daemonPort,
        wsUrl: endpoint.wsUrl,
      },
      prod: {
        appId: prodAppId,
        daemonPort: endpoint.daemonPort,
        wsUrl: endpoint.wsUrl,
      },
    },
  } as ConnectAndEnsureAppOptions;

  await client.connectAndEnsureApp(connectOptions);

  return {
    client,
    cleanup: () => {
      for (const unsub of unsubscribers.splice(0)) {
        unsub();
      }
    },
  };
}
