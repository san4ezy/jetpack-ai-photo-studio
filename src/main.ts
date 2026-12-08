import './styles.css';
import { JetPackClientError, type JetPackAppClient } from '@jetpack-desktop/client';
import type { JetPackOpcodeMap, StudioFileEntry } from './jetpack-env';
import {
  applyLanguage,
  getActiveLocale,
  getDateLocale,
  t,
  tDynamic,
  type StudioTranslationKey,
} from './i18n';
import {
  computeAnchoredZoomScroll,
  computeContainedImageRect,
  computeDualLoupeLayout,
  computeFitCanvasScale,
  computeMinimapPanScroll,
  computeMinimapViewportRect,
  computeNormalizedVisibleWindow,
  CROP_ASPECT_PRESETS,
  EXTEND_DIRECTIONS,
  EXTEND_MAX_PX,
  EXTEND_MIN_PX,
  GEN_MAX_DIM,
  GEN_MIN_DIM,
  GENERATE_MODELS,
  INPAINT_GEN_MODELS,
  isMaskAwareTool,
  resolveViewfinderImageState,
  StudioController,
  type CropAspectPresetId,
  type CropMode,
  type DualLoupeVersionSize,
  type ExtendDirection,
  type GenerativeGenerateModelId,
  type GenerativeInpaintModelId,
  type LoupeMagnification,
  type MaskBrushShape,
  type RectBox,
  type ResizeMode,
  type SecondaryPanelTab,
  type StudioFileVersion,
  type StudioOutputFormat,
  type StudioTool,
  type ZoomFocalAnchor,
} from './studio-controller';
import {
  COLOR_SLIDER_DEFS,
  CURATED_PRESETS,
  getPresetDefinition,
  renderLivePreviewImageData,
  type ColorCorrectionKey,
  type PresetId,
} from './color-engine';
import { connectStudioClient, formatClientErrorDiagnostics, getClientLanguage } from './wire';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDpi(dpiX?: number | null, dpiY?: number | null): string {
  if (!dpiX || !dpiY || dpiX <= 0 || dpiY <= 0) return t('fileInfo.notSet');
  const rx = Number.isInteger(dpiX) ? String(dpiX) : dpiX.toFixed(1);
  const ry = Number.isInteger(dpiY) ? String(dpiY) : dpiY.toFixed(1);
  return rx === ry ? `${rx} DPI` : `${rx} × ${ry} DPI`;
}

function normalizeExtClass(ext: string): string {
  const lower = (ext || '').toLowerCase().replace(/^\./, '');
  if (lower === 'png') return 'png';
  if (lower === 'jpg' || lower === 'jpeg') return 'jpg';
  if (lower === 'webp') return 'webp';
  if (lower === 'avif') return 'avif';
  if (lower === 'bmp') return 'bmp';
  if (lower === 'tiff' || lower === 'tif') return 'tiff';
  if (lower === 'gif') return 'gif';
  if (lower === 'ico') return 'ico';
  if (lower === 'heic') return 'heic';
  if (lower === 'heif') return 'heif';
  return 'other';
}

function renderExtensionBadge(ext: string, extraClass = ''): string {
  const cls = normalizeExtClass(ext);
  const label = (ext || '?').toUpperCase().slice(0, 4);
  return `<span class="ext-badge ext-${cls} ${extraClass}">${escapeHtml(label)}</span>`;
}

function triggerBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readDroppedEntries(dataTransfer: DataTransfer): Promise<File[]> {
  const files: File[] = [];
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];

  const traverseEntry = async (entry: any): Promise<void> => {
    if (!entry) return;
    if (entry.isFile) {
      await new Promise<void>((resolve) => {
        entry.file(
          (f: File) => {
            files.push(f);
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      await new Promise<void>((resolve) => {
        const readNext = () => {
          reader.readEntries(
            async (batch: any[]) => {
              if (!batch || batch.length === 0) {
                resolve();
                return;
              }
              for (const child of batch) {
                await traverseEntry(child);
              }
              readNext();
            },
            () => resolve()
          );
        };
        readNext();
      });
    }
  };

  if (items.some((it) => typeof (it as any).webkitGetAsEntry === 'function')) {
    for (const item of items) {
      const entry = (item as any).webkitGetAsEntry?.();
      if (entry) {
        await traverseEntry(entry);
      } else {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    return files;
  }

  return Array.from(dataTransfer.files);
}

const SVG_CHECKMARK = `
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
`;

const SVG_SELECT = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="9 11 12 14 22 4" />
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
  </svg>
`;

const SVG_SELECT_ALL = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 6 7 17l-5-5" />
    <path d="m22 10-7.5 7.5L13 16" />
  </svg>
`;

const SVG_RESET_SEL = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <line x1="9" y1="9" x2="15" y2="15" />
    <line x1="15" y1="9" x2="9" y2="15" />
  </svg>
`;

const SVG_DOWNLOAD = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
`;

const SVG_TRASH = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
  </svg>
`;

function renderResizePresetIcon(id: CropAspectPresetId): string {
  const rects: Record<CropAspectPresetId, string> = {
    '1:1': '<rect x="3" y="3" width="10" height="10" rx="1.6" />',
    '4:5': '<rect x="3.5" y="2" width="9" height="12" rx="1.6" />',
    '9:16': '<rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />',
    '16:9': '<rect x="1.5" y="4.5" width="13" height="7" rx="1.5" />',
    '4:3': '<rect x="2" y="3.5" width="12" height="9" rx="1.6" />',
    '3:2': '<rect x="1.5" y="4" width="13" height="8" rx="1.6" />',
  };
  return `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${rects[id]}</svg>`;
}

const SVG_KEEP_ASPECT = `
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="2" y="3" width="12" height="10" rx="1.8" />
    <path d="M5 10L11 6" />
    <polyline points="8.5 6 11 6 11 8.5" />
    <polyline points="7.5 10 5 10 5 7.5" />
  </svg>
`;

const SVG_CUSTOM_CROP = `
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="11" rx="1.6" stroke-dasharray="2.4 2.2" />
    <circle cx="8" cy="8" r="1.4" />
  </svg>
`;

const SVG_CLOSE = `
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
`;

function renderExtendDirIcon(dir: ExtendDirection): string {
  const paths: Record<ExtendDirection, string> = {
    left: '<line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" />',
    right: '<line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" />',
    up: '<line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" />',
    down: '<line x1="12" y1="5" x2="12" y2="19" /><polyline points="19 12 12 19 5 12" />',
  };
  return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[dir]}</svg>`;
}

const SVG_CHEVRON_LEFT = `
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="15 18 9 12 15 6" />
  </svg>
`;

const SVG_CHEVRON_RIGHT = `
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6" />
  </svg>
`;

interface HorizontalScrollEntry {
  shell: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  update: () => void;
}

const horizontalScrollRegistry = new WeakMap<HTMLElement, HorizontalScrollEntry>();

function updateHorizontalScrollButtonLabels(): void {
  const leftAria = t('toolbar.scrollLeftAria');
  const leftTitle = t('toolbar.scrollLeftTitle');
  const rightAria = t('toolbar.scrollRightAria');
  const rightTitle = t('toolbar.scrollRightTitle');
  document.querySelectorAll<HTMLButtonElement>('.hscroll-btn-prev').forEach((btn) => {
    btn.setAttribute('aria-label', leftAria);
    btn.setAttribute('title', leftTitle);
  });
  document.querySelectorAll<HTMLButtonElement>('.hscroll-btn-next').forEach((btn) => {
    btn.setAttribute('aria-label', rightAria);
    btn.setAttribute('title', rightTitle);
  });
}

function attachHorizontalScrollShell(
  trackEl: HTMLElement | null,
  options: { block?: boolean } = {}
): (() => void) | null {
  if (!trackEl || !trackEl.parentNode) return null;
  const existing = horizontalScrollRegistry.get(trackEl);
  if (existing) {
    existing.update();
    return existing.update;
  }

  const shell = document.createElement('div');
  shell.className = options.block ? 'hscroll-shell hscroll-block' : 'hscroll-shell';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'hscroll-btn hscroll-btn-prev';
  prevBtn.innerHTML = SVG_CHEVRON_LEFT;
  prevBtn.setAttribute('aria-label', t('toolbar.scrollLeftAria'));
  prevBtn.setAttribute('title', t('toolbar.scrollLeftTitle'));

  const viewport = document.createElement('div');
  viewport.className = 'hscroll-viewport';

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'hscroll-btn hscroll-btn-next';
  nextBtn.innerHTML = SVG_CHEVRON_RIGHT;
  nextBtn.setAttribute('aria-label', t('toolbar.scrollRightAria'));
  nextBtn.setAttribute('title', t('toolbar.scrollRightTitle'));

  trackEl.parentNode.insertBefore(shell, trackEl);
  viewport.appendChild(trackEl);
  shell.appendChild(prevBtn);
  shell.appendChild(viewport);
  shell.appendChild(nextBtn);

  const update = (): void => {
    const maxScroll = Math.max(0, trackEl.scrollWidth - trackEl.clientWidth);
    const overflows = maxScroll > 1;
    const canLeft = overflows && trackEl.scrollLeft > 1;
    const canRight = overflows && trackEl.scrollLeft < maxScroll - 1;
    shell.classList.toggle('is-overflowing', overflows);
    shell.classList.toggle('can-scroll-left', canLeft);
    shell.classList.toggle('can-scroll-right', canRight);
    prevBtn.disabled = !canLeft;
    nextBtn.disabled = !canRight;
  };

  trackEl.addEventListener(
    'wheel',
    (ev) => {
      if (ev.ctrlKey || ev.metaKey) return;
      if (trackEl.scrollWidth <= trackEl.clientWidth + 1) return;
      if (Math.abs(ev.deltaX) >= Math.abs(ev.deltaY)) return;
      if (Math.abs(ev.deltaY) < 0.5) return;
      trackEl.scrollLeft += ev.deltaY;
      ev.preventDefault();
      update();
    },
    { passive: false }
  );

  const scrollStep = (dir: -1 | 1): void => {
    const step = Math.max(120, Math.round((trackEl.clientWidth || 240) * 0.6));
    if (typeof trackEl.scrollBy === 'function') {
      trackEl.scrollBy({ left: dir * step, behavior: 'smooth' });
    } else {
      trackEl.scrollLeft += dir * step;
    }
    window.setTimeout(update, 180);
  };

  prevBtn.addEventListener('click', () => scrollStep(-1));
  nextBtn.addEventListener('click', () => scrollStep(1));
  trackEl.addEventListener('scroll', update);

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => update());
    ro.observe(shell);
    ro.observe(trackEl);
  } else {
    window.addEventListener('resize', update);
  }

  horizontalScrollRegistry.set(trackEl, { shell, prevBtn, nextBtn, update });
  requestAnimationFrame(update);
  return update;
}

function bootstrapStudioApp(): void {
  applyLanguage();

  const toastContainer = document.getElementById('toast-container')!;
  const btnOpenFolder = document.getElementById('btn-open-folder') as HTMLButtonElement;
  const btnScrollActive = document.getElementById('btn-scroll-active') as HTMLButtonElement;
  const btnViewList = document.getElementById('btn-view-list') as HTMLButtonElement;
  const btnViewGrid = document.getElementById('btn-view-grid') as HTMLButtonElement;
  const btnSelectCycle = document.getElementById('btn-select-cycle') as HTMLButtonElement;
  const btnImportFolder = document.getElementById('btn-import-folder') as HTMLButtonElement;
  const btnAddFiles = document.getElementById('btn-add-files') as HTMLButtonElement;
  const fileInputMulti = document.getElementById('file-input-multi') as HTMLInputElement;
  const fileInputFolder = document.getElementById('file-input-folder') as HTMLInputElement;
  const dropzoneArea = document.getElementById('dropzone-area')!;
  const fileListEl = document.getElementById('file-list')!;
  const projectPreloader = document.getElementById('project-preloader') as HTMLElement;
  const projectPreloaderLabel = document.getElementById('project-preloader-label') as HTMLElement;
  const emptyDropHint = document.getElementById('empty-drop-hint')!;
  const workspaceSummary = document.getElementById('workspace-summary')!;
  const versionPopup = document.getElementById('version-popup')!;
  const fileInfoPopover = document.getElementById('file-info-popover')!;

  const secondaryTabsEl = document.querySelector<HTMLElement>('.secondary-tabs');
  const secondaryTabButtons = document.querySelectorAll<HTMLButtonElement>('[data-secondary-tab]');
  const secondaryTabPanels = document.querySelectorAll<HTMLElement>('[data-secondary-panel]');
  const tabBadgeFileType = document.getElementById('tab-badge-file-type')!;
  const tabBadgeLoupe = document.getElementById('tab-badge-loupe')!;
  const tabBadgeMask = document.getElementById('tab-badge-mask')!;

  const studioToolbar = document.getElementById('studio-toolbar')!;
  const toolButtons = document.getElementById('tool-buttons')!;
  const toolOptionsEl = document.getElementById('tool-options')!;
  const fileTypeGroup = document.getElementById('file-type-group')!;
  const btnApplyFormat = document.getElementById('btn-apply-format') as HTMLButtonElement;
  const selectLoupePrev = document.getElementById('select-loupe-prev') as HTMLSelectElement;
  const selectLoupeNext = document.getElementById('select-loupe-next') as HTMLSelectElement;
  const loupeMagGroup = document.getElementById('loupe-mag-group')!;
  const btnMaskHide = document.getElementById('btn-mask-hide') as HTMLButtonElement;
  const btnMaskHideLabel = btnMaskHide.querySelector('span');
  const btnMaskClear = document.getElementById('btn-mask-clear') as HTMLButtonElement;
  const inputMaskSize = document.getElementById('input-mask-size') as HTMLInputElement;
  const maskSizeVal = document.getElementById('mask-size-val')!;
  const maskShapeGroup = document.getElementById('mask-shape-group')!;
  const maskLockedNote = document.getElementById('mask-locked-note') as HTMLElement;
  const maskHiddenNote = document.getElementById('mask-hidden-note') as HTMLElement;
  const btnProcessAll = document.getElementById('btn-process-all') as HTMLButtonElement;

  const previewStage = document.getElementById('preview-stage')!;
  const canvasViewport = document.getElementById('canvas-viewport')!;
  const canvasContent = document.getElementById('canvas-content')!;
  const loupeOverlay = document.getElementById('loupe-overlay')!;
  const maskCursorPreview = document.getElementById('mask-cursor-preview')!;
  const loupeLabelPrev = document.getElementById('loupe-label-prev')!;
  const loupeLabelNext = document.getElementById('loupe-label-next')!;
  const loupeViewportPrev = document.getElementById('loupe-viewport-prev')!;
  const loupeImgPrev = document.getElementById('loupe-img-prev') as HTMLImageElement;
  const loupeImgNext = document.getElementById('loupe-img-next') as HTMLImageElement;
  const imageOverlayActions = document.getElementById('image-overlay-actions')!;
  const btnImgDownload = document.getElementById('btn-img-download') as HTMLButtonElement;
  const btnImgRestore = document.getElementById('btn-img-restore') as HTMLButtonElement;
  const canvasHud = document.getElementById('canvas-hud')!;
  const canvasMinimap = document.getElementById('canvas-minimap')!;
  const minimapImg = document.getElementById('minimap-img') as HTMLImageElement;
  const minimapViewportRect = document.getElementById('minimap-viewport-rect')!;
  const zoomPercentReadout = document.getElementById('zoom-percent-readout')!;
  const btnZoomOut = document.getElementById('btn-zoom-out') as HTMLButtonElement;
  const btnZoomReset = document.getElementById('btn-zoom-reset') as HTMLButtonElement;
  const btnZoom100 = document.getElementById('btn-zoom-100') as HTMLButtonElement;
  const btnZoomIn = document.getElementById('btn-zoom-in') as HTMLButtonElement;

  const progressOverlay = document.getElementById('progress-overlay')!;
  const progressTitle = document.getElementById('progress-title')!;
  const progressPercent = document.getElementById('progress-percent')!;
  const progressBar = document.getElementById('progress-bar')!;
  const progressSub = document.getElementById('progress-sub')!;
  const btnProgressCancel = document.getElementById('btn-progress-cancel') as HTMLButtonElement;
  const statusLine = document.getElementById('status-line')!;
  const deviceStatusBadge = document.getElementById('device-status-badge')!;
  const btnRestoreAll = document.getElementById('btn-restore-all') as HTMLButtonElement;
  const btnDownloadAll = document.getElementById('btn-download-all') as HTMLButtonElement;

  const updateSecondaryTabsScroll = attachHorizontalScrollShell(secondaryTabsEl, { block: true });
  const updateToolTabsScroll = attachHorizontalScrollShell(toolButtons, { block: true });
  const updateFileTypeScroll = attachHorizontalScrollShell(fileTypeGroup);
  const refreshHorizontalScrollShells = (): void => {
    updateSecondaryTabsScroll?.();
    updateToolTabsScroll?.();
    updateFileTypeScroll?.();
    const presetsCatalog = toolOptionsEl.querySelector<HTMLElement>('.presets-catalog');
    if (presetsCatalog) {
      attachHorizontalScrollShell(presetsCatalog, { block: true });
    }
    const resizeRow = toolOptionsEl.querySelector<HTMLElement>('.resize-options-row');
    if (resizeRow) {
      attachHorizontalScrollShell(resizeRow, { block: true });
    }
    const extendDirs = toolOptionsEl.querySelector<HTMLElement>('.extend-directions-group');
    if (extendDirs) {
      attachHorizontalScrollShell(extendDirs);
    }
  };

  const isInsideJetPackTerminal = (ev: Event): boolean => {
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    for (const node of path) {
      if (node instanceof Element) {
        if (
          node.id === 'jetpack-log-terminal-host' ||
          node.hasAttribute('data-jetpack-log-terminal')
        ) {
          return true;
        }
      }
    }
    const target = ev.target;
    return (
      target instanceof Element &&
      Boolean(target.closest('#jetpack-log-terminal-host, [data-jetpack-log-terminal]'))
    );
  };

  // Global suppression of native browser / webview context menu (preserving SDK log terminal)
  document.addEventListener('contextmenu', (ev) => {
    if (isInsideJetPackTerminal(ev)) return;
    ev.preventDefault();
  });

  const showToast = (message: string, isError = false): void => {
    const el = document.createElement('div');
    el.className = `toast ${isError ? 'error' : ''}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    while (toastContainer.children.length > 4) {
      toastContainer.firstElementChild?.remove();
    }
    window.setTimeout(() => el.remove(), isError ? 7000 : 4500);
  };

  type ConnectionStatusNote =
    | { kind: 'i18n'; key: StudioTranslationKey; params?: Record<string, string | number | boolean> }
    | { kind: 'raw'; text: string };

  let appClient: JetPackAppClient<JetPackOpcodeMap> | null = null;
  let cleanupClientEvents: (() => void) | null = null;
  let connectionStatusNote: ConnectionStatusNote | null = null;
  let openVersionFilename: string | null = null;
  let lastRenderedVersionPopupFilename: string | null = null;
  let lastToolOptionsKey = '';
  let toolInfoHideTimer: number | null = null;

  const clearToolInfoTimer = (): void => {
    if (toolInfoHideTimer !== null) {
      window.clearTimeout(toolInfoHideTimer);
      toolInfoHideTimer = null;
    }
  };

  const hideToolInfoTooltip = (): void => {
    clearToolInfoTimer();
    document.getElementById('tool-info-wrap')?.classList.remove('is-open');
    document.getElementById('btn-tool-info')?.setAttribute('aria-expanded', 'false');
  };

  const showToolInfoTooltipTemporarily = (): void => {
    const infoWrap = document.getElementById('tool-info-wrap');
    const infoIcon = document.getElementById('btn-tool-info');
    if (!infoWrap || !infoIcon) return;
    clearToolInfoTimer();
    infoWrap.classList.add('is-open');
    infoIcon.setAttribute('aria-expanded', 'true');
    toolInfoHideTimer = window.setTimeout(() => {
      toolInfoHideTimer = null;
      document.getElementById('tool-info-wrap')?.classList.remove('is-open');
      document.getElementById('btn-tool-info')?.setAttribute('aria-expanded', 'false');
    }, 3000);
  };
  let lastCanvasRenderKey = '';
  let lastRenderedFilename: string | null = null;
  let currentNaturalWidth = 0;
  let currentNaturalHeight = 0;
  let currentEffectiveScale = 1;
  let currentMinimapWidth = 0;
  let currentMinimapHeight = 0;
  let pendingZoomAnchor: ZoomFocalAnchor | null = null;
  let lastLoupePointer: { clientX: number; clientY: number } | null = null;
  let isDraggingCropOverlay = false;
  let isPanningViewer = false;
  let isPaintingMask = false;
  let spaceKeyDown = false;
  let cachedMaskRenderKey = '';
  let cachedMaskImageData: ImageData | null = null;
  let cachedLiveSourceKey = '';
  let cachedLiveSourceData: ImageData | null = null;
  let cachedLiveDestData: ImageData | null = null;
  let cachedLivePreviewScale = 1;
  let livePreviewRafId: number | null = null;
  let lastAppliedLiveRenderSig = '';

  const applyStaticTranslations = (): void => {
    document.documentElement.lang = getActiveLocale();
    document.title = t('app.title');
    document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (key) {
        el.textContent = tDynamic(key);
      }
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
      const key = el.dataset.i18nTitle;
      if (!key) return;
      const params: Record<string, string | number> = {};
      if (el.dataset.i18nFormatExt) params.ext = el.dataset.i18nFormatExt;
      if (el.dataset.i18nMag) params.mag = el.dataset.i18nMag;
      el.setAttribute('title', tDynamic(key, params));
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
      const key = el.dataset.i18nAriaLabel;
      if (key) {
        el.setAttribute('aria-label', tDynamic(key));
      }
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-alt]').forEach((el) => {
      const key = el.dataset.i18nAlt;
      if (key) {
        el.setAttribute('alt', tDynamic(key));
      }
    });
    updateHorizontalScrollButtonLabels();
  };
  applyStaticTranslations();

  const resolveConnectionStatusText = (): string | null => {
    if (!connectionStatusNote) return null;
    if (connectionStatusNote.kind === 'raw') return connectionStatusNote.text;
    return t(connectionStatusNote.key, connectionStatusNote.params);
  };

  const syncAppLanguage = (lang?: string | null): void => {
    const nextLocale = applyLanguage(lang);
    applyStaticTranslations();
    const controlBar = appClient?.getControlBar() as
      | (NonNullable<ReturnType<NonNullable<typeof appClient>['getControlBar']>> & {
          setLanguage?: (language: string) => void;
        })
      | null
      | undefined;
    if (controlBar) {
      controlBar.setLanguage?.(nextLocale);
      controlBar.updateOptions({
        appName: t('app.controlBarName'),
        stopConfirmTitle: t('app.stopConfirmTitle'),
        stopConfirmMessage: t('app.stopConfirmMessage'),
      });
    }
    lastToolOptionsKey = '';
    lastCanvasRenderKey = '';
    lastRenderedVersionPopupFilename = null;
    closeFileInfoPopover();
    render();
  };

  const closeFileInfoPopover = (): void => {
    fileInfoPopover.hidden = true;
    fileInfoPopover.innerHTML = '';
  };

  const openFileInfoPopover = (file: StudioFileEntry, clientX: number, clientY: number): void => {
    const dimsOrig = `${file.width} × ${file.height} px`;
    const dimsOut =
      file.is_processed && file.output_width && file.output_height
        ? `${file.output_width} × ${file.output_height} px`
        : null;
    const dpiOrig = formatDpi(file.dpi_x, file.dpi_y);
    const dpiOut =
      file.is_processed && (file.output_dpi_x || file.output_dpi_y)
        ? formatDpi(file.output_dpi_x, file.output_dpi_y)
        : null;
    const modifiedText = file.modified_ms
      ? new Date(file.modified_ms).toLocaleString(getDateLocale())
      : '—';
    const sourceLabel =
      file.source === 'workspace' || !file.source
        ? t('fileInfo.workspaceSource')
        : file.source;
    const statusText =
      file.is_processed && file.output_filename
        ? t('fileInfo.statusProcessed', {
            filename: file.output_filename,
            version: file.active_version_id ? ` · ${file.active_version_id}` : '',
          })
        : file.has_outputs
          ? t('fileInfo.statusOriginalInWork', { count: controller.getVersionCount(file) })
          : t('version.original');

    fileInfoPopover.innerHTML = `
      <div class="file-info-head">
        <span class="file-info-title" title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</span>
        ${renderExtensionBadge(file.extension)}
      </div>
      <div class="file-info-grid">
        <span class="file-info-key">${escapeHtml(t('fileInfo.dimensions'))}</span>
        <span class="file-info-val">${escapeHtml(dimsOut ? `${dimsOrig} → ${dimsOut}` : dimsOrig)}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.size'))}</span>
        <span class="file-info-val">${escapeHtml(
          file.is_processed && file.output_size_bytes
            ? `${formatBytes(file.size_bytes)} → ${formatBytes(file.output_size_bytes)}`
            : formatBytes(file.size_bytes)
        )}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.dpi'))}</span>
        <span class="file-info-val">${escapeHtml(dpiOut && dpiOut !== dpiOrig ? `${dpiOrig} → ${dpiOut}` : dpiOrig)}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.color'))}</span>
        <span class="file-info-val">${escapeHtml(
          file.is_processed && file.output_color_mode && file.output_color_mode !== file.color_mode
            ? `${file.color_mode || '—'} → ${file.output_color_mode}`
            : file.color_mode || '—'
        )}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.mime'))}</span>
        <span class="file-info-val">${escapeHtml(
          file.is_processed && file.output_mime_type ? file.output_mime_type : file.mime_type
        )}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.source'))}</span>
        <span class="file-info-val">${escapeHtml(sourceLabel)}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.modified'))}</span>
        <span class="file-info-val">${escapeHtml(modifiedText)}</span>
        <span class="file-info-key">${escapeHtml(t('fileInfo.status'))}</span>
        <span class="file-info-val">${escapeHtml(statusText)}</span>
      </div>
    `;
    fileInfoPopover.hidden = false;

    const pad = 10;
    const w = fileInfoPopover.offsetWidth || 300;
    const h = fileInfoPopover.offsetHeight || 220;
    const left = Math.max(pad, Math.min(clientX + 8, window.innerWidth - w - pad));
    const top = Math.max(pad, Math.min(clientY + 8, window.innerHeight - h - pad));
    fileInfoPopover.style.left = `${left}px`;
    fileInfoPopover.style.top = `${top}px`;
  };

  const closeVersionPopup = (): void => {
    if (!openVersionFilename) return;
    openVersionFilename = null;
    lastRenderedVersionPopupFilename = null;
    versionPopup.hidden = true;
    versionPopup.innerHTML = '';
  };

  const renderVersionPopup = (): void => {
    if (!openVersionFilename) {
      lastRenderedVersionPopupFilename = null;
      versionPopup.hidden = true;
      return;
    }
    const file = controller.files.find((f) => f.filename === openVersionFilename);
    if (!file) {
      closeVersionPopup();
      return;
    }

    const preserveScroll = lastRenderedVersionPopupFilename === file.filename;
    const prevScrollTop = preserveScroll
      ? (versionPopup.querySelector('.version-popup-list')?.scrollTop ?? 0)
      : 0;
    lastRenderedVersionPopupFilename = file.filename;

    const versions: StudioFileVersion[] = controller.getFileVersions(file);
    const preview = controller.getPreviewFor(file.filename);
    versionPopup.hidden = false;
    versionPopup.innerHTML = `
      <div class="version-popup-header">
        <span class="version-popup-title" title="${escapeHtml(file.filename)}">${escapeHtml(t('versions.title', { filename: file.filename, count: versions.length }))}</span>
        <button id="btn-close-version-popup" class="btn btn-ghost btn-icon-sm" type="button" title="${escapeHtml(t('versions.closeTitle'))}" aria-label="${escapeHtml(t('versions.closeAria'))}">
          ${SVG_CLOSE}
        </button>
      </div>
      <div class="version-popup-list">
        ${versions
          .map((v) => {
            const cachedThumb = controller.getVersionThumbUrl(file.filename, v.id);
            const fallbackUrl = v.isOriginal
              ? preview?.originalUrl || file.thumbUrl || ''
              : v.isActiveWork
                ? preview?.outputUrl || file.thumbUrl || ''
                : file.thumbUrl || '';
            const imgUrl = cachedThumb || fallbackUrl;
            const ext = v.filename.split('.').pop() || file.extension;
            return `
              <div class="version-card ${v.isActiveWork ? 'is-working' : ''}">
                <button type="button" class="version-preview-box" data-ver-work="${escapeHtml(v.id)}" ${controller.isBusy ? 'disabled' : ''} title="${escapeHtml(t('versions.useVersionTitle', { label: v.label }))}" aria-label="${escapeHtml(t('versions.useVersionAria', { label: v.label }))}">
                  ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(v.label)}" draggable="false" />` : ''}
                </button>
                <div class="version-card-footer">
                  <div class="version-card-meta" title="${escapeHtml(v.filename)}">
                    <div class="version-card-label">
                      <span>${escapeHtml(v.label)}</span>
                      ${renderExtensionBadge(ext)}
                      ${v.isActiveWork ? `<span class="badge badge-working">${escapeHtml(t('versions.inWork'))}</span>` : ''}
                    </div>
                    <div class="version-card-sub">${v.width}×${v.height} · ${formatBytes(v.sizeBytes)}</div>
                  </div>
                  <div class="btn-group" role="group" aria-label="${escapeHtml(t('versions.actionsAria'))}">
                    <button type="button" class="btn btn-ghost btn-icon-sm" data-ver-download="${escapeHtml(v.id)}" ${controller.isBusy ? 'disabled' : ''} title="${escapeHtml(t('versions.downloadTitle'))}" aria-label="${escapeHtml(t('versions.downloadTitle'))}">
                      ${SVG_DOWNLOAD}
                    </button>
                    <button type="button" class="btn btn-ghost btn-danger-soft btn-icon-sm" data-ver-delete="${escapeHtml(v.id)}" ${!v.canDelete || controller.isBusy ? 'disabled' : ''} title="${escapeHtml(v.canDelete ? t('versions.deleteTitle') : t('versions.cannotDeleteOriginalTitle'))}" aria-label="${escapeHtml(t('versions.deleteTitle'))}">
                      ${SVG_TRASH}
                    </button>
                  </div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    if (preserveScroll && prevScrollTop > 0) {
      const listEl = versionPopup.querySelector('.version-popup-list');
      if (listEl) {
        listEl.scrollTop = prevScrollTop;
      }
    }

    document.getElementById('btn-close-version-popup')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeVersionPopup();
    });

    versionPopup.querySelectorAll<HTMLButtonElement>('[data-ver-work]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const verId = btn.dataset.verWork;
        if (!verId) return;
        try {
          await controller.takeVersionIntoWork(file.filename, verId);
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });
    });

    versionPopup.querySelectorAll<HTMLButtonElement>('[data-ver-download]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const verId = btn.dataset.verDownload;
        if (!verId) return;
        const isOrig = verId === 'original';
        const variant = isOrig ? 'original' : 'output';
        try {
          const { filename, blob } = await controller.fetchVersionBlob(
            file.filename,
            variant,
            isOrig ? undefined : verId
          );
          triggerBlobDownload(filename, blob);
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });
    });

    versionPopup.querySelectorAll<HTMLButtonElement>('[data-ver-delete]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const verId = btn.dataset.verDelete;
        if (!verId) return;
        try {
          await controller.deleteVersion(file.filename, verId);
          void controller.loadVersionThumbnails(file.filename, true);
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });
    });
  };

  const renderToolOptions = (): void => {
    const active = controller.activeFile;
    const srcDims = controller.getActiveSourceDimensions();
    const srcHint = srcDims ? `${srcDims.width}×${srcDims.height}` : 'px';
    const unsupported = controller.getUnsupportedToolFormatInfo();
    const maskGuidance = controller.getToolMaskGuidanceInfo();
    const compatKey = unsupported
      ? `unsupported:${unsupported.activeFormat}:${unsupported.supportedFormats.join(',')}`
      : 'compat:ok';
    const nextKey = [
      getActiveLocale(),
      controller.tool,
      compatKey,
      controller.upscaleScale,
      controller.accelerator,
      controller.removeBgMode,
      controller.tool === 'presets' ? controller.selectedPresetId ?? 'none' : '',
      controller.tool === 'magic_eraser' ||
      controller.tool === 'watermark_remover' ||
      controller.tool === 'ai_edit'
        ? `${maskGuidance.status}:${maskGuidance.hidden}:${maskGuidance.hasContent}:${active?.filename ?? ''}`
        : '',
      controller.tool === 'crop' || controller.tool === 'resize'
        ? `${srcHint}:${active?.active_version_id ?? ''}`
        : '',
    ].join('|');

    const formatSignedVal = (val: number): string => (val > 0 ? `+${val}` : String(val));

    const resolveApplyTooltip = (): string => {
      if (unsupported) {
        return t('tooltip.processUnsupported', {
          format: unsupported.activeFormat.toUpperCase(),
        });
      }
      if (controller.tool === 'generate_image') {
        if (!controller.generatePrompt.trim()) {
          return t('tooltip.processGeneratePrompt');
        }
        if (controller.getParsedGenerateDimensions() === null) {
          return t('tooltip.processGenerateDims', { min: GEN_MIN_DIM, max: GEN_MAX_DIM });
        }
        return t('toolOptions.applyActionTitle');
      }
      if (maskGuidance.status === 'required_missing') {
        return controller.tool === 'ai_edit'
          ? t('tooltip.processAiEditMask')
          : t('tooltip.processMask');
      }
      if (controller.tool === 'ai_edit' && !controller.aiEditPrompt.trim()) {
        return t('tooltip.processAiEditPrompt');
      }
      if (controller.tool === 'image_extend' && controller.getParsedExtendPx() === null) {
        return t('tooltip.processExtendSize', { min: EXTEND_MIN_PX, max: EXTEND_MAX_PX });
      }
      if (controller.tool === 'color_correction' && !controller.hasColorAdjustments()) {
        return t('tooltip.processColor');
      }
      if (controller.tool === 'presets' && !controller.selectedPresetId) {
        return t('tooltip.processPreset');
      }
      return t('toolOptions.applyActionTitle');
    };

    const resolveToolInfoText = (): string => {
      if (unsupported) {
        return t('toolOptions.infoUnsupported', {
          format: unsupported.activeFormat.toUpperCase(),
        });
      }
      switch (controller.tool) {
        case 'upscale':
          return t('toolOptions.infoUpscale', {
            accel: controller.accelerator.toUpperCase(),
          });
        case 'enhance':
          return t('toolOptions.enhanceBadge');
        case 'remove_bg':
          return controller.removeBgMode === 'color'
            ? t('toolOptions.infoRemoveBgColor')
            : t('toolOptions.infoRemoveBgTransparent');
        case 'blur_bg':
          return t('toolOptions.infoBlurBg');
        case 'crop':
          return t('toolOptions.infoCrop');
        case 'resize':
          return t('toolOptions.infoResize');
        case 'magic_eraser':
          if (maskGuidance.status === 'active') {
            return t('toolOptions.magicHint');
          }
          if (maskGuidance.hidden && maskGuidance.hasContent) {
            return t('toolOptions.maskHiddenHint');
          }
          return t('toolOptions.magicEmptyMask');
        case 'watermark_remover':
          if (maskGuidance.status === 'active') {
            return t('toolOptions.watermarkZoneHint');
          }
          if (maskGuidance.hidden && maskGuidance.hasContent) {
            return t('toolOptions.infoWatermarkHidden');
          }
          return t('toolOptions.watermarkAutoHint');
        case 'color_correction':
          return t('toolOptions.colorSubtitle');
        case 'presets':
          return t('toolOptions.presetsEmptyMeta');
        case 'generate_image':
          return t('toolOptions.infoGenerate');
        case 'ai_edit':
          if (maskGuidance.status === 'active') {
            return t('toolOptions.aiEditHint');
          }
          if (maskGuidance.hidden && maskGuidance.hasContent) {
            return t('toolOptions.maskHiddenHint');
          }
          return t('toolOptions.aiEditEmptyMask');
        case 'image_extend':
          return t('toolOptions.extendAutoMaskHint');
      }
    };

    const syncToolFooter = (): void => {
      const infoText = resolveToolInfoText();
      const infoBtn = document.getElementById('btn-tool-info') as HTMLElement | null;
      const infoTooltip = document.getElementById('tool-info-tooltip');
      if (infoBtn) {
        infoBtn.setAttribute('aria-label', `${t('toolOptions.infoButtonAria')}: ${infoText}`);
        infoBtn.dataset.tooltip = infoText;
      }
      if (infoTooltip) {
        infoTooltip.textContent = infoText;
      }

      const badge = document.getElementById('tool-mask-applied-badge');
      if (badge) {
        badge.hidden = !controller.willToolApplyMask();
        badge.textContent = t('toolOptions.maskAppliedBadge');
        badge.setAttribute('title', t('toolOptions.maskAppliedTitle'));
      }

      const btnMaskAction = document.getElementById(
        'btn-tool-mask-action'
      ) as HTMLButtonElement | null;
      if (btnMaskAction) {
        const showMaskBtn = !unsupported && isMaskAwareTool(controller.tool);
        btnMaskAction.hidden = !showMaskBtn;
        if (showMaskBtn) {
          const isHiddenWithContent = Boolean(maskGuidance.hidden && maskGuidance.hasContent);
          if (maskGuidance.status === 'active') {
            btnMaskAction.textContent = t('toolOptions.configureMask');
            btnMaskAction.classList.remove('btn-accent-soft');
            btnMaskAction.classList.add('btn-ghost');
          } else {
            btnMaskAction.textContent = isHiddenWithContent
              ? t('toolOptions.unhideMask')
              : t('toolOptions.openMask');
            const emphasize = maskGuidance.status === 'required_missing';
            btnMaskAction.classList.toggle('btn-accent-soft', emphasize);
            btnMaskAction.classList.toggle('btn-ghost', !emphasize);
          }
          btnMaskAction.disabled = !controller.activeFile || controller.isBusy;
        }
      }

      const btnReset = document.getElementById('btn-tool-reset') as HTMLButtonElement | null;
      if (btnReset) {
        const canReset = controller.canResetActiveTool();
        btnReset.disabled = !canReset;
        btnReset.textContent = t('toolOptions.reset');
        btnReset.title = canReset
          ? t('toolOptions.resetActionTitle')
          : t('toolOptions.resetDisabledTitle');
      }
      const btnApply = document.getElementById('btn-tool-apply') as HTMLButtonElement | null;
      if (btnApply) {
        btnApply.disabled = !controller.canApplyActiveTool;
        btnApply.textContent = t('toolOptions.apply');
        btnApply.title = resolveApplyTooltip();
      }
    };

    const syncGenerateControls = (): void => {
      const dims = controller.getParsedGenerateDimensions();
      const sizeLabel = document.getElementById('generate-size-label');
      if (sizeLabel) {
        const hint = dims
          ? `${dims.width}×${dims.height}`
          : `${controller.generateWidth || '?'}×${controller.generateHeight || '?'}`;
        sizeLabel.textContent = t('toolOptions.generateSizeLabel', { hint });
      }
      toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-generate-mode]').forEach((btn) => {
        const isAct = btn.dataset.generateMode === controller.generateSizeMode;
        btn.classList.toggle('active', isAct);
        btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      });
      const wInput = document.getElementById('input-gen-w') as HTMLInputElement | null;
      const hInput = document.getElementById('input-gen-h') as HTMLInputElement | null;
      if (wInput && document.activeElement !== wInput && wInput.value !== controller.generateWidth) {
        wInput.value = controller.generateWidth;
      }
      if (hInput && document.activeElement !== hInput && hInput.value !== controller.generateHeight) {
        hInput.value = controller.generateHeight;
      }
      const modelSelect = document.getElementById('select-gen-model') as HTMLSelectElement | null;
      if (
        modelSelect &&
        document.activeElement !== modelSelect &&
        modelSelect.value !== controller.generateModelId
      ) {
        modelSelect.value = controller.generateModelId;
      }
      const modelDesc = document.getElementById('gen-model-desc');
      if (modelDesc) {
        const spec = GENERATE_MODELS.find((m) => m.id === controller.generateModelId) ?? GENERATE_MODELS[0];
        modelDesc.textContent = tDynamic(`gen.model.${spec.id}.desc`, undefined, spec.description);
      }
      const promptInput = document.getElementById('input-gen-prompt') as HTMLTextAreaElement | null;
      if (promptInput) {
        if (document.activeElement !== promptInput && promptInput.value !== controller.generatePrompt) {
          promptInput.value = controller.generatePrompt;
        }
        promptInput.disabled = controller.isBusy;
      }
    };

    const syncAiEditControls = (): void => {
      const modelSelect = document.getElementById('select-ai-edit-model') as HTMLSelectElement | null;
      if (
        modelSelect &&
        document.activeElement !== modelSelect &&
        modelSelect.value !== controller.aiEditModelId
      ) {
        modelSelect.value = controller.aiEditModelId;
      }
      const modelDesc = document.getElementById('ai-edit-model-desc');
      if (modelDesc) {
        const spec = INPAINT_GEN_MODELS.find((m) => m.id === controller.aiEditModelId) ?? INPAINT_GEN_MODELS[0];
        modelDesc.textContent = tDynamic(`gen.model.${spec.id}.desc`, undefined, spec.description);
      }
      const promptInput = document.getElementById('input-gen-prompt') as HTMLTextAreaElement | null;
      if (promptInput) {
        if (document.activeElement !== promptInput && promptInput.value !== controller.aiEditPrompt) {
          promptInput.value = controller.aiEditPrompt;
        }
        promptInput.disabled = controller.isBusy;
      }
    };

    const syncImageExtendControls = (): void => {
      toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-extend-dir]').forEach((btn) => {
        const isAct = btn.dataset.extendDir === controller.extendDirection;
        btn.classList.toggle('active', isAct);
        btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      });
      const pxInput = document.getElementById('input-extend-px') as HTMLInputElement | null;
      const slider = document.getElementById('input-extend-slider') as HTMLInputElement | null;
      if (pxInput && document.activeElement !== pxInput && pxInput.value !== controller.extendPx) {
        pxInput.value = controller.extendPx;
      }
      const parsedPx = controller.getParsedExtendPx();
      if (slider && document.activeElement !== slider && parsedPx !== null) {
        slider.value = String(parsedPx);
      }
      const readout = document.getElementById('extend-target-readout');
      if (readout) {
        const target = controller.getExtendTargetDimensions();
        readout.textContent = target
          ? t('toolOptions.extendTargetReadout', {
              origW: target.origWidth,
              origH: target.origHeight,
              newW: target.width,
              newH: target.height,
            })
          : '—';
      }
      const modelSelect = document.getElementById('select-extend-model') as HTMLSelectElement | null;
      if (
        modelSelect &&
        document.activeElement !== modelSelect &&
        modelSelect.value !== controller.extendModelId
      ) {
        modelSelect.value = controller.extendModelId;
      }
      const modelDesc = document.getElementById('extend-model-desc');
      if (modelDesc) {
        const spec = INPAINT_GEN_MODELS.find((m) => m.id === controller.extendModelId) ?? INPAINT_GEN_MODELS[0];
        modelDesc.textContent = tDynamic(`gen.model.${spec.id}.desc`, undefined, spec.description);
      }
      const promptInput = document.getElementById('input-gen-prompt') as HTMLTextAreaElement | null;
      if (promptInput) {
        if (document.activeElement !== promptInput && promptInput.value !== controller.extendPrompt) {
          promptInput.value = controller.extendPrompt;
        }
        promptInput.disabled = controller.isBusy;
      }
    };

    const syncColorCorrectionControls = (): void => {
      COLOR_SLIDER_DEFS.forEach((def) => {
        const val = controller.colorAdjustments[def.key];
        const slider = toolOptionsEl.querySelector<HTMLInputElement>(
          `[data-color-slider="${def.key}"]`
        );
        const readout = toolOptionsEl.querySelector<HTMLElement>(
          `[data-color-readout="${def.key}"]`
        );
        const card = slider?.closest<HTMLElement>('.color-slider-card') ?? null;
        if (slider && document.activeElement !== slider && Number(slider.value) !== val) {
          slider.value = String(val);
        }
        if (readout) {
          readout.textContent = def.min < 0 ? formatSignedVal(val) : String(val);
        }
        card?.classList.toggle('is-modified', Math.abs(val) > 1e-6);
      });
    };

    const syncPresetControls = (): void => {
      const selectedDef = getPresetDefinition(controller.selectedPresetId);
      toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-preset-id]').forEach((btn) => {
        const isAct = btn.dataset.presetId === controller.selectedPresetId;
        btn.classList.toggle('active', isAct);
        btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      });

      const intensitySlider = document.getElementById(
        'input-preset-intensity'
      ) as HTMLInputElement | null;
      const intensityVal = document.getElementById('preset-intensity-val');
      if (
        intensitySlider &&
        document.activeElement !== intensitySlider &&
        Number(intensitySlider.value) !== controller.presetIntensity
      ) {
        intensitySlider.value = String(controller.presetIntensity);
      }
      if (intensityVal) {
        intensityVal.textContent = `${controller.presetIntensity}%`;
      }

      if (selectedDef) {
        const opts = controller.getSelectedPresetOptions();
        for (const opt of selectedDef.options) {
          const val = opts[opt.key] ?? opt.defaultValue;
          if (opt.kind === 'range') {
            const slider = toolOptionsEl.querySelector<HTMLInputElement>(
              `[data-preset-opt-range="${opt.key}"]`
            );
            const readout = toolOptionsEl.querySelector<HTMLElement>(
              `[data-preset-opt-val="${opt.key}"]`
            );
            if (slider && document.activeElement !== slider && Number(slider.value) !== Number(val)) {
              slider.value = String(val);
            }
            if (readout) {
              readout.textContent = String(val);
            }
          } else {
            toolOptionsEl
              .querySelectorAll<HTMLButtonElement>(`[data-preset-opt-enum="${opt.key}"]`)
              .forEach((btn) => {
                const isAct = btn.dataset.presetOptVal === String(val);
                btn.classList.toggle('active', isAct);
                btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
              });
          }
        }
      }

      const btnPreview = document.getElementById('btn-preset-preview') as HTMLButtonElement | null;
      if (btnPreview) {
        btnPreview.disabled = !controller.selectedPresetId || controller.isBusy;
        btnPreview.classList.toggle('active', Boolean(controller.selectedPresetId && controller.presetPreviewActive));
        btnPreview.setAttribute(
          'aria-pressed',
          controller.selectedPresetId && controller.presetPreviewActive ? 'true' : 'false'
        );
      }
    };

    const syncCropControls = (): void => {
      const wInput = document.getElementById('input-crop-w') as HTMLInputElement | null;
      const hInput = document.getElementById('input-crop-h') as HTMLInputElement | null;
      if (wInput) {
        const focusedW = document.activeElement === wInput;
        const rawParsedW = parseInt(wInput.value, 10);
        const clampedExceeds =
          focusedW &&
          Number.isFinite(rawParsedW) &&
          srcDims !== null &&
          rawParsedW > Number(controller.cropWidth || srcDims.width);
        if ((!focusedW && wInput.value !== controller.cropWidth) || clampedExceeds) {
          wInput.value = controller.cropWidth;
        }
      }
      if (hInput) {
        const focusedH = document.activeElement === hInput;
        const rawParsedH = parseInt(hInput.value, 10);
        const clampedExceeds =
          focusedH &&
          Number.isFinite(rawParsedH) &&
          srcDims !== null &&
          rawParsedH > Number(controller.cropHeight || srcDims.height);
        if ((!focusedH && hInput.value !== controller.cropHeight) || clampedExceeds) {
          hInput.value = controller.cropHeight;
        }
      }
      toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-crop-mode]').forEach((btn) => {
        const isActive = btn.dataset.cropMode === controller.cropMode;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });
    };

    const syncResizeControls = (): void => {
      const wInput = document.getElementById('input-resize-w') as HTMLInputElement | null;
      const hInput = document.getElementById('input-resize-h') as HTMLInputElement | null;
      if (wInput && document.activeElement !== wInput && wInput.value !== controller.resizeWidth) {
        wInput.value = controller.resizeWidth;
      }
      if (hInput && document.activeElement !== hInput && hInput.value !== controller.resizeHeight) {
        hInput.value = controller.resizeHeight;
      }
      toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-resize-mode]').forEach((btn) => {
        const isActive = btn.dataset.resizeMode === controller.resizeMode;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });
    };

    const mountToolFooter = (): void => {
      clearToolInfoTimer();
      toolOptionsEl.insertAdjacentHTML(
        'beforeend',
        `
          <div class="tool-panel-footer">
            <div class="tool-panel-footer-left">
              <div id="tool-info-wrap" class="tool-info-wrap">
                <span
                  id="btn-tool-info"
                  class="tool-info-icon"
                  role="button"
                  tabindex="0"
                  aria-describedby="tool-info-tooltip"
                  aria-expanded="false"
                  aria-label="${escapeHtml(t('toolOptions.infoButtonAria'))}"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="1.8" />
                    <path d="M12 11v5.5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" />
                    <circle cx="12" cy="7.5" r="1.25" fill="currentColor" />
                  </svg>
                </span>
                <div id="tool-info-tooltip" class="tool-info-tooltip" role="tooltip"></div>
              </div>
              <span id="tool-mask-applied-badge" class="tool-mask-applied-badge" hidden title="${escapeHtml(t('toolOptions.maskAppliedTitle'))}">${escapeHtml(t('toolOptions.maskAppliedBadge'))}</span>
              <button id="btn-tool-mask-action" type="button" class="btn btn-ghost btn-tool-mask-action" hidden></button>
            </div>
            <div class="tool-panel-footer-actions">
              <button id="btn-tool-reset" type="button" class="btn btn-ghost btn-tool-footer" disabled>${escapeHtml(t('toolOptions.reset'))}</button>
              <button id="btn-tool-apply" type="button" class="btn btn-apply-green btn-tool-footer" disabled>${escapeHtml(t('toolOptions.apply'))}</button>
            </div>
          </div>
        `
      );

      const infoWrap = document.getElementById('tool-info-wrap');
      const infoIcon = document.getElementById('btn-tool-info');
      const toggleInfoTooltip = (): void => {
        if (infoWrap?.classList.contains('is-open')) {
          hideToolInfoTooltip();
        } else {
          showToolInfoTooltipTemporarily();
        }
      };
      infoIcon?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleInfoTooltip();
      });
      infoIcon?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          ev.stopPropagation();
          toggleInfoTooltip();
        } else if (ev.key === 'Escape') {
          hideToolInfoTooltip();
        }
      });
      infoIcon?.addEventListener('blur', () => {
        hideToolInfoTooltip();
      });

      document.getElementById('btn-tool-mask-action')?.addEventListener('click', () => {
        if (controller.activeFile) {
          controller.setMaskHidden(false);
        }
        controller.setSecondaryTab('mask');
      });

      document.getElementById('btn-tool-reset')?.addEventListener('click', async () => {
        try {
          await controller.resetActiveTool();
          if (openVersionFilename) {
            void controller.loadVersionThumbnails(openVersionFilename, true);
          }
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });

      document.getElementById('btn-tool-apply')?.addEventListener('click', async () => {
        try {
          await controller.applyActiveTool();
          if (openVersionFilename) {
            void controller.loadVersionThumbnails(openVersionFilename, true);
          }
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });
    };

    if (nextKey === lastToolOptionsKey && toolOptionsEl.childElementCount > 0) {
      if (!unsupported) {
        if (controller.tool === 'crop') {
          syncCropControls();
        } else if (controller.tool === 'resize') {
          syncResizeControls();
        } else if (controller.tool === 'color_correction') {
          syncColorCorrectionControls();
        } else if (controller.tool === 'presets') {
          syncPresetControls();
        } else if (controller.tool === 'generate_image') {
          syncGenerateControls();
        } else if (controller.tool === 'ai_edit') {
          syncAiEditControls();
        } else if (controller.tool === 'image_extend') {
          syncImageExtendControls();
        }
      }
      syncToolFooter();
      refreshHorizontalScrollShells();
      return;
    }
    lastToolOptionsKey = nextKey;

    const renderToolSpecificOptions = (): void => {
      if (unsupported) {
        const supportedChips =
          unsupported.supportedFormats.length > 0
            ? unsupported.supportedFormats
                .map((fmt) => `<span class="tool-format-chip">.${escapeHtml(fmt.toUpperCase())}</span>`)
                .join('')
            : `<span class="muted-meta">${escapeHtml(t('toolOptions.noFormatsAvailable'))}</span>`;
        toolOptionsEl.innerHTML = `
          <div class="tool-format-warning" role="alert">
            <svg class="tool-format-warning-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <div class="tool-format-warning-body">
              <div class="tool-format-warning-text">
                ${t('toolOptions.unsupportedWarningHtml', {
                  format: escapeHtml(unsupported.activeFormat.toUpperCase()),
                })}
              </div>
              <div class="tool-format-warning-formats">
                <span class="tool-format-warning-label">${escapeHtml(t('toolOptions.supportedFormatsLabel'))}</span>
                ${supportedChips}
              </div>
            </div>
          </div>
        `;
        return;
      }

      if (controller.tool === 'upscale') {
        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('toolOptions.upscaleScale'))}</span>
          <div class="option-row">
            <div class="segmented">
              <button type="button" class="seg-btn ${controller.upscaleScale === 2 ? 'active' : ''}" data-scale="2">2x</button>
              <button type="button" class="seg-btn ${controller.upscaleScale === 4 ? 'active' : ''}" data-scale="4">4x</button>
            </div>
          </div>
        `;
        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-scale]').forEach((btn) => {
          btn.addEventListener('click', () => {
            controller.upscaleScale = Number(btn.dataset.scale) === 4 ? 4 : 2;
            render();
          });
        });
        return;
      }

      if (controller.tool === 'enhance') {
        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('toolOptions.enhanceLabel'))}</span>
        `;
        return;
      }

      if (controller.tool === 'remove_bg') {
        const showPicker = controller.removeBgMode === 'color';
        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('toolOptions.backgroundLabel'))}</span>
          <div class="option-row">
            <div class="segmented">
              <button type="button" class="seg-btn ${controller.removeBgMode === 'transparent' ? 'active' : ''}" data-bg-mode="transparent">${escapeHtml(t('toolOptions.bgTransparent'))}</button>
              <button type="button" class="seg-btn ${controller.removeBgMode === 'color' ? 'active' : ''}" data-bg-mode="color">${escapeHtml(t('toolOptions.bgColor'))}</button>
            </div>
            ${
              showPicker
                ? `<label class="color-picker-wrap">
                     <input id="input-bg-color" type="color" value="${escapeHtml(controller.removeBgColor)}" aria-label="${escapeHtml(t('toolOptions.bgColorAria'))}" />
                     <span class="muted-meta">${escapeHtml(controller.removeBgColor)}</span>
                   </label>`
                : ''
            }
          </div>
        `;
        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-bg-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            controller.removeBgMode = btn.dataset.bgMode === 'color' ? 'color' : 'transparent';
            render();
          });
        });
        const colorInput = document.getElementById('input-bg-color') as HTMLInputElement | null;
        colorInput?.addEventListener('input', () => {
          controller.removeBgColor = colorInput.value;
          const label = colorInput.parentElement?.querySelector('.muted-meta');
          if (label) label.textContent = colorInput.value;
        });
        return;
      }

      if (controller.tool === 'blur_bg') {
        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('toolOptions.blurLevel'))}</span>
          <div class="option-row">
            <input id="input-blur-level" type="range" min="1" max="100" value="${controller.blurLevel}" />
            <span id="blur-level-val" class="badge badge-subtle">${controller.blurLevel}</span>
          </div>
        `;
        const slider = document.getElementById('input-blur-level') as HTMLInputElement;
        const valEl = document.getElementById('blur-level-val')!;
        slider.addEventListener('input', () => {
          controller.blurLevel = Number(slider.value);
          valEl.textContent = slider.value;
        });
        return;
      }

      if (controller.tool === 'crop') {
        const keepActive = controller.cropMode === 'keep_aspect';
        const customActive = controller.cropMode === 'custom';
        const presetButtonsHtml = CROP_ASPECT_PRESETS.map((preset) => {
          const isAct = controller.cropMode === preset.id;
          const desc = tDynamic(`crop.preset.${preset.id}`, undefined, preset.description);
          return `
            <button
              type="button"
              class="btn btn-ghost btn-preset ${isAct ? 'active' : ''}"
              data-crop-mode="${escapeHtml(preset.id)}"
              title="${escapeHtml(desc)}"
              aria-label="${escapeHtml(desc)}"
              aria-pressed="${isAct ? 'true' : 'false'}"
            >
              ${renderResizePresetIcon(preset.id)}
              <span>${escapeHtml(preset.label)}</span>
            </button>
          `;
        }).join('');

        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('toolOptions.cropLabel', { hint: srcHint }))}</span>
          <div class="option-row resize-options-row">
            <div class="btn-group resize-presets" role="group" aria-label="${escapeHtml(t('toolOptions.cropModesAria'))}">
              <button
                type="button"
                class="btn btn-ghost btn-preset ${keepActive ? 'active' : ''}"
                data-crop-mode="keep_aspect"
                title="${escapeHtml(t('toolOptions.cropKeepAspectTitle'))}"
                aria-label="${escapeHtml(t('toolOptions.keepAspect'))}"
                aria-pressed="${keepActive ? 'true' : 'false'}"
              >
                ${SVG_KEEP_ASPECT}
                <span>${escapeHtml(t('toolOptions.keepAspect'))}</span>
              </button>
              ${presetButtonsHtml}
              <button
                type="button"
                class="btn btn-ghost btn-preset ${customActive ? 'active' : ''}"
                data-crop-mode="custom"
                title="${escapeHtml(t('toolOptions.cropCustomTitle'))}"
                aria-label="${escapeHtml(t('toolOptions.custom'))}"
                aria-pressed="${customActive ? 'true' : 'false'}"
              >
                ${SVG_CUSTOM_CROP}
                <span>${escapeHtml(t('toolOptions.custom'))}</span>
              </button>
            </div>
            <div class="resize-dims-group">
              <input id="input-crop-w" class="glass-input num" type="number" min="1" ${srcDims ? `max="${srcDims.width}"` : ''} placeholder="W" value="${escapeHtml(controller.cropWidth)}" aria-label="${escapeHtml(t('toolOptions.cropWidthAria'))}" />
              <span class="muted-meta">×</span>
              <input id="input-crop-h" class="glass-input num" type="number" min="1" ${srcDims ? `max="${srcDims.height}"` : ''} placeholder="H" value="${escapeHtml(controller.cropHeight)}" aria-label="${escapeHtml(t('toolOptions.cropHeightAria'))}" />
            </div>
          </div>
        `;

        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-crop-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextMode = btn.dataset.cropMode as CropMode | undefined;
            if (nextMode) {
              controller.setCropMode(nextMode);
            }
          });
        });

        const wInput = document.getElementById('input-crop-w') as HTMLInputElement;
        const hInput = document.getElementById('input-crop-h') as HTMLInputElement;
        wInput.addEventListener('input', () => {
          controller.setCropWidthInput(wInput.value);
        });
        hInput.addEventListener('input', () => {
          controller.setCropHeightInput(hInput.value);
        });
        wInput.addEventListener('blur', () => {
          controller.normalizeCropInputs();
          wInput.value = controller.cropWidth;
          hInput.value = controller.cropHeight;
        });
        hInput.addEventListener('blur', () => {
          controller.normalizeCropInputs();
          wInput.value = controller.cropWidth;
          hInput.value = controller.cropHeight;
        });
        return;
      }

      if (controller.tool === 'magic_eraser') {
        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('tool.magic_eraser.label'))}</span>
        `;
        return;
      }

      if (controller.tool === 'watermark_remover') {
        toolOptionsEl.innerHTML = `
          <span class="field-label">${escapeHtml(t('tool.watermark_remover.label'))}</span>
        `;
        return;
      }

      if (controller.tool === 'color_correction') {
        const slidersHtml = COLOR_SLIDER_DEFS.map((def) => {
          const val = controller.colorAdjustments[def.key];
          const modified = Math.abs(val) > 1e-6;
          const readout = def.min < 0 ? formatSignedVal(val) : String(val);
          const localizedLabel = tDynamic(`color.slider.${def.key}`, undefined, def.label);
          return `
            <label class="color-slider-card ${modified ? 'is-modified' : ''}" title="${escapeHtml(localizedLabel)}">
              <span class="color-slider-top">
                <span class="color-slider-label">${escapeHtml(localizedLabel)}</span>
                <span class="color-slider-val" data-color-readout="${escapeHtml(def.key)}">${escapeHtml(readout)}</span>
              </span>
              <input
                class="color-slider-input"
                type="range"
                min="${def.min}"
                max="${def.max}"
                step="${def.step}"
                value="${val}"
                data-color-slider="${escapeHtml(def.key)}"
                aria-label="${escapeHtml(localizedLabel)}"
              />
            </label>
          `;
        }).join('');

        toolOptionsEl.innerHTML = `
          <div class="color-correction-panel">
            <div class="color-panel-header">
              <div class="color-panel-meta">
                <span class="field-label">${escapeHtml(t('toolOptions.colorTitle'))}</span>
              </div>
            </div>
            <div class="color-sliders-grid">
              ${slidersHtml}
            </div>
          </div>
        `;

        toolOptionsEl.querySelectorAll<HTMLInputElement>('[data-color-slider]').forEach((inputEl) => {
          inputEl.addEventListener('input', () => {
            const key = inputEl.dataset.colorSlider as ColorCorrectionKey | undefined;
            if (key) {
              controller.setColorAdjustment(key, Number(inputEl.value));
            }
          });
        });
        return;
      }

      if (controller.tool === 'presets') {
        const selectedDef = getPresetDefinition(controller.selectedPresetId);
        const getPresetName = (pid: string, fallback: string) =>
          tDynamic(`preset.${pid}.name`, undefined, fallback);
        const getPresetDesc = (pid: string, fallback: string) =>
          tDynamic(`preset.${pid}.description`, undefined, fallback);
        const chipsHtml = CURATED_PRESETS.map((preset) => {
          const isAct = controller.selectedPresetId === preset.id;
          const [c1, c2, c3] = preset.swatchColors;
          const pName = getPresetName(preset.id, preset.name);
          const pDesc = getPresetDesc(preset.id, preset.description);
          return `
            <button
              type="button"
              class="preset-chip ${isAct ? 'active' : ''}"
              data-preset-id="${escapeHtml(preset.id)}"
              title="${escapeHtml(pName)} — ${escapeHtml(pDesc)}"
              aria-pressed="${isAct ? 'true' : 'false'}"
            >
              <span class="preset-swatch" style="background:linear-gradient(135deg, ${escapeHtml(c1)} 0%, ${escapeHtml(c2)} 55%, ${escapeHtml(c3)} 100%);"></span>
              <span>${escapeHtml(pName)}</span>
            </button>
          `;
        }).join('');

        let specificOptionsHtml = `<span class="muted-meta">${escapeHtml(t('toolOptions.presetsSelectPrompt'))}</span>`;
        if (selectedDef) {
          const currentOpts = controller.getSelectedPresetOptions();
          specificOptionsHtml = selectedDef.options
            .map((opt) => {
              const val = currentOpts[opt.key] ?? opt.defaultValue;
              const optLabel = tDynamic(`preset.option.${opt.key}`, undefined, opt.label);
              if (opt.kind === 'range') {
                return `
                  <label class="preset-slider-control" data-preset-opt-wrap="${escapeHtml(opt.key)}">
                    <span class="field-label">${escapeHtml(optLabel)}</span>
                    <input
                      type="range"
                      min="${opt.min}"
                      max="${opt.max}"
                      step="${opt.step}"
                      value="${Number(val)}"
                      data-preset-opt-range="${escapeHtml(opt.key)}"
                      aria-label="${escapeHtml(optLabel)}"
                    />
                    <span class="badge badge-subtle preset-opt-val" data-preset-opt-val="${escapeHtml(opt.key)}">${escapeHtml(String(val))}</span>
                  </label>
                `;
              }
              const choicesHtml = opt.choices
                .map((ch) => {
                  const isCh = String(val) === ch.value;
                  const chLabel = tDynamic(
                    `preset.choice.${opt.key}.${ch.value}`,
                    undefined,
                    ch.label
                  );
                  return `
                    <button
                      type="button"
                      class="seg-btn ${isCh ? 'active' : ''}"
                      data-preset-opt-enum="${escapeHtml(opt.key)}"
                      data-preset-opt-val="${escapeHtml(ch.value)}"
                      aria-pressed="${isCh ? 'true' : 'false'}"
                    >${escapeHtml(chLabel)}</button>
                  `;
                })
                .join('');
              return `
                <div class="preset-slider-control" data-preset-opt-wrap="${escapeHtml(opt.key)}">
                  <span class="field-label">${escapeHtml(optLabel)}</span>
                  <div class="segmented" role="group" aria-label="${escapeHtml(optLabel)}">
                    ${choicesHtml}
                  </div>
                </div>
              `;
            })
            .join('');
        }

        const previewOn = Boolean(selectedDef && controller.presetPreviewActive);
        const selectedSummary = selectedDef
          ? `${escapeHtml(getPresetName(selectedDef.id, selectedDef.name))} — ${escapeHtml(
              getPresetDesc(selectedDef.id, selectedDef.description)
            )}`
          : '';
        toolOptionsEl.innerHTML = `
          <div class="presets-panel">
            <div class="presets-header">
              <div class="presets-header-meta">
                <span class="field-label">${escapeHtml(t('toolOptions.presetsTitle'))}</span>
                ${selectedSummary ? `<span class="muted-meta">${selectedSummary}</span>` : ''}
              </div>
              <div class="presets-header-actions">
                <button
                  id="btn-preset-preview"
                  type="button"
                  class="btn btn-ghost btn-toolbar-action btn-preset-preview ${previewOn ? 'active' : ''}"
                  aria-pressed="${previewOn ? 'true' : 'false'}"
                  ${!selectedDef || controller.isBusy ? 'disabled' : ''}
                  title="${escapeHtml(t('toolOptions.presetPreviewTitle'))}"
                >
                  ${escapeHtml(t('toolOptions.presetPreview'))}
                </button>
              </div>
            </div>
            <div class="presets-catalog" role="listbox" aria-label="${escapeHtml(t('toolOptions.presetsCatalogAria'))}">
              ${chipsHtml}
            </div>
            <div class="preset-controls-row">
              ${
                selectedDef
                  ? `
                    <label class="preset-slider-control">
                      <span class="field-label">${escapeHtml(t('toolOptions.presetIntensity'))}</span>
                      <input
                        id="input-preset-intensity"
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        value="${controller.presetIntensity}"
                        aria-label="${escapeHtml(t('toolOptions.presetIntensityAria'))}"
                      />
                      <span id="preset-intensity-val" class="badge badge-subtle preset-opt-val">${controller.presetIntensity}%</span>
                    </label>
                  `
                  : ''
              }
              <div id="preset-specific-options" class="preset-specific-options">
                ${specificOptionsHtml}
              </div>
            </div>
          </div>
        `;

        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-preset-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const pid = btn.dataset.presetId as PresetId | undefined;
            if (pid) {
              controller.selectPreset(pid);
            }
          });
        });

        const intensityEl = document.getElementById('input-preset-intensity') as HTMLInputElement | null;
        intensityEl?.addEventListener('input', () => {
          controller.setPresetIntensity(Number(intensityEl.value));
        });

        toolOptionsEl.querySelectorAll<HTMLInputElement>('[data-preset-opt-range]').forEach((slider) => {
          slider.addEventListener('input', () => {
            const key = slider.dataset.presetOptRange;
            if (key) {
              controller.setPresetOption(key, Number(slider.value));
            }
          });
        });

        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-preset-opt-enum]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.dataset.presetOptEnum;
            const val = btn.dataset.presetOptVal;
            if (key && val !== undefined) {
              controller.setPresetOption(key, val);
            }
          });
        });

        document.getElementById('btn-preset-preview')?.addEventListener('click', () => {
          controller.togglePresetPreview();
        });
        return;
      }

      if (controller.tool === 'generate_image') {
        const keepActive = controller.generateSizeMode === 'keep_aspect';
        const customActive = controller.generateSizeMode === 'custom';
        const dims = controller.getParsedGenerateDimensions();
        const sizeHint = dims
          ? `${dims.width}×${dims.height}`
          : `${controller.generateWidth || '?'}×${controller.generateHeight || '?'}`;
        const selectedModel =
          GENERATE_MODELS.find((m) => m.id === controller.generateModelId) ?? GENERATE_MODELS[0];
        const modelOptionsHtml = GENERATE_MODELS.map((m) => {
          const label = tDynamic(`gen.model.${m.id}.label`, undefined, m.label);
          return `<option value="${escapeHtml(m.id)}" ${m.id === controller.generateModelId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('');

        toolOptionsEl.innerHTML = `
          <div class="gen-tool-panel" data-gen-panel="generate_image">
            <div class="gen-tool-header">
              <div class="gen-tool-title-meta">
                <span class="field-label">${escapeHtml(t('toolOptions.generateTitle'))}</span>
                <span id="generate-size-label" class="muted-meta">${escapeHtml(t('toolOptions.generateSizeLabel', { hint: sizeHint }))}</span>
              </div>
              <div class="gen-tool-controls-row">
                <div class="btn-group resize-presets" role="group" aria-label="${escapeHtml(t('toolOptions.resizeModesAria'))}">
                  <button
                    type="button"
                    class="btn btn-ghost btn-preset ${keepActive ? 'active' : ''}"
                    data-generate-mode="keep_aspect"
                    title="${escapeHtml(t('toolOptions.resizeKeepAspectTitle'))}"
                    aria-label="${escapeHtml(t('toolOptions.keepAspect'))}"
                    aria-pressed="${keepActive ? 'true' : 'false'}"
                  >
                    ${SVG_KEEP_ASPECT}
                    <span>${escapeHtml(t('toolOptions.keepAspect'))}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-preset ${customActive ? 'active' : ''}"
                    data-generate-mode="custom"
                    title="${escapeHtml(t('toolOptions.resizeCustomTitle'))}"
                    aria-label="${escapeHtml(t('toolOptions.custom'))}"
                    aria-pressed="${customActive ? 'true' : 'false'}"
                  >
                    ${SVG_CUSTOM_CROP}
                    <span>${escapeHtml(t('toolOptions.custom'))}</span>
                  </button>
                </div>
                <div class="resize-dims-group">
                  <input id="input-gen-w" class="glass-input num" type="number" min="${GEN_MIN_DIM}" max="${GEN_MAX_DIM}" placeholder="W" value="${escapeHtml(controller.generateWidth)}" aria-label="${escapeHtml(t('toolOptions.generateWidthAria'))}" />
                  <span class="muted-meta">×</span>
                  <input id="input-gen-h" class="glass-input num" type="number" min="${GEN_MIN_DIM}" max="${GEN_MAX_DIM}" placeholder="H" value="${escapeHtml(controller.generateHeight)}" aria-label="${escapeHtml(t('toolOptions.generateHeightAria'))}" />
                </div>
                <div class="gen-model-wrap">
                  <span class="field-label">${escapeHtml(t('toolOptions.aiModelLabel'))}</span>
                  <select id="select-gen-model" class="glass-input gen-model-select" aria-label="${escapeHtml(t('toolOptions.aiModelAria'))}">
                    ${modelOptionsHtml}
                  </select>
                  <span id="gen-model-desc" class="gen-model-desc muted-meta">${escapeHtml(tDynamic(`gen.model.${selectedModel.id}.desc`, undefined, selectedModel.description))}</span>
                </div>
              </div>
            </div>
            <div class="gen-prompt-wrap">
              <div class="gen-prompt-header">
                <span class="field-label">${escapeHtml(t('toolOptions.promptLabel'))}</span>
                <span class="badge badge-subtle gen-prompt-req">${escapeHtml(t('toolOptions.promptRequiredBadge'))}</span>
              </div>
              <textarea
                id="input-gen-prompt"
                class="glass-input gen-prompt-input"
                rows="1"
                placeholder="${escapeHtml(t('toolOptions.generatePromptPlaceholder'))}"
                aria-label="${escapeHtml(t('toolOptions.promptLabel'))}"
                ${controller.isBusy ? 'disabled' : ''}
              >${escapeHtml(controller.generatePrompt)}</textarea>
            </div>
          </div>
        `;

        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-generate-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextMode = btn.dataset.generateMode as ResizeMode | undefined;
            if (nextMode) {
              controller.setGenerateSizeMode(nextMode);
            }
          });
        });

        const wInput = document.getElementById('input-gen-w') as HTMLInputElement;
        const hInput = document.getElementById('input-gen-h') as HTMLInputElement;
        wInput.addEventListener('input', () => {
          controller.setGenerateWidthInput(wInput.value);
        });
        hInput.addEventListener('input', () => {
          controller.setGenerateHeightInput(hInput.value);
        });
        wInput.addEventListener('blur', () => {
          controller.normalizeGenerateDimensions();
        });
        hInput.addEventListener('blur', () => {
          controller.normalizeGenerateDimensions();
        });

        const modelSelect = document.getElementById('select-gen-model') as HTMLSelectElement;
        modelSelect.addEventListener('change', () => {
          controller.setGenerateModelId(modelSelect.value as GenerativeGenerateModelId);
        });

        const promptInput = document.getElementById('input-gen-prompt') as HTMLTextAreaElement;
        promptInput.addEventListener('input', () => {
          controller.setGeneratePrompt(promptInput.value);
        });
        return;
      }

      if (controller.tool === 'ai_edit') {
        const selectedModel =
          INPAINT_GEN_MODELS.find((m) => m.id === controller.aiEditModelId) ?? INPAINT_GEN_MODELS[0];
        const modelOptionsHtml = INPAINT_GEN_MODELS.map((m) => {
          const label = tDynamic(`gen.model.${m.id}.label`, undefined, m.label);
          return `<option value="${escapeHtml(m.id)}" ${m.id === controller.aiEditModelId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('');

        toolOptionsEl.innerHTML = `
          <div class="gen-tool-panel" data-gen-panel="ai_edit">
            <div class="gen-tool-header">
              <div class="gen-tool-title-meta">
                <span class="field-label">${escapeHtml(t('toolOptions.aiEditTitle'))}</span>
              </div>
              <div class="gen-tool-controls-row">
                <div class="gen-model-wrap">
                  <span class="field-label">${escapeHtml(t('toolOptions.aiModelLabel'))}</span>
                  <select id="select-ai-edit-model" class="glass-input gen-model-select" aria-label="${escapeHtml(t('toolOptions.aiModelAria'))}">
                    ${modelOptionsHtml}
                  </select>
                  <span id="ai-edit-model-desc" class="gen-model-desc muted-meta">${escapeHtml(tDynamic(`gen.model.${selectedModel.id}.desc`, undefined, selectedModel.description))}</span>
                </div>
              </div>
            </div>
            <div class="gen-prompt-wrap">
              <div class="gen-prompt-header">
                <span class="field-label">${escapeHtml(t('toolOptions.promptLabel'))}</span>
                <span class="badge badge-subtle gen-prompt-req">${escapeHtml(t('toolOptions.promptRequiredBadge'))}</span>
              </div>
              <textarea
                id="input-gen-prompt"
                class="glass-input gen-prompt-input"
                rows="1"
                placeholder="${escapeHtml(t('toolOptions.aiEditPromptPlaceholder'))}"
                aria-label="${escapeHtml(t('toolOptions.promptLabel'))}"
                ${controller.isBusy ? 'disabled' : ''}
              >${escapeHtml(controller.aiEditPrompt)}</textarea>
            </div>
          </div>
        `;

        syncAiEditControls();

        const modelSelect = document.getElementById('select-ai-edit-model') as HTMLSelectElement;
        modelSelect.addEventListener('change', () => {
          controller.setAiEditModelId(modelSelect.value as GenerativeInpaintModelId);
        });

        const promptInput = document.getElementById('input-gen-prompt') as HTMLTextAreaElement;
        promptInput.addEventListener('input', () => {
          controller.setAiEditPrompt(promptInput.value);
        });
        return;
      }

      if (controller.tool === 'image_extend') {
        const selectedModel =
          INPAINT_GEN_MODELS.find((m) => m.id === controller.extendModelId) ?? INPAINT_GEN_MODELS[0];
        const modelOptionsHtml = INPAINT_GEN_MODELS.map((m) => {
          const label = tDynamic(`gen.model.${m.id}.label`, undefined, m.label);
          return `<option value="${escapeHtml(m.id)}" ${m.id === controller.extendModelId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('');
        const dirButtonsHtml = EXTEND_DIRECTIONS.map((dir) => {
          const isAct = controller.extendDirection === dir;
          const dirLabel = tDynamic(`toolOptions.extendDirection.${dir}`, undefined, dir);
          return `
            <button
              type="button"
              class="btn btn-ghost btn-preset ${isAct ? 'active' : ''}"
              data-extend-dir="${escapeHtml(dir)}"
              aria-pressed="${isAct ? 'true' : 'false'}"
              title="${escapeHtml(dirLabel)}"
            >
              ${renderExtendDirIcon(dir)}
              <span>${escapeHtml(dirLabel)}</span>
            </button>
          `;
        }).join('');
        const parsedPx = controller.getParsedExtendPx() ?? 256;

        toolOptionsEl.innerHTML = `
          <div class="gen-tool-panel" data-gen-panel="image_extend">
            <div class="gen-tool-header">
              <div class="gen-tool-title-meta">
                <span class="field-label">${escapeHtml(t('toolOptions.extendTitle'))}</span>
              </div>
              <div class="gen-tool-controls-row">
                <div class="btn-group extend-directions-group" role="group" aria-label="${escapeHtml(t('toolOptions.extendDirectionAria'))}">
                  ${dirButtonsHtml}
                </div>
                <div class="extend-size-group">
                  <span class="field-label">${escapeHtml(t('toolOptions.extendSizeLabel'))}</span>
                  <input
                    id="input-extend-px"
                    class="glass-input num"
                    type="number"
                    min="${EXTEND_MIN_PX}"
                    max="${EXTEND_MAX_PX}"
                    value="${escapeHtml(controller.extendPx)}"
                    aria-label="${escapeHtml(t('toolOptions.extendSizeAria'))}"
                  />
                  <input
                    id="input-extend-slider"
                    class="extend-size-slider"
                    type="range"
                    min="${EXTEND_MIN_PX}"
                    max="${EXTEND_MAX_PX}"
                    step="8"
                    value="${parsedPx}"
                    aria-label="${escapeHtml(t('toolOptions.extendSizeAria'))}"
                  />
                  <span id="extend-target-readout" class="badge badge-subtle extend-target-readout">—</span>
                </div>
                <div class="gen-model-wrap">
                  <span class="field-label">${escapeHtml(t('toolOptions.aiModelLabel'))}</span>
                  <select id="select-extend-model" class="glass-input gen-model-select" aria-label="${escapeHtml(t('toolOptions.aiModelAria'))}">
                    ${modelOptionsHtml}
                  </select>
                  <span id="extend-model-desc" class="gen-model-desc muted-meta">${escapeHtml(tDynamic(`gen.model.${selectedModel.id}.desc`, undefined, selectedModel.description))}</span>
                </div>
              </div>
            </div>
            <div class="gen-prompt-wrap">
              <div class="gen-prompt-header">
                <span class="field-label">${escapeHtml(t('toolOptions.promptLabel'))}</span>
                <span class="badge badge-subtle gen-prompt-opt">${escapeHtml(t('toolOptions.promptOptionalBadge'))}</span>
              </div>
              <textarea
                id="input-gen-prompt"
                class="glass-input gen-prompt-input"
                rows="1"
                placeholder="${escapeHtml(t('toolOptions.extendPromptPlaceholder'))}"
                aria-label="${escapeHtml(t('toolOptions.promptLabel'))}"
                ${controller.isBusy ? 'disabled' : ''}
              >${escapeHtml(controller.extendPrompt)}</textarea>
            </div>
          </div>
        `;

        syncImageExtendControls();

        toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-extend-dir]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const dir = btn.dataset.extendDir as ExtendDirection | undefined;
            if (dir) {
              controller.setExtendDirection(dir);
            }
          });
        });

        const pxInput = document.getElementById('input-extend-px') as HTMLInputElement;
        const sliderInput = document.getElementById('input-extend-slider') as HTMLInputElement;
        pxInput.addEventListener('input', () => {
          controller.setExtendPxInput(pxInput.value);
        });
        pxInput.addEventListener('blur', () => {
          controller.normalizeExtendPxInput();
        });
        sliderInput.addEventListener('input', () => {
          controller.setExtendPxInput(sliderInput.value);
        });

        const modelSelect = document.getElementById('select-extend-model') as HTMLSelectElement;
        modelSelect.addEventListener('change', () => {
          controller.setExtendModelId(modelSelect.value as GenerativeInpaintModelId);
        });

        const promptInput = document.getElementById('input-gen-prompt') as HTMLTextAreaElement;
        promptInput.addEventListener('input', () => {
          controller.setExtendPrompt(promptInput.value);
        });
        return;
      }

      // resize: mutually exclusive [Keep aspect, Custom] + inline W × H inputs
      const keepActive = controller.resizeMode === 'keep_aspect';
      const customActive = controller.resizeMode === 'custom';
      toolOptionsEl.innerHTML = `
        <span class="field-label">${escapeHtml(t('toolOptions.resizeLabel', { hint: srcHint }))}</span>
        <div class="option-row resize-options-row">
          <div class="btn-group resize-presets" role="group" aria-label="${escapeHtml(t('toolOptions.resizeModesAria'))}">
            <button
              type="button"
              class="btn btn-ghost btn-preset ${keepActive ? 'active' : ''}"
              data-resize-mode="keep_aspect"
              title="${escapeHtml(t('toolOptions.resizeKeepAspectTitle'))}"
              aria-label="${escapeHtml(t('toolOptions.keepAspect'))}"
              aria-pressed="${keepActive ? 'true' : 'false'}"
            >
              ${SVG_KEEP_ASPECT}
              <span>${escapeHtml(t('toolOptions.keepAspect'))}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-preset ${customActive ? 'active' : ''}"
              data-resize-mode="custom"
              title="${escapeHtml(t('toolOptions.resizeCustomTitle'))}"
              aria-label="${escapeHtml(t('toolOptions.custom'))}"
              aria-pressed="${customActive ? 'true' : 'false'}"
            >
              ${SVG_CUSTOM_CROP}
              <span>${escapeHtml(t('toolOptions.custom'))}</span>
            </button>
          </div>
          <div class="resize-dims-group">
            <input id="input-resize-w" class="glass-input num" type="number" min="1" placeholder="W" value="${escapeHtml(controller.resizeWidth)}" aria-label="${escapeHtml(t('toolOptions.resizeWidthAria'))}" />
            <span class="muted-meta">×</span>
            <input id="input-resize-h" class="glass-input num" type="number" min="1" placeholder="H" value="${escapeHtml(controller.resizeHeight)}" aria-label="${escapeHtml(t('toolOptions.resizeHeightAria'))}" />
          </div>
        </div>
      `;

      toolOptionsEl.querySelectorAll<HTMLButtonElement>('[data-resize-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextMode = btn.dataset.resizeMode as ResizeMode | undefined;
          if (nextMode) {
            controller.setResizeMode(nextMode);
          }
        });
      });

      const wInput = document.getElementById('input-resize-w') as HTMLInputElement;
      const hInput = document.getElementById('input-resize-h') as HTMLInputElement;
      wInput.addEventListener('input', () => {
        controller.setResizeWidthInput(wInput.value);
      });
      hInput.addEventListener('input', () => {
        controller.setResizeHeightInput(hInput.value);
      });
    };

    renderToolSpecificOptions();
    mountToolFooter();
    syncToolFooter();
    refreshHorizontalScrollShells();
  };

  const getViewportAndContentRects = (): { vpVisibleRect: RectBox; contentRect: RectBox } | null => {
    const frame = canvasContent.querySelector<HTMLElement>('.viewer-frame');
    if (!frame) return null;
    const vpRect = canvasViewport.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    const vpVisibleWidth = canvasViewport.clientWidth || vpRect.width;
    const vpVisibleHeight = canvasViewport.clientHeight || vpRect.height;
    const borderLeft = frame.clientLeft || 0;
    const borderTop = frame.clientTop || 0;
    const contentWidth = frame.clientWidth || frameRect.width;
    const contentHeight = frame.clientHeight || frameRect.height;

    if (vpVisibleWidth <= 0 || vpVisibleHeight <= 0 || contentWidth <= 0 || contentHeight <= 0) {
      return null;
    }

    return {
      vpVisibleRect: {
        left: vpRect.left + (canvasViewport.clientLeft || 0),
        top: vpRect.top + (canvasViewport.clientTop || 0),
        width: vpVisibleWidth,
        height: vpVisibleHeight,
      },
      contentRect: {
        left: frameRect.left + borderLeft,
        top: frameRect.top + borderTop,
        width: contentWidth,
        height: contentHeight,
      },
    };
  };

  const getMinimapImageRects = (): {
    imageClientRect: RectBox;
    imageInContainerRect: RectBox;
  } | null => {
    if (canvasMinimap.hidden) return null;
    const miniBoxRect = canvasMinimap.getBoundingClientRect();
    const imgElRect = minimapImg.getBoundingClientRect();
    if (imgElRect.width <= 0 || imgElRect.height <= 0) return null;

    const natW = minimapImg.naturalWidth || currentNaturalWidth;
    const natH = minimapImg.naturalHeight || currentNaturalHeight;
    const contained = computeContainedImageRect(imgElRect.width, imgElRect.height, natW, natH);
    const imageClientRect: RectBox = {
      left: imgElRect.left + contained.left,
      top: imgElRect.top + contained.top,
      width: contained.width,
      height: contained.height,
    };

    const containerPadLeft = miniBoxRect.left + (canvasMinimap.clientLeft || 0);
    const containerPadTop = miniBoxRect.top + (canvasMinimap.clientTop || 0);
    const imageInContainerRect: RectBox = {
      left: imageClientRect.left - containerPadLeft,
      top: imageClientRect.top - containerPadTop,
      width: imageClientRect.width,
      height: imageClientRect.height,
    };

    return { imageClientRect, imageInContainerRect };
  };

  const captureZoomAnchor = (clientX?: number, clientY?: number): void => {
    const rects = getViewportAndContentRects();
    if (!rects) {
      pendingZoomAnchor = { imageX: 0.5, imageY: 0.5, viewportX: 0.5, viewportY: 0.5 };
      return;
    }

    const { vpVisibleRect, contentRect } = rects;
    const hasPointer = typeof clientX === 'number' && typeof clientY === 'number';
    const overflowsX = contentRect.width > vpVisibleRect.width + 1;
    const overflowsY = contentRect.height > vpVisibleRect.height + 1;

    let viewportX = 0.5;
    let viewportY = 0.5;
    if (hasPointer) {
      if (overflowsX) {
        viewportX = Math.max(0, Math.min(1, (clientX - vpVisibleRect.left) / vpVisibleRect.width));
      }
      if (overflowsY) {
        viewportY = Math.max(0, Math.min(1, (clientY - vpVisibleRect.top) / vpVisibleRect.height));
      }
    }

    const focusClientX = vpVisibleRect.left + viewportX * vpVisibleRect.width;
    const focusClientY = vpVisibleRect.top + viewportY * vpVisibleRect.height;

    pendingZoomAnchor = {
      imageX: overflowsX
        ? Math.max(0, Math.min(1, (focusClientX - contentRect.left) / contentRect.width))
        : 0.5,
      imageY: overflowsY
        ? Math.max(0, Math.min(1, (focusClientY - contentRect.top) / contentRect.height))
        : 0.5,
      viewportX,
      viewportY,
    };
  };

  const updateMinimapViewportRect = (): void => {
    if (canvasMinimap.hidden || currentNaturalWidth <= 0 || currentNaturalHeight <= 0) return;
    if (currentMinimapWidth <= 0 || currentMinimapHeight <= 0) return;

    const rects = getViewportAndContentRects();
    const miniRects = getMinimapImageRects();
    if (
      !rects ||
      !miniRects ||
      miniRects.imageInContainerRect.width <= 0 ||
      miniRects.imageInContainerRect.height <= 0
    ) {
      return;
    }

    const visibleWindow = computeNormalizedVisibleWindow(rects.vpVisibleRect, rects.contentRect);
    const box = computeMinimapViewportRect(visibleWindow, miniRects.imageInContainerRect, 10);

    minimapViewportRect.style.left = `${box.left.toFixed(2)}px`;
    minimapViewportRect.style.top = `${box.top.toFixed(2)}px`;
    minimapViewportRect.style.width = `${box.width.toFixed(2)}px`;
    minimapViewportRect.style.height = `${box.height.toFixed(2)}px`;
  };

  const updateResizeCropOverlay = (): void => {
    const overlay = document.getElementById('resize-crop-overlay');
    const cropBox = document.getElementById('resize-crop-box');
    const labelEl = document.getElementById('crop-frame-label');
    if (!overlay || !cropBox) return;

    if (
      controller.tool !== 'crop' ||
      currentNaturalWidth <= 0 ||
      currentNaturalHeight <= 0
    ) {
      overlay.hidden = true;
      return;
    }

    const rect = controller.getEffectiveCropRect(currentNaturalWidth, currentNaturalHeight);
    overlay.hidden = false;
    cropBox.style.left = `${(rect.x * 100).toFixed(4)}%`;
    cropBox.style.top = `${(rect.y * 100).toFixed(4)}%`;
    cropBox.style.width = `${(rect.w * 100).toFixed(4)}%`;
    cropBox.style.height = `${(rect.h * 100).toFixed(4)}%`;

    const isMovable = rect.w < 0.999 || rect.h < 0.999;
    cropBox.classList.toggle('is-movable', isMovable);
    cropBox.classList.toggle('is-full-frame', !isMovable);

    if (labelEl) {
      const modeName =
        controller.cropMode === 'keep_aspect'
          ? t('toolOptions.keepAspect')
          : controller.cropAspectPreset ?? t('toolOptions.custom');
      const pxW = Math.max(1, Math.round(rect.w * currentNaturalWidth));
      const pxH = Math.max(1, Math.round(rect.h * currentNaturalHeight));
      labelEl.textContent = `${modeName} · ${pxW}×${pxH}`;
    }
  };

  const hideLoupeOverlay = (): void => {
    loupeOverlay.hidden = true;
    loupeOverlay.setAttribute('aria-hidden', 'true');
  };

  const resolveLoupeVersionSize = (
    file: StudioFileEntry | null,
    versionId: string | null,
    imgEl: HTMLImageElement
  ): DualLoupeVersionSize => {
    if (file && versionId) {
      const ver = controller.getFileVersions(file).find((v) => v.id === versionId);
      if (ver && ver.width > 0 && ver.height > 0) {
        return { naturalWidth: ver.width, naturalHeight: ver.height };
      }
    }
    return {
      naturalWidth: imgEl.naturalWidth || currentNaturalWidth || 1,
      naturalHeight: imgEl.naturalHeight || currentNaturalHeight || 1,
    };
  };

  const updateLoupePositionAndZoom = (clientX: number, clientY: number): void => {
    const active = controller.activeFile;
    if (
      !active ||
      !controller.loupeEnabled ||
      !controller.canUseLoupe ||
      isDraggingCropOverlay ||
      isPanningViewer ||
      isPaintingMask
    ) {
      hideLoupeOverlay();
      return;
    }

    const frame = canvasContent.querySelector<HTMLElement>('.viewer-frame');
    if (!frame) {
      hideLoupeOverlay();
      return;
    }

    const prevUrl = controller.getVersionImageUrl(active.filename, controller.loupePrevVersionId);
    const nextUrl = controller.getVersionImageUrl(active.filename, controller.loupeNextVersionId);
    if (!prevUrl && !nextUrl) {
      hideLoupeOverlay();
      return;
    }

    const frameRect = frame.getBoundingClientRect();
    const stageRect = previewStage.getBoundingClientRect();
    if (frameRect.width <= 0 || frameRect.height <= 0 || stageRect.width <= 0 || stageRect.height <= 0) {
      hideLoupeOverlay();
      return;
    }

    if (loupeOverlay.hidden) {
      loupeOverlay.hidden = false;
      loupeOverlay.setAttribute('aria-hidden', 'false');
    }

    const lensSize = loupeViewportPrev.clientWidth || 160;
    const overlayWidth = loupeOverlay.offsetWidth || 346;
    const overlayHeight = loupeOverlay.offsetHeight || 198;

    const layout = computeDualLoupeLayout({
      pointerClientX: clientX,
      pointerClientY: clientY,
      frameRect: {
        left: frameRect.left,
        top: frameRect.top,
        width: frameRect.width,
        height: frameRect.height,
      },
      stageRect: {
        left: stageRect.left,
        top: stageRect.top,
        width: stageRect.width,
        height: stageRect.height,
      },
      prevSize: resolveLoupeVersionSize(active, controller.loupePrevVersionId, loupeImgPrev),
      nextSize: resolveLoupeVersionSize(active, controller.loupeNextVersionId, loupeImgNext),
      lensSize,
      overlayWidth,
      overlayHeight,
      magnification: controller.loupeMagnification,
    });

    loupeOverlay.style.left = `${layout.overlayLeft.toFixed(1)}px`;
    loupeOverlay.style.top = `${layout.overlayTop.toFixed(1)}px`;

    loupeImgPrev.style.width = `${layout.prev.imageWidth.toFixed(2)}px`;
    loupeImgPrev.style.height = `${layout.prev.imageHeight.toFixed(2)}px`;
    loupeImgPrev.style.transform = `translate3d(${layout.prev.translateX.toFixed(2)}px, ${layout.prev.translateY.toFixed(2)}px, 0)`;

    loupeImgNext.style.width = `${layout.next.imageWidth.toFixed(2)}px`;
    loupeImgNext.style.height = `${layout.next.imageHeight.toFixed(2)}px`;
    loupeImgNext.style.transform = `translate3d(${layout.next.translateX.toFixed(2)}px, ${layout.next.translateY.toFixed(2)}px, 0)`;
  };

  const bindCropOverlayHandlers = (frame: HTMLElement): void => {
    const cropBox = frame.querySelector<HTMLElement>('#resize-crop-box');
    if (!cropBox) return;
    let draggingCrop = false;
    let dragStartClientX = 0;
    let dragStartClientY = 0;
    let dragStartCropX = 0;
    let dragStartCropY = 0;

    cropBox.addEventListener('pointerdown', (ev) => {
      if (!cropBox.classList.contains('is-movable') || ev.button !== 0) return;
      if (currentNaturalWidth <= 0 || currentNaturalHeight <= 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const startRect = controller.getEffectiveCropRect(currentNaturalWidth, currentNaturalHeight);
      draggingCrop = true;
      isDraggingCropOverlay = true;
      hideLoupeOverlay();
      dragStartClientX = ev.clientX;
      dragStartClientY = ev.clientY;
      dragStartCropX = startRect.x;
      dragStartCropY = startRect.y;
      cropBox.classList.add('is-dragging');
      cropBox.setPointerCapture(ev.pointerId);
    });

    cropBox.addEventListener('pointermove', (ev) => {
      if (!draggingCrop) return;
      const frameRect = frame.getBoundingClientRect();
      if (frameRect.width <= 0 || frameRect.height <= 0) return;
      const dxNorm = (ev.clientX - dragStartClientX) / frameRect.width;
      const dyNorm = (ev.clientY - dragStartClientY) / frameRect.height;
      const updated = controller.setCropPosition(
        dragStartCropX + dxNorm,
        dragStartCropY + dyNorm,
        currentNaturalWidth,
        currentNaturalHeight,
        false
      );
      cropBox.style.left = `${(updated.x * 100).toFixed(4)}%`;
      cropBox.style.top = `${(updated.y * 100).toFixed(4)}%`;
    });

    const endDrag = () => {
      if (!draggingCrop) return;
      draggingCrop = false;
      isDraggingCropOverlay = false;
      cropBox.classList.remove('is-dragging');
    };
    cropBox.addEventListener('pointerup', endDrag);
    cropBox.addEventListener('pointercancel', endDrag);
  };

  const renderCropOverlayMarkup = (): string => `
    <div class="resize-crop-overlay" id="resize-crop-overlay" hidden>
      <div class="resize-crop-box" id="resize-crop-box">
        <span class="crop-grid-h crop-grid-h1"></span>
        <span class="crop-grid-h crop-grid-h2"></span>
        <span class="crop-grid-v crop-grid-v1"></span>
        <span class="crop-grid-v crop-grid-v2"></span>
        <span class="crop-frame-label" id="crop-frame-label"></span>
      </div>
    </div>
  `;

  const renderImageExtendOverlayMarkup = (): string => `
    <div class="image-extend-overlay" id="image-extend-overlay" hidden>
      <div class="extend-zone-box" id="extend-zone-box">
        <span class="extend-zone-badge" id="extend-zone-badge"></span>
      </div>
    </div>
  `;

  const updateImageExtendOverlay = (frame: HTMLElement): void => {
    const overlay = document.getElementById('image-extend-overlay');
    const zoneBox = document.getElementById('extend-zone-box');
    const badgeEl = document.getElementById('extend-zone-badge');

    frame.style.marginLeft = '';
    frame.style.marginRight = '';
    frame.style.marginTop = '';
    frame.style.marginBottom = '';

    if (!overlay || !zoneBox) return;

    if (
      controller.tool !== 'image_extend' ||
      currentNaturalWidth <= 0 ||
      currentNaturalHeight <= 0
    ) {
      overlay.hidden = true;
      frame.classList.remove('is-extend-active');
      return;
    }

    const extendPx = controller.getParsedExtendPx() ?? 0;
    const scaledPx = Math.max(0, Math.round(extendPx * currentEffectiveScale));
    if (extendPx <= 0 || scaledPx <= 0) {
      overlay.hidden = true;
      frame.classList.remove('is-extend-active');
      return;
    }

    const dir = controller.extendDirection;
    frame.classList.add('is-extend-active');
    overlay.hidden = false;
    zoneBox.dataset.extendDir = dir;

    zoneBox.style.left = '';
    zoneBox.style.right = '';
    zoneBox.style.top = '';
    zoneBox.style.bottom = '';
    zoneBox.style.width = '';
    zoneBox.style.height = '';

    if (dir === 'left') {
      frame.style.marginLeft = `${scaledPx}px`;
      zoneBox.style.top = '0';
      zoneBox.style.bottom = '0';
      zoneBox.style.left = `-${scaledPx}px`;
      zoneBox.style.width = `${scaledPx}px`;
    } else if (dir === 'right') {
      frame.style.marginRight = `${scaledPx}px`;
      zoneBox.style.top = '0';
      zoneBox.style.bottom = '0';
      zoneBox.style.right = `-${scaledPx}px`;
      zoneBox.style.width = `${scaledPx}px`;
    } else if (dir === 'up') {
      frame.style.marginTop = `${scaledPx}px`;
      zoneBox.style.left = '0';
      zoneBox.style.right = '0';
      zoneBox.style.top = `-${scaledPx}px`;
      zoneBox.style.height = `${scaledPx}px`;
    } else {
      frame.style.marginBottom = `${scaledPx}px`;
      zoneBox.style.left = '0';
      zoneBox.style.right = '0';
      zoneBox.style.bottom = `-${scaledPx}px`;
      zoneBox.style.height = `${scaledPx}px`;
    }

    if (badgeEl) {
      const dirLabel = tDynamic(`toolOptions.extendDirection.${dir}`, undefined, dir);
      badgeEl.textContent = t('toolOptions.extendPreviewBadge', {
        px: extendPx,
        direction: dirLabel,
      });
    }
  };

  let lastRenderedMaskAlphaRef: Uint8Array | null | undefined = undefined;

  const hideMaskCursorPreview = (): void => {
    maskCursorPreview.hidden = true;
  };

  const updateMaskCursorPreview = (clientX: number, clientY: number): void => {
    const active = controller.activeFile;
    if (
      !active ||
      !controller.isManualMaskAllowed() ||
      !controller.isMaskPaintingEnabled(active.filename) ||
      spaceKeyDown ||
      isDraggingCropOverlay ||
      isPanningViewer ||
      controller.maskShape === 'rect' ||
      currentNaturalWidth <= 0 ||
      currentNaturalHeight <= 0
    ) {
      hideMaskCursorPreview();
      return;
    }

    const stageRect = previewStage.getBoundingClientRect();
    const size = controller.maskBrushSize;
    maskCursorPreview.hidden = false;
    maskCursorPreview.style.left = `${(clientX - stageRect.left).toFixed(1)}px`;
    maskCursorPreview.style.top = `${(clientY - stageRect.top).toFixed(1)}px`;
    maskCursorPreview.style.width = `${size}px`;
    maskCursorPreview.style.height = `${size}px`;
    maskCursorPreview.classList.toggle('shape-square', controller.maskShape === 'square');
  };

  const syncMaskCanvasDisplay = (): void => {
    const viewer = document.getElementById('single-viewer');
    const maskCanvas = document.getElementById('mask-canvas') as HTMLCanvasElement | null;
    if (!viewer || !maskCanvas) {
      hideMaskCursorPreview();
      return;
    }

    const active = controller.activeFile;
    const overlayVisible = Boolean(
      active &&
        controller.isManualMaskAllowed() &&
        controller.isMaskOverlayVisible(active.filename) &&
        currentNaturalWidth > 0 &&
        currentNaturalHeight > 0
    );
    const paintReady =
      overlayVisible &&
      Boolean(active && controller.isMaskPaintingEnabled(active.filename)) &&
      !spaceKeyDown;
    viewer.classList.toggle('is-mask-active', paintReady);
    viewer.classList.toggle('is-mask-rect', paintReady && controller.maskShape === 'rect');

    if (!overlayVisible || !active) {
      maskCanvas.hidden = true;
      hideMaskCursorPreview();
      return;
    }

    maskCanvas.hidden = false;
    if (isPaintingMask) {
      return;
    }

    if (
      maskCanvas.width !== currentNaturalWidth ||
      maskCanvas.height !== currentNaturalHeight
    ) {
      maskCanvas.width = currentNaturalWidth;
      maskCanvas.height = currentNaturalHeight;
      cachedMaskImageData = null;
      lastRenderedMaskAlphaRef = undefined;
    }

    const existingState = controller.getMaskState(active.filename);
    if (
      existingState &&
      (existingState.width !== currentNaturalWidth || existingState.height !== currentNaturalHeight)
    ) {
      controller.syncMaskDimensionsForFile(active.filename);
    }

    const st = controller.getMaskState(active.filename);
    const alphaRef = st?.hasContent && st.alphaBuffer ? st.alphaBuffer : null;
    const renderKey = `${active.filename}:${currentNaturalWidth}x${currentNaturalHeight}`;
    if (
      cachedMaskRenderKey === renderKey &&
      lastRenderedMaskAlphaRef === alphaRef &&
      cachedMaskImageData
    ) {
      return;
    }

    const ctx = maskCanvas.getContext('2d');
    if (!ctx) return;

    const pixelCount = currentNaturalWidth * currentNaturalHeight;
    if (
      !cachedMaskImageData ||
      cachedMaskImageData.width !== currentNaturalWidth ||
      cachedMaskImageData.height !== currentNaturalHeight
    ) {
      cachedMaskImageData = ctx.createImageData(currentNaturalWidth, currentNaturalHeight);
    }

    const data = cachedMaskImageData.data;
    if (alphaRef && alphaRef.byteLength === pixelCount) {
      for (let i = 0; i < pixelCount; i += 1) {
        const a = alphaRef[i];
        const o = i * 4;
        if (a > 16) {
          data[o] = 255;
          data[o + 1] = 59;
          data[o + 2] = 48;
          data[o + 3] = Math.min(255, Math.round((a * 122) / 255));
        } else {
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
          data[o + 3] = 0;
        }
      }
    } else {
      data.fill(0);
    }

    ctx.putImageData(cachedMaskImageData, 0, 0);
    cachedMaskRenderKey = renderKey;
    lastRenderedMaskAlphaRef = alphaRef;
  };

  const updateCanvasGeometry = (): void => {
    const frame = canvasContent.querySelector<HTMLElement>('.viewer-frame');
    if (!frame || currentNaturalWidth <= 0 || currentNaturalHeight <= 0) {
      canvasHud.hidden = true;
      canvasMinimap.hidden = true;
      canvasViewport.classList.remove('is-pannable');
      pendingZoomAnchor = null;
      hideMaskCursorPreview();
      return;
    }

    const availW = Math.max(120, canvasViewport.clientWidth - 4);
    const availH = Math.max(120, canvasViewport.clientHeight - 4);
    const scale = controller.getEffectiveCanvasScale(
      currentNaturalWidth,
      currentNaturalHeight,
      availW,
      availH
    );
    currentEffectiveScale = scale;
    const renW = Math.max(1, Math.round(currentNaturalWidth * scale));
    const renH = Math.max(1, Math.round(currentNaturalHeight * scale));

    frame.style.width = `${renW}px`;
    frame.style.height = `${renH}px`;
    updateImageExtendOverlay(frame);

    if (pendingZoomAnchor) {
      const anchor = pendingZoomAnchor;
      pendingZoomAnchor = null;
      const nextScroll = computeAnchoredZoomScroll({
        anchor,
        newContentWidth: canvasViewport.scrollWidth,
        newContentHeight: canvasViewport.scrollHeight,
        viewportWidth: canvasViewport.clientWidth,
        viewportHeight: canvasViewport.clientHeight,
      });
      canvasViewport.scrollLeft = nextScroll.scrollLeft;
      canvasViewport.scrollTop = nextScroll.scrollTop;
    }

    canvasHud.hidden = false;
    zoomPercentReadout.textContent = `${Math.round(scale * 100)}%`;
    const fitScale = computeFitCanvasScale(
      currentNaturalWidth,
      currentNaturalHeight,
      availW,
      availH
    );
    const isExact100 = Math.abs(scale - 1) < 0.005;
    const isFitted = Math.abs(scale - fitScale) < 0.005;
    btnZoom100.classList.toggle('active', isExact100);
    btnZoomReset.classList.toggle('active', isFitted && !isExact100);

    const overflows =
      canvasViewport.scrollWidth > canvasViewport.clientWidth + 1 ||
      canvasViewport.scrollHeight > canvasViewport.clientHeight + 1;
    canvasViewport.classList.toggle('is-pannable', overflows);
    const wasMinimapHidden = canvasMinimap.hidden;
    canvasMinimap.hidden = !overflows;

    if (overflows) {
      const maxMiniW = 128;
      const maxMiniH = 92;
      const miniScale = Math.min(maxMiniW / currentNaturalWidth, maxMiniH / currentNaturalHeight);
      currentMinimapWidth = Math.max(36, Math.round(currentNaturalWidth * miniScale));
      currentMinimapHeight = Math.max(28, Math.round(currentNaturalHeight * miniScale));
      // .canvas-minimap has box-sizing: border-box with 1px border + 3px padding on each side (+8px total)
      canvasMinimap.style.width = `${currentMinimapWidth + 8}px`;
      canvasMinimap.style.height = `${currentMinimapHeight + 8}px`;
      updateMinimapViewportRect();
      if (wasMinimapHidden) {
        window.requestAnimationFrame(() => updateMinimapViewportRect());
      }
    }

    updateResizeCropOverlay();
    syncMaskCanvasDisplay();
    if (lastLoupePointer) {
      updateLoupePositionAndZoom(lastLoupePointer.clientX, lastLoupePointer.clientY);
    }
  };

  const MAX_LIVE_PREVIEW_DIM = 1280;

  const cancelPendingLivePreview = (): void => {
    if (livePreviewRafId !== null) {
      window.cancelAnimationFrame(livePreviewRafId);
      livePreviewRafId = null;
    }
  };

  const computeLiveRenderSignature = (sourceKey: string): string => {
    if (!controller.shouldRenderLivePreview()) return '';
    if (controller.tool === 'color_correction') {
      return `${sourceKey}|color|${COLOR_SLIDER_DEFS.map((d) => controller.colorAdjustments[d.key]).join(',')}`;
    }
    if (controller.tool === 'presets' && controller.selectedPresetId) {
      return `${sourceKey}|preset|${controller.selectedPresetId}|${controller.presetIntensity}|${JSON.stringify(
        controller.getSelectedPresetOptions()
      )}`;
    }
    return '';
  };

  const ensureLiveSourceBuffered = (baseImg: HTMLImageElement, sourceKey: string): boolean => {
    if (cachedLiveSourceKey === sourceKey && cachedLiveSourceData && cachedLiveDestData) {
      return true;
    }
    if (!baseImg.complete || baseImg.naturalWidth <= 0 || baseImg.naturalHeight <= 0) {
      return false;
    }
    const natW = baseImg.naturalWidth;
    const natH = baseImg.naturalHeight;
    const scale = Math.min(1, MAX_LIVE_PREVIEW_DIM / Math.max(natW, natH));
    const bufW = Math.max(1, Math.round(natW * scale));
    const bufH = Math.max(1, Math.round(natH * scale));
    const offscreen = document.createElement('canvas');
    offscreen.width = bufW;
    offscreen.height = bufH;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return false;
    offCtx.drawImage(baseImg, 0, 0, bufW, bufH);
    const srcData = offCtx.getImageData(0, 0, bufW, bufH);
    const dstData = offCtx.createImageData(bufW, bufH);
    cachedLiveSourceKey = sourceKey;
    cachedLiveSourceData = srcData;
    cachedLiveDestData = dstData;
    cachedLivePreviewScale = scale;
    lastAppliedLiveRenderSig = '';
    return true;
  };

  const syncLiveFilterPreviewNow = (): void => {
    const viewer = document.getElementById('single-viewer');
    const baseImg = document.getElementById('viewer-base-img') as HTMLImageElement | null;
    const liveCanvas = document.getElementById('live-filter-canvas') as HTMLCanvasElement | null;
    if (!viewer || !baseImg || !liveCanvas) {
      lastAppliedLiveRenderSig = '';
      return;
    }

    if (!controller.shouldRenderLivePreview()) {
      liveCanvas.hidden = true;
      viewer.classList.remove('is-live-preview-active');
      lastAppliedLiveRenderSig = '';
      return;
    }

    const sourceKey = baseImg.dataset.liveSrcKey || baseImg.src;
    if (!ensureLiveSourceBuffered(baseImg, sourceKey) || !cachedLiveSourceData || !cachedLiveDestData) {
      liveCanvas.hidden = true;
      viewer.classList.remove('is-live-preview-active');
      return;
    }

    const sig = computeLiveRenderSignature(sourceKey);
    if (!sig) {
      liveCanvas.hidden = true;
      viewer.classList.remove('is-live-preview-active');
      lastAppliedLiveRenderSig = '';
      return;
    }

    const srcData = cachedLiveSourceData;
    const dstData = cachedLiveDestData;
    if (
      lastAppliedLiveRenderSig !== sig ||
      liveCanvas.width !== srcData.width ||
      liveCanvas.height !== srcData.height
    ) {
      if (liveCanvas.width !== srcData.width || liveCanvas.height !== srcData.height) {
        liveCanvas.width = srcData.width;
        liveCanvas.height = srcData.height;
      }
      if (controller.tool === 'color_correction') {
        renderLivePreviewImageData(srcData, dstData, {
          mode: 'color_correction',
          adjustments: controller.colorAdjustments,
          previewScale: cachedLivePreviewScale,
        });
      } else if (controller.tool === 'presets' && controller.selectedPresetId) {
        renderLivePreviewImageData(srcData, dstData, {
          mode: 'presets',
          presetId: controller.selectedPresetId,
          intensity: controller.presetIntensity,
          options: controller.getSelectedPresetOptions(),
          previewScale: cachedLivePreviewScale,
        });
      }
      const ctx = liveCanvas.getContext('2d');
      if (ctx) {
        ctx.putImageData(dstData, 0, 0);
      }
      lastAppliedLiveRenderSig = sig;
    }

    liveCanvas.hidden = false;
    viewer.classList.add('is-live-preview-active');
  };

  const scheduleLiveFilterPreview = (): void => {
    if (!controller.shouldRenderLivePreview()) {
      cancelPendingLivePreview();
      const viewer = document.getElementById('single-viewer');
      const liveCanvas = document.getElementById('live-filter-canvas') as HTMLCanvasElement | null;
      if (liveCanvas) liveCanvas.hidden = true;
      viewer?.classList.remove('is-live-preview-active');
      lastAppliedLiveRenderSig = '';
      return;
    }
    if (livePreviewRafId !== null) return;
    livePreviewRafId = window.requestAnimationFrame(() => {
      livePreviewRafId = null;
      syncLiveFilterPreviewNow();
    });
  };

  const renderCanvas = (): void => {
    const selected = controller.selectedFiles;

    // Multi-selection Apple Time Machine Cascade
    if (controller.selectionMode === 'selecting' && selected.length >= 2) {
      const maxVisible = selected.slice(0, 7);
      const frontFile = maxVisible[0];
      const frontPreview = controller.getPreviewFor(frontFile.filename);
      const frontImgKey =
        (frontFile.is_processed ? frontPreview?.outputUrl : frontPreview?.originalUrl) ||
        frontPreview?.originalUrl ||
        frontFile.thumbUrl ||
        '';
      const cascadeKey = `cascade|${maxVisible.map((f) => `${f.filename}:${f.is_processed}:${f.active_version_id ?? ''}`).join(',')}|${frontImgKey}`;
      imageOverlayActions.hidden = true;
      currentNaturalWidth = 0;
      currentNaturalHeight = 0;
      lastRenderedFilename = null;
      pendingZoomAnchor = null;
      canvasHud.hidden = true;
      canvasMinimap.hidden = true;
      lastLoupePointer = null;
      cancelPendingLivePreview();
      lastAppliedLiveRenderSig = '';
      hideLoupeOverlay();
      hideMaskCursorPreview();

      if (cascadeKey === lastCanvasRenderKey) return;
      lastCanvasRenderKey = cascadeKey;

      const baseOffsetY = Math.min(84, (maxVisible.length - 1) * 16);
      canvasContent.innerHTML = `
        <div class="cascade-stage" aria-label="${escapeHtml(t('canvas.cascadeAria'))}">
          ${maxVisible
            .map((file, idx) => {
              const preview = idx === 0 ? controller.getPreviewFor(file.filename) : null;
              const imgUrl =
                idx === 0
                  ? (file.is_processed ? preview?.outputUrl : preview?.originalUrl) ||
                    preview?.originalUrl ||
                    file.thumbUrl ||
                    ''
                  : file.thumbUrl || '';
              const z = maxVisible.length - idx;
              const translateY = Math.round(baseOffsetY - idx * 42);
              const translateZ = -idx * 120;
              const scale = Math.max(0.52, 1 - idx * 0.075);
              const opacity = Math.max(0.18, 1 - idx * 0.135);
              const brightness = Math.max(0.24, 1 - idx * 0.13);
              const hasOutputs = Boolean(file.has_outputs ?? file.is_processed);
              return `
                <div class="cascade-card" data-cascade-file="${escapeHtml(file.filename)}"
                  style="z-index:${z};opacity:${opacity.toFixed(2)};filter:brightness(${brightness.toFixed(2)});transform:translate3d(0px, ${translateY}px, ${translateZ}px) scale(${scale.toFixed(3)});">
                  ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(file.filename)}" draggable="false" />` : ''}
                  <div class="cascade-caption">
                    <span>#${idx + 1} · ${escapeHtml(file.filename)}</span>
                    ${
                      hasOutputs
                        ? `<span class="status-check" title="${escapeHtml(t('canvas.processedBadge'))}" aria-label="${escapeHtml(t('canvas.processedBadge'))}">${SVG_CHECKMARK}</span>`
                        : `<span class="muted-meta">${escapeHtml(t('version.original'))}</span>`
                    }
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
      canvasContent.querySelectorAll<HTMLElement>('[data-cascade-file]').forEach((card) => {
        card.addEventListener('click', () => {
          const fname = card.dataset.cascadeFile;
          if (fname) controller.promoteSelectedToFront(fname);
        });
      });
      return;
    }

    const active = controller.activeFile;
    if (!active) {
      imageOverlayActions.hidden = true;
      currentNaturalWidth = 0;
      currentNaturalHeight = 0;
      lastRenderedFilename = null;
      pendingZoomAnchor = null;
      canvasHud.hidden = true;
      canvasMinimap.hidden = true;
      lastLoupePointer = null;
      cancelPendingLivePreview();
      lastAppliedLiveRenderSig = '';
      hideLoupeOverlay();
      hideMaskCursorPreview();
      if (lastCanvasRenderKey === 'empty') return;
      lastCanvasRenderKey = 'empty';
      canvasContent.innerHTML = `
        <div class="canvas-empty">
          <h2>${escapeHtml(t('canvas.emptyTitle'))}</h2>
          <p>${escapeHtml(t('canvas.emptySubtitle'))}</p>
        </div>
      `;
      return;
    }

    const preview = controller.getActivePreview();
    const viewfinder = resolveViewfinderImageState(active, preview);
    if (!preview || !preview.originalUrl || !viewfinder) {
      if (lastRenderedFilename === active.filename && controller.canvasZoomMode === 'manual') {
        captureZoomAnchor();
      } else if (lastRenderedFilename !== active.filename) {
        pendingZoomAnchor = null;
      }
      imageOverlayActions.hidden = true;
      currentNaturalWidth = 0;
      currentNaturalHeight = 0;
      canvasHud.hidden = true;
      canvasMinimap.hidden = true;
      lastLoupePointer = null;
      cancelPendingLivePreview();
      lastAppliedLiveRenderSig = '';
      hideLoupeOverlay();
      hideMaskCursorPreview();
      const loadingKey = `loading|${active.filename}|${getActiveLocale()}`;
      if (lastCanvasRenderKey === loadingKey) return;
      lastCanvasRenderKey = loadingKey;
      canvasContent.innerHTML = `<div class="muted-meta">${escapeHtml(t('canvas.loadingPreview', { filename: active.filename }))}</div>`;
      return;
    }

    currentNaturalWidth = viewfinder.naturalWidth;
    currentNaturalHeight = viewfinder.naturalHeight;
    if (minimapImg.getAttribute('src') !== viewfinder.imageUrl) {
      minimapImg.src = viewfinder.imageUrl;
    }

    imageOverlayActions.hidden = !(viewfinder.variant === 'output' && preview.outputUrl);

    const activeVerKey = active.active_version_id ?? (active.is_processed ? 'output' : 'original');
    const singleKey = `single|${active.filename}|${activeVerKey}|${viewfinder.imageUrl}`;
    if (lastCanvasRenderKey !== singleKey) {
      if (lastRenderedFilename === active.filename && controller.canvasZoomMode === 'manual') {
        if (!pendingZoomAnchor) captureZoomAnchor();
      } else {
        pendingZoomAnchor = null;
      }
      lastRenderedFilename = active.filename;
      lastCanvasRenderKey = singleKey;
      cachedMaskImageData = null;
      cachedMaskRenderKey = '';
      lastRenderedMaskAlphaRef = undefined;
      cancelPendingLivePreview();
      cachedLiveSourceKey = '';
      cachedLiveSourceData = null;
      cachedLiveDestData = null;
      lastAppliedLiveRenderSig = '';
      canvasContent.innerHTML = `
        <div class="single-viewer viewer-frame" id="single-viewer">
          <img id="viewer-base-img" src="${escapeHtml(viewfinder.imageUrl)}" data-live-src-key="${escapeHtml(singleKey)}" alt="${escapeHtml(active.filename)}" draggable="false" />
          <canvas class="live-filter-canvas" id="live-filter-canvas" hidden></canvas>
          <canvas class="mask-canvas" id="mask-canvas" hidden></canvas>
          <div class="mask-rect-preview" id="mask-rect-preview" hidden></div>
          ${renderCropOverlayMarkup()}
          ${renderImageExtendOverlayMarkup()}
        </div>
      `;

      const viewer = document.getElementById('single-viewer')!;
      const baseImg = document.getElementById('viewer-base-img') as HTMLImageElement;
      const maskCanvas = document.getElementById('mask-canvas') as HTMLCanvasElement;
      const maskRectPreview = document.getElementById('mask-rect-preview') as HTMLElement;
      bindCropOverlayHandlers(viewer);

      baseImg.addEventListener('load', () => {
        if (ensureLiveSourceBuffered(baseImg, singleKey)) {
          scheduleLiveFilterPreview();
        }
      });
      if (baseImg.complete && baseImg.naturalWidth > 0) {
        ensureLiveSourceBuffered(baseImg, singleKey);
      }

      let panning = false;
      let startX = 0;
      let startY = 0;
      let startLeft = 0;
      let startTop = 0;

      let activeMaskFilename: string | null = null;
      let activeStrokeAlpha: Uint8Array | null = null;
      let activeStrokeMode: MaskBrushShape = 'circle';
      let lastStrokeImgX = 0;
      let lastStrokeImgY = 0;
      let rectStartImgX = 0;
      let rectStartImgY = 0;

      const clientToImageCoords = (clientX: number, clientY: number): { x: number; y: number } | null => {
        const frameRect = viewer.getBoundingClientRect();
        if (frameRect.width <= 0 || frameRect.height <= 0 || currentNaturalWidth <= 0 || currentNaturalHeight <= 0) {
          return null;
        }
        const nx = (clientX - frameRect.left) / frameRect.width;
        const ny = (clientY - frameRect.top) / frameRect.height;
        return {
          x: Math.max(0, Math.min(currentNaturalWidth - 1, nx * currentNaturalWidth)),
          y: Math.max(0, Math.min(currentNaturalHeight - 1, ny * currentNaturalHeight)),
        };
      };

      const stampMaskShapeAt = (
        cx: number,
        cy: number,
        radiusPx: number,
        shape: 'circle' | 'square'
      ): void => {
        if (!activeStrokeAlpha || currentNaturalWidth <= 0 || currentNaturalHeight <= 0) return;
        const ctx = maskCanvas.getContext('2d');
        if (!ctx || !cachedMaskImageData) return;

        const r = Math.max(0.5, radiusPx);
        const rSq = r * r;
        const x0 = Math.max(0, Math.floor(cx - r));
        const x1 = Math.min(currentNaturalWidth - 1, Math.ceil(cx + r));
        const y0 = Math.max(0, Math.floor(cy - r));
        const y1 = Math.min(currentNaturalHeight - 1, Math.ceil(cy + r));
        const imgData = cachedMaskImageData.data;

        for (let py = y0; py <= y1; py += 1) {
          const dy = py - cy;
          const rowOff = py * currentNaturalWidth;
          for (let px = x0; px <= x1; px += 1) {
            const dx = px - cx;
            if (shape === 'circle' && dx * dx + dy * dy > rSq) continue;
            const idx = rowOff + px;
            if (activeStrokeAlpha[idx] < 255) {
              activeStrokeAlpha[idx] = 255;
              const o = idx * 4;
              imgData[o] = 255;
              imgData[o + 1] = 59;
              imgData[o + 2] = 48;
              imgData[o + 3] = 122;
            }
          }
        }
        ctx.putImageData(
          cachedMaskImageData,
          0,
          0,
          x0,
          y0,
          Math.max(1, x1 - x0 + 1),
          Math.max(1, y1 - y0 + 1)
        );
      };

      const paintMaskSegment = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        shape: 'circle' | 'square'
      ): void => {
        const frameRect = viewer.getBoundingClientRect();
        const scaleX = frameRect.width > 0 ? currentNaturalWidth / frameRect.width : 1;
        const radiusImg = Math.max(0.5, (controller.maskBrushSize * scaleX) / 2);
        const dx = x1 - x0;
        const dy = y1 - y0;
        const dist = Math.hypot(dx, dy);
        const step = Math.max(1, radiusImg * 0.35);
        const steps = Math.max(1, Math.ceil(dist / step));
        for (let s = 0; s <= steps; s += 1) {
          const t = steps === 0 ? 0 : s / steps;
          stampMaskShapeAt(x0 + dx * t, y0 + dy * t, radiusImg, shape);
        }
      };

      const updateRectPreviewDom = (x0: number, y0: number, x1: number, y1: number): void => {
        if (currentNaturalWidth <= 0 || currentNaturalHeight <= 0) return;
        const minX = Math.max(0, Math.min(x0, x1));
        const maxX = Math.min(currentNaturalWidth - 1, Math.max(x0, x1));
        const minY = Math.max(0, Math.min(y0, y1));
        const maxY = Math.min(currentNaturalHeight - 1, Math.max(y0, y1));
        maskRectPreview.hidden = false;
        maskRectPreview.style.left = `${((minX / currentNaturalWidth) * 100).toFixed(3)}%`;
        maskRectPreview.style.top = `${((minY / currentNaturalHeight) * 100).toFixed(3)}%`;
        maskRectPreview.style.width = `${(((maxX - minX + 1) / currentNaturalWidth) * 100).toFixed(3)}%`;
        maskRectPreview.style.height = `${(((maxY - minY + 1) / currentNaturalHeight) * 100).toFixed(3)}%`;
      };

      const commitActiveMaskStroke = (): void => {
        if (!isPaintingMask) return;
        isPaintingMask = false;
        maskRectPreview.hidden = true;
        const fname = activeMaskFilename;
        const buf = activeStrokeAlpha;
        activeMaskFilename = null;
        activeStrokeAlpha = null;
        if (fname && buf && currentNaturalWidth > 0 && currentNaturalHeight > 0) {
          controller.setFileMaskData(fname, {
            width: currentNaturalWidth,
            height: currentNaturalHeight,
            alphaBuffer: buf,
            enabled: true,
          });
        }
      };

      viewer.addEventListener('selectstart', (ev) => ev.preventDefault());
      viewer.addEventListener('dragstart', (ev) => ev.preventDefault());
      viewer.addEventListener('pointerdown', (ev) => {
        if ((ev.target as HTMLElement).closest('.resize-crop-box.is-movable')) return;
        ev.preventDefault();
        window.getSelection()?.removeAllRanges();

        const currentActive = controller.activeFile;
        const shouldPanInstead =
          ev.button === 1 ||
          spaceKeyDown ||
          !currentActive ||
          !controller.isManualMaskAllowed() ||
          !controller.isMaskPaintingEnabled(currentActive.filename);

        if (!shouldPanInstead && ev.button === 0 && currentActive && currentNaturalWidth > 0 && currentNaturalHeight > 0) {
          const coords = clientToImageCoords(ev.clientX, ev.clientY);
          if (!coords) return;
          syncMaskCanvasDisplay();
          const ctx = maskCanvas.getContext('2d');
          if (
            ctx &&
            (!cachedMaskImageData ||
              cachedMaskImageData.width !== currentNaturalWidth ||
              cachedMaskImageData.height !== currentNaturalHeight)
          ) {
            cachedMaskImageData = ctx.createImageData(currentNaturalWidth, currentNaturalHeight);
          }

          const existing = controller.getMaskState(currentActive.filename);
          const pixelCount = currentNaturalWidth * currentNaturalHeight;
          const nextBuf =
            existing?.alphaBuffer && existing.alphaBuffer.byteLength === pixelCount
              ? new Uint8Array(existing.alphaBuffer)
              : new Uint8Array(pixelCount);

          isPaintingMask = true;
          activeMaskFilename = currentActive.filename;
          activeStrokeAlpha = nextBuf;
          activeStrokeMode = controller.maskShape;
          hideLoupeOverlay();
          viewer.setPointerCapture(ev.pointerId);

          if (activeStrokeMode === 'rect') {
            rectStartImgX = coords.x;
            rectStartImgY = coords.y;
            lastStrokeImgX = coords.x;
            lastStrokeImgY = coords.y;
            updateRectPreviewDom(rectStartImgX, rectStartImgY, coords.x, coords.y);
          } else {
            lastStrokeImgX = coords.x;
            lastStrokeImgY = coords.y;
            paintMaskSegment(coords.x, coords.y, coords.x, coords.y, activeStrokeMode);
          }
          return;
        }

        if (!canvasViewport.classList.contains('is-pannable')) return;
        panning = true;
        isPanningViewer = true;
        hideLoupeOverlay();
        hideMaskCursorPreview();
        startX = ev.clientX;
        startY = ev.clientY;
        startLeft = canvasViewport.scrollLeft;
        startTop = canvasViewport.scrollTop;
        canvasViewport.classList.add('is-panning');
        viewer.setPointerCapture(ev.pointerId);
      });
      viewer.addEventListener('pointermove', (ev) => {
        if (isPaintingMask) {
          updateMaskCursorPreview(ev.clientX, ev.clientY);
          const coords = clientToImageCoords(ev.clientX, ev.clientY);
          if (coords) {
            if (activeStrokeMode === 'rect') {
              lastStrokeImgX = coords.x;
              lastStrokeImgY = coords.y;
              updateRectPreviewDom(rectStartImgX, rectStartImgY, coords.x, coords.y);
            } else {
              paintMaskSegment(lastStrokeImgX, lastStrokeImgY, coords.x, coords.y, activeStrokeMode);
              lastStrokeImgX = coords.x;
              lastStrokeImgY = coords.y;
            }
          }
          return;
        }
        if (panning) {
          canvasViewport.scrollLeft = startLeft - (ev.clientX - startX);
          canvasViewport.scrollTop = startTop - (ev.clientY - startY);
          updateMinimapViewportRect();
          return;
        }
        updateMaskCursorPreview(ev.clientX, ev.clientY);
        lastLoupePointer = { clientX: ev.clientX, clientY: ev.clientY };
        updateLoupePositionAndZoom(ev.clientX, ev.clientY);
      });
      viewer.addEventListener('pointerleave', () => {
        lastLoupePointer = null;
        hideLoupeOverlay();
        if (!isPaintingMask) {
          hideMaskCursorPreview();
        }
      });
      const stopInteraction = (ev?: PointerEvent) => {
        if (isPaintingMask) {
          if (activeStrokeMode === 'rect' && activeStrokeAlpha && cachedMaskImageData) {
            const coords = ev ? clientToImageCoords(ev.clientX, ev.clientY) : null;
            const endX = coords ? coords.x : lastStrokeImgX;
            const endY = coords ? coords.y : lastStrokeImgY;
            const minX = Math.max(0, Math.floor(Math.min(rectStartImgX, endX)));
            const maxX = Math.min(currentNaturalWidth - 1, Math.ceil(Math.max(rectStartImgX, endX)));
            const minY = Math.max(0, Math.floor(Math.min(rectStartImgY, endY)));
            const maxY = Math.min(currentNaturalHeight - 1, Math.ceil(Math.max(rectStartImgY, endY)));
            const imgData = cachedMaskImageData.data;
            for (let py = minY; py <= maxY; py += 1) {
              const rowOff = py * currentNaturalWidth;
              for (let px = minX; px <= maxX; px += 1) {
                const idx = rowOff + px;
                activeStrokeAlpha[idx] = 255;
                const o = idx * 4;
                imgData[o] = 255;
                imgData[o + 1] = 59;
                imgData[o + 2] = 48;
                imgData[o + 3] = 122;
              }
            }
            const ctx = maskCanvas.getContext('2d');
            ctx?.putImageData(
              cachedMaskImageData,
              0,
              0,
              minX,
              minY,
              Math.max(1, maxX - minX + 1),
              Math.max(1, maxY - minY + 1)
            );
          }
          commitActiveMaskStroke();
        }
        panning = false;
        isPanningViewer = false;
        canvasViewport.classList.remove('is-panning');
        if (ev) {
          updateMaskCursorPreview(ev.clientX, ev.clientY);
          if (controller.loupeEnabled && controller.canUseLoupe) {
            lastLoupePointer = { clientX: ev.clientX, clientY: ev.clientY };
            updateLoupePositionAndZoom(ev.clientX, ev.clientY);
          }
        }
      };
      viewer.addEventListener('pointerup', stopInteraction);
      viewer.addEventListener('pointercancel', () => stopInteraction());
    }

    updateCanvasGeometry();
    scheduleLiveFilterPreview();
  };

  const render = (): void => {
    // View mode toggle state
    const isGrid = controller.projectViewMode === 'grid';
    btnScrollActive.disabled = !controller.activeFilename || controller.files.length === 0;
    btnViewList.classList.toggle('active', !isGrid);
    btnViewGrid.classList.toggle('active', isGrid);
    btnViewList.setAttribute('aria-pressed', String(!isGrid));
    btnViewGrid.setAttribute('aria-pressed', String(isGrid));
    fileListEl.classList.toggle('view-grid', isGrid);
    fileListEl.classList.toggle('view-list', !isGrid);

    // Selection cycle button icon & tooltip
    const selLabel = controller.getSelectionButtonLabel();
    if (selLabel === 'Select') {
      btnSelectCycle.innerHTML = SVG_SELECT;
      btnSelectCycle.title = t('projectFolder.selectTitle');
      btnSelectCycle.setAttribute('aria-label', t('projectFolder.selectAria'));
    } else if (selLabel === 'Select All') {
      btnSelectCycle.innerHTML = SVG_SELECT_ALL;
      btnSelectCycle.title = t('projectFolder.selectAllTitle');
      btnSelectCycle.setAttribute('aria-label', t('projectFolder.selectAllAria'));
    } else {
      btnSelectCycle.innerHTML = SVG_RESET_SEL;
      btnSelectCycle.title = t('projectFolder.selectResetTitle');
      btnSelectCycle.setAttribute('aria-label', t('projectFolder.selectResetAria'));
    }
    btnSelectCycle.disabled = controller.files.length === 0 || controller.isBusy;

    const selectedSet = new Set(controller.selectedOrder);
    fileListEl.innerHTML = controller.files
      .map((file) => {
        const isActive = controller.activeFilename === file.filename;
        const isSelected = selectedSet.has(file.filename);
        const hasOutputs = Boolean(file.has_outputs ?? file.is_processed);
        const dims =
          file.is_processed && file.output_width && file.output_height
            ? `${file.output_width}×${file.output_height}`
            : `${file.width}×${file.height}`;
        const sizeStr = formatBytes(
          file.is_processed && file.output_size_bytes ? file.output_size_bytes : file.size_bytes
        );
        const versionCount = controller.getVersionCount(file);
        const activeExt =
          file.is_processed && file.output_filename
            ? file.output_filename.split('.').pop() || file.extension
            : file.extension;
        const hasOutputsTitle = escapeHtml(t('projectFolder.hasOutputsTitle'));
        const versionsBadgeTitle = escapeHtml(
          t('projectFolder.versionsBadgeTitle', { count: versionCount })
        );

        if (isGrid) {
          return `
            <div class="file-item ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}" data-filename="${escapeHtml(file.filename)}">
              <div class="file-thumb-wrap">
                ${file.thumbUrl ? `<img src="${escapeHtml(file.thumbUrl)}" alt="${escapeHtml(file.filename)}" draggable="false" />` : ''}
                ${
                  controller.selectionMode === 'selecting'
                    ? `<span class="file-select-dot">${isSelected ? '✓' : ''}</span>`
                    : ''
                }
                ${
                  hasOutputs
                    ? `<span class="status-check" title="${hasOutputsTitle}" aria-label="${hasOutputsTitle}">${SVG_CHECKMARK}</span>`
                    : ''
                }
                ${renderExtensionBadge(activeExt, 'ext-badge-thumb')}
                <button type="button" class="version-badge" data-versions-for="${escapeHtml(file.filename)}" title="${versionsBadgeTitle}">${versionCount}</button>
              </div>
              <div class="file-meta">
                <div class="file-name" title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</div>
                <div class="file-sub">${dims} · ${sizeStr}</div>
              </div>
            </div>
          `;
        }

        return `
          <div class="file-item ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}" data-filename="${escapeHtml(file.filename)}">
            <div class="file-thumb-wrap">
              ${file.thumbUrl ? `<img src="${escapeHtml(file.thumbUrl)}" alt="${escapeHtml(file.filename)}" draggable="false" />` : ''}
              ${
                controller.selectionMode === 'selecting'
                  ? `<span class="file-select-dot">${isSelected ? '✓' : ''}</span>`
                  : ''
              }
              <button type="button" class="version-badge" data-versions-for="${escapeHtml(file.filename)}" title="${versionsBadgeTitle}">${versionCount}</button>
            </div>
            <div class="file-meta">
              <div class="file-name-row">
                ${renderExtensionBadge(activeExt)}
                <div class="file-name" title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</div>
              </div>
              <div class="file-sub">${dims} · ${sizeStr}</div>
            </div>
            <div>
              ${
                hasOutputs
                  ? `<span class="status-check" title="${hasOutputsTitle}" aria-label="${hasOutputsTitle}">${SVG_CHECKMARK}</span>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    fileListEl.querySelectorAll<HTMLElement>('.file-item').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('.version-badge')) return;
        ev.stopPropagation();
        closeFileInfoPopover();
        const fname = row.dataset.filename;
        if (!fname) return;
        if (controller.selectionMode === 'selecting') {
          controller.toggleFileSelection(fname);
        } else {
          controller.selectSingleFile(fname);
        }
      });

      row.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const fname = row.dataset.filename;
        const file = fname ? controller.files.find((f) => f.filename === fname) : null;
        if (file) {
          openFileInfoPopover(file, ev.clientX, ev.clientY);
        }
      });
    });

    fileListEl.querySelectorAll<HTMLButtonElement>('[data-versions-for]').forEach((badge) => {
      badge.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeFileInfoPopover();
        const fname = badge.dataset.versionsFor;
        if (!fname) return;
        if (openVersionFilename === fname) {
          closeVersionPopup();
          return;
        }
        openVersionFilename = fname;
        renderVersionPopup();
        void controller.loadVersionThumbnails(fname);
        void controller.loadPreview(fname);
      });
    });

    const showPreloader = controller.shouldShowProjectPreloader;
    projectPreloader.hidden = !showPreloader;
    projectPreloaderLabel.textContent = controller.isProjectOpening
      ? t('projectFolder.openingProject')
      : t('projectFolder.loadingFiles');
    emptyDropHint.hidden =
      showPreloader || (controller.files.length === 0 && !controller.shouldShowEmptyDropHint);
    emptyDropHint.classList.toggle('compact', controller.files.length > 0);
    workspaceSummary.textContent = t('projectFolder.summary', {
      total: controller.files.length,
      processed: controller.processedCount,
    });

    studioToolbar.classList.toggle(
      'is-expanded-options',
      controller.tool === 'color_correction' ||
        controller.tool === 'presets' ||
        controller.tool === 'generate_image' ||
        controller.tool === 'ai_edit' ||
        controller.tool === 'image_extend'
    );
    toolButtons.querySelectorAll<HTMLButtonElement>('.tool-tab').forEach((btn) => {
      const isAct = btn.dataset.tool === controller.tool;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });

    fileTypeGroup.querySelectorAll<HTMLButtonElement>('[data-output-format]').forEach((btn) => {
      const isFmt = btn.dataset.outputFormat === controller.outputFormat;
      btn.classList.toggle('active', isFmt);
      btn.setAttribute('aria-pressed', isFmt ? 'true' : 'false');
    });
    btnApplyFormat.disabled = !controller.canApplyFormatNow;
    if (!controller.activeFile) {
      btnApplyFormat.title = t('format.applyNoFileTitle');
    } else if (controller.outputFormat === 'auto') {
      btnApplyFormat.title = t('format.applySelectTargetTitle');
    } else if (
      controller.getActiveVersionFormat(controller.activeFile) === controller.outputFormat
    ) {
      btnApplyFormat.title = t('format.applyAlreadyTitle', {
        ext: controller.outputFormat.toUpperCase(),
      });
    } else {
      btnApplyFormat.title = t('format.applySaveTitle', {
        ext: controller.outputFormat.toUpperCase(),
      });
    }
    const neutralColorActive =
      controller.tool === 'color_correction' && !controller.hasColorAdjustments();
    const noPresetSelected = controller.tool === 'presets' && !controller.selectedPresetId;
    const aiEditPromptMissing =
      controller.tool === 'ai_edit' && !controller.aiEditPrompt.trim();
    const extendSizeInvalid =
      controller.tool === 'image_extend' && controller.getParsedExtendPx() === null;

    btnProcessAll.disabled = !controller.canProcessAll;
    const unsupportedSelected = controller.selectedFiles
      .map((f) => controller.getUnsupportedToolFormatInfo(controller.tool, f))
      .find((info) => info !== null);
    const missingMaskSelected =
      controller.tool === 'magic_eraser' || controller.tool === 'ai_edit'
        ? controller.selectedFiles.find((f) => !controller.isMaskActiveAndNonEmpty(f.filename)) ?? null
        : null;
    btnProcessAll.title = unsupportedSelected
      ? t('tooltip.processAllUnsupported', {
          format: unsupportedSelected.activeFormat.toUpperCase(),
        })
      : missingMaskSelected
        ? controller.tool === 'ai_edit'
          ? t('tooltip.processAllAiEditMask', { filename: missingMaskSelected.filename })
          : t('tooltip.processAllMask', { filename: missingMaskSelected.filename })
        : aiEditPromptMissing
          ? t('tooltip.processAllAiEditPrompt')
          : extendSizeInvalid
            ? t('tooltip.processAllExtendSize', { min: EXTEND_MIN_PX, max: EXTEND_MAX_PX })
            : neutralColorActive
              ? t('tooltip.processAllColor')
              : noPresetSelected
                ? t('tooltip.processAllPreset')
                : t('controlStrip.processAllTitle');
    btnDownloadAll.disabled = !controller.canDownloadAll;
    btnRestoreAll.disabled = !controller.canRestoreAll;
    btnOpenFolder.disabled = !controller.isWorkerRunning;

    if (controller.isProcessing && controller.progress) {
      progressOverlay.hidden = false;
      progressTitle.textContent = controller.isCancelling
        ? t('progress.cancelling')
        : t('progress.title', {
            index: controller.progress.index + 1,
            total: controller.progress.total,
            filename: controller.progress.filename,
          });
      progressPercent.textContent = `${Math.round(controller.progress.percent)}%`;
      progressBar.style.width = `${Math.min(100, Math.max(0, controller.progress.percent))}%`;
      const stageLabel = tDynamic(
        `progress.stage.${controller.progress.stage}`,
        undefined,
        controller.progress.stage
      );
      progressSub.textContent = controller.isCancelling
        ? t('progress.cancellingSub')
        : t('progress.stageLine', { stage: stageLabel });
      btnProgressCancel.disabled = !controller.canCancelJob;
      btnProgressCancel.textContent = controller.isCancelling
        ? t('progress.cancelling')
        : t('progress.cancel');
    } else {
      progressOverlay.hidden = true;
      btnProgressCancel.disabled = true;
      btnProgressCancel.textContent = t('progress.cancel');
    }

    const activeVerId = controller.activeFile?.active_version_id;
    const activeVerLabel = activeVerId
      ? activeVerId === 'original'
        ? t('version.original')
        : activeVerId
      : null;
    const statusNoteText = resolveConnectionStatusText();
    if (!controller.isWorkerRunning && statusNoteText) {
      statusLine.textContent = statusNoteText;
    } else {
      statusLine.textContent = controller.activeFile
        ? t('status.activeFile', {
            filename: controller.activeFile.filename,
            version: activeVerLabel ? ` [${activeVerLabel}]` : '',
            processed: controller.processedCount,
            total: controller.files.length,
          })
        : t('status.emptyWorkspace');
    }

    if (!controller.isWorkerRunning) {
      deviceStatusBadge.hidden = true;
      deviceStatusBadge.className = 'device-status-badge';
      deviceStatusBadge.textContent = '';
      deviceStatusBadge.removeAttribute('title');
    } else if (controller.lastTaskFallbackReason) {
      const reason = controller.lastTaskFallbackReason;
      deviceStatusBadge.hidden = false;
      deviceStatusBadge.className = 'device-status-badge is-warning';
      deviceStatusBadge.textContent = t('status.acceleratorCpuWarning', { reason });
      deviceStatusBadge.title = t('status.acceleratorCpuTooltip', { reason });
    } else if (
      controller.deviceDiagnostics?.accelerator === 'cpu' &&
      controller.deviceDiagnostics.fallback_reason
    ) {
      const reason = controller.deviceDiagnostics.fallback_reason;
      deviceStatusBadge.hidden = false;
      deviceStatusBadge.className = 'device-status-badge is-warning';
      deviceStatusBadge.textContent = t('status.acceleratorCpuWarning', { reason });
      deviceStatusBadge.title = t('status.acceleratorCpuTooltip', { reason });
    } else if (controller.accelerator === 'cuda' || controller.accelerator === 'mps') {
      const device =
        controller.deviceDiagnostics?.gpu_name || controller.accelerator.toUpperCase();
      const providers =
        (controller.deviceDiagnostics?.onnx_selected_providers?.length
          ? controller.deviceDiagnostics.onnx_selected_providers
          : controller.onnxProviders
        ).join(', ') || 'CPUExecutionProvider';
      deviceStatusBadge.hidden = false;
      deviceStatusBadge.className = 'device-status-badge is-gpu';
      deviceStatusBadge.textContent = t('status.acceleratorGpuReady', { device });
      deviceStatusBadge.title = t('status.acceleratorGpuTooltip', { device, providers });
    } else {
      deviceStatusBadge.hidden = true;
      deviceStatusBadge.className = 'device-status-badge';
      deviceStatusBadge.textContent = '';
      deviceStatusBadge.removeAttribute('title');
    }

    renderToolOptions();
    renderVersionPopup();
    renderCanvas();
    syncSecondaryTabsUi();
    syncMaskUi();
    syncLoupeUi();
  };

  const syncSecondaryTabsUi = (): void => {
    secondaryTabButtons.forEach((btn) => {
      const isAct = btn.dataset.secondaryTab === controller.activeSecondaryTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
    secondaryTabPanels.forEach((panel) => {
      panel.hidden = panel.dataset.secondaryPanel !== controller.activeSecondaryTab;
    });

    const fmtClass = controller.outputFormat === 'auto' ? 'ext-auto' : `ext-${controller.outputFormat}`;
    tabBadgeFileType.className = `sec-tab-badge ${fmtClass}`;
    tabBadgeFileType.textContent = controller.getSecondaryTabFileTypeBadge();

    const loupeBadge = controller.getSecondaryTabLoupeBadge();
    tabBadgeLoupe.hidden = !loupeBadge;
    if (loupeBadge) {
      tabBadgeLoupe.textContent = loupeBadge;
    }

    const maskBadge = controller.getSecondaryTabMaskBadge();
    tabBadgeMask.hidden = !maskBadge;
    if (maskBadge) {
      tabBadgeMask.textContent = maskBadge;
    }
  };

  const syncMaskUi = (): void => {
    const hasFile = Boolean(controller.activeFile);
    const maskAllowed = controller.isManualMaskAllowed();
    const isHidden = controller.isMaskHidden();
    const hasContent = controller.hasMaskContent();
    const controlsDisabled = !hasFile || !maskAllowed || controller.isBusy;

    maskLockedNote.hidden = maskAllowed;
    maskHiddenNote.hidden = !maskAllowed || !isHidden;

    btnMaskHide.disabled = controlsDisabled || (!hasContent && !isHidden);
    btnMaskHide.classList.toggle('active', maskAllowed && hasFile && isHidden);
    btnMaskHide.setAttribute('aria-pressed', maskAllowed && hasFile && isHidden ? 'true' : 'false');
    if (btnMaskHideLabel) {
      btnMaskHideLabel.textContent = isHidden ? t('mask.show') : t('mask.hide');
    }
    btnMaskHide.title = isHidden ? t('mask.showTitle') : t('mask.hideTitle');
    btnMaskHide.setAttribute('aria-label', isHidden ? t('mask.showAria') : t('mask.hideAria'));

    btnMaskClear.disabled = !hasFile || !maskAllowed || !hasContent || controller.isBusy;

    inputMaskSize.disabled = controlsDisabled;
    if (document.activeElement !== inputMaskSize) {
      inputMaskSize.value = String(controller.maskBrushSize);
    }
    maskSizeVal.textContent = `${controller.maskBrushSize}px`;

    maskShapeGroup.querySelectorAll<HTMLButtonElement>('[data-mask-shape]').forEach((btn) => {
      const isAct = btn.dataset.maskShape === controller.maskShape;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      btn.disabled = controlsDisabled;
    });
  };

  const syncLoupeUi = (): void => {
    const active = controller.activeFile;
    const canUse = controller.canUseLoupe;
    const versions = active ? controller.getFileVersions(active) : [];
    const controlsDisabled = !canUse || !controller.isWorkerRunning || controller.isBusy;

    const optionsSig = versions.map((v) => `${v.id}:${v.label}`).join('|');
    if (selectLoupePrev.dataset.optionsSig !== optionsSig) {
      selectLoupePrev.dataset.optionsSig = optionsSig;
      selectLoupeNext.dataset.optionsSig = optionsSig;
      if (versions.length === 0) {
        selectLoupePrev.innerHTML = '<option value="">—</option>';
        selectLoupeNext.innerHTML = '<option value="">—</option>';
      } else {
        const optsHtml = versions
          .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)}</option>`)
          .join('');
        selectLoupePrev.innerHTML = optsHtml;
        selectLoupeNext.innerHTML = optsHtml;
      }
    }

    if (
      controller.loupePrevVersionId &&
      versions.some((v) => v.id === controller.loupePrevVersionId)
    ) {
      selectLoupePrev.value = controller.loupePrevVersionId;
    }
    if (
      controller.loupeNextVersionId &&
      versions.some((v) => v.id === controller.loupeNextVersionId)
    ) {
      selectLoupeNext.value = controller.loupeNextVersionId;
    }

    selectLoupePrev.disabled = controlsDisabled;
    selectLoupeNext.disabled = controlsDisabled;

    loupeMagGroup.querySelectorAll<HTMLButtonElement>('[data-loupe-mag]').forEach((btn) => {
      const magVal = Number(btn.dataset.loupeMag);
      const isAct = magVal === controller.loupeMagnification;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      btn.disabled = controlsDisabled;
    });

    const isLoupeOn = canUse && controller.loupeEnabled;
    const frame = canvasContent.querySelector<HTMLElement>('.viewer-frame');
    frame?.classList.toggle('is-loupe-active', isLoupeOn);

    if (!active || !isLoupeOn) {
      lastLoupePointer = null;
      hideLoupeOverlay();
      return;
    }

    const prevVer = versions.find((v) => v.id === controller.loupePrevVersionId);
    const nextVer = versions.find((v) => v.id === controller.loupeNextVersionId);
    loupeLabelPrev.textContent = prevVer ? prevVer.label : '—';
    loupeLabelNext.textContent = nextVer ? nextVer.label : '—';

    const prevUrl = controller.getVersionImageUrl(active.filename, controller.loupePrevVersionId);
    const nextUrl = controller.getVersionImageUrl(active.filename, controller.loupeNextVersionId);

    if (prevUrl) {
      if (loupeImgPrev.getAttribute('src') !== prevUrl) {
        loupeImgPrev.src = prevUrl;
      }
      loupeImgPrev.hidden = false;
    } else {
      loupeImgPrev.removeAttribute('src');
      loupeImgPrev.hidden = true;
    }

    if (nextUrl) {
      if (loupeImgNext.getAttribute('src') !== nextUrl) {
        loupeImgNext.src = nextUrl;
      }
      loupeImgNext.hidden = false;
    } else {
      loupeImgNext.removeAttribute('src');
      loupeImgNext.hidden = true;
    }

    if (lastLoupePointer) {
      updateLoupePositionAndZoom(lastLoupePointer.clientX, lastLoupePointer.clientY);
    }
  };

  const controller = new StudioController({
    onChange: render,
    onNotify: showToast,
    t: (key, params) => t(key, params),
  });

  const handleSelectedBrowserFiles = async (fileList: File[]): Promise<void> => {
    if (fileList.length === 0) return;
    const payloadItems: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const file of fileList) {
      const buf = await file.arrayBuffer();
      payloadItems.push({ name: file.name, bytes: new Uint8Array(buf) });
    }
    try {
      await controller.uploadFiles(payloadItems);
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  };

  // Left panel clicks & Drag&Drop
  dropzoneArea.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    if (
      controller.shouldShowProjectPreloader ||
      target.closest('.file-item') ||
      target.closest('#project-preloader')
    ) {
      return;
    }
    fileInputMulti.click();
  });
  dropzoneArea.addEventListener('scroll', closeFileInfoPopover);
  btnAddFiles.addEventListener('click', () => fileInputMulti.click());
  btnImportFolder.addEventListener('click', () => fileInputFolder.click());

  fileInputMulti.addEventListener('change', async () => {
    const files = fileInputMulti.files ? Array.from(fileInputMulti.files) : [];
    fileInputMulti.value = '';
    await handleSelectedBrowserFiles(files);
  });
  fileInputFolder.addEventListener('change', async () => {
    const files = fileInputFolder.files ? Array.from(fileInputFolder.files) : [];
    fileInputFolder.value = '';
    await handleSelectedBrowserFiles(files);
  });

  dropzoneArea.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    dropzoneArea.classList.add('drag-over');
  });
  dropzoneArea.addEventListener('dragleave', () => {
    dropzoneArea.classList.remove('drag-over');
  });
  dropzoneArea.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    dropzoneArea.classList.remove('drag-over');
    if (!ev.dataTransfer) return;
    const files = await readDroppedEntries(ev.dataTransfer);
    await handleSelectedBrowserFiles(files);
  });

  // View mode, Scroll-to-active & Selection mode toggles
  btnScrollActive.addEventListener('click', () => {
    const active = controller.activeFilename;
    if (!active) return;
    const item = Array.from(fileListEl.querySelectorAll<HTMLElement>('.file-item')).find(
      (el) => el.dataset.filename === active
    );
    item?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  });
  btnViewList.addEventListener('click', () => controller.setProjectViewMode('list'));
  btnViewGrid.addEventListener('click', () => controller.setProjectViewMode('grid'));
  btnSelectCycle.addEventListener('click', () => controller.cycleSelectionMode());

  // Toolbar tool tabs & format & Dual Loupe controls
  toolButtons.querySelectorAll<HTMLButtonElement>('.tool-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tool as StudioTool | undefined;
      if (next) controller.setTool(next);
    });
  });
  fileTypeGroup.querySelectorAll<HTMLButtonElement>('[data-output-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextFormat = btn.dataset.outputFormat as StudioOutputFormat | undefined;
      if (nextFormat) {
        controller.setOutputFormat(nextFormat);
      }
    });
  });
  btnApplyFormat.addEventListener('click', async () => {
    try {
      await controller.applyFormatNow();
      if (openVersionFilename) {
        void controller.loadVersionThumbnails(openVersionFilename, true);
      }
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });
  secondaryTabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = btn.dataset.secondaryTab as SecondaryPanelTab | undefined;
      if (nextTab) {
        controller.setSecondaryTab(nextTab);
      }
    });
  });
  loupeMagGroup.querySelectorAll<HTMLButtonElement>('[data-loupe-mag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mag = Number(btn.dataset.loupeMag);
      if (mag === 2 || mag === 4 || mag === 8) {
        controller.setLoupeMagnification(mag as LoupeMagnification);
      }
    });
  });
  selectLoupePrev.addEventListener('change', () => {
    if (selectLoupePrev.value) {
      controller.setLoupePrevVersion(selectLoupePrev.value);
    }
  });
  selectLoupeNext.addEventListener('change', () => {
    if (selectLoupeNext.value) {
      controller.setLoupeNextVersion(selectLoupeNext.value);
    }
  });
  loupeImgPrev.addEventListener('load', () => {
    if (lastLoupePointer) {
      updateLoupePositionAndZoom(lastLoupePointer.clientX, lastLoupePointer.clientY);
    }
  });
  loupeImgNext.addEventListener('load', () => {
    if (lastLoupePointer) {
      updateLoupePositionAndZoom(lastLoupePointer.clientX, lastLoupePointer.clientY);
    }
  });
  btnMaskHide.addEventListener('click', () => {
    controller.toggleMaskHidden();
  });
  btnMaskClear.addEventListener('click', () => {
    controller.clearMask();
  });
  inputMaskSize.addEventListener('input', () => {
    controller.setMaskBrushSize(Number(inputMaskSize.value));
  });
  maskShapeGroup.querySelectorAll<HTMLButtonElement>('[data-mask-shape]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const shape = btn.dataset.maskShape as MaskBrushShape | undefined;
      if (shape) {
        controller.setMaskShape(shape);
      }
    });
  });

  // Batch Process, Progress Cancel & Open Folder buttons
  btnProcessAll.addEventListener('click', async () => {
    try {
      await controller.processSelected();
      if (openVersionFilename) {
        void controller.loadVersionThumbnails(openVersionFilename, true);
      }
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });
  btnProgressCancel.addEventListener('click', () => {
    void controller.cancelActiveJob();
  });
  btnOpenFolder.addEventListener('click', async () => {
    try {
      await controller.openProjectFolder();
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });

  // Per-image Overlay Download & Restore
  btnImgDownload.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const active = controller.activeFile;
    if (!active) return;
    try {
      const { filename, blob } = await controller.fetchOutputFileBlob(active.filename);
      triggerBlobDownload(filename, blob);
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });
  btnImgRestore.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const active = controller.activeFile;
    if (!active) return;
    try {
      await controller.restoreSingle(active.filename);
      if (openVersionFilename) {
        void controller.loadVersionThumbnails(openVersionFilename, true);
      }
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });

  // Zoom controls
  btnZoomOut.addEventListener('click', () => {
    captureZoomAnchor();
    controller.zoomOut(currentEffectiveScale);
  });
  btnZoomReset.addEventListener('click', () => {
    captureZoomAnchor();
    if (currentNaturalWidth > 0 && currentNaturalHeight > 0) {
      const availW = Math.max(120, canvasViewport.clientWidth - 4);
      const availH = Math.max(120, canvasViewport.clientHeight - 4);
      controller.fitToWorkspace(currentNaturalWidth, currentNaturalHeight, availW, availH);
    } else {
      controller.resetZoom();
    }
  });
  btnZoom100.addEventListener('click', () => {
    captureZoomAnchor();
    controller.setZoomExact(1);
  });
  btnZoomIn.addEventListener('click', () => {
    captureZoomAnchor();
    controller.zoomIn(currentEffectiveScale);
  });

  // Ctrl/Cmd + Wheel zoom on preview stage
  previewStage.addEventListener(
    'wheel',
    (ev) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      if (currentNaturalWidth <= 0) return;
      ev.preventDefault();
      captureZoomAnchor(ev.clientX, ev.clientY);
      if (ev.deltaY < 0) {
        controller.zoomIn(currentEffectiveScale);
      } else if (ev.deltaY > 0) {
        controller.zoomOut(currentEffectiveScale);
      }
    },
    { passive: false }
  );

  // Minimap click & drag navigation
  const panFromMinimapPointer = (clientX: number, clientY: number): void => {
    const miniRects = getMinimapImageRects();
    if (
      !miniRects ||
      miniRects.imageClientRect.width <= 0 ||
      miniRects.imageClientRect.height <= 0
    ) {
      return;
    }
    const targetScroll = computeMinimapPanScroll({
      pointerXInImage: clientX - miniRects.imageClientRect.left,
      pointerYInImage: clientY - miniRects.imageClientRect.top,
      minimapImageWidth: miniRects.imageClientRect.width,
      minimapImageHeight: miniRects.imageClientRect.height,
      contentWidth: canvasViewport.scrollWidth,
      contentHeight: canvasViewport.scrollHeight,
      viewportWidth: canvasViewport.clientWidth,
      viewportHeight: canvasViewport.clientHeight,
    });
    canvasViewport.scrollLeft = targetScroll.scrollLeft;
    canvasViewport.scrollTop = targetScroll.scrollTop;
    updateMinimapViewportRect();
  };

  let draggingMinimap = false;
  canvasMinimap.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    draggingMinimap = true;
    canvasMinimap.setPointerCapture(ev.pointerId);
    panFromMinimapPointer(ev.clientX, ev.clientY);
  });
  canvasMinimap.addEventListener('pointermove', (ev) => {
    if (!draggingMinimap) return;
    panFromMinimapPointer(ev.clientX, ev.clientY);
  });
  const stopMinimapDrag = () => {
    draggingMinimap = false;
  };
  canvasMinimap.addEventListener('pointerup', stopMinimapDrag);
  canvasMinimap.addEventListener('pointercancel', stopMinimapDrag);

  minimapImg.addEventListener('load', updateMinimapViewportRect);
  canvasViewport.addEventListener('scroll', () => {
    updateMinimapViewportRect();
    if (lastLoupePointer) {
      updateLoupePositionAndZoom(lastLoupePointer.clientX, lastLoupePointer.clientY);
    }
  });

  if (typeof ResizeObserver !== 'undefined') {
    const stageObserver = new ResizeObserver(() => {
      updateCanvasGeometry();
    });
    stageObserver.observe(previewStage);
    stageObserver.observe(canvasViewport);
  } else {
    window.addEventListener('resize', updateCanvasGeometry);
  }

  // Batch Download & Restore
  btnDownloadAll.addEventListener('click', async () => {
    try {
      const { filename, blob, fileCount } = await controller.fetchAllOutputZip();
      triggerBlobDownload(filename, blob);
      showToast(t('toast.zipDownloaded', { count: fileCount }));
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });
  btnRestoreAll.addEventListener('click', async () => {
    try {
      await controller.restoreAll();
      if (openVersionFilename) {
        void controller.loadVersionThumbnails(openVersionFilename, true);
      }
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });

  // Global dismissal for popovers & modals
  document.addEventListener('pointerdown', (ev) => {
    const target = ev.target as HTMLElement;
    if (!fileInfoPopover.hidden && !target.closest('#file-info-popover')) {
      closeFileInfoPopover();
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (isInsideJetPackTerminal(ev)) return;
    if (ev.key === 'Escape') {
      closeFileInfoPopover();
      closeVersionPopup();
      return;
    }
    if (ev.code === 'Space' && !spaceKeyDown) {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      spaceKeyDown = true;
      hideMaskCursorPreview();
      syncMaskCanvasDisplay();
    }
  });

  document.addEventListener('keyup', (ev) => {
    if (ev.code === 'Space' && spaceKeyDown) {
      spaceKeyDown = false;
      syncMaskCanvasDisplay();
    }
  });

  window.addEventListener('blur', () => {
    if (spaceKeyDown) {
      spaceKeyDown = false;
      syncMaskCanvasDisplay();
    }
  });

  const isClientErrorCode = (err: unknown, code: string): boolean => {
    if (err instanceof JetPackClientError && err.code === code) {
      return true;
    }
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === code
    );
  };

  // Connect to JetPack Daemon (SDK JetPackControlBar handles install gate, pairing, and Launch/Stop)
  const startConnection = async (): Promise<void> => {
    cleanupClientEvents?.();
    cleanupClientEvents = null;
    connectionStatusNote = { kind: 'i18n', key: 'status.connecting' };
    controller.setProjectOpening(true);
    render();

    const handleWorkerStopped = (reason: string): void => {
      const wasRunning = controller.isWorkerRunning;
      controller.setProjectOpening(false);
      controller.setWorkerRunning(false, reason);
      if (reason === 'idle_timeout') {
        connectionStatusNote = { kind: 'i18n', key: 'status.stoppedIdle' };
        if (wasRunning) {
          showToast(t('toast.workerStoppedIdle'));
        }
      } else if (reason === 'process_exited') {
        connectionStatusNote = { kind: 'i18n', key: 'status.stoppedUnexpected' };
        if (wasRunning) {
          showToast(t('toast.workerStoppedUnexpected'), true);
        }
      } else {
        connectionStatusNote = { kind: 'i18n', key: 'status.stopped' };
        if (wasRunning) {
          showToast(t('toast.workerStopped'));
        }
      }
      render();
    };

    try {
      const { client, cleanup } = await connectStudioClient({
        isProcessing: () => controller.isProcessing,
        language: getActiveLocale(),
        stopConfirmTitle: t('app.stopConfirmTitle'),
        stopConfirmMessage: t('app.stopConfirmMessage'),
        onPairingUri: () => {
          connectionStatusNote = { kind: 'i18n', key: 'status.awaitingPairing' };
          render();
        },
        onProgress: (progress) => {
          const pct =
            typeof progress.percent === 'number' && Number.isFinite(progress.percent)
              ? ` (${Math.round(progress.percent)}%)`
              : '';
          connectionStatusNote = progress.message
            ? { kind: 'raw', text: `${progress.message}${pct}` }
            : { kind: 'i18n', key: 'status.preparing', params: { percent: pct } };
          render();
        },
        onLaunch: async () => {
          connectionStatusNote = { kind: 'i18n', key: 'status.launching' };
          controller.setProjectOpening(true);
          render();
        },
        onAfterStop: () => {
          handleWorkerStopped('terminated');
        },
        onStopError: (stopErr) => {
          const msg = stopErr?.message || String(stopErr);
          showToast(msg, true);
        },
        onWorkerStopped: (event) => {
          handleWorkerStopped(event.reason);
        },
        onWorkerStarted: () => {
          if (!appClient) return;
          connectionStatusNote = null;
          controller.setClient(appClient);
          controller.setWorkerRunning(true);
          void controller.refreshFiles().finally(() => {
            controller.setProjectOpening(false);
          });
        },
        onDaemonReconnect: async (reconnectedClient) => {
          appClient = reconnectedClient;
          syncAppLanguage(getClientLanguage(reconnectedClient));
          connectionStatusNote = null;
          controller.setClient(reconnectedClient);
          controller.setWorkerRunning(true);
          try {
            await controller.refreshFiles();
          } finally {
            controller.setProjectOpening(false);
          }
        },
        onLanguageChanged: (nextLang) => {
          syncAppLanguage(nextLang);
        },
      });

      appClient = client;
      cleanupClientEvents = cleanup;
      syncAppLanguage(getClientLanguage(client));
      connectionStatusNote = null;
      controller.setClient(appClient);
      try {
        await controller.refreshFiles();
      } finally {
        controller.setProjectOpening(false);
      }
    } catch (err: unknown) {
      controller.setProjectOpening(false);
      const diag = formatClientErrorDiagnostics(err);
      if (isClientErrorCode(err, 'DAEMON_NOT_RUNNING')) {
        console.warn('[AI Photo Studio] JetPack daemon unreachable:', diag.summary, {
          code: diag.code,
          causes: diag.causes,
          error: err,
        });
        connectionStatusNote = { kind: 'i18n', key: 'status.daemonNotRunning' };
        render();
        return;
      }
      console.error('[AI Photo Studio] Failed to connect to JetPack:', diag.summary, {
        code: diag.code,
        causes: diag.causes,
        error: err,
      });
      if (isClientErrorCode(err, 'APP_IS_RUNNING')) {
        connectionStatusNote = { kind: 'i18n', key: 'status.alreadyRunning' };
        render();
        showToast(t('status.alreadyRunning'), true);
        return;
      }
      connectionStatusNote = {
        kind: 'i18n',
        key: 'status.connectFailed',
        params: { error: diag.summary || diag.message },
      };
      render();
      showToast(diag.summary || diag.message, true);
    }
  };

  void startConnection();
}

bootstrapStudioApp();
