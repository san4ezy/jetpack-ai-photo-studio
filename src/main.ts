import './styles.css';
import type { JetPackAppClient } from '@jetpack-desktop/client';
import type { JetPackOpcodeMap, StudioFileEntry } from './jetpack-env';
import {
  computeAnchoredZoomScroll,
  computeContainedImageRect,
  computeDualLoupeLayout,
  computeFitCanvasScale,
  computeMinimapPanScroll,
  computeMinimapViewportRect,
  computeNormalizedVisibleWindow,
  CROP_ASPECT_PRESETS,
  resolveViewfinderImageState,
  StudioController,
  type CropAspectPresetId,
  type CropMode,
  type DualLoupeVersionSize,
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
import { connectStudioClient } from './wire';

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
  if (!dpiX || !dpiY || dpiX <= 0 || dpiY <= 0) return 'Не задано';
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

function bootstrapStudioApp(): void {
  const toastContainer = document.getElementById('toast-container')!;
  const connectionBanner = document.getElementById('connection-banner')!;
  const btnOpenFolder = document.getElementById('btn-open-folder') as HTMLButtonElement;
  const btnViewList = document.getElementById('btn-view-list') as HTMLButtonElement;
  const btnViewGrid = document.getElementById('btn-view-grid') as HTMLButtonElement;
  const btnSelectCycle = document.getElementById('btn-select-cycle') as HTMLButtonElement;
  const btnImportFolder = document.getElementById('btn-import-folder') as HTMLButtonElement;
  const btnAddFiles = document.getElementById('btn-add-files') as HTMLButtonElement;
  const fileInputMulti = document.getElementById('file-input-multi') as HTMLInputElement;
  const fileInputFolder = document.getElementById('file-input-folder') as HTMLInputElement;
  const dropzoneArea = document.getElementById('dropzone-area')!;
  const fileListEl = document.getElementById('file-list')!;
  const emptyDropHint = document.getElementById('empty-drop-hint')!;
  const workspaceSummary = document.getElementById('workspace-summary')!;
  const versionPopup = document.getElementById('version-popup')!;
  const fileInfoPopover = document.getElementById('file-info-popover')!;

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
  const btnLoupeToggle = document.getElementById('btn-loupe-toggle') as HTMLButtonElement;
  const loupeMagLabel = document.getElementById('loupe-mag-label')!;
  const loupeMagGroup = document.getElementById('loupe-mag-group')!;
  const btnMaskToggle = document.getElementById('btn-mask-toggle') as HTMLButtonElement;
  const btnMaskClear = document.getElementById('btn-mask-clear') as HTMLButtonElement;
  const inputMaskSize = document.getElementById('input-mask-size') as HTMLInputElement;
  const maskSizeVal = document.getElementById('mask-size-val')!;
  const maskShapeGroup = document.getElementById('mask-shape-group')!;
  const btnProcess = document.getElementById('btn-process') as HTMLButtonElement;
  const btnProcessAll = document.getElementById('btn-process-all') as HTMLButtonElement;
  const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;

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
  const statusLine = document.getElementById('status-line')!;
  const btnRestoreAll = document.getElementById('btn-restore-all') as HTMLButtonElement;
  const btnDownloadAll = document.getElementById('btn-download-all') as HTMLButtonElement;

  // Global suppression of native browser / webview context menu
  document.addEventListener('contextmenu', (ev) => {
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

  let appClient: JetPackAppClient<JetPackOpcodeMap> | null = null;
  let openVersionFilename: string | null = null;
  let lastRenderedVersionPopupFilename: string | null = null;
  let lastToolOptionsKey = '';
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
      ? new Date(file.modified_ms).toLocaleString('uk-UA')
      : '—';
    const sourceLabel =
      file.source === 'workspace' || !file.source
        ? 'Робоча папка проєкту'
        : file.source;

    fileInfoPopover.innerHTML = `
      <div class="file-info-head">
        <span class="file-info-title" title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</span>
        ${renderExtensionBadge(file.extension)}
      </div>
      <div class="file-info-grid">
        <span class="file-info-key">Розмір (px)</span>
        <span class="file-info-val">${escapeHtml(dimsOut ? `${dimsOrig} → ${dimsOut}` : dimsOrig)}</span>
        <span class="file-info-key">Обсяг</span>
        <span class="file-info-val">${escapeHtml(
          file.is_processed && file.output_size_bytes
            ? `${formatBytes(file.size_bytes)} → ${formatBytes(file.output_size_bytes)}`
            : formatBytes(file.size_bytes)
        )}</span>
        <span class="file-info-key">DPI</span>
        <span class="file-info-val">${escapeHtml(dpiOut && dpiOut !== dpiOrig ? `${dpiOrig} → ${dpiOut}` : dpiOrig)}</span>
        <span class="file-info-key">Колір</span>
        <span class="file-info-val">${escapeHtml(
          file.is_processed && file.output_color_mode && file.output_color_mode !== file.color_mode
            ? `${file.color_mode || '—'} → ${file.output_color_mode}`
            : file.color_mode || '—'
        )}</span>
        <span class="file-info-key">MIME</span>
        <span class="file-info-val">${escapeHtml(
          file.is_processed && file.output_mime_type ? file.output_mime_type : file.mime_type
        )}</span>
        <span class="file-info-key">Джерело</span>
        <span class="file-info-val">${escapeHtml(sourceLabel)}</span>
        <span class="file-info-key">Змінено</span>
        <span class="file-info-val">${escapeHtml(modifiedText)}</span>
        <span class="file-info-key">Статус</span>
        <span class="file-info-val">${
          file.is_processed && file.output_filename
            ? `Оброблено (${escapeHtml(file.output_filename)}${file.active_version_id ? ` · ${escapeHtml(file.active_version_id)}` : ''})`
            : file.has_outputs
              ? `Оригінал (у роботі · версій: ${controller.getVersionCount(file)})`
              : 'Оригінал'
        }</span>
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
        <span class="version-popup-title" title="${escapeHtml(file.filename)}">Версії · ${escapeHtml(file.filename)} (${versions.length})</span>
        <button id="btn-close-version-popup" class="btn btn-ghost btn-icon-sm" type="button" title="Закрити" aria-label="Закрити вікно версій">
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
                <button type="button" class="version-preview-box" data-ver-work="${escapeHtml(v.id)}" ${controller.isBusy ? 'disabled' : ''} title="Взяти в роботу (${escapeHtml(v.label)})" aria-label="Взяти версію ${escapeHtml(v.label)} в роботу">
                  ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(v.label)}" draggable="false" />` : ''}
                </button>
                <div class="version-card-footer">
                  <div class="version-card-meta" title="${escapeHtml(v.filename)}">
                    <div class="version-card-label">
                      <span>${escapeHtml(v.label)}</span>
                      ${renderExtensionBadge(ext)}
                      ${v.isActiveWork ? '<span class="badge badge-working">В роботі</span>' : ''}
                    </div>
                    <div class="version-card-sub">${v.width}×${v.height} · ${formatBytes(v.sizeBytes)}</div>
                  </div>
                  <div class="btn-group" role="group" aria-label="Дії з версією">
                    <button type="button" class="btn btn-ghost btn-icon-sm" data-ver-download="${escapeHtml(v.id)}" ${controller.isBusy ? 'disabled' : ''} title="Скачати версію" aria-label="Скачати версію">
                      ${SVG_DOWNLOAD}
                    </button>
                    <button type="button" class="btn btn-ghost btn-danger-soft btn-icon-sm" data-ver-delete="${escapeHtml(v.id)}" ${!v.canDelete || controller.isBusy ? 'disabled' : ''} title="${v.canDelete ? 'Видалити версію' : 'Базовий оригінал не можна видалити'}" aria-label="Видалити версію">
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
      controller.tool,
      compatKey,
      controller.upscaleScale,
      controller.accelerator,
      controller.removeBgMode,
      controller.tool === 'presets' ? controller.selectedPresetId ?? 'none' : '',
      controller.tool === 'magic_eraser' || controller.tool === 'watermark_remover'
        ? `${maskGuidance.status}:${maskGuidance.enabled}:${maskGuidance.hasContent}:${active?.filename ?? ''}`
        : '',
      controller.tool === 'crop' || controller.tool === 'resize'
        ? `${srcHint}:${active?.active_version_id ?? ''}`
        : '',
    ].join('|');

    const formatSignedVal = (val: number): string => (val > 0 ? `+${val}` : String(val));

    const syncColorCorrectionControls = (): void => {
      const hasAny = controller.hasColorAdjustments();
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
      const btnReset = document.getElementById('btn-color-reset') as HTMLButtonElement | null;
      const btnApply = document.getElementById('btn-color-apply') as HTMLButtonElement | null;
      if (btnReset) {
        btnReset.disabled = !hasAny || controller.isBusy;
      }
      if (btnApply) {
        btnApply.disabled = !controller.canApplyColorCorrection;
      }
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
      const btnReset = document.getElementById('btn-preset-reset') as HTMLButtonElement | null;
      const btnApply = document.getElementById('btn-preset-apply') as HTMLButtonElement | null;
      if (btnPreview) {
        btnPreview.disabled = !controller.selectedPresetId || controller.isBusy;
        btnPreview.classList.toggle('active', Boolean(controller.selectedPresetId && controller.presetPreviewActive));
        btnPreview.setAttribute(
          'aria-pressed',
          controller.selectedPresetId && controller.presetPreviewActive ? 'true' : 'false'
        );
      }
      if (btnReset) {
        btnReset.disabled = !controller.selectedPresetId || controller.isBusy;
      }
      if (btnApply) {
        btnApply.disabled = !controller.canApplyPreset;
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
        }
      }
      return;
    }
    lastToolOptionsKey = nextKey;

    if (unsupported) {
      const supportedChips =
        unsupported.supportedFormats.length > 0
          ? unsupported.supportedFormats
              .map((fmt) => `<span class="tool-format-chip">.${escapeHtml(fmt.toUpperCase())}</span>`)
              .join('')
          : '<span class="muted-meta">Немає доступних форматів</span>';
      toolOptionsEl.innerHTML = `
        <div class="tool-format-warning" role="alert">
          <svg class="tool-format-warning-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <div class="tool-format-warning-body">
            <div class="tool-format-warning-text">
              Обраний інструмент не може працювати з форматом <strong>.${escapeHtml(unsupported.activeFormat.toUpperCase())}</strong>. Спочатку виконайте конвертацію в підтримуваний формат (оберіть формат угорі та натисніть <strong>Apply now</strong>).
            </div>
            <div class="tool-format-warning-formats">
              <span class="tool-format-warning-label">Підтримувані формати:</span>
              ${supportedChips}
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (controller.tool === 'upscale') {
      toolOptionsEl.innerHTML = `
        <span class="field-label">Scale</span>
        <div class="option-row">
          <div class="segmented">
            <button type="button" class="seg-btn ${controller.upscaleScale === 2 ? 'active' : ''}" data-scale="2">2x</button>
            <button type="button" class="seg-btn ${controller.upscaleScale === 4 ? 'active' : ''}" data-scale="4">4x</button>
          </div>
          <span class="muted-meta">Real-ESRGAN (${escapeHtml(controller.accelerator.toUpperCase())})</span>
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
        <span class="field-label">Detail Enhance</span>
        <div class="option-row">
          <span class="badge badge-subtle">1x Neural Sharpness &amp; Denoise</span>
        </div>
      `;
      return;
    }

    if (controller.tool === 'remove_bg') {
      const showPicker = controller.removeBgMode === 'color';
      toolOptionsEl.innerHTML = `
        <span class="field-label">Background</span>
        <div class="option-row">
          <div class="segmented">
            <button type="button" class="seg-btn ${controller.removeBgMode === 'transparent' ? 'active' : ''}" data-bg-mode="transparent">Transparent</button>
            <button type="button" class="seg-btn ${controller.removeBgMode === 'color' ? 'active' : ''}" data-bg-mode="color">Color</button>
          </div>
          ${
            showPicker
              ? `<label class="color-picker-wrap">
                   <input id="input-bg-color" type="color" value="${escapeHtml(controller.removeBgColor)}" aria-label="Background Color" />
                   <span class="muted-meta">${escapeHtml(controller.removeBgColor)}</span>
                 </label>`
              : '<span class="muted-meta">Auto PNG alpha</span>'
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
        <span class="field-label">Blur Level</span>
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
        return `
          <button
            type="button"
            class="btn btn-ghost btn-preset ${isAct ? 'active' : ''}"
            data-crop-mode="${escapeHtml(preset.id)}"
            title="${escapeHtml(preset.description)}"
            aria-label="${escapeHtml(preset.description)}"
            aria-pressed="${isAct ? 'true' : 'false'}"
          >
            ${renderResizePresetIcon(preset.id)}
            <span>${escapeHtml(preset.label)}</span>
          </button>
        `;
      }).join('');

      toolOptionsEl.innerHTML = `
        <span class="field-label">Crop (${escapeHtml(srcHint)})</span>
        <div class="option-row resize-options-row">
          <div class="btn-group resize-presets" role="group" aria-label="Режими кадрування та співвідношення сторін">
            <button
              type="button"
              class="btn btn-ghost btn-preset ${keepActive ? 'active' : ''}"
              data-crop-mode="keep_aspect"
              title="Keep aspect · Кадрування зі збереженням пропорцій оригіналу"
              aria-label="Keep aspect"
              aria-pressed="${keepActive ? 'true' : 'false'}"
            >
              ${SVG_KEEP_ASPECT}
              <span>Keep aspect</span>
            </button>
            ${presetButtonsHtml}
            <button
              type="button"
              class="btn btn-ghost btn-preset ${customActive ? 'active' : ''}"
              data-crop-mode="custom"
              title="Custom · Довільна ширина і висота рамки кадрування"
              aria-label="Custom"
              aria-pressed="${customActive ? 'true' : 'false'}"
            >
              ${SVG_CUSTOM_CROP}
              <span>Custom</span>
            </button>
          </div>
          <div class="resize-dims-group">
            <input id="input-crop-w" class="glass-input num" type="number" min="1" ${srcDims ? `max="${srcDims.width}"` : ''} placeholder="W" value="${escapeHtml(controller.cropWidth)}" aria-label="Ширина рамки кадрування у пікселях" />
            <span class="muted-meta">×</span>
            <input id="input-crop-h" class="glass-input num" type="number" min="1" ${srcDims ? `max="${srcDims.height}"` : ''} placeholder="H" value="${escapeHtml(controller.cropHeight)}" aria-label="Висота рамки кадрування у пікселях" />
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
      const bindQuickMaskBtn = () => {
        document.getElementById('btn-quick-open-mask')?.addEventListener('click', () => {
          controller.setSecondaryTab('mask');
          if (controller.activeFile && !controller.isMaskEnabled()) {
            controller.setMaskEnabled(true);
          }
        });
      };

      if (maskGuidance.status === 'required_missing') {
        const hintMsg = !maskGuidance.enabled
          ? 'Увімкніть тул <strong>Mask</strong> у верхній панелі та замалюйте область, яку потрібно видалити.'
          : 'Маска увімкнена, але ще порожня — замалюйте об’єкт поверх зображення, щоб запустити Magic Eraser.';
        toolOptionsEl.innerHTML = `
          <div class="tool-format-warning" role="alert">
            <svg class="tool-format-warning-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <div class="tool-format-warning-body">
              <div class="tool-format-warning-text">${hintMsg}</div>
              <div class="option-row">
                <button id="btn-quick-open-mask" type="button" class="btn btn-accent-soft btn-open-mask-tab">
                  ${maskGuidance.enabled ? 'Перейти до Mask' : 'Увімкнути Mask'}
                </button>
              </div>
            </div>
          </div>
        `;
        bindQuickMaskBtn();
        return;
      }

      toolOptionsEl.innerHTML = `
        <span class="field-label">Magic Eraser</span>
        <div class="option-row">
          <span class="tool-mask-badge is-active">Маска активна</span>
          <span class="muted-meta">LaMa Local Inpainting · видалення зайвого в межах маски</span>
          <button id="btn-quick-open-mask" type="button" class="btn btn-ghost btn-open-mask-tab">Налаштувати Mask</button>
        </div>
      `;
      bindQuickMaskBtn();
      return;
    }

    if (controller.tool === 'watermark_remover') {
      const bindQuickMaskBtn = () => {
        document.getElementById('btn-quick-open-mask')?.addEventListener('click', () => {
          controller.setSecondaryTab('mask');
          if (controller.activeFile && !controller.isMaskEnabled()) {
            controller.setMaskEnabled(true);
          }
        });
      };

      if (maskGuidance.status === 'active') {
        toolOptionsEl.innerHTML = `
          <span class="field-label">Watermark</span>
          <div class="option-row">
            <span class="tool-mask-badge is-active">Зона: активна маска</span>
            <span class="muted-meta">Пошук та видалення вотермарок обмежено виділеною маскою</span>
            <button id="btn-quick-open-mask" type="button" class="btn btn-ghost btn-open-mask-tab">Налаштувати Mask</button>
          </div>
        `;
        bindQuickMaskBtn();
        return;
      }

      toolOptionsEl.innerHTML = `
        <span class="field-label">Watermark</span>
        <div class="option-row">
          <span class="tool-mask-badge is-auto">Автопошук</span>
          <span class="muted-meta">Автоматично знаходить і прибирає вотермарки, або увімкніть Mask</span>
          <button id="btn-quick-open-mask" type="button" class="btn btn-ghost btn-open-mask-tab">Увімкнути Mask</button>
        </div>
      `;
      bindQuickMaskBtn();
      return;
    }

    if (controller.tool === 'color_correction') {
      const hasAny = controller.hasColorAdjustments();
      const slidersHtml = COLOR_SLIDER_DEFS.map((def) => {
        const val = controller.colorAdjustments[def.key];
        const modified = Math.abs(val) > 1e-6;
        const readout = def.min < 0 ? formatSignedVal(val) : String(val);
        return `
          <label class="color-slider-card ${modified ? 'is-modified' : ''}" title="${escapeHtml(def.ukLabel)} (${escapeHtml(def.label)})">
            <span class="color-slider-top">
              <span class="color-slider-label">${escapeHtml(def.label)}</span>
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
              aria-label="${escapeHtml(def.label)} (${escapeHtml(def.ukLabel)})"
            />
          </label>
        `;
      }).join('');

      toolOptionsEl.innerHTML = `
        <div class="color-correction-panel">
          <div class="color-panel-header">
            <div class="color-panel-meta">
              <span class="field-label">Color Correction</span>
              <span class="muted-meta">Живе прев’ю на льоту · Apply створює нову версію</span>
            </div>
            <div class="color-panel-actions">
              <button id="btn-color-reset" type="button" class="btn btn-ghost btn-toolbar-action" ${!hasAny || controller.isBusy ? 'disabled' : ''} title="Скинути всі повзунки корекції у 0">
                Reset
              </button>
              <button id="btn-color-apply" type="button" class="btn btn-process-primary btn-toolbar-action" ${!controller.canApplyColorCorrection ? 'disabled' : ''} title="Зафіксувати поточну корекцію кольору як нову версію">
                Apply
              </button>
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

      document.getElementById('btn-color-reset')?.addEventListener('click', () => {
        controller.resetColorCorrection();
      });

      document.getElementById('btn-color-apply')?.addEventListener('click', async () => {
        try {
          await controller.processCurrent();
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });
      return;
    }

    if (controller.tool === 'presets') {
      const selectedDef = getPresetDefinition(controller.selectedPresetId);
      const chipsHtml = CURATED_PRESETS.map((preset) => {
        const isAct = controller.selectedPresetId === preset.id;
        const [c1, c2, c3] = preset.swatchColors;
        return `
          <button
            type="button"
            class="preset-chip ${isAct ? 'active' : ''}"
            data-preset-id="${escapeHtml(preset.id)}"
            title="${escapeHtml(preset.name)} — ${escapeHtml(preset.description)}"
            aria-pressed="${isAct ? 'true' : 'false'}"
          >
            <span class="preset-swatch" style="background:linear-gradient(135deg, ${escapeHtml(c1)} 0%, ${escapeHtml(c2)} 55%, ${escapeHtml(c3)} 100%);"></span>
            <span>${escapeHtml(preset.name)}</span>
          </button>
        `;
      }).join('');

      let specificOptionsHtml = '<span class="muted-meta">Оберіть пресет вище, щоб налаштувати інтенсивність та його опції</span>';
      if (selectedDef) {
        const currentOpts = controller.getSelectedPresetOptions();
        specificOptionsHtml = selectedDef.options
          .map((opt) => {
            const val = currentOpts[opt.key] ?? opt.defaultValue;
            if (opt.kind === 'range') {
              return `
                <label class="preset-slider-control" data-preset-opt-wrap="${escapeHtml(opt.key)}">
                  <span class="field-label">${escapeHtml(opt.label)}</span>
                  <input
                    type="range"
                    min="${opt.min}"
                    max="${opt.max}"
                    step="${opt.step}"
                    value="${Number(val)}"
                    data-preset-opt-range="${escapeHtml(opt.key)}"
                    aria-label="${escapeHtml(opt.label)}"
                  />
                  <span class="badge badge-subtle preset-opt-val" data-preset-opt-val="${escapeHtml(opt.key)}">${escapeHtml(String(val))}</span>
                </label>
              `;
            }
            const choicesHtml = opt.choices
              .map((ch) => {
                const isCh = String(val) === ch.value;
                return `
                  <button
                    type="button"
                    class="seg-btn ${isCh ? 'active' : ''}"
                    data-preset-opt-enum="${escapeHtml(opt.key)}"
                    data-preset-opt-val="${escapeHtml(ch.value)}"
                    aria-pressed="${isCh ? 'true' : 'false'}"
                  >${escapeHtml(ch.label)}</button>
                `;
              })
              .join('');
            return `
              <div class="preset-slider-control" data-preset-opt-wrap="${escapeHtml(opt.key)}">
                <span class="field-label">${escapeHtml(opt.label)}</span>
                <div class="segmented" role="group" aria-label="${escapeHtml(opt.label)}">
                  ${choicesHtml}
                </div>
              </div>
            `;
          })
          .join('');
      }

      const previewOn = Boolean(selectedDef && controller.presetPreviewActive);
      toolOptionsEl.innerHTML = `
        <div class="presets-panel">
          <div class="presets-header">
            <div class="presets-header-meta">
              <span class="field-label">Presets</span>
              <span class="muted-meta">${selectedDef ? `${escapeHtml(selectedDef.name)} — ${escapeHtml(selectedDef.description)}` : '14 стилів · кожен Apply створює нову версію поверх активної'}</span>
            </div>
            <div class="presets-header-actions">
              <button
                id="btn-preset-preview"
                type="button"
                class="btn btn-ghost btn-toolbar-action btn-preset-preview ${previewOn ? 'active' : ''}"
                aria-pressed="${previewOn ? 'true' : 'false'}"
                ${!selectedDef || controller.isBusy ? 'disabled' : ''}
                title="Увімкнути/вимкнути живе прев’ю обраного пресета"
              >
                Preview
              </button>
              <button
                id="btn-preset-reset"
                type="button"
                class="btn btn-ghost btn-toolbar-action"
                ${!selectedDef || controller.isBusy ? 'disabled' : ''}
                title="Скинути інтенсивність та опції поточного пресета до стандартних"
              >
                Reset
              </button>
              <button
                id="btn-preset-apply"
                type="button"
                class="btn btn-process-primary btn-toolbar-action"
                ${!controller.canApplyPreset ? 'disabled' : ''}
                title="Застосувати пресет і створити нову версію"
              >
                Apply
              </button>
            </div>
          </div>
          <div class="presets-catalog" role="listbox" aria-label="Каталог пресетів">
            ${chipsHtml}
          </div>
          <div class="preset-controls-row">
            ${
              selectedDef
                ? `
                  <label class="preset-slider-control">
                    <span class="field-label">Intensity</span>
                    <input
                      id="input-preset-intensity"
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value="${controller.presetIntensity}"
                      aria-label="Інтенсивність пресета"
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

      document.getElementById('btn-preset-reset')?.addEventListener('click', () => {
        controller.resetPresetOptions();
      });

      document.getElementById('btn-preset-apply')?.addEventListener('click', async () => {
        try {
          await controller.processCurrent();
        } catch (err: any) {
          showToast(err?.message || String(err), true);
        }
      });
      return;
    }

    // resize: mutually exclusive [Keep aspect, Custom] + inline W × H inputs
    const keepActive = controller.resizeMode === 'keep_aspect';
    const customActive = controller.resizeMode === 'custom';
    toolOptionsEl.innerHTML = `
      <span class="field-label">Resize (${escapeHtml(srcHint)})</span>
      <div class="option-row resize-options-row">
        <div class="btn-group resize-presets" role="group" aria-label="Режими зміни розміру">
          <button
            type="button"
            class="btn btn-ghost btn-preset ${keepActive ? 'active' : ''}"
            data-resize-mode="keep_aspect"
            title="Keep aspect · Пропорційна зміна розміру без спотворення"
            aria-label="Keep aspect"
            aria-pressed="${keepActive ? 'true' : 'false'}"
          >
            ${SVG_KEEP_ASPECT}
            <span>Keep aspect</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-preset ${customActive ? 'active' : ''}"
            data-resize-mode="custom"
            title="Custom · Довільна ширина та висота (можливе розтягування)"
            aria-label="Custom"
            aria-pressed="${customActive ? 'true' : 'false'}"
          >
            ${SVG_CUSTOM_CROP}
            <span>Custom</span>
          </button>
        </div>
        <div class="resize-dims-group">
          <input id="input-resize-w" class="glass-input num" type="number" min="1" placeholder="W" value="${escapeHtml(controller.resizeWidth)}" aria-label="Ширина у пікселях" />
          <span class="muted-meta">×</span>
          <input id="input-resize-h" class="glass-input num" type="number" min="1" placeholder="H" value="${escapeHtml(controller.resizeHeight)}" aria-label="Висота у пікселях" />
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
          ? 'Keep aspect'
          : controller.cropAspectPreset ?? 'Custom';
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

  let lastRenderedMaskAlphaRef: Uint8Array | null | undefined = undefined;

  const hideMaskCursorPreview = (): void => {
    maskCursorPreview.hidden = true;
  };

  const updateMaskCursorPreview = (clientX: number, clientY: number): void => {
    const active = controller.activeFile;
    if (
      !active ||
      !controller.isMaskEnabled(active.filename) ||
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
    const enabled = Boolean(
      active &&
        controller.isMaskEnabled(active.filename) &&
        currentNaturalWidth > 0 &&
        currentNaturalHeight > 0
    );
    const paintReady = enabled && !spaceKeyDown;
    viewer.classList.toggle('is-mask-active', paintReady);
    viewer.classList.toggle('is-mask-rect', paintReady && controller.maskShape === 'rect');

    if (!enabled || !active) {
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
        <div class="cascade-stage" aria-label="Каскад вибраних зображень">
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
                        ? `<span class="status-check" title="Оброблено" aria-label="Оброблено">${SVG_CHECKMARK}</span>`
                        : '<span class="muted-meta">Оригінал</span>'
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
          <h2>AI Photo Studio Ready</h2>
          <p>Перетягніть зображення в ліву панель або натисніть «+», щоб почати локальну обробку.</p>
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
      const loadingKey = `loading|${active.filename}`;
      if (lastCanvasRenderKey === loadingKey) return;
      lastCanvasRenderKey = loadingKey;
      canvasContent.innerHTML = `<div class="muted-meta">Завантаження прев'ю ${escapeHtml(active.filename)}...</div>`;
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
          ev.button === 1 || spaceKeyDown || !currentActive || !controller.isMaskEnabled(currentActive.filename);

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
      btnSelectCycle.title = 'Вибрати файли (Select)';
      btnSelectCycle.setAttribute('aria-label', 'Вибрати файли');
    } else if (selLabel === 'Select All') {
      btnSelectCycle.innerHTML = SVG_SELECT_ALL;
      btnSelectCycle.title = 'Вибрати всі (Select All)';
      btnSelectCycle.setAttribute('aria-label', 'Вибрати всі');
    } else {
      btnSelectCycle.innerHTML = SVG_RESET_SEL;
      btnSelectCycle.title = 'Скинути виділення (Reset)';
      btnSelectCycle.setAttribute('aria-label', 'Скинути виділення');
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
                    ? `<span class="status-check" title="Є оброблені версії" aria-label="Є оброблені версії">${SVG_CHECKMARK}</span>`
                    : ''
                }
                ${renderExtensionBadge(activeExt, 'ext-badge-thumb')}
                <button type="button" class="version-badge" data-versions-for="${escapeHtml(file.filename)}" title="Версії файлу (${versionCount})">${versionCount}</button>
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
              <button type="button" class="version-badge" data-versions-for="${escapeHtml(file.filename)}" title="Версії файлу (${versionCount})">${versionCount}</button>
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
                  ? `<span class="status-check" title="Є оброблені версії" aria-label="Є оброблені версії">${SVG_CHECKMARK}</span>`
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

    emptyDropHint.classList.toggle('compact', controller.files.length > 0);
    workspaceSummary.textContent = `${controller.files.length} файл(ів) · ${controller.processedCount} оброблено`;

    studioToolbar.classList.toggle(
      'is-expanded-options',
      controller.tool === 'color_correction' || controller.tool === 'presets'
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
      btnApplyFormat.title = 'Оберіть файл для конвертації формату';
    } else if (controller.outputFormat === 'auto') {
      btnApplyFormat.title =
        'Оберіть цільовий формат (.PNG, .JPG, .WEBP, .AVIF, .TIFF, .GIF, .ICO, .BMP, .HEIC, .HEIF) замість AUTO, щоб зберегти нову версію';
    } else if (
      controller.getActiveVersionFormat(controller.activeFile) === controller.outputFormat
    ) {
      btnApplyFormat.title = `Поточна активна версія вже у форматі .${controller.outputFormat.toUpperCase()}`;
    } else {
      btnApplyFormat.title = `Зберегти поточну версію у форматі .${controller.outputFormat.toUpperCase()} як нову версію`;
    }
    const unsupportedActive = controller.getUnsupportedToolFormatInfo();
    const maskGuidanceActive = controller.getToolMaskGuidanceInfo();
    const neutralColorActive =
      controller.tool === 'color_correction' && !controller.hasColorAdjustments();
    const noPresetSelected = controller.tool === 'presets' && !controller.selectedPresetId;
    btnProcess.disabled = !controller.canProcessCurrent;
    btnProcess.title = unsupportedActive
      ? `Спочатку конвертуйте файл із .${unsupportedActive.activeFormat.toUpperCase()} у підтримуваний формат`
      : maskGuidanceActive.status === 'required_missing'
        ? 'Спочатку увімкніть тул Mask та замалюйте область для Magic Eraser'
        : neutralColorActive
          ? 'Змініть хоча б один повзунок корекції кольору, щоб створити нову версію'
          : noPresetSelected
            ? 'Спочатку оберіть пресет для застосування'
            : 'Обробити поточний файл (Process)';
    btnProcessAll.disabled = !controller.canProcessAll;
    const unsupportedSelected = controller.selectedFiles
      .map((f) => controller.getUnsupportedToolFormatInfo(controller.tool, f))
      .find((info) => info !== null);
    const missingMaskSelected =
      controller.tool === 'magic_eraser'
        ? controller.selectedFiles.find((f) => !controller.isMaskActiveAndNonEmpty(f.filename)) ?? null
        : null;
    btnProcessAll.title = unsupportedSelected
      ? `Серед вибраних файлів є несумісний формат (.${unsupportedSelected.activeFormat.toUpperCase()}). Спочатку конвертуйте його`
      : missingMaskSelected
        ? `Файл ${missingMaskSelected.filename} потребує активної непорожньої маски для Magic Eraser`
        : neutralColorActive
          ? 'Змініть хоча б один повзунок корекції кольору для пакетного застосування'
          : noPresetSelected
            ? 'Спочатку оберіть пресет для пакетного застосування'
            : 'Обробити всі вибрані файли (Process All)';
    btnUndo.disabled = !controller.canUndoAction;
    btnDownloadAll.disabled = !controller.canDownloadAll;
    btnRestoreAll.disabled = !controller.canRestoreAll;
    btnOpenFolder.disabled = !controller.isWorkerRunning;

    if (controller.isProcessing && controller.progress) {
      progressOverlay.hidden = false;
      progressTitle.textContent = `Обробка (${controller.progress.index + 1}/${controller.progress.total}): ${controller.progress.filename}`;
      progressPercent.textContent = `${Math.round(controller.progress.percent)}%`;
      progressBar.style.width = `${Math.min(100, Math.max(0, controller.progress.percent))}%`;
      progressSub.textContent = `Етап: ${controller.progress.stage}`;
    } else {
      progressOverlay.hidden = true;
    }

    const activeVerId = controller.activeFile?.active_version_id;
    const activeVerLabel = activeVerId
      ? activeVerId === 'original'
        ? 'Оригінал'
        : activeVerId
      : null;
    statusLine.textContent = controller.activeFile
      ? `Активний: ${controller.activeFile.filename}${activeVerLabel ? ` [${activeVerLabel}]` : ''} · ${controller.processedCount}/${controller.files.length} у output/`
      : 'Додайте зображення у Project Folder';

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
    const maskEnabled = controller.isMaskEnabled();
    const hasContent = controller.hasMaskContent();
    const controlsDisabled = !hasFile || controller.isBusy;

    btnMaskToggle.disabled = controlsDisabled;
    btnMaskToggle.classList.toggle('active', maskEnabled);
    btnMaskToggle.setAttribute('aria-pressed', maskEnabled ? 'true' : 'false');

    btnMaskClear.disabled = !hasFile || !hasContent || controller.isBusy;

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
    btnLoupeToggle.disabled = controlsDisabled;

    loupeMagLabel.textContent = `${controller.loupeMagnification}x`;
    btnLoupeToggle.title = `Подвійна лупа ${controller.loupeMagnification}x`;
    loupeMagGroup.querySelectorAll<HTMLButtonElement>('[data-loupe-mag]').forEach((btn) => {
      const magVal = Number(btn.dataset.loupeMag);
      const isAct = magVal === controller.loupeMagnification;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      btn.disabled = controlsDisabled;
    });

    const isLoupeOn = canUse && controller.loupeEnabled;
    btnLoupeToggle.classList.toggle('active', isLoupeOn);
    btnLoupeToggle.setAttribute('aria-pressed', isLoupeOn ? 'true' : 'false');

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
    if ((ev.target as HTMLElement).closest('.file-item')) return;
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

  // View mode & Selection mode toggles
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
  btnLoupeToggle.addEventListener('click', () => {
    controller.toggleLoupe();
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
  btnMaskToggle.addEventListener('click', () => {
    controller.toggleMask();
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

  // Process, Undo & Open Folder buttons (Control Strip)
  btnProcess.addEventListener('click', async () => {
    try {
      await controller.processCurrent();
      if (openVersionFilename) {
        void controller.loadVersionThumbnails(openVersionFilename, true);
      }
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
  });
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
  btnUndo.addEventListener('click', async () => {
    try {
      await controller.undoLastAction();
      if (openVersionFilename) {
        void controller.loadVersionThumbnails(openVersionFilename, true);
      }
    } catch (err: any) {
      showToast(err?.message || String(err), true);
    }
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
      showToast(`Завантажено ZIP-архів (${fileCount} файл(ів)).`);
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

  // Connect to JetPack Daemon (SDK JetPackControlBar handles standard status)
  const startConnection = async (): Promise<void> => {
    connectionBanner.hidden = true;
    connectionBanner.className = 'connection-banner glass-panel';
    connectionBanner.innerHTML = '';
    render();

    try {
      appClient = await connectStudioClient({
        isProcessing: () => controller.isProcessing,
        onPairingUri: (uri) => {
          connectionBanner.hidden = false;
          connectionBanner.className = 'connection-banner glass-panel';
          connectionBanner.innerHTML = `
            <div>
              <strong>Підтвердьте підключення браузера у JetPack</strong>
              <div class="muted-meta">Натисніть кнопку нижче або підтвердіть запит у вікні JetPack.</div>
            </div>
            <a class="btn btn-primary" href="${escapeHtml(uri)}">Authorize Browser</a>
          `;
        },
        onProgress: () => {
          connectionBanner.hidden = true;
        },
        onAfterStop: () => {
          controller.setClient(null);
          showToast('Воркер AI Photo Studio зупинено.');
        },
      });

      connectionBanner.hidden = true;
      connectionBanner.innerHTML = '';
      controller.setClient(appClient);
      await controller.refreshFiles();
    } catch (err: any) {
      const msg = err?.message || String(err);
      connectionBanner.hidden = false;
      connectionBanner.className = 'connection-banner glass-panel error';
      connectionBanner.innerHTML = `
        <div>
          <strong>Не вдалося підключитися до JetPack</strong>
          <div class="muted-meta">${escapeHtml(msg)}</div>
        </div>
        <button id="btn-retry-connect" class="btn btn-primary" type="button">Повторити</button>
      `;
      document.getElementById('btn-retry-connect')?.addEventListener('click', () => {
        void startConnection();
      });
      showToast(msg, true);
    }
  };

  void startConnection();
}

bootstrapStudioApp();
