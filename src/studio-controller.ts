import type { JetPackAppClient } from '@jetpack-desktop/client';
import {
  decodeEnvelope,
  isSupportedImageFilename,
  sliceToUint8Array,
  uint8ArrayToBlob,
} from './codec.js';
import {
  clampColorAdjustment,
  createDefaultColorAdjustments,
  createDefaultPresetOptions,
  getPresetDefinition,
  hasAnyColorAdjustments,
  normalizePresetOptions,
  type ColorCorrectionAdjustments,
  type ColorCorrectionKey,
  type PresetId,
} from './color-engine.js';
import type {
  JetPackOpcodeMap,
  StudioCancelResult,
  StudioDeleteVersionResult,
  StudioDeviceDiagnostics,
  StudioDownloadZipResult,
  StudioFileEntry,
  StudioGenerateResult,
  StudioGetImageResult,
  StudioGetVersionThumbnailsResult,
  StudioListFilesResult,
  StudioOpenFolderResult,
  StudioProcessMeta,
  StudioProcessParams,
  StudioProcessProgress,
  StudioProcessResult,
  StudioRestoreResult,
  StudioSelectVersionResult,
  StudioStatusResult,
  StudioUndoResult,
  StudioUploadResult,
} from './jetpack-env.js';

export type StudioTool =
  | 'generate_image'
  | 'ai_edit'
  | 'image_extend'
  | 'upscale'
  | 'enhance'
  | 'remove_bg'
  | 'blur_bg'
  | 'crop'
  | 'resize'
  | 'magic_eraser'
  | 'watermark_remover'
  | 'color_correction'
  | 'presets';

export type GenerativeGenerateModelId = 'sd_turbo' | 'sd_15';
export type GenerativeInpaintModelId = 'sd_15_inpaint' | 'dreamshaper_8_inpaint';
export type ExtendDirection = 'left' | 'right' | 'up' | 'down';

export interface GenerativeModelOption<TId extends string = string> {
  id: TId;
  label: string;
  description: string;
  repoId: string;
}

export const GENERATE_MODELS: ReadonlyArray<GenerativeModelOption<GenerativeGenerateModelId>> = [
  {
    id: 'sd_turbo',
    label: 'SD-Turbo (Fast · 4 steps)',
    description: 'Fast 4-step single-stage diffusion generation',
    repoId: 'stabilityai/sd-turbo',
  },
  {
    id: 'sd_15',
    label: 'Stable Diffusion v1.5 (Detailed · 24 steps)',
    description: 'Detailed 24-step classifier-free generation',
    repoId: 'sd-legacy/stable-diffusion-v1-5',
  },
];

export const INPAINT_GEN_MODELS: ReadonlyArray<GenerativeModelOption<GenerativeInpaintModelId>> = [
  {
    id: 'sd_15_inpaint',
    label: 'SD 1.5 Inpainting',
    description: 'Balanced prompt-guided inpainting and outpainting',
    repoId: 'sd-legacy/stable-diffusion-inpainting',
  },
  {
    id: 'dreamshaper_8_inpaint',
    label: 'DreamShaper 8 Inpainting',
    description: 'Artistic & photorealistic inpainting and outpainting',
    repoId: 'Lykon/dreamshaper-8-inpainting',
  },
];

export const EXTEND_DIRECTIONS: ReadonlyArray<ExtendDirection> = ['left', 'right', 'up', 'down'];
export const GEN_MIN_DIM = 64;
export const GEN_MAX_DIM = 4096;
export const EXTEND_MIN_PX = 16;
export const EXTEND_MAX_PX = 2048;

export type SecondaryPanelTab = 'file_type' | 'loupe' | 'mask';
export type LoupeMagnification = 2 | 4 | 8;
export type MaskBrushShape = 'circle' | 'square' | 'rect';

export const SECONDARY_TAB_CONFIG: Record<SecondaryPanelTab, { toggleMode: boolean }> = {
  file_type: { toggleMode: false },
  loupe: { toggleMode: true },
  mask: { toggleMode: true },
};

export function isMaskAwareTool(tool: StudioTool | StudioProcessMeta['tool']): boolean {
  return tool === 'magic_eraser' || tool === 'watermark_remover' || tool === 'ai_edit';
}

export interface StudioFileMaskState {
  enabled: boolean;
  hidden: boolean;
  hasContent: boolean;
  width: number;
  height: number;
  alphaBuffer: Uint8Array | null;
  maskPngBytes: Uint8Array | null;
}

export interface ToolMaskGuidanceInfo {
  status: 'required_missing' | 'active' | 'auto' | 'none';
  enabled: boolean;
  hidden?: boolean;
  hasContent: boolean;
}

export type StudioOutputFormat =
  | 'auto'
  | 'png'
  | 'jpg'
  | 'webp'
  | 'avif'
  | 'tiff'
  | 'gif'
  | 'ico'
  | 'bmp'
  | 'heic'
  | 'heif';

export const ALL_OUTPUT_FORMATS: ReadonlyArray<Exclude<StudioOutputFormat, 'auto'>> = [
  'png',
  'jpg',
  'webp',
  'avif',
  'tiff',
  'gif',
  'ico',
  'bmp',
  'heic',
  'heif',
] as const;

export interface UnsupportedToolFormatInfo {
  tool: StudioTool;
  activeFormat: string;
  supportedFormats: string[];
}

export function normalizeImageFormat(rawExtOrFilename: string | null | undefined): string {
  const raw = (rawExtOrFilename ?? '').trim().toLowerCase();
  if (!raw) return '';
  const clean = raw.includes('.') ? raw.slice(raw.lastIndexOf('.') + 1) : raw;
  if (clean === 'jpeg') return 'jpg';
  if (clean === 'tif') return 'tiff';
  return clean;
}
export type SelectionButtonLabel = 'Select' | 'Select All' | 'Reset';
export type ProjectViewMode = 'list' | 'grid';
export type CanvasZoomMode = 'auto' | 'manual';
export type CropAspectPresetId = '1:1' | '4:5' | '9:16' | '16:9' | '4:3' | '3:2';
export type ResizeAspectPresetId = CropAspectPresetId;
export type CropMode = 'keep_aspect' | CropAspectPresetId | 'custom';
export type ResizeMode = 'keep_aspect' | 'custom';

export interface NormalizedCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function clampCropRect(rect: NormalizedCropRect): NormalizedCropRect {
  const w = Math.max(0.0001, Math.min(1, Number.isFinite(rect.w) ? rect.w : 1));
  const h = Math.max(0.0001, Math.min(1, Number.isFinite(rect.h) ? rect.h : 1));
  const x = Math.max(0, Math.min(1 - w, Number.isFinite(rect.x) ? rect.x : 0));
  const y = Math.max(0, Math.min(1 - h, Number.isFinite(rect.y) ? rect.y : 0));
  return { x, y, w, h };
}

export function computeCenteredCropRect(
  srcWidth: number,
  srcHeight: number,
  targetWidth: number,
  targetHeight: number
): NormalizedCropRect {
  if (srcWidth <= 0 || srcHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const srcRatio = srcWidth / srcHeight;
  const targetRatio = targetWidth / targetHeight;
  if (Math.abs(srcRatio - targetRatio) < 0.001) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  if (srcRatio > targetRatio) {
    const w = Math.min(1, targetRatio / srcRatio);
    return clampCropRect({
      x: (1 - w) / 2,
      y: 0,
      w,
      h: 1,
    });
  }
  const h = Math.min(1, srcRatio / targetRatio);
  return clampCropRect({
    x: 0,
    y: (1 - h) / 2,
    w: 1,
    h,
  });
}

export interface CropAspectPreset {
  id: CropAspectPresetId;
  label: string;
  width: number;
  height: number;
  description: string;
}

export const CROP_ASPECT_PRESETS: ReadonlyArray<CropAspectPreset> = [
  {
    id: '1:1',
    label: '1:1',
    width: 1080,
    height: 1080,
    description: '1:1 · Square (Instagram Post)',
  },
  {
    id: '4:5',
    label: '4:5',
    width: 1080,
    height: 1350,
    description: '4:5 · Portrait (Instagram Feed)',
  },
  {
    id: '9:16',
    label: '9:16',
    width: 1080,
    height: 1920,
    description: '9:16 · Stories / Reels / TikTok',
  },
  {
    id: '16:9',
    label: '16:9',
    width: 1920,
    height: 1080,
    description: '16:9 · Widescreen / YouTube',
  },
  {
    id: '4:3',
    label: '4:3',
    width: 1440,
    height: 1080,
    description: '4:3 · Standard',
  },
  {
    id: '3:2',
    label: '3:2',
    width: 1500,
    height: 1000,
    description: '3:2 · Classic photo',
  },
];

export const RESIZE_ASPECT_PRESETS = CROP_ASPECT_PRESETS;

export function computeMaxCropPixelDimensions(
  srcWidth: number,
  srcHeight: number,
  mode: CropMode
): { width: number; height: number } {
  const sw = Math.max(1, Math.round(srcWidth));
  const sh = Math.max(1, Math.round(srcHeight));
  if (mode === 'keep_aspect' || mode === 'custom') {
    return { width: sw, height: sh };
  }
  const preset = CROP_ASPECT_PRESETS.find((p) => p.id === mode);
  if (!preset) {
    return { width: sw, height: sh };
  }
  const targetRatio = preset.width / preset.height;
  const srcRatio = sw / sh;
  if (Math.abs(srcRatio - targetRatio) < 0.0005) {
    return { width: sw, height: sh };
  }
  if (srcRatio > targetRatio) {
    return {
      width: Math.max(1, Math.min(sw, Math.round(sh * targetRatio))),
      height: sh,
    };
  }
  return {
    width: sw,
    height: Math.max(1, Math.min(sh, Math.round(sw / targetRatio))),
  };
}

export const MIN_CANVAS_ZOOM = 0.1;
export const MAX_CANVAS_ZOOM = 8.0;

export function clampCanvasZoom(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, scale));
}

export function computeFitCanvasScale(
  naturalWidth: number,
  naturalHeight: number,
  availableWidth: number,
  availableHeight: number
): number {
  if (
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    availableWidth <= 0 ||
    availableHeight <= 0
  ) {
    return 1;
  }
  return clampCanvasZoom(Math.min(availableWidth / naturalWidth, availableHeight / naturalHeight));
}

export function computeInitialCanvasScale(
  naturalWidth: number,
  naturalHeight: number,
  availableWidth: number,
  availableHeight: number
): number {
  if (
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    availableWidth <= 0 ||
    availableHeight <= 0
  ) {
    return 1;
  }
  if (naturalWidth <= availableWidth && naturalHeight <= availableHeight) {
    return 1;
  }
  return computeFitCanvasScale(naturalWidth, naturalHeight, availableWidth, availableHeight);
}

export interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NormalizedVisibleWindow {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
}

export interface ZoomFocalAnchor {
  imageX: number;
  imageY: number;
  viewportX: number;
  viewportY: number;
}

export interface ViewfinderImageState {
  variant: 'output' | 'original';
  imageUrl: string;
  naturalWidth: number;
  naturalHeight: number;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function computeNormalizedVisibleWindow(
  viewportVisibleRect: RectBox,
  contentRect: RectBox
): NormalizedVisibleWindow {
  if (
    viewportVisibleRect.width <= 0 ||
    viewportVisibleRect.height <= 0 ||
    contentRect.width <= 0 ||
    contentRect.height <= 0
  ) {
    return { x0: 0, y0: 0, x1: 1, y1: 1, width: 1, height: 1 };
  }

  const x0 = clampUnit((viewportVisibleRect.left - contentRect.left) / contentRect.width);
  const x1Raw = clampUnit(
    (viewportVisibleRect.left + viewportVisibleRect.width - contentRect.left) / contentRect.width
  );
  const y0 = clampUnit((viewportVisibleRect.top - contentRect.top) / contentRect.height);
  const y1Raw = clampUnit(
    (viewportVisibleRect.top + viewportVisibleRect.height - contentRect.top) / contentRect.height
  );

  const x1 = Math.max(x0, x1Raw);
  const y1 = Math.max(y0, y1Raw);

  return {
    x0,
    y0,
    x1,
    y1,
    width: x1 - x0,
    height: y1 - y0,
  };
}

export function computeContainedImageRect(
  boxWidth: number,
  boxHeight: number,
  naturalWidth: number,
  naturalHeight: number
): RectBox {
  if (boxWidth <= 0 || boxHeight <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return { left: 0, top: 0, width: boxWidth, height: boxHeight };
  }
  const scale = Math.min(boxWidth / naturalWidth, boxHeight / naturalHeight);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return {
    left: (boxWidth - width) / 2,
    top: (boxHeight - height) / 2,
    width,
    height,
  };
}

export function computeMinimapViewportRect(
  visibleWindow: NormalizedVisibleWindow,
  minimapImageRectInContainer: RectBox,
  minDisplaySize = 10
): RectBox {
  const imgW = Math.max(0, minimapImageRectInContainer.width);
  const imgH = Math.max(0, minimapImageRectInContainer.height);
  if (imgW <= 0 || imgH <= 0) {
    return {
      left: minimapImageRectInContainer.left,
      top: minimapImageRectInContainer.top,
      width: 0,
      height: 0,
    };
  }

  const rawLeft = clampUnit(visibleWindow.x0) * imgW;
  const rawTop = clampUnit(visibleWindow.y0) * imgH;
  const rawW = clampUnit(visibleWindow.width) * imgW;
  const rawH = clampUnit(visibleWindow.height) * imgH;

  const dispW = Math.min(imgW, Math.max(minDisplaySize, rawW));
  const dispH = Math.min(imgH, Math.max(minDisplaySize, rawH));

  const centerX = rawLeft + rawW / 2;
  const centerY = rawTop + rawH / 2;

  const clampedLeft = Math.max(0, Math.min(imgW - dispW, centerX - dispW / 2));
  const clampedTop = Math.max(0, Math.min(imgH - dispH, centerY - dispH / 2));

  return {
    left: minimapImageRectInContainer.left + clampedLeft,
    top: minimapImageRectInContainer.top + clampedTop,
    width: dispW,
    height: dispH,
  };
}

export function computeMinimapPanScroll(params: {
  pointerXInImage: number;
  pointerYInImage: number;
  minimapImageWidth: number;
  minimapImageHeight: number;
  contentWidth: number;
  contentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): { scrollLeft: number; scrollTop: number } {
  const {
    pointerXInImage,
    pointerYInImage,
    minimapImageWidth,
    minimapImageHeight,
    contentWidth,
    contentHeight,
    viewportWidth,
    viewportHeight,
  } = params;

  const relX = minimapImageWidth > 0 ? clampUnit(pointerXInImage / minimapImageWidth) : 0.5;
  const relY = minimapImageHeight > 0 ? clampUnit(pointerYInImage / minimapImageHeight) : 0.5;
  const maxScrollLeft = Math.max(0, contentWidth - viewportWidth);
  const maxScrollTop = Math.max(0, contentHeight - viewportHeight);

  return {
    scrollLeft: Math.max(0, Math.min(maxScrollLeft, relX * contentWidth - viewportWidth / 2)),
    scrollTop: Math.max(0, Math.min(maxScrollTop, relY * contentHeight - viewportHeight / 2)),
  };
}

export function computeAnchoredZoomScroll(params: {
  anchor: ZoomFocalAnchor;
  newContentWidth: number;
  newContentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): { scrollLeft: number; scrollTop: number } {
  const { anchor, newContentWidth, newContentHeight, viewportWidth, viewportHeight } = params;
  const maxScrollLeft = Math.max(0, newContentWidth - viewportWidth);
  const maxScrollTop = Math.max(0, newContentHeight - viewportHeight);

  return {
    scrollLeft: Math.max(
      0,
      Math.min(maxScrollLeft, clampUnit(anchor.imageX) * newContentWidth - clampUnit(anchor.viewportX) * viewportWidth)
    ),
    scrollTop: Math.max(
      0,
      Math.min(maxScrollTop, clampUnit(anchor.imageY) * newContentHeight - clampUnit(anchor.viewportY) * viewportHeight)
    ),
  };
}

export function resolveViewfinderImageState(
  file:
    | Pick<StudioFileEntry, 'width' | 'height' | 'is_processed' | 'output_width' | 'output_height'>
    | null
    | undefined,
  preview: Pick<StudioPreviewUrls, 'originalUrl' | 'outputUrl'> | null | undefined
): ViewfinderImageState | null {
  if (!file || !preview) return null;
  if (file.is_processed && preview.outputUrl) {
    return {
      variant: 'output',
      imageUrl: preview.outputUrl,
      naturalWidth: Math.max(1, file.output_width ?? file.width),
      naturalHeight: Math.max(1, file.output_height ?? file.height),
    };
  }
  if (!preview.originalUrl) return null;
  return {
    variant: 'original',
    imageUrl: preview.originalUrl,
    naturalWidth: Math.max(1, file.width),
    naturalHeight: Math.max(1, file.height),
  };
}

export interface DualLoupeVersionSize {
  naturalWidth: number;
  naturalHeight: number;
}

export interface DualLoupePaneLayout {
  imageWidth: number;
  imageHeight: number;
  translateX: number;
  translateY: number;
}

export interface DualLoupeLayout {
  normX: number;
  normY: number;
  overlayLeft: number;
  overlayTop: number;
  overlayWidth: number;
  overlayHeight: number;
  prev: DualLoupePaneLayout;
  next: DualLoupePaneLayout;
}

export const LOUPE_MAGNIFICATION = 2;

export function resolveDefaultLoupeVersions(
  file:
    | Pick<StudioFileEntry, 'active_version_id' | 'is_processed'>
    | null
    | undefined,
  versions: ReadonlyArray<Pick<StudioFileVersion, 'id' | 'isActiveWork'>>
): { prevVersionId: string | null; nextVersionId: string | null } {
  if (!file || versions.length < 2) {
    return { prevVersionId: null, nextVersionId: null };
  }

  let activeIdx = -1;
  if (file.active_version_id) {
    activeIdx = versions.findIndex((v) => v.id === file.active_version_id);
  }
  if (activeIdx < 0) {
    activeIdx = versions.findIndex((v) => v.isActiveWork);
  }
  if (activeIdx < 0) {
    activeIdx = file.is_processed ? versions.length - 1 : 0;
  }

  if (activeIdx > 0) {
    return {
      prevVersionId: versions[activeIdx - 1].id,
      nextVersionId: versions[activeIdx].id,
    };
  }

  return {
    prevVersionId: versions[0].id,
    nextVersionId: versions[versions.length - 1].id,
  };
}

export function computeDualLoupeLayout(params: {
  pointerClientX: number;
  pointerClientY: number;
  frameRect: RectBox;
  stageRect: RectBox;
  prevSize: DualLoupeVersionSize;
  nextSize: DualLoupeVersionSize;
  lensSize?: number;
  overlayWidth?: number;
  overlayHeight?: number;
  magnification?: number;
  cursorOffset?: number;
  stagePadding?: number;
}): DualLoupeLayout {
  const {
    pointerClientX,
    pointerClientY,
    frameRect,
    stageRect,
    prevSize,
    nextSize,
    lensSize = 160,
    overlayWidth = 346,
    overlayHeight = 198,
    magnification = LOUPE_MAGNIFICATION,
    cursorOffset = 18,
    stagePadding = 10,
  } = params;

  const frameW = Math.max(1, frameRect.width);
  const frameH = Math.max(1, frameRect.height);
  const normX = clampUnit((pointerClientX - frameRect.left) / frameW);
  const normY = clampUnit((pointerClientY - frameRect.top) / frameH);

  const computePane = (size: DualLoupeVersionSize): DualLoupePaneLayout => {
    const natW = size.naturalWidth > 0 ? size.naturalWidth : frameW;
    const natH = size.naturalHeight > 0 ? size.naturalHeight : frameH;
    const contained = computeContainedImageRect(frameW, frameH, natW, natH);
    const imageWidth = Math.max(1, contained.width * magnification);
    const imageHeight = Math.max(1, contained.height * magnification);
    return {
      imageWidth,
      imageHeight,
      translateX: lensSize / 2 - normX * imageWidth,
      translateY: lensSize / 2 - normY * imageHeight,
    };
  };

  const relX = pointerClientX - stageRect.left;
  const relY = pointerClientY - stageRect.top;

  let rawLeft = relX + cursorOffset;
  if (rawLeft + overlayWidth > stageRect.width - stagePadding) {
    rawLeft = relX - cursorOffset - overlayWidth;
  }

  let rawTop = relY + cursorOffset;
  if (rawTop + overlayHeight > stageRect.height - stagePadding) {
    rawTop = relY - cursorOffset - overlayHeight;
  }

  const maxLeft = Math.max(stagePadding, stageRect.width - overlayWidth - stagePadding);
  const maxTop = Math.max(stagePadding, stageRect.height - overlayHeight - stagePadding);

  return {
    normX,
    normY,
    overlayLeft: Math.max(stagePadding, Math.min(maxLeft, rawLeft)),
    overlayTop: Math.max(stagePadding, Math.min(maxTop, rawTop)),
    overlayWidth,
    overlayHeight,
    prev: computePane(prevSize),
    next: computePane(nextSize),
  };
}

export interface StudioFileVersion {
  id: string;
  variant: 'original' | 'output';
  label: string;
  filename: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: string;
  dpiX: number | null;
  dpiY: number | null;
  colorMode: string | null;
  isOriginal: boolean;
  isActiveWork: boolean;
  canDelete: boolean;
}

export interface StudioFileView extends StudioFileEntry {
  thumbUrl: string | null;
}

export interface StudioPreviewUrls {
  filename: string;
  isProcessed: boolean;
  originalUrl: string | null;
  outputUrl: string | null;
  outputFilename: string | null;
}

export interface StudioRpcClient {
  request: JetPackAppClient<JetPackOpcodeMap>['request'];
  onStream: JetPackAppClient<JetPackOpcodeMap>['onStream'];
  isConnected(): boolean;
}

const PNG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.byteLength; i += 1) {
    c = PNG_CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32Bytes(data: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < data.byteLength; i += 1) {
    s1 = (s1 + data[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function makePngChunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.byteLength, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  const crc = crc32Bytes(out.subarray(4, 8 + payload.byteLength));
  view.setUint32(8 + payload.byteLength, crc, false);
  return out;
}

export function encodeGrayscalePng(alphaBuffer: Uint8Array, width: number, height: number): Uint8Array {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const rowStride = w + 1;
  const raw = new Uint8Array(rowStride * h);
  for (let y = 0; y < h; y += 1) {
    raw[y * rowStride] = 0; // filter type 0
    const srcStart = y * w;
    const srcEnd = Math.min(alphaBuffer.byteLength, srcStart + w);
    if (srcEnd > srcStart) {
      raw.set(alphaBuffer.subarray(srcStart, srcEnd), y * rowStride + 1);
    }
  }

  // Zlib stream using uncompressed DEFLATE blocks (max 65535 bytes per block)
  const blockCount = Math.max(1, Math.ceil(raw.byteLength / 65535));
  const zlibData = new Uint8Array(2 + raw.byteLength + blockCount * 5 + 4);
  zlibData[0] = 0x78;
  zlibData[1] = 0x01;
  let zOff = 2;
  let rawOff = 0;
  while (rawOff < raw.byteLength || blockCount === 0) {
    const chunkLen = Math.min(65535, raw.byteLength - rawOff);
    const isFinal = rawOff + chunkLen >= raw.byteLength ? 1 : 0;
    zlibData[zOff++] = isFinal;
    zlibData[zOff++] = chunkLen & 0xff;
    zlibData[zOff++] = (chunkLen >>> 8) & 0xff;
    const nlen = (~chunkLen) & 0xffff;
    zlibData[zOff++] = nlen & 0xff;
    zlibData[zOff++] = (nlen >>> 8) & 0xff;
    if (chunkLen > 0) {
      zlibData.set(raw.subarray(rawOff, rawOff + chunkLen), zOff);
      zOff += chunkLen;
      rawOff += chunkLen;
    }
    if (rawOff >= raw.byteLength) break;
  }
  const adler = adler32Bytes(raw);
  const zView = new DataView(zlibData.buffer);
  zView.setUint32(zOff, adler, false);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', zlibData.subarray(0, zOff + 4));
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(
    sig.byteLength + ihdrChunk.byteLength + idatChunk.byteLength + iendChunk.byteLength
  );
  let off = 0;
  png.set(sig, off);
  off += sig.byteLength;
  png.set(ihdrChunk, off);
  off += ihdrChunk.byteLength;
  png.set(idatChunk, off);
  off += idatChunk.byteLength;
  png.set(iendChunk, off);
  return png;
}

export function resampleAlphaMask(
  src: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): Uint8Array {
  const sw = Math.max(1, Math.round(srcWidth));
  const sh = Math.max(1, Math.round(srcHeight));
  const dw = Math.max(1, Math.round(dstWidth));
  const dh = Math.max(1, Math.round(dstHeight));
  const dst = new Uint8Array(dw * dh);
  if (sw === dw && sh === dh && src.byteLength >= sw * sh) {
    dst.set(src.subarray(0, sw * sh));
    return dst;
  }
  for (let y = 0; y < dh; y += 1) {
    const sy = Math.min(sh - 1, Math.floor((y * sh) / dh));
    const srcRow = sy * sw;
    const dstRow = y * dw;
    for (let x = 0; x < dw; x += 1) {
      const sx = Math.min(sw - 1, Math.floor((x * sw) / dw));
      const idx = srcRow + sx;
      dst[dstRow + x] = idx < src.byteLength ? src[idx] : 0;
    }
  }
  return dst;
}

export type StudioControllerMessageKey =
  | 'version.original'
  | 'version.processed'
  | 'error.workerNotConnected'
  | 'error.colorAdjustRequired'
  | 'error.presetSelectRequired'
  | 'error.promptRequired'
  | 'error.aiEditMaskRequired'
  | 'error.extendSizeInvalid'
  | 'error.generateDimsInvalid'
  | 'error.noProcessedOutput'
  | 'error.originalBytesUnavailable'
  | 'error.cannotDeleteOriginal'
  | 'toast.unsupportedUpload'
  | 'toast.uploadedSkipped'
  | 'toast.uploadedAll'
  | 'toast.generated'
  | 'toast.converted'
  | 'toast.processed'
  | 'toast.jobCancelled'
  | 'toast.cpuStartupWarning'
  | 'toast.gpuFallbackTask'
  | 'toast.restoredSingle'
  | 'toast.restoredAll'
  | 'toast.versionDeleted'
  | 'toast.undone'
  | 'toast.undoneNoMatch'
  | 'toast.folderOpened'
  | 'toast.folderCopied'
  | 'toast.folderPath';

export type StudioControllerTranslator = (
  key: StudioControllerMessageKey,
  params?: Record<string, string | number | boolean>
) => string;

const DEFAULT_STUDIO_MESSAGES: Record<StudioControllerMessageKey, string> = {
  'version.original': 'Original',
  'version.processed': 'Processed',
  'error.workerNotConnected': 'Worker is not connected.',
  'error.colorAdjustRequired': 'Adjust at least one color correction slider before applying.',
  'error.presetSelectRequired': 'Select a preset before applying.',
  'error.promptRequired': 'Enter a prompt before continuing.',
  'error.aiEditMaskRequired': 'Paint a mask on the area to edit before applying.',
  'error.extendSizeInvalid': 'Extension size must be between {min} and {max} pixels.',
  'error.generateDimsInvalid': 'Dimensions must be between {min} and {max} pixels.',
  'error.noProcessedOutput': "No processed output available for '{filename}'.",
  'error.originalBytesUnavailable': "Original image bytes unavailable for '{filename}'.",
  'error.cannotDeleteOriginal': 'The base original version cannot be deleted.',
  'toast.unsupportedUpload':
    'Ignored unsupported file types. Use PNG, JPG, WEBP, AVIF, TIFF, GIF, ICO, BMP, HEIC, or HEIF.',
  'toast.uploadedSkipped': 'Uploaded {uploaded} image(s); skipped {skipped} non-image file(s).',
  'toast.uploadedAll': 'Uploaded {uploaded} image(s) to workspace.',
  'toast.generated': "Generated '{filename}' in project folder.",
  'toast.converted': 'Converted {count} image(s) to {format}.',
  'toast.processed': 'Processed {count} image(s) with {tool}.',
  'toast.jobCancelled': 'Processing cancelled.',
  'toast.cpuStartupWarning': 'Running on CPU instead of GPU: {reason}',
  'toast.gpuFallbackTask': 'Task fell back to CPU: {reason}',
  'toast.restoredSingle': "Restored '{filename}' to original.",
  'toast.restoredAll': 'Restored {count} image(s) to original.',
  'toast.versionDeleted': "Deleted version {version} of '{filename}'.",
  'toast.undone': 'Undid action ({tool}): removed {count} file(s).',
  'toast.undoneNoMatch': 'Nothing to reset for {tool}.',
  'toast.folderOpened': 'Opened project folder: {path}',
  'toast.folderCopied':
    'Copied path to clipboard: {path} — press Cmd+Shift+G in Finder and paste (Cmd+V).',
  'toast.folderPath': 'Project folder: {path}',
};

function defaultStudioTranslator(
  key: StudioControllerMessageKey,
  params?: Record<string, string | number | boolean>
): string {
  const template = DEFAULT_STUDIO_MESSAGES[key] ?? key;
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const val = params[name];
    return val === undefined || val === null ? match : String(val);
  });
}

export interface StudioControllerHooks {
  onChange?: () => void;
  onNotify?: (message: string, isError?: boolean) => void;
  t?: StudioControllerTranslator;
  createObjectUrl?: (bytes: Uint8Array, mimeType: string) => string;
  revokeObjectUrl?: (url: string) => void;
  copyToClipboard?: (text: string) => Promise<boolean> | boolean;
  encodeMaskPng?: (alphaBuffer: Uint8Array, width: number, height: number) => Uint8Array;
}

function defaultCreateObjectUrl(bytes: Uint8Array, mimeType: string): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    return URL.createObjectURL(uint8ArrayToBlob(bytes, mimeType));
  }
  return `blob:mock/${mimeType}/${bytes.byteLength}`;
}

function defaultRevokeObjectUrl(url: string): void {
  if (
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

async function defaultCopyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined' && document.body) {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      textarea.remove();
      return Boolean(ok);
    }
  } catch {
    // Ignore clipboard fallback error
  }
  return false;
}

export class StudioController {
  private client: StudioRpcClient | null = null;
  private unsubscribeProgress: (() => void) | null = null;
  private readonly hooks: StudioControllerHooks;
  private readonly translator: StudioControllerTranslator;
  private readonly createObjectUrl: (bytes: Uint8Array, mimeType: string) => string;
  private readonly revokeObjectUrl: (url: string) => void;
  private readonly copyToClipboardHook: (text: string) => Promise<boolean> | boolean;
  private readonly encodeMaskPngHook: (
    alphaBuffer: Uint8Array,
    width: number,
    height: number
  ) => Uint8Array;

  public files: StudioFileView[] = [];
  public workingDir: string = '';
  public accelerator: string = 'cpu';
  public onnxProviders: string[] = ['CPUExecutionProvider'];
  public deviceDiagnostics: StudioDeviceDiagnostics | null = null;
  public lastTaskActualDevice: string | null = null;
  public lastTaskFallbackReason: string | null = null;
  public toolSupportedFormats: Record<string, string[]> = {};
  public activeFilename: string | null = null;
  public selectionMode: 'none' | 'selecting' = 'none';
  public selectedOrder: string[] = [];
  public projectViewMode: ProjectViewMode = 'grid';

  public tool: StudioTool = 'upscale';
  public upscaleScale: 2 | 4 = 2;
  public removeBgMode: 'transparent' | 'color' = 'transparent';
  public removeBgColor: string = '#0a84ff';
  public blurLevel: number = 40;

  public cropMode: CropMode = 'keep_aspect';
  public cropWidth: string = '';
  public cropHeight: string = '';
  public cropAspectPreset: CropAspectPresetId | null = null;
  public cropRect: NormalizedCropRect | null = null;
  public cropCustomMoved: boolean = false;

  public resizeMode: ResizeMode = 'keep_aspect';
  public resizeWidth: string = '1024';
  public resizeHeight: string = '';

  public generateSizeMode: ResizeMode = 'keep_aspect';
  public generateWidth: string = '512';
  public generateHeight: string = '512';
  public generateAspectRatio: number = 1;
  public generateModelId: GenerativeGenerateModelId = 'sd_turbo';
  public generatePrompt: string = '';

  public aiEditModelId: GenerativeInpaintModelId = 'sd_15_inpaint';
  public aiEditPrompt: string = '';

  public extendDirection: ExtendDirection = 'right';
  public extendPx: string = '256';
  public extendModelId: GenerativeInpaintModelId = 'sd_15_inpaint';
  public extendPrompt: string = '';

  public colorAdjustments: ColorCorrectionAdjustments = createDefaultColorAdjustments();
  public selectedPresetId: PresetId | null = null;
  public presetIntensity: number = 100;
  public presetOptionsById: Partial<Record<PresetId, Record<string, number | string>>> = {};
  public presetPreviewActive: boolean = false;

  public activeSecondaryTab: SecondaryPanelTab = 'file_type';
  public outputFormat: StudioOutputFormat = 'auto';

  public isWorkerRunning: boolean = false;
  public workerStopReason: string | null = null;
  public isProjectOpening: boolean = false;
  public isLoadingFiles: boolean = false;
  public hasLoadedInitialFiles: boolean = false;
  public isUploading: boolean = false;
  public isProcessing: boolean = false;
  public activeJobId: string | null = null;
  public isCancelling: boolean = false;
  public canUndo: boolean = false;
  public lastUndoTool: string | null = null;
  public lastUndoFilenames: string[] = [];
  public totalOutputVersions: number = 0;
  public progress: StudioProcessProgress | null = null;
  public canvasZoomMode: CanvasZoomMode = 'auto';
  public canvasZoom: number = 1;
  public loupeEnabled: boolean = false;
  public loupeMagnification: LoupeMagnification = 2;
  public loupePrevVersionId: string | null = null;
  public loupeNextVersionId: string | null = null;
  public maskBrushSize: number = 28;
  public maskShape: MaskBrushShape = 'circle';

  private cancelRequested: boolean = false;
  private lastStartupWarningKey: string | null = null;
  private lastAppliedToolSnapshot = new Map<StudioTool, string>();
  private fileMasks = new Map<string, StudioFileMaskState>();
  private activePreview: StudioPreviewUrls | null = null;
  private previewCache = new Map<string, StudioPreviewUrls>();
  private versionThumbCache = new Map<string, Map<string, string>>();
  private versionImageCache = new Map<string, Map<string, string>>();
  private versionImageLoading = new Set<string>();
  private previewRequestVersion = 0;
  private lastSyncedSourceKey: string = '';
  private lastLoupeDefaultKey: string = '';

  constructor(hooks: StudioControllerHooks = {}) {
    this.hooks = hooks;
    this.translator = hooks.t ?? defaultStudioTranslator;
    this.createObjectUrl = hooks.createObjectUrl ?? defaultCreateObjectUrl;
    this.revokeObjectUrl = hooks.revokeObjectUrl ?? defaultRevokeObjectUrl;
    this.copyToClipboardHook = hooks.copyToClipboard ?? defaultCopyToClipboard;
    this.encodeMaskPngHook = hooks.encodeMaskPng ?? encodeGrayscalePng;
  }

  private tr(
    key: StudioControllerMessageKey,
    params?: Record<string, string | number | boolean>
  ): string {
    return this.translator(key, params);
  }

  private applyDeviceDiagnostics(diag?: StudioDeviceDiagnostics | null): void {
    this.deviceDiagnostics = diag ?? null;
    if (diag && diag.accelerator === 'cpu' && diag.fallback_reason) {
      const warnKey = `${diag.accelerator}|${diag.fallback_reason}`;
      if (this.lastStartupWarningKey !== warnKey) {
        this.lastStartupWarningKey = warnKey;
        this.toast(this.tr('toast.cpuStartupWarning', { reason: diag.fallback_reason }), true);
      }
    } else {
      this.lastStartupWarningKey = null;
    }
  }

  public setProjectOpening(opening: boolean): void {
    const next = Boolean(opening);
    if (this.isProjectOpening === next) return;
    this.isProjectOpening = next;
    this.notify();
  }

  public setLoadingFiles(loading: boolean): void {
    const next = Boolean(loading);
    if (this.isLoadingFiles === next) return;
    this.isLoadingFiles = next;
    this.notify();
  }

  public setClient(client: StudioRpcClient | null): void {
    if (this.unsubscribeProgress) {
      this.unsubscribeProgress();
      this.unsubscribeProgress = null;
    }
    this.client = client;
    this.isWorkerRunning = Boolean(client && client.isConnected());
    this.workerStopReason = null;
    if (client) {
      this.unsubscribeProgress = client.onStream('studio.process.progress', (payload) => {
        try {
          const { meta } = decodeEnvelope<StudioProcessProgress>(payload);
          this.progress = meta;
          if (meta.actual_device !== undefined) {
            this.lastTaskActualDevice = meta.actual_device ?? null;
          }
          if (meta.fallback_reason !== undefined) {
            this.lastTaskFallbackReason = meta.fallback_reason ?? null;
          }
          this.notify();
        } catch {
          // Ignore malformed progress frames
        }
      });
    } else {
      this.isProcessing = false;
      this.isCancelling = false;
      this.cancelRequested = false;
      this.activeJobId = null;
      this.isUploading = false;
      this.isLoadingFiles = false;
      this.canUndo = false;
      this.lastUndoTool = null;
      this.lastUndoFilenames = [];
      this.totalOutputVersions = 0;
      this.toolSupportedFormats = {};
      this.deviceDiagnostics = null;
      this.lastTaskActualDevice = null;
      this.lastTaskFallbackReason = null;
      this.lastStartupWarningKey = null;
      this.progress = null;
    }
    this.notify();
  }

  public setWorkerRunning(running: boolean, reason: string | null = null): void {
    this.isWorkerRunning = Boolean(running);
    this.workerStopReason = running ? null : reason;
    if (!running) {
      this.isProcessing = false;
      this.isCancelling = false;
      this.cancelRequested = false;
      this.activeJobId = null;
      this.isUploading = false;
      this.isLoadingFiles = false;
      this.deviceDiagnostics = null;
      this.lastTaskActualDevice = null;
      this.lastTaskFallbackReason = null;
      this.lastStartupWarningKey = null;
      this.progress = null;
    }
    this.notify();
  }

  public async fetchStatus(): Promise<StudioStatusResult | null> {
    if (!this.client || !this.client.isConnected()) return null;
    const reply = await this.client.request('studio.get_status', null);
    const { meta } = decodeEnvelope<StudioStatusResult>(reply.payload);
    this.workingDir = meta.working_dir;
    this.accelerator = meta.accelerator;
    this.onnxProviders = meta.onnx_providers;
    this.applyDeviceDiagnostics(meta.device_diagnostics);
    this.notify();
    return meta;
  }

  public dispose(): void {
    if (this.unsubscribeProgress) {
      this.unsubscribeProgress();
      this.unsubscribeProgress = null;
    }
    this.revokeAllThumbUrls();
    this.clearVersionThumbCache();
    this.clearVersionImageCache();
    this.clearPreviewCache();
  }

  private notify(): void {
    this.hooks.onChange?.();
  }

  private toast(msg: string, isError: boolean = false): void {
    this.hooks.onNotify?.(msg, isError);
  }

  private revokeAllThumbUrls(): void {
    for (const f of this.files) {
      if (f.thumbUrl) {
        this.revokeObjectUrl(f.thumbUrl);
      }
    }
  }

  private clearVersionThumbCache(filename?: string): void {
    if (!filename) {
      for (const map of this.versionThumbCache.values()) {
        for (const url of map.values()) {
          this.revokeObjectUrl(url);
        }
      }
      this.versionThumbCache.clear();
      return;
    }
    const existing = this.versionThumbCache.get(filename);
    if (existing) {
      for (const url of existing.values()) {
        this.revokeObjectUrl(url);
      }
      this.versionThumbCache.delete(filename);
    }
  }

  private clearVersionImageCache(filename?: string): void {
    if (!filename) {
      for (const map of this.versionImageCache.values()) {
        for (const url of map.values()) {
          this.revokeObjectUrl(url);
        }
      }
      this.versionImageCache.clear();
      this.versionImageLoading.clear();
      return;
    }
    const existing = this.versionImageCache.get(filename);
    if (existing) {
      for (const url of existing.values()) {
        this.revokeObjectUrl(url);
      }
      this.versionImageCache.delete(filename);
    }
    for (const key of Array.from(this.versionImageLoading)) {
      if (key.startsWith(`${filename}|`)) {
        this.versionImageLoading.delete(key);
      }
    }
  }

  private clearPreviewCache(exceptFilename?: string): void {
    for (const [key, preview] of this.previewCache.entries()) {
      if (exceptFilename && key === exceptFilename) continue;
      if (preview.originalUrl) this.revokeObjectUrl(preview.originalUrl);
      if (preview.outputUrl) this.revokeObjectUrl(preview.outputUrl);
      this.previewCache.delete(key);
      this.clearVersionImageCache(key);
    }
    if (!exceptFilename) {
      this.activePreview = null;
      this.clearVersionImageCache();
    }
  }

  private invalidatePreview(filename?: string): void {
    if (!filename) {
      this.clearPreviewCache();
      return;
    }
    const existing = this.previewCache.get(filename);
    if (existing) {
      if (existing.originalUrl) this.revokeObjectUrl(existing.originalUrl);
      if (existing.outputUrl) this.revokeObjectUrl(existing.outputUrl);
      this.previewCache.delete(filename);
    }
    this.clearVersionImageCache(filename);
    if (this.activePreview?.filename === filename) {
      this.activePreview = null;
    }
  }

  // --- Computed State ---

  public get isBusy(): boolean {
    return this.isProcessing || this.isUploading;
  }

  public get shouldShowProjectPreloader(): boolean {
    return this.isProjectOpening || this.isLoadingFiles || this.isUploading;
  }

  public get shouldShowEmptyDropHint(): boolean {
    return (
      this.files.length === 0 &&
      this.hasLoadedInitialFiles &&
      !this.isProjectOpening &&
      !this.isLoadingFiles
    );
  }

  public get canCancelJob(): boolean {
    return this.isProcessing && !this.isCancelling && Boolean(this.activeJobId);
  }

  public get processedCount(): number {
    return this.files.filter((f) => f.has_outputs ?? f.is_processed).length;
  }

  public get activeFile(): StudioFileView | null {
    if (!this.activeFilename) return null;
    return this.files.find((f) => f.filename === this.activeFilename) ?? null;
  }

  public get selectedFiles(): StudioFileView[] {
    if (this.selectionMode !== 'selecting' || this.selectedOrder.length === 0) {
      return [];
    }
    const byName = new Map(this.files.map((f) => [f.filename, f]));
    return this.selectedOrder
      .map((name) => byName.get(name))
      .filter((item): item is StudioFileView => Boolean(item));
  }

  public getSelectionButtonLabel(): SelectionButtonLabel {
    if (this.selectionMode === 'none') {
      return 'Select';
    }
    if (this.files.length > 0 && this.selectedOrder.length < this.files.length) {
      return 'Select All';
    }
    return 'Reset';
  }

  public getUnsupportedToolFormatInfo(
    tool: StudioTool = this.tool,
    file: StudioFileEntry | null = this.activeFile
  ): UnsupportedToolFormatInfo | null {
    if (tool === 'generate_image') return null;
    if (!file) return null;
    const allowed = this.toolSupportedFormats[tool];
    if (!Array.isArray(allowed)) return null;
    const normalizedAllowed = Array.from(
      new Set(allowed.map((fmt) => normalizeImageFormat(fmt)).filter(Boolean))
    );
    const activeFormat = this.getActiveVersionFormat(file);
    if (activeFormat && !normalizedAllowed.includes(activeFormat)) {
      return {
        tool,
        activeFormat,
        supportedFormats: normalizedAllowed,
      };
    }
    return null;
  }

  public getToolMaskGuidanceInfo(
    tool: StudioTool = this.tool,
    file: StudioFileEntry | null = this.activeFile
  ): ToolMaskGuidanceInfo {
    const fname = file?.filename ?? null;
    const enabled = this.isMaskEnabled(fname);
    const hidden = this.isMaskHidden(fname);
    const hasContent = this.hasMaskContent(fname);
    const active = enabled && !hidden && hasContent;
    if (tool === 'magic_eraser' || tool === 'ai_edit') {
      return {
        status: active ? 'active' : 'required_missing',
        enabled,
        hidden,
        hasContent,
      };
    }
    if (tool === 'watermark_remover') {
      return {
        status: active ? 'active' : 'auto',
        enabled,
        hidden,
        hasContent,
      };
    }
    return { status: 'none', enabled, hidden, hasContent };
  }

  public getParsedGenerateDimensions(): { width: number; height: number } | null {
    const rawW = this.generateWidth.trim();
    const rawH = this.generateHeight.trim();
    if (!/^\d+$/.test(rawW) || !/^\d+$/.test(rawH)) return null;
    const w = parseInt(rawW, 10);
    const h = parseInt(rawH, 10);
    if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
    if (w < GEN_MIN_DIM || w > GEN_MAX_DIM || h < GEN_MIN_DIM || h > GEN_MAX_DIM) {
      return null;
    }
    return { width: w, height: h };
  }

  public getParsedExtendPx(): number | null {
    const raw = this.extendPx.trim();
    if (!/^\d+$/.test(raw)) return null;
    const px = parseInt(raw, 10);
    if (!Number.isFinite(px) || px < EXTEND_MIN_PX || px > EXTEND_MAX_PX) {
      return null;
    }
    return px;
  }

  public getExtendTargetDimensions(
    file: StudioFileEntry | null = this.activeFile
  ): {
    origWidth: number;
    origHeight: number;
    width: number;
    height: number;
    extendPx: number;
  } | null {
    if (!file) return null;
    const dims = this.getActiveSourceDimensionsForFile(file.filename);
    if (!dims) return null;
    const px = this.getParsedExtendPx();
    if (px === null) return null;
    const horizontal = this.extendDirection === 'left' || this.extendDirection === 'right';
    return {
      origWidth: dims.width,
      origHeight: dims.height,
      width: horizontal ? dims.width + px : dims.width,
      height: horizontal ? dims.height : dims.height + px,
      extendPx: px,
    };
  }

  public get canGenerateImage(): boolean {
    if (!this.isWorkerRunning || this.isBusy) return false;
    if (!this.generatePrompt.trim()) return false;
    return this.getParsedGenerateDimensions() !== null;
  }

  public get canApplyAiEdit(): boolean {
    if (!this.isWorkerRunning || this.isBusy || !this.activeFile) return false;
    if (this.getUnsupportedToolFormatInfo('ai_edit', this.activeFile) !== null) {
      return false;
    }
    if (!this.isMaskActiveAndNonEmpty(this.activeFile.filename)) {
      return false;
    }
    return Boolean(this.aiEditPrompt.trim());
  }

  public get canApplyImageExtend(): boolean {
    if (!this.isWorkerRunning || this.isBusy || !this.activeFile) return false;
    if (this.getUnsupportedToolFormatInfo('image_extend', this.activeFile) !== null) {
      return false;
    }
    return this.getParsedExtendPx() !== null;
  }

  public hasColorAdjustments(): boolean {
    return hasAnyColorAdjustments(this.colorAdjustments);
  }

  public get canApplyColorCorrection(): boolean {
    if (!this.isWorkerRunning || this.isBusy || !this.activeFile) return false;
    if (this.getUnsupportedToolFormatInfo('color_correction', this.activeFile) !== null) {
      return false;
    }
    return this.hasColorAdjustments();
  }

  public get canApplyPreset(): boolean {
    if (!this.isWorkerRunning || this.isBusy || !this.activeFile) return false;
    if (this.getUnsupportedToolFormatInfo('presets', this.activeFile) !== null) {
      return false;
    }
    return this.selectedPresetId !== null;
  }

  public get canProcessCurrent(): boolean {
    if (!this.isWorkerRunning || this.isBusy) return false;
    if (this.tool === 'generate_image') {
      return this.canGenerateImage;
    }
    if (!this.activeFile) return false;
    if (this.getUnsupportedToolFormatInfo(this.tool, this.activeFile) !== null) {
      return false;
    }
    if (this.tool === 'magic_eraser' && !this.isMaskActiveAndNonEmpty(this.activeFile.filename)) {
      return false;
    }
    if (this.tool === 'ai_edit') {
      return this.canApplyAiEdit;
    }
    if (this.tool === 'image_extend') {
      return this.canApplyImageExtend;
    }
    if (this.tool === 'color_correction' && !this.hasColorAdjustments()) {
      return false;
    }
    if (this.tool === 'presets' && !this.selectedPresetId) {
      return false;
    }
    return true;
  }

  public get canProcessAll(): boolean {
    if (
      !this.isWorkerRunning ||
      this.isBusy ||
      this.selectionMode !== 'selecting' ||
      this.selectedOrder.length === 0
    ) {
      return false;
    }
    if (this.tool === 'generate_image') {
      return false;
    }
    if (this.tool === 'color_correction' && !this.hasColorAdjustments()) {
      return false;
    }
    if (this.tool === 'presets' && !this.selectedPresetId) {
      return false;
    }
    if (this.tool === 'ai_edit' && !this.aiEditPrompt.trim()) {
      return false;
    }
    if (this.tool === 'image_extend' && this.getParsedExtendPx() === null) {
      return false;
    }
    const selected = this.selectedFiles;
    if (selected.length === 0) return false;
    return selected.every((file) => {
      if (this.getUnsupportedToolFormatInfo(this.tool, file) !== null) return false;
      if (
        (this.tool === 'magic_eraser' || this.tool === 'ai_edit') &&
        !this.isMaskActiveAndNonEmpty(file.filename)
      ) {
        return false;
      }
      return true;
    });
  }

  public getActiveVersionFormat(file: StudioFileEntry | null = this.activeFile): string {
    if (!file) return '';
    if (Array.isArray(file.versions) && file.versions.length > 0) {
      const activeId = file.active_version_id ?? (file.is_processed ? 'output' : 'original');
      const activeVer =
        file.versions.find((v) => v.is_active_work) ??
        file.versions.find((v) => v.version_id === activeId);
      if (activeVer) {
        return normalizeImageFormat(activeVer.extension || activeVer.filename);
      }
    }
    if (file.is_processed && file.output_filename) {
      return normalizeImageFormat(file.output_filename);
    }
    return normalizeImageFormat(file.extension || file.filename);
  }

  public get canApplyFormatNow(): boolean {
    if (!this.isWorkerRunning || this.isBusy || !this.activeFile) return false;
    if (this.outputFormat === 'auto') return false;
    return this.getActiveVersionFormat(this.activeFile) !== this.outputFormat;
  }

  public get canUndoAction(): boolean {
    return this.isWorkerRunning && !this.isBusy && this.canUndo;
  }

  private getToolParamSnapshot(tool: StudioTool): string {
    switch (tool) {
      case 'upscale':
        return JSON.stringify({ scale: this.upscaleScale });
      case 'remove_bg':
        return JSON.stringify({
          mode: this.removeBgMode,
          color: this.removeBgColor.toLowerCase(),
        });
      case 'blur_bg':
        return JSON.stringify({ level: this.blurLevel });
      case 'crop':
        return JSON.stringify({
          mode: this.cropMode,
          w: this.cropWidth,
          h: this.cropHeight,
          moved: this.cropCustomMoved,
          rect: this.cropRect,
        });
      case 'resize':
        return JSON.stringify({
          mode: this.resizeMode,
          w: this.resizeWidth,
          h: this.resizeHeight,
        });
      case 'color_correction':
        return JSON.stringify(this.colorAdjustments);
      case 'presets':
        return JSON.stringify({
          id: this.selectedPresetId,
          intensity: this.presetIntensity,
          preview: this.presetPreviewActive,
          opts: this.getSelectedPresetOptions(),
        });
      case 'generate_image':
        return JSON.stringify({
          prompt: this.generatePrompt.trim(),
          model: this.generateModelId,
          sizeMode: this.generateSizeMode,
          w: this.generateWidth,
          h: this.generateHeight,
        });
      case 'ai_edit':
        return JSON.stringify({
          prompt: this.aiEditPrompt.trim(),
          model: this.aiEditModelId,
        });
      case 'image_extend':
        return JSON.stringify({
          dir: this.extendDirection,
          px: this.extendPx.trim(),
          model: this.extendModelId,
          prompt: this.extendPrompt.trim(),
        });
      case 'enhance':
      case 'magic_eraser':
      case 'watermark_remover':
        return '';
    }
  }

  public hasToolDirtyState(tool: StudioTool = this.tool): boolean {
    switch (tool) {
      case 'upscale':
        return this.upscaleScale !== 2;
      case 'remove_bg':
        return (
          this.removeBgMode !== 'transparent' || this.removeBgColor.toLowerCase() !== '#0a84ff'
        );
      case 'blur_bg':
        return this.blurLevel !== 40;
      case 'crop': {
        const src = this.getActiveSourceDimensions();
        const baseCrop = src
          ? computeMaxCropPixelDimensions(src.width, src.height, 'keep_aspect')
          : null;
        const cw = parseInt(this.cropWidth, 10);
        const ch = parseInt(this.cropHeight, 10);
        const dimsChanged = baseCrop
          ? (Number.isFinite(cw) && cw !== baseCrop.width) ||
            (Number.isFinite(ch) && ch !== baseCrop.height)
          : false;
        return (
          this.cropMode !== 'keep_aspect' ||
          this.cropCustomMoved ||
          this.cropRect !== null ||
          dimsChanged
        );
      }
      case 'resize': {
        const src = this.getActiveSourceDimensions();
        if (!src) {
          return (
            this.resizeMode !== 'keep_aspect' ||
            this.resizeWidth.trim() !== '1024' ||
            this.resizeHeight.trim() !== ''
          );
        }
        return (
          this.resizeMode !== 'keep_aspect' ||
          this.resizeWidth.trim() !== String(src.width) ||
          this.resizeHeight.trim() !== String(src.height)
        );
      }
      case 'color_correction':
        return this.hasColorAdjustments();
      case 'presets':
        return (
          this.presetPreviewActive ||
          (this.selectedPresetId !== null &&
            !this.canUndoLastToolAction('presets', this.activeFilename))
        );
      case 'generate_image':
        return (
          Boolean(this.generatePrompt.trim()) ||
          this.generateModelId !== 'sd_turbo' ||
          this.generateSizeMode !== 'keep_aspect' ||
          this.generateWidth.trim() !== '512' ||
          this.generateHeight.trim() !== '512'
        );
      case 'ai_edit':
        return Boolean(this.aiEditPrompt.trim()) || this.aiEditModelId !== 'sd_15_inpaint';
      case 'image_extend':
        return (
          this.extendDirection !== 'right' ||
          this.extendPx.trim() !== '256' ||
          this.extendModelId !== 'sd_15_inpaint' ||
          Boolean(this.extendPrompt.trim())
        );
      case 'enhance':
      case 'magic_eraser':
      case 'watermark_remover':
        return false;
    }
  }

  public canUndoLastToolAction(
    tool: StudioTool = this.tool,
    filename: string | null = this.activeFilename
  ): boolean {
    if (!this.isWorkerRunning || this.isBusy || !this.canUndo || !this.lastUndoTool) {
      return false;
    }
    if (this.lastUndoTool !== tool) {
      return false;
    }
    if (tool === 'generate_image') {
      return true;
    }
    if (!filename) return false;
    return this.lastUndoFilenames.includes(filename);
  }

  public canResetActiveTool(): boolean {
    if (this.isBusy) return false;
    return (
      this.hasToolDirtyState(this.tool) ||
      this.canUndoLastToolAction(this.tool, this.activeFilename)
    );
  }

  public get canApplyActiveTool(): boolean {
    return this.canProcessCurrent;
  }

  public get canDownloadAll(): boolean {
    return this.isWorkerRunning && !this.isBusy && (this.totalOutputVersions > 0 || this.processedCount > 0);
  }

  public get canRestoreAll(): boolean {
    return this.isWorkerRunning && !this.isBusy && (this.totalOutputVersions > 0 || this.processedCount > 0);
  }

  public get canUseLoupe(): boolean {
    if (!this.activeFile) return false;
    if (this.selectionMode === 'selecting' && this.selectedOrder.length >= 2) {
      return false;
    }
    return this.getFileVersions(this.activeFile).length >= 2;
  }

  public getActivePreview(): StudioPreviewUrls | null {
    if (!this.activeFilename) return null;
    return this.previewCache.get(this.activeFilename) ?? this.activePreview;
  }

  public getPreviewFor(filename: string): StudioPreviewUrls | null {
    return this.previewCache.get(filename) ?? null;
  }

  public getVersionThumbUrl(filename: string, versionId: string): string | null {
    return this.versionThumbCache.get(filename)?.get(versionId) ?? null;
  }

  public getVersionImageUrl(filename: string, versionId: string | null): string | null {
    if (!filename || !versionId) return null;
    const preview =
      this.previewCache.get(filename) ??
      (this.activePreview?.filename === filename ? this.activePreview : null);
    if (versionId === 'original' && preview?.originalUrl) {
      return preview.originalUrl;
    }
    const file = this.files.find((f) => f.filename === filename);
    if (file?.is_processed && preview?.outputUrl) {
      const activeVerId = file.active_version_id ?? 'output';
      if (versionId === activeVerId) {
        return preview.outputUrl;
      }
    }
    return this.versionImageCache.get(filename)?.get(versionId) ?? null;
  }

  // --- Selection & Tool State ---

  public cycleSelectionMode(): void {
    const label = this.getSelectionButtonLabel();
    if (label === 'Select') {
      this.selectionMode = 'selecting';
      this.selectedOrder = [];
    } else if (label === 'Select All') {
      this.selectionMode = 'selecting';
      this.selectedOrder = this.files.map((f) => f.filename);
      void this.preloadSelectedPreviews();
    } else {
      this.selectionMode = 'none';
      this.selectedOrder = [];
    }
    this.notify();
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public selectSingleFile(filename: string): void {
    const exists = this.files.some((f) => f.filename === filename);
    if (!exists) return;
    const changed = this.activeFilename !== filename;
    if (changed) {
      this.canvasZoomMode = 'auto';
    }
    this.activeFilename = filename;
    if (changed) {
      this.syncTransformDefaultsForActiveFile(true);
      this.syncLoupeVersionsForActiveFile(true);
    }
    this.notify();
    void this.loadPreview(filename);
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public toggleFileSelection(filename: string): void {
    if (this.selectionMode !== 'selecting') {
      this.selectSingleFile(filename);
      return;
    }
    const prevActive = this.activeFilename;
    const idx = this.selectedOrder.indexOf(filename);
    if (idx >= 0) {
      this.selectedOrder.splice(idx, 1);
      if (this.activeFilename === filename && this.selectedOrder.length > 0) {
        this.activeFilename = this.selectedOrder[0];
        this.canvasZoomMode = 'auto';
      }
    } else {
      this.selectedOrder.push(filename);
      if (this.activeFilename !== filename) {
        this.canvasZoomMode = 'auto';
      }
      this.activeFilename = filename;
    }
    if (this.activeFilename !== prevActive) {
      this.syncTransformDefaultsForActiveFile(true);
      this.syncLoupeVersionsForActiveFile(true);
    }
    this.notify();
    void this.loadPreview(filename);
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public promoteSelectedToFront(filename: string): void {
    const idx = this.selectedOrder.indexOf(filename);
    if (idx > 0) {
      this.selectedOrder.splice(idx, 1);
      this.selectedOrder.unshift(filename);
    }
    const changed = this.activeFilename !== filename;
    if (changed) {
      this.canvasZoomMode = 'auto';
    }
    this.activeFilename = filename;
    if (changed) {
      this.syncTransformDefaultsForActiveFile(true);
      this.syncLoupeVersionsForActiveFile(true);
    }
    this.notify();
    void this.loadPreview(filename);
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public setProjectViewMode(mode: ProjectViewMode): void {
    if (this.projectViewMode === mode) return;
    this.projectViewMode = mode;
    this.notify();
  }

  public toggleProjectViewMode(): void {
    this.projectViewMode = this.projectViewMode === 'list' ? 'grid' : 'list';
    this.notify();
  }

  public getEffectiveCanvasScale(
    naturalWidth: number,
    naturalHeight: number,
    availableWidth: number,
    availableHeight: number
  ): number {
    if (this.canvasZoomMode === 'auto') {
      return computeInitialCanvasScale(
        naturalWidth,
        naturalHeight,
        availableWidth,
        availableHeight
      );
    }
    return clampCanvasZoom(this.canvasZoom);
  }

  public zoomIn(currentEffectiveScale?: number): void {
    const base = currentEffectiveScale ?? this.canvasZoom;
    this.canvasZoomMode = 'manual';
    this.canvasZoom = clampCanvasZoom(base * 1.25);
    this.notify();
  }

  public zoomOut(currentEffectiveScale?: number): void {
    const base = currentEffectiveScale ?? this.canvasZoom;
    this.canvasZoomMode = 'manual';
    this.canvasZoom = clampCanvasZoom(base / 1.25);
    this.notify();
  }

  public resetZoom(): void {
    this.canvasZoomMode = 'auto';
    this.canvasZoom = 1;
    this.notify();
  }

  public setZoomExact(scale: number): void {
    this.canvasZoomMode = 'manual';
    this.canvasZoom = clampCanvasZoom(scale);
    this.notify();
  }

  public fitToWorkspace(
    naturalWidth: number,
    naturalHeight: number,
    availableWidth: number,
    availableHeight: number
  ): void {
    this.canvasZoomMode = 'manual';
    this.canvasZoom = computeFitCanvasScale(
      naturalWidth,
      naturalHeight,
      availableWidth,
      availableHeight
    );
    this.notify();
  }

  public getFileVersions(file: StudioFileEntry): StudioFileVersion[] {
    if (Array.isArray(file.versions) && file.versions.length > 0) {
      return file.versions.map((v) => ({
        id: v.version_id,
        variant: v.is_original ? 'original' : 'output',
        label: v.is_original
          ? this.tr('version.original')
          : v.version_id === 'output'
            ? this.tr('version.processed')
            : v.label,
        filename: v.filename,
        width: v.width,
        height: v.height,
        sizeBytes: v.size_bytes,
        mimeType: v.mime_type,
        dpiX: v.dpi_x ?? null,
        dpiY: v.dpi_y ?? null,
        colorMode: v.color_mode ?? null,
        isOriginal: v.is_original,
        isActiveWork: v.is_active_work,
        canDelete: v.can_delete,
      }));
    }
    const activeVer = file.active_version_id ?? (file.is_processed ? 'output' : 'original');
    const versions: StudioFileVersion[] = [
      {
        id: 'original',
        variant: 'original',
        label: this.tr('version.original'),
        filename: file.filename,
        width: file.width,
        height: file.height,
        sizeBytes: file.size_bytes,
        mimeType: file.mime_type,
        dpiX: file.dpi_x ?? null,
        dpiY: file.dpi_y ?? null,
        colorMode: file.color_mode ?? null,
        isOriginal: true,
        isActiveWork: activeVer === 'original' || !file.is_processed,
        canDelete: false,
      },
    ];
    if (file.is_processed && file.output_filename) {
      const outId = activeVer !== 'original' ? activeVer : 'v001';
      versions.push({
        id: outId,
        variant: 'output',
        label: outId === 'output' ? this.tr('version.processed') : outId,
        filename: file.output_filename,
        width: file.output_width ?? file.width,
        height: file.output_height ?? file.height,
        sizeBytes: file.output_size_bytes ?? file.size_bytes,
        mimeType: file.output_mime_type ?? file.mime_type,
        dpiX: file.output_dpi_x ?? null,
        dpiY: file.output_dpi_y ?? null,
        colorMode: file.output_color_mode ?? null,
        isOriginal: false,
        isActiveWork: activeVer !== 'original',
        canDelete: true,
      });
    }
    return versions;
  }

  public getVersionCount(file: StudioFileEntry): number {
    return file.version_count ?? this.getFileVersions(file).length;
  }

  public setTool(tool: StudioTool): void {
    this.tool = tool;
    if (tool === 'crop' || tool === 'resize') {
      this.syncTransformDefaultsForActiveFile(false);
    }
    this.notify();
  }

  public setOutputFormat(format: StudioOutputFormat): void {
    if (this.outputFormat === format) return;
    this.outputFormat = format;
    this.notify();
  }

  public setSecondaryTab(tab: SecondaryPanelTab): void {
    const nextLoupe = SECONDARY_TAB_CONFIG[tab].toggleMode && tab === 'loupe';
    const tabChanged = this.activeSecondaryTab !== tab;
    const loupeChanged = this.loupeEnabled !== nextLoupe;
    if (!tabChanged && !loupeChanged) return;
    this.activeSecondaryTab = tab;
    this.loupeEnabled = nextLoupe;
    if (this.loupeEnabled) {
      this.syncLoupeVersionsForActiveFile(false);
    }
    this.notify();
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public getSecondaryTabFileTypeBadge(): string {
    return this.outputFormat === 'auto' ? 'Auto' : `.${this.outputFormat.toUpperCase()}`;
  }

  public getSecondaryTabLoupeBadge(): string | null {
    if (!this.loupeEnabled || !this.canUseLoupe) return null;
    return `${this.loupeMagnification}x`;
  }

  public isManualMaskAllowed(tool: StudioTool = this.tool): boolean {
    return tool !== 'image_extend';
  }

  public getSecondaryTabMaskBadge(): string | null {
    if (!this.isManualMaskAllowed()) return null;
    if (this.isMaskActiveAndNonEmpty()) return 'ON';
    if (this.activeSecondaryTab === 'mask' && !this.isMaskHidden()) return 'ON';
    return null;
  }

  public setLoupeMagnification(mag: LoupeMagnification): void {
    if (mag !== 2 && mag !== 4 && mag !== 8) return;
    if (this.loupeMagnification === mag) return;
    this.loupeMagnification = mag;
    this.notify();
  }

  // --- Per-File Mask Management ---

  public getActiveSourceDimensionsForFile(filename: string | null): { width: number; height: number } | null {
    if (!filename) return null;
    const file = this.files.find((f) => f.filename === filename);
    if (!file) return null;
    const width = Math.max(
      1,
      file.is_processed && file.output_width ? file.output_width : file.width
    );
    const height = Math.max(
      1,
      file.is_processed && file.output_height ? file.output_height : file.height
    );
    return { width, height };
  }

  public getMaskState(filename: string | null = this.activeFilename): StudioFileMaskState | null {
    if (!filename) return null;
    return this.fileMasks.get(filename) ?? null;
  }

  public isMaskHidden(filename: string | null = this.activeFilename): boolean {
    if (!filename) return false;
    return this.fileMasks.get(filename)?.hidden ?? false;
  }

  public isMaskEnabled(filename: string | null = this.activeFilename): boolean {
    if (!filename) return false;
    const st = this.fileMasks.get(filename);
    if (!st) return false;
    return Boolean(st.enabled && !st.hidden);
  }

  public hasMaskContent(filename: string | null = this.activeFilename): boolean {
    if (!filename) return false;
    return this.fileMasks.get(filename)?.hasContent ?? false;
  }

  public isMaskOverlayVisible(filename: string | null = this.activeFilename): boolean {
    if (this.activeSecondaryTab !== 'mask') return false;
    if (!this.isManualMaskAllowed()) return false;
    if (!filename || !this.files.some((f) => f.filename === filename)) return false;
    return !this.isMaskHidden(filename);
  }

  public isMaskPaintingEnabled(filename: string | null = this.activeFilename): boolean {
    return this.isMaskOverlayVisible(filename);
  }

  public isMaskActiveAndNonEmpty(filename: string | null = this.activeFilename): boolean {
    if (!filename) return false;
    const st = this.fileMasks.get(filename);
    if (!st || st.hidden || !st.enabled || !st.hasContent) return false;
    if (st.maskPngBytes && st.maskPngBytes.byteLength > 0) return true;
    if (st.alphaBuffer) {
      for (let i = 0; i < st.alphaBuffer.byteLength; i += 1) {
        if (st.alphaBuffer[i] > 16) return true;
      }
    }
    return false;
  }

  public willToolApplyMask(
    tool: StudioTool = this.tool,
    file: StudioFileEntry | null = this.activeFile
  ): boolean {
    if (!file) return false;
    if (!isMaskAwareTool(tool) || !this.isManualMaskAllowed(tool)) return false;
    return this.isMaskActiveAndNonEmpty(file.filename);
  }

  public hasApplicableMaskForTool(
    tool: StudioTool = this.tool,
    file: StudioFileEntry | null = this.activeFile
  ): boolean {
    return this.willToolApplyMask(tool, file);
  }

  public setMaskHidden(hidden: boolean, filename: string | null = this.activeFilename): void {
    if (!filename || !this.isManualMaskAllowed()) return;
    const nextHidden = Boolean(hidden);
    const nextEnabled = !nextHidden;
    const existing = this.fileMasks.get(filename);
    if (existing) {
      if (existing.hidden === nextHidden && existing.enabled === nextEnabled) return;
      existing.hidden = nextHidden;
      existing.enabled = nextEnabled;
    } else {
      const dims = this.getActiveSourceDimensionsForFile(filename) ?? { width: 0, height: 0 };
      this.fileMasks.set(filename, {
        enabled: nextEnabled,
        hidden: nextHidden,
        hasContent: false,
        width: dims.width,
        height: dims.height,
        alphaBuffer: null,
        maskPngBytes: null,
      });
    }
    this.notify();
  }

  public toggleMaskHidden(filename: string | null = this.activeFilename): void {
    if (!this.isManualMaskAllowed()) return;
    this.setMaskHidden(!this.isMaskHidden(filename), filename);
  }

  public setMaskEnabled(enabled: boolean, filename: string | null = this.activeFilename): void {
    if (!filename) return;
    const nextEnabled = Boolean(enabled);
    const nextHidden = !nextEnabled;
    const existing = this.fileMasks.get(filename);
    if (existing) {
      if (existing.enabled === nextEnabled && existing.hidden === nextHidden) return;
      existing.enabled = nextEnabled;
      existing.hidden = nextHidden;
    } else {
      const dims = this.getActiveSourceDimensionsForFile(filename) ?? { width: 0, height: 0 };
      this.fileMasks.set(filename, {
        enabled: nextEnabled,
        hidden: nextHidden,
        hasContent: false,
        width: dims.width,
        height: dims.height,
        alphaBuffer: null,
        maskPngBytes: null,
      });
    }
    this.notify();
  }

  public toggleMask(filename: string | null = this.activeFilename): void {
    if (!this.isManualMaskAllowed()) return;
    this.setMaskEnabled(!this.isMaskEnabled(filename), filename);
  }

  public setMaskBrushSize(size: number): void {
    const clamped = Math.max(6, Math.min(160, Math.round(size)));
    if (this.maskBrushSize === clamped) return;
    this.maskBrushSize = clamped;
    this.notify();
  }

  public setMaskShape(shape: MaskBrushShape): void {
    if (this.maskShape === shape) return;
    this.maskShape = shape;
    this.notify();
  }

  public setFileMaskData(
    filename: string,
    data: {
      width: number;
      height: number;
      alphaBuffer?: Uint8Array | null;
      maskPngBytes?: Uint8Array | null;
      hasContent?: boolean;
      enabled?: boolean;
      hidden?: boolean;
    }
  ): void {
    const existing = this.fileMasks.get(filename);
    const width = Math.max(1, Math.round(data.width));
    const height = Math.max(1, Math.round(data.height));
    const alphaBuffer = data.alphaBuffer !== undefined ? data.alphaBuffer : existing?.alphaBuffer ?? null;
    let hasContent = data.hasContent;
    if (hasContent === undefined) {
      if (alphaBuffer) {
        hasContent = false;
        for (let i = 0; i < alphaBuffer.byteLength; i += 1) {
          if (alphaBuffer[i] > 16) {
            hasContent = true;
            break;
          }
        }
      } else {
        hasContent = Boolean(data.maskPngBytes && data.maskPngBytes.byteLength > 0);
      }
    }
    // Invalidate stale cached maskPngBytes whenever alphaBuffer is updated without an explicit PNG buffer
    // so multiple strokes and disconnected regions always re-encode cleanly into a single combined mask.
    let maskPngBytes =
      data.maskPngBytes !== undefined
        ? data.maskPngBytes
        : data.alphaBuffer !== undefined
          ? null
          : existing?.maskPngBytes ?? null;
    if (hasContent && (!maskPngBytes || maskPngBytes.byteLength === 0) && alphaBuffer) {
      maskPngBytes = this.encodeMaskPngHook(alphaBuffer, width, height);
    }
    if (!hasContent) {
      maskPngBytes = null;
    }
    const hidden =
      data.hidden !== undefined
        ? Boolean(data.hidden)
        : data.enabled !== undefined
          ? !data.enabled
          : (existing?.hidden ?? false);
    const enabled =
      data.enabled !== undefined
        ? Boolean(data.enabled)
        : !hidden;
    this.fileMasks.set(filename, {
      enabled,
      hidden,
      hasContent,
      width,
      height,
      alphaBuffer: hasContent ? alphaBuffer : null,
      maskPngBytes,
    });
    this.notify();
  }

  public clearMask(filename: string | null = this.activeFilename): void {
    if (!filename || !this.isManualMaskAllowed()) return;
    const existing = this.fileMasks.get(filename);
    if (!existing) return;
    if (!existing.hasContent && !existing.alphaBuffer && !existing.maskPngBytes && !existing.hidden) {
      return;
    }
    const dims = this.getActiveSourceDimensionsForFile(filename);
    this.fileMasks.set(filename, {
      enabled: true,
      hidden: false,
      hasContent: false,
      width: dims?.width ?? existing.width,
      height: dims?.height ?? existing.height,
      alphaBuffer: null,
      maskPngBytes: null,
    });
    this.notify();
  }

  public syncMaskDimensionsForFile(filename: string): void {
    const st = this.fileMasks.get(filename);
    if (!st) return;
    const dims = this.getActiveSourceDimensionsForFile(filename);
    if (!dims) return;
    if (st.width === dims.width && st.height === dims.height) return;

    if (st.hasContent && st.alphaBuffer && st.width > 0 && st.height > 0) {
      const resampled = resampleAlphaMask(
        st.alphaBuffer,
        st.width,
        st.height,
        dims.width,
        dims.height
      );
      let anyNonZero = false;
      for (let i = 0; i < resampled.byteLength; i += 1) {
        if (resampled[i] > 16) {
          anyNonZero = true;
          break;
        }
      }
      st.width = dims.width;
      st.height = dims.height;
      st.hasContent = anyNonZero;
      st.alphaBuffer = anyNonZero ? resampled : null;
      st.maskPngBytes = anyNonZero
        ? this.encodeMaskPngHook(resampled, dims.width, dims.height)
        : null;
    } else {
      st.width = dims.width;
      st.height = dims.height;
    }
  }

  private getMaskPayloadForFile(
    filename: string,
    toolToRun: StudioProcessMeta['tool']
  ): Uint8Array | undefined {
    if (toolToRun === 'convert' || !isMaskAwareTool(toolToRun)) {
      return undefined;
    }
    if (!this.isMaskActiveAndNonEmpty(filename)) {
      return undefined;
    }
    const st = this.fileMasks.get(filename);
    if (!st) return undefined;
    if (st.maskPngBytes && st.maskPngBytes.byteLength > 0) {
      return st.maskPngBytes;
    }
    if (st.alphaBuffer && st.width > 0 && st.height > 0) {
      const encoded = this.encodeMaskPngHook(st.alphaBuffer, st.width, st.height);
      st.maskPngBytes = encoded;
      return encoded;
    }
    return undefined;
  }

  public syncLoupeVersionsForActiveFile(forceDefault = false): void {
    const active = this.activeFile;
    if (!active) {
      this.lastLoupeDefaultKey = '';
      this.loupePrevVersionId = null;
      this.loupeNextVersionId = null;
      return;
    }
    const versions = this.getFileVersions(active);
    const defaultPair = resolveDefaultLoupeVersions(active, versions);
    const key = `${active.filename}|${active.active_version_id ?? ''}|${versions.map((v) => v.id).join(',')}`;
    if (forceDefault || key !== this.lastLoupeDefaultKey) {
      this.lastLoupeDefaultKey = key;
      this.loupePrevVersionId = defaultPair.prevVersionId;
      this.loupeNextVersionId = defaultPair.nextVersionId;
      return;
    }

    const validIds = new Set(versions.map((v) => v.id));
    if (!this.loupePrevVersionId || !validIds.has(this.loupePrevVersionId)) {
      this.loupePrevVersionId = defaultPair.prevVersionId;
    }
    if (!this.loupeNextVersionId || !validIds.has(this.loupeNextVersionId)) {
      this.loupeNextVersionId = defaultPair.nextVersionId;
    }
  }

  public setLoupeEnabled(enabled: boolean): void {
    if (this.loupeEnabled === enabled) return;
    this.loupeEnabled = enabled;
    if (enabled) {
      this.syncLoupeVersionsForActiveFile(false);
    }
    this.notify();
    if (enabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public toggleLoupe(): void {
    this.setLoupeEnabled(!this.loupeEnabled);
  }

  public setLoupePrevVersion(versionId: string): void {
    const active = this.activeFile;
    if (!active) return;
    const versions = this.getFileVersions(active);
    if (!versions.some((v) => v.id === versionId)) return;
    if (this.loupePrevVersionId === versionId) return;
    this.loupePrevVersionId = versionId;
    this.notify();
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public setLoupeNextVersion(versionId: string): void {
    const active = this.activeFile;
    if (!active) return;
    const versions = this.getFileVersions(active);
    if (!versions.some((v) => v.id === versionId)) return;
    if (this.loupeNextVersionId === versionId) return;
    this.loupeNextVersionId = versionId;
    this.notify();
    if (this.loupeEnabled && this.canUseLoupe) {
      void this.ensureLoupeVersionsLoaded();
    }
  }

  public async ensureLoupeVersionsLoaded(): Promise<void> {
    if (!this.loupeEnabled || !this.canUseLoupe || !this.activeFile) return;
    if (!this.client || !this.client.isConnected()) return;

    const filename = this.activeFile.filename;
    const targets = Array.from(
      new Set([this.loupePrevVersionId, this.loupeNextVersionId].filter((v): v is string => Boolean(v)))
    );

    for (const vid of targets) {
      if (this.getVersionImageUrl(filename, vid)) continue;
      const loadKey = `${filename}|${vid}`;
      if (this.versionImageLoading.has(loadKey)) continue;
      this.versionImageLoading.add(loadKey);
      try {
        const isOrig = vid === 'original';
        const reply = await this.client.request('studio.get_image', {
          filename,
          variant: isOrig ? 'original' : 'output',
          version_id: isOrig ? null : vid,
          for_download: false,
        });
        const { meta, binary } = decodeEnvelope<StudioGetImageResult>(reply.payload);
        let url: string | null = null;
        if (isOrig && meta.original_length > 0) {
          const slice = sliceToUint8Array(binary, meta.original_offset, meta.original_length);
          url = this.createObjectUrl(slice, meta.original_mime);
        } else if (!isOrig && meta.is_processed && meta.output_length > 0 && meta.output_mime) {
          const slice = sliceToUint8Array(binary, meta.output_offset, meta.output_length);
          url = this.createObjectUrl(slice, meta.output_mime);
        }
        if (url) {
          if (!this.files.some((f) => f.filename === meta.filename)) {
            this.revokeObjectUrl(url);
            continue;
          }
          let fileMap = this.versionImageCache.get(meta.filename);
          if (!fileMap) {
            fileMap = new Map<string, string>();
            this.versionImageCache.set(meta.filename, fileMap);
          }
          const prevUrl = fileMap.get(vid);
          if (prevUrl) this.revokeObjectUrl(prevUrl);
          fileMap.set(vid, url);
          this.notify();
        }
      } catch {
        // Non-fatal; UI stays responsive even if a specific historical version fails to load
      } finally {
        this.versionImageLoading.delete(loadKey);
      }
    }
  }

  public getActiveSourceDimensions(): { width: number; height: number } | null {
    const active = this.activeFile;
    if (!active) return null;
    const width = Math.max(
      1,
      active.is_processed && active.output_width ? active.output_width : active.width
    );
    const height = Math.max(
      1,
      active.is_processed && active.output_height ? active.output_height : active.height
    );
    return { width, height };
  }

  private getCropAspectRatio(srcWidth: number, srcHeight: number): number {
    if (this.cropMode === 'keep_aspect') {
      return Math.max(1, srcWidth) / Math.max(1, srcHeight);
    }
    const preset = CROP_ASPECT_PRESETS.find((p) => p.id === this.cropMode);
    if (preset) {
      return preset.width / preset.height;
    }
    return Math.max(1, srcWidth) / Math.max(1, srcHeight);
  }

  private syncTransformDefaultsForActiveFile(force = false): void {
    const src = this.getActiveSourceDimensions();
    if (!src) {
      this.lastSyncedSourceKey = '';
      return;
    }
    const activeVer = this.activeFile?.active_version_id ?? (this.activeFile?.is_processed ? 'output' : 'original');
    const srcKey = `${this.activeFilename ?? ''}|${activeVer}|${src.width}x${src.height}`;
    const sourceChanged = force || srcKey !== this.lastSyncedSourceKey;
    this.lastSyncedSourceKey = srcKey;

    if (sourceChanged) {
      this.cropRect = null;
      this.cropCustomMoved = false;
      const cropDims = computeMaxCropPixelDimensions(src.width, src.height, this.cropMode);
      this.cropWidth = String(cropDims.width);
      this.cropHeight = String(cropDims.height);
      this.resizeWidth = String(src.width);
      this.resizeHeight = String(src.height);
      return;
    }

    if (!this.cropWidth || !this.cropHeight) {
      const cropDims = computeMaxCropPixelDimensions(src.width, src.height, this.cropMode);
      this.cropWidth = String(cropDims.width);
      this.cropHeight = String(cropDims.height);
    }
    if (!this.resizeWidth || !this.resizeHeight) {
      this.resizeWidth = String(src.width);
      this.resizeHeight = String(src.height);
    }
  }

  // --- Crop Tool Controls ---

  public setCropMode(mode: CropMode): void {
    this.cropMode = mode;
    this.cropAspectPreset = mode !== 'keep_aspect' && mode !== 'custom' ? mode : null;
    this.cropRect = null;
    this.cropCustomMoved = false;
    const src = this.getActiveSourceDimensions();
    if (src) {
      const dims = computeMaxCropPixelDimensions(src.width, src.height, mode);
      this.cropWidth = String(dims.width);
      this.cropHeight = String(dims.height);
    } else if (mode !== 'keep_aspect' && mode !== 'custom') {
      const preset = CROP_ASPECT_PRESETS.find((p) => p.id === mode);
      this.cropWidth = String(preset?.width ?? 1080);
      this.cropHeight = String(preset?.height ?? 1080);
    } else {
      this.cropWidth = this.cropWidth || '1080';
      this.cropHeight = this.cropHeight || '1080';
    }
    this.notify();
  }

  public applyCropPreset(presetId: CropAspectPresetId): void {
    this.setCropMode(presetId);
  }

  public setCropWidthInput(raw: string): void {
    const trimmed = raw.trim();
    if (!trimmed) {
      this.cropWidth = raw;
      this.notify();
      return;
    }
    const parsed = parseInt(trimmed, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      this.cropWidth = raw;
      this.notify();
      return;
    }

    const src = this.getActiveSourceDimensions();
    if (this.cropMode === 'custom') {
      const maxW = src ? src.width : parsed;
      this.cropWidth = String(Math.max(1, Math.min(maxW, parsed)));
    } else {
      const sw = src ? src.width : 1080;
      const sh = src ? src.height : 1080;
      const maxDims = computeMaxCropPixelDimensions(sw, sh, this.cropMode);
      const ratio = this.getCropAspectRatio(sw, sh);
      const w = Math.max(1, Math.min(maxDims.width, parsed));
      const h = Math.max(1, Math.min(maxDims.height, Math.round(w / ratio)));
      this.cropWidth = String(w);
      this.cropHeight = String(h);
    }
    this.notify();
  }

  public setCropHeightInput(raw: string): void {
    const trimmed = raw.trim();
    if (!trimmed) {
      this.cropHeight = raw;
      this.notify();
      return;
    }
    const parsed = parseInt(trimmed, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      this.cropHeight = raw;
      this.notify();
      return;
    }

    const src = this.getActiveSourceDimensions();
    if (this.cropMode === 'custom') {
      const maxH = src ? src.height : parsed;
      this.cropHeight = String(Math.max(1, Math.min(maxH, parsed)));
    } else {
      const sw = src ? src.width : 1080;
      const sh = src ? src.height : 1080;
      const maxDims = computeMaxCropPixelDimensions(sw, sh, this.cropMode);
      const ratio = this.getCropAspectRatio(sw, sh);
      const h = Math.max(1, Math.min(maxDims.height, parsed));
      const w = Math.max(1, Math.min(maxDims.width, Math.round(h * ratio)));
      this.cropHeight = String(h);
      this.cropWidth = String(w);
    }
    this.notify();
  }

  public normalizeCropInputs(): void {
    const src = this.getActiveSourceDimensions();
    if (!src) return;
    const w = parseInt(this.cropWidth, 10);
    const h = parseInt(this.cropHeight, 10);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      const rect = this.getEffectiveCropRect(src.width, src.height);
      this.cropWidth = String(Math.max(1, Math.round(rect.w * src.width)));
      this.cropHeight = String(Math.max(1, Math.round(rect.h * src.height)));
      this.notify();
    }
  }

  public getEffectiveCropRect(srcWidth: number, srcHeight: number): NormalizedCropRect {
    const sw = Math.max(1, Math.round(srcWidth));
    const sh = Math.max(1, Math.round(srcHeight));
    const maxDims = computeMaxCropPixelDimensions(sw, sh, this.cropMode);
    const rawW = parseInt(this.cropWidth, 10);
    const rawH = parseInt(this.cropHeight, 10);

    let pxW = Number.isFinite(rawW) && rawW > 0 ? Math.min(sw, rawW) : maxDims.width;
    let pxH = Number.isFinite(rawH) && rawH > 0 ? Math.min(sh, rawH) : maxDims.height;

    if (this.cropMode !== 'custom') {
      const ratio = this.getCropAspectRatio(sw, sh);
      if (pxW > maxDims.width) {
        pxW = maxDims.width;
        pxH = maxDims.height;
      } else if (pxH > maxDims.height) {
        pxH = maxDims.height;
        pxW = maxDims.width;
      } else if (Math.abs(pxW / Math.max(1, pxH) - ratio) > 0.02) {
        pxH = Math.max(1, Math.min(maxDims.height, Math.round(pxW / ratio)));
      }
    }

    const wNorm = Math.min(1, pxW / sw);
    const hNorm = Math.min(1, pxH / sh);
    if (this.cropCustomMoved && this.cropRect) {
      return clampCropRect({
        x: this.cropRect.x,
        y: this.cropRect.y,
        w: wNorm,
        h: hNorm,
      });
    }
    return clampCropRect({
      x: (1 - wNorm) / 2,
      y: (1 - hNorm) / 2,
      w: wNorm,
      h: hNorm,
    });
  }

  public setCropPosition(
    x: number,
    y: number,
    srcWidth: number,
    srcHeight: number,
    notifyChange = true
  ): NormalizedCropRect {
    const current = this.getEffectiveCropRect(srcWidth, srcHeight);
    const next = clampCropRect({ x, y, w: current.w, h: current.h });
    this.cropRect = next;
    this.cropCustomMoved = true;
    if (notifyChange) {
      this.notify();
    }
    return next;
  }

  // --- Resize Tool Controls ---

  public setResizeMode(mode: ResizeMode): void {
    this.resizeMode = mode;
    const src = this.getActiveSourceDimensions();

    if (mode === 'keep_aspect') {
      if (src) {
        this.resizeWidth = String(src.width);
        this.resizeHeight = String(src.height);
      } else {
        this.resizeWidth = this.resizeWidth || '1024';
        this.resizeHeight = this.resizeHeight || '1024';
      }
    } else {
      const w = parseInt(this.resizeWidth, 10);
      const h = parseInt(this.resizeHeight, 10);
      if (!Number.isFinite(w) || w <= 0) {
        this.resizeWidth = String(src?.width ?? 1024);
      }
      if (!Number.isFinite(h) || h <= 0) {
        this.resizeHeight = String(src?.height ?? 1024);
      }
    }
    this.notify();
  }

  public setResizeWidthInput(raw: string): void {
    this.resizeWidth = raw;
    if (this.resizeMode === 'keep_aspect') {
      const w = parseInt(raw, 10);
      const src = this.getActiveSourceDimensions();
      if (Number.isFinite(w) && w > 0 && src) {
        this.resizeHeight = String(Math.max(1, Math.round((w * src.height) / src.width)));
      }
    }
    this.notify();
  }

  public setResizeHeightInput(raw: string): void {
    this.resizeHeight = raw;
    if (this.resizeMode === 'keep_aspect') {
      const h = parseInt(raw, 10);
      const src = this.getActiveSourceDimensions();
      if (Number.isFinite(h) && h > 0 && src) {
        this.resizeWidth = String(Math.max(1, Math.round((h * src.width) / src.height)));
      }
    }
    this.notify();
  }

  // --- Generative AI Tool Controls ---

  public setGenerateSizeMode(mode: ResizeMode): void {
    this.generateSizeMode = mode;
    const w = parseInt(this.generateWidth.trim(), 10);
    const h = parseInt(this.generateHeight.trim(), 10);
    if (mode === 'keep_aspect') {
      if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
        this.generateAspectRatio = w / h;
      } else {
        this.generateAspectRatio = 1;
        this.generateWidth = '512';
        this.generateHeight = '512';
      }
    } else {
      if (!Number.isFinite(w) || w <= 0) {
        this.generateWidth = '512';
      }
      if (!Number.isFinite(h) || h <= 0) {
        this.generateHeight = '512';
      }
    }
    this.notify();
  }

  public setGenerateWidthInput(raw: string): void {
    this.generateWidth = raw;
    const trimmed = raw.trim();
    const w = parseInt(trimmed, 10);
    if (/^\d+$/.test(trimmed) && Number.isFinite(w) && w > 0) {
      if (this.generateSizeMode === 'keep_aspect') {
        const ratio = this.generateAspectRatio > 0 ? this.generateAspectRatio : 1;
        this.generateHeight = String(Math.max(1, Math.round(w / ratio)));
      } else {
        const h = parseInt(this.generateHeight.trim(), 10);
        if (Number.isFinite(h) && h > 0) {
          this.generateAspectRatio = w / h;
        }
      }
    }
    this.notify();
  }

  public setGenerateHeightInput(raw: string): void {
    this.generateHeight = raw;
    const trimmed = raw.trim();
    const h = parseInt(trimmed, 10);
    if (/^\d+$/.test(trimmed) && Number.isFinite(h) && h > 0) {
      if (this.generateSizeMode === 'keep_aspect') {
        const ratio = this.generateAspectRatio > 0 ? this.generateAspectRatio : 1;
        this.generateWidth = String(Math.max(1, Math.round(h * ratio)));
      } else {
        const w = parseInt(this.generateWidth.trim(), 10);
        if (Number.isFinite(w) && w > 0) {
          this.generateAspectRatio = w / h;
        }
      }
    }
    this.notify();
  }

  public normalizeGenerateDimensions(): void {
    const rawW = parseInt(this.generateWidth.trim(), 10);
    const rawH = parseInt(this.generateHeight.trim(), 10);
    let w = Number.isFinite(rawW) && rawW > 0 ? rawW : 512;
    let h = Number.isFinite(rawH) && rawH > 0 ? rawH : 512;
    if (this.generateSizeMode === 'keep_aspect') {
      const ratio = this.generateAspectRatio > 0 ? this.generateAspectRatio : 1;
      w = Math.max(GEN_MIN_DIM, Math.min(GEN_MAX_DIM, Math.round(w)));
      h = Math.round(w / ratio);
      if (h < GEN_MIN_DIM) {
        h = GEN_MIN_DIM;
        w = Math.max(GEN_MIN_DIM, Math.min(GEN_MAX_DIM, Math.round(h * ratio)));
      } else if (h > GEN_MAX_DIM) {
        h = GEN_MAX_DIM;
        w = Math.max(GEN_MIN_DIM, Math.min(GEN_MAX_DIM, Math.round(h * ratio)));
      }
    } else {
      w = Math.max(GEN_MIN_DIM, Math.min(GEN_MAX_DIM, Math.round(w)));
      h = Math.max(GEN_MIN_DIM, Math.min(GEN_MAX_DIM, Math.round(h)));
      this.generateAspectRatio = w / h;
    }
    this.generateWidth = String(w);
    this.generateHeight = String(h);
    this.notify();
  }

  public setGenerateModelId(modelId: GenerativeGenerateModelId): void {
    if (this.generateModelId === modelId) return;
    this.generateModelId = modelId;
    this.notify();
  }

  public setGeneratePrompt(prompt: string): void {
    if (this.generatePrompt === prompt) return;
    this.generatePrompt = prompt;
    this.notify();
  }

  public setAiEditModelId(modelId: GenerativeInpaintModelId): void {
    if (this.aiEditModelId === modelId) return;
    this.aiEditModelId = modelId;
    this.notify();
  }

  public setAiEditPrompt(prompt: string): void {
    if (this.aiEditPrompt === prompt) return;
    this.aiEditPrompt = prompt;
    this.notify();
  }

  public setExtendDirection(direction: ExtendDirection): void {
    if (this.extendDirection === direction) return;
    this.extendDirection = direction;
    this.notify();
  }

  public setExtendPxInput(raw: string): void {
    this.extendPx = raw;
    this.notify();
  }

  public normalizeExtendPxInput(): void {
    const parsed = parseInt(this.extendPx.trim(), 10);
    const clamped =
      Number.isFinite(parsed) && parsed > 0
        ? Math.max(EXTEND_MIN_PX, Math.min(EXTEND_MAX_PX, Math.round(parsed)))
        : 256;
    if (this.extendPx !== String(clamped)) {
      this.extendPx = String(clamped);
      this.notify();
    }
  }

  public setExtendModelId(modelId: GenerativeInpaintModelId): void {
    if (this.extendModelId === modelId) return;
    this.extendModelId = modelId;
    this.notify();
  }

  public setExtendPrompt(prompt: string): void {
    if (this.extendPrompt === prompt) return;
    this.extendPrompt = prompt;
    this.notify();
  }

  // --- Color Correction Tool Controls ---

  public setColorAdjustment(key: ColorCorrectionKey, value: number): void {
    const next = clampColorAdjustment(key, value);
    if (this.colorAdjustments[key] === next) return;
    this.colorAdjustments = {
      ...this.colorAdjustments,
      [key]: next,
    };
    this.notify();
  }

  public resetColorCorrection(): void {
    if (!this.hasColorAdjustments()) return;
    this.colorAdjustments = createDefaultColorAdjustments();
    this.notify();
  }

  // --- Curated Presets Tool Controls ---

  public selectPreset(presetId: PresetId): void {
    if (!getPresetDefinition(presetId)) return;
    this.selectedPresetId = presetId;
    if (!this.presetOptionsById[presetId]) {
      this.presetOptionsById = {
        ...this.presetOptionsById,
        [presetId]: createDefaultPresetOptions(presetId),
      };
    }
    this.presetPreviewActive = true;
    this.notify();
  }

  public setPresetIntensity(value: number): void {
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 100;
    const prevPreview = this.presetPreviewActive;
    const nextPreview = this.selectedPresetId ? true : prevPreview;
    if (this.presetIntensity === clamped && prevPreview === nextPreview) return;
    this.presetIntensity = clamped;
    this.presetPreviewActive = nextPreview;
    this.notify();
  }

  public setPresetOption(key: string, value: number | string): void {
    const targetId = this.selectedPresetId;
    if (!targetId) return;
    const current = this.presetOptionsById[targetId] ?? createDefaultPresetOptions(targetId);
    const normalized = normalizePresetOptions(targetId, {
      ...current,
      [key]: value,
    });
    this.presetOptionsById = {
      ...this.presetOptionsById,
      [targetId]: normalized,
    };
    this.presetPreviewActive = true;
    this.notify();
  }

  public resetPresetOptions(presetId: PresetId | null = this.selectedPresetId): void {
    if (!presetId) return;
    this.presetIntensity = 100;
    this.presetOptionsById = {
      ...this.presetOptionsById,
      [presetId]: createDefaultPresetOptions(presetId),
    };
    if (this.selectedPresetId === presetId) {
      this.presetPreviewActive = true;
    }
    this.notify();
  }

  public getSelectedPresetOptions(): Record<string, number | string> {
    if (!this.selectedPresetId) return {};
    return {
      ...normalizePresetOptions(
        this.selectedPresetId,
        this.presetOptionsById[this.selectedPresetId]
      ),
    };
  }

  public setPresetPreviewActive(active: boolean): void {
    const next = this.selectedPresetId ? Boolean(active) : false;
    if (this.presetPreviewActive === next) return;
    this.presetPreviewActive = next;
    this.notify();
  }

  public togglePresetPreview(): void {
    if (!this.selectedPresetId) return;
    this.presetPreviewActive = !this.presetPreviewActive;
    this.notify();
  }

  public shouldRenderLivePreview(): boolean {
    if (!this.activeFile) return false;
    if (this.selectionMode === 'selecting' && this.selectedFiles.length >= 2) {
      return false;
    }
    if (this.tool === 'color_correction') {
      return this.hasColorAdjustments();
    }
    if (this.tool === 'presets') {
      return this.selectedPresetId !== null && this.presetPreviewActive && this.presetIntensity > 0;
    }
    return false;
  }

  public buildProcessParams(forBatch = false): StudioProcessParams {
    switch (this.tool) {
      case 'upscale':
        return { scale: this.upscaleScale };
      case 'enhance':
        return {};
      case 'remove_bg':
        return {
          bg_mode: this.removeBgMode,
          bg_color: this.removeBgMode === 'color' ? this.removeBgColor : null,
        };
      case 'blur_bg':
        return { level: Math.max(1, Math.min(100, Math.round(this.blurLevel))) };
      case 'crop': {
        const w = parseInt(this.cropWidth, 10);
        const h = parseInt(this.cropHeight, 10);
        const width = Number.isFinite(w) && w > 0 ? w : null;
        const height = Number.isFinite(h) && h > 0 ? h : null;
        const apiCropMode =
          this.cropMode === 'keep_aspect'
            ? 'keep_aspect'
            : this.cropMode === 'custom'
              ? 'custom'
              : 'ratio';

        if (!forBatch) {
          const src = this.getActiveSourceDimensions();
          if (src) {
            const rect = this.getEffectiveCropRect(src.width, src.height);
            return {
              width,
              height,
              crop_mode: apiCropMode,
              crop_x: rect.x,
              crop_y: rect.y,
              crop_w: rect.w,
              crop_h: rect.h,
            };
          }
        }

        if (apiCropMode === 'ratio') {
          const preset = CROP_ASPECT_PRESETS.find((p) => p.id === this.cropMode);
          return {
            width: preset?.width ?? width,
            height: preset?.height ?? height,
            crop_mode: 'ratio',
            crop_x: null,
            crop_y: null,
            crop_w: null,
            crop_h: null,
          };
        }

        return {
          width: apiCropMode === 'keep_aspect' ? null : width,
          height: apiCropMode === 'keep_aspect' ? null : height,
          crop_mode: apiCropMode,
          crop_x: null,
          crop_y: null,
          crop_w: null,
          crop_h: null,
        };
      }
      case 'resize': {
        const w = parseInt(this.resizeWidth, 10);
        const h = parseInt(this.resizeHeight, 10);
        const width = Number.isFinite(w) && w > 0 ? w : null;
        const height = Number.isFinite(h) && h > 0 ? h : null;
        if (this.resizeMode === 'keep_aspect') {
          return {
            width,
            height,
            keep_aspect: true,
            fit_mode: 'contain',
            crop_x: null,
            crop_y: null,
            crop_w: null,
            crop_h: null,
          };
        }
        return {
          width,
          height,
          keep_aspect: false,
          fit_mode: 'stretch',
          crop_x: null,
          crop_y: null,
          crop_w: null,
          crop_h: null,
        };
      }
      case 'color_correction':
        return {
          brightness: this.colorAdjustments.brightness,
          contrast: this.colorAdjustments.contrast,
          saturation: this.colorAdjustments.saturation,
          vibrance: this.colorAdjustments.vibrance,
          temperature: this.colorAdjustments.temperature,
          tint: this.colorAdjustments.tint,
          red: this.colorAdjustments.red,
          green: this.colorAdjustments.green,
          blue: this.colorAdjustments.blue,
          sharpness: this.colorAdjustments.sharpness,
        };
      case 'presets': {
        if (!this.selectedPresetId) {
          return {};
        }
        return {
          preset_id: this.selectedPresetId,
          preset_intensity: this.presetIntensity,
          preset_options: this.getSelectedPresetOptions(),
        };
      }
      case 'ai_edit':
        return {
          prompt: this.aiEditPrompt.trim(),
          model_id: this.aiEditModelId,
        };
      case 'image_extend': {
        const px = this.getParsedExtendPx() ?? 256;
        const prompt = this.extendPrompt.trim();
        return {
          extend_direction: this.extendDirection,
          extend_px: px,
          model_id: this.extendModelId,
          prompt: prompt ? prompt : null,
        };
      }
      case 'generate_image':
      case 'magic_eraser':
      case 'watermark_remover':
        return {};
    }
  }

  // --- Worker RPC Operations ---

  private syncUndoMeta(meta: {
    can_undo?: boolean;
    last_undo_tool?: string | null;
    last_undo_filenames?: string[];
  }): void {
    if (typeof meta.can_undo === 'boolean') {
      this.canUndo = meta.can_undo;
    }
    if (meta.last_undo_tool !== undefined) {
      this.lastUndoTool = meta.last_undo_tool ?? null;
    } else if (!this.canUndo) {
      this.lastUndoTool = null;
    }
    if (Array.isArray(meta.last_undo_filenames)) {
      this.lastUndoFilenames = [...meta.last_undo_filenames];
    } else if (!this.canUndo) {
      this.lastUndoFilenames = [];
    }
  }

  private isCancellationError(err: unknown): boolean {
    if (this.cancelRequested) return true;
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /cancel|aborted|скас/i.test(msg);
  }

  private applyFileListEntries(
    entries: StudioFileEntry[],
    binary: Uint8Array,
    totalOutputVersions?: number,
    canUndo?: boolean,
    lastUndoTool?: string | null,
    lastUndoFilenames?: string[]
  ): void {
    const prevActive = this.activeFilename;
    this.revokeAllThumbUrls();
    this.files = entries.map((entry) => {
      let thumbUrl: string | null = null;
      if (entry.thumb_length > 0) {
        const slice = sliceToUint8Array(binary, entry.thumb_offset, entry.thumb_length);
        thumbUrl = this.createObjectUrl(slice, entry.thumb_mime);
      }
      return { ...entry, thumbUrl };
    });

    const validSet = new Set(this.files.map((f) => f.filename));
    for (const cachedName of Array.from(this.versionThumbCache.keys())) {
      if (!validSet.has(cachedName)) {
        this.clearVersionThumbCache(cachedName);
      }
    }
    for (const cachedName of Array.from(this.versionImageCache.keys())) {
      if (!validSet.has(cachedName)) {
        this.clearVersionImageCache(cachedName);
      }
    }
    for (const maskedName of Array.from(this.fileMasks.keys())) {
      if (!validSet.has(maskedName)) {
        this.fileMasks.delete(maskedName);
      }
    }
    for (const f of this.files) {
      this.syncMaskDimensionsForFile(f.filename);
    }

    if (typeof totalOutputVersions === 'number') {
      this.totalOutputVersions = totalOutputVersions;
    } else {
      this.totalOutputVersions = this.files.reduce(
        (acc, f) => acc + Math.max(0, this.getVersionCount(f) - 1),
        0
      );
    }
    this.syncUndoMeta({
      can_undo: canUndo,
      last_undo_tool: lastUndoTool,
      last_undo_filenames: lastUndoFilenames,
    });

    this.selectedOrder = this.selectedOrder.filter((name) => validSet.has(name));
    if (!this.activeFilename || !validSet.has(this.activeFilename)) {
      this.activeFilename = this.files[0]?.filename ?? null;
    }
    this.syncTransformDefaultsForActiveFile(this.activeFilename !== prevActive);
    this.syncLoupeVersionsForActiveFile(this.activeFilename !== prevActive);
  }

  private replaceFileEntry(entry: StudioFileEntry, binary: Uint8Array): StudioFileView {
    let thumbUrl: string | null = null;
    if (entry.thumb_length > 0 && binary.byteLength >= entry.thumb_offset + entry.thumb_length) {
      const slice = sliceToUint8Array(binary, entry.thumb_offset, entry.thumb_length);
      thumbUrl = this.createObjectUrl(slice, entry.thumb_mime);
    }
    const prev = this.files.find((f) => f.filename === entry.filename);
    if (prev?.thumbUrl) {
      if (thumbUrl) {
        this.revokeObjectUrl(prev.thumbUrl);
      } else {
        thumbUrl = prev.thumbUrl;
      }
    }
    const updated: StudioFileView = { ...entry, thumbUrl };
    const idx = this.files.findIndex((f) => f.filename === entry.filename);
    if (idx >= 0) {
      this.files = [...this.files.slice(0, idx), updated, ...this.files.slice(idx + 1)];
    } else {
      this.files = [...this.files, updated];
    }
    this.syncMaskDimensionsForFile(entry.filename);
    return updated;
  }

  public async refreshFiles(skipPreviewLoad = false): Promise<void> {
    if (!this.client || !this.client.isConnected()) return;
    this.isLoadingFiles = true;
    this.notify();
    try {
      const reply = await this.client.request('studio.list_files', null);
      const { meta, binary } = decodeEnvelope<StudioListFilesResult>(reply.payload);

      this.workingDir = meta.working_dir;
      this.accelerator = meta.accelerator;
      this.onnxProviders = meta.onnx_providers;
      this.applyDeviceDiagnostics(meta.device_diagnostics);
      this.toolSupportedFormats = meta.tool_supported_formats ?? {};
      this.applyFileListEntries(
        meta.files,
        binary,
        meta.total_output_versions,
        meta.can_undo,
        meta.last_undo_tool,
        meta.last_undo_filenames
      );
      this.hasLoadedInitialFiles = true;
      this.isLoadingFiles = false;
      this.notify();

      if (!skipPreviewLoad) {
        if (this.activeFilename) {
          await this.loadPreview(this.activeFilename);
        } else {
          this.clearPreviewCache();
        }
      }
    } finally {
      if (this.isLoadingFiles) {
        this.isLoadingFiles = false;
        this.notify();
      }
    }
  }

  public async uploadFiles(
    items: Array<{ name: string; bytes: Uint8Array }>
  ): Promise<number> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const valid = items.filter((item) => isSupportedImageFilename(item.name));
    const skipped = items.length - valid.length;
    if (valid.length === 0) {
      if (skipped > 0) {
        this.toast(this.tr('toast.unsupportedUpload'), true);
      }
      return 0;
    }

    this.isUploading = true;
    this.notify();
    let uploadedCount = 0;
    let lastUploadedName: string | null = null;

    try {
      for (const item of valid) {
        const cleanName = item.name.split(/[\\/]/).pop() || item.name;
        const reply = await this.client.request(
          'studio.upload_files',
          { filename: cleanName, overwrite: true },
          item.bytes
        );
        const { meta } = decodeEnvelope<StudioUploadResult>(reply.payload);
        this.invalidatePreview(meta.file.filename);
        this.clearVersionThumbCache(meta.file.filename);
        lastUploadedName = meta.file.filename;
        uploadedCount += 1;
      }

      let uploadedActiveChanged = false;
      if (lastUploadedName) {
        if (this.activeFilename !== lastUploadedName) {
          this.canvasZoomMode = 'auto';
          uploadedActiveChanged = true;
        }
        this.activeFilename = lastUploadedName;
      }
      await this.refreshFiles();
      if (uploadedActiveChanged) {
        this.syncTransformDefaultsForActiveFile(true);
        this.notify();
      }

      if (skipped > 0) {
        this.toast(
          this.tr('toast.uploadedSkipped', {
            uploaded: uploadedCount,
            skipped,
          })
        );
      } else {
        this.toast(this.tr('toast.uploadedAll', { uploaded: uploadedCount }));
      }
      return uploadedCount;
    } finally {
      this.isUploading = false;
      this.notify();
    }
  }

  public async loadPreview(filename: string, forceRefresh = false): Promise<StudioPreviewUrls | null> {
    if (!this.client || !this.client.isConnected()) return null;
    if (!forceRefresh && this.previewCache.has(filename)) {
      const cached = this.previewCache.get(filename)!;
      if (this.activeFilename === filename) {
        this.activePreview = cached;
      }
      this.notify();
      return cached;
    }

    const reqId = ++this.previewRequestVersion;
    const reply = await this.client.request('studio.get_image', {
      filename,
      variant: 'both',
      for_download: false,
    });
    const { meta, binary } = decodeEnvelope<StudioGetImageResult>(reply.payload);

    let originalUrl: string | null = null;
    let outputUrl: string | null = null;
    if (meta.original_length > 0) {
      const origSlice = sliceToUint8Array(binary, meta.original_offset, meta.original_length);
      originalUrl = this.createObjectUrl(origSlice, meta.original_mime);
    }
    if (meta.is_processed && meta.output_length > 0 && meta.output_mime) {
      const outSlice = sliceToUint8Array(binary, meta.output_offset, meta.output_length);
      outputUrl = this.createObjectUrl(outSlice, meta.output_mime);
    }

    const preview: StudioPreviewUrls = {
      filename: meta.filename,
      isProcessed: meta.is_processed,
      originalUrl,
      outputUrl,
      outputFilename: meta.output_filename ?? null,
    };

    const old = this.previewCache.get(meta.filename);
    if (old) {
      if (old.originalUrl) this.revokeObjectUrl(old.originalUrl);
      if (old.outputUrl) this.revokeObjectUrl(old.outputUrl);
    }
    this.previewCache.set(meta.filename, preview);
    if (this.activeFilename === meta.filename || reqId === this.previewRequestVersion) {
      this.activePreview = preview;
    }
    this.notify();
    return preview;
  }

  public async loadVersionThumbnails(
    filename: string,
    forceRefresh = false
  ): Promise<Map<string, string>> {
    if (!forceRefresh && this.versionThumbCache.has(filename)) {
      return this.versionThumbCache.get(filename)!;
    }
    if (!this.client || !this.client.isConnected()) {
      return this.versionThumbCache.get(filename) ?? new Map();
    }

    const reply = await this.client.request('studio.get_version_thumbnails', { filename });
    const { meta, binary } = decodeEnvelope<StudioGetVersionThumbnailsResult>(reply.payload);
    const nextMap = new Map<string, string>();
    for (const item of meta.thumbnails) {
      if (item.thumb_length > 0) {
        const slice = sliceToUint8Array(binary, item.thumb_offset, item.thumb_length);
        nextMap.set(item.version_id, this.createObjectUrl(slice, item.thumb_mime));
      }
    }

    this.clearVersionThumbCache(meta.filename);
    this.versionThumbCache.set(meta.filename, nextMap);
    this.notify();
    return nextMap;
  }

  private async preloadSelectedPreviews(): Promise<void> {
    const front = this.selectedOrder[0];
    if (!front || this.previewCache.has(front)) return;
    try {
      await this.loadPreview(front);
    } catch {
      // Non-fatal preload failure
    }
  }

  public async cancelActiveJob(): Promise<boolean> {
    if (!this.isProcessing || this.isCancelling || !this.activeJobId) {
      return false;
    }
    this.cancelRequested = true;
    this.isCancelling = true;
    this.notify();
    if (!this.client || !this.client.isConnected()) {
      return true;
    }
    try {
      const reply = await this.client.request('studio.cancel', {
        job_id: this.activeJobId,
      });
      const { meta } = decodeEnvelope<StudioCancelResult>(reply.payload);
      return Boolean(meta.cancelled);
    } catch {
      return false;
    }
  }

  public async generateImage(): Promise<StudioFileEntry | null> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const prompt = this.generatePrompt.trim();
    if (!prompt) {
      throw new Error(this.tr('error.promptRequired'));
    }
    const dims = this.getParsedGenerateDimensions();
    if (!dims) {
      throw new Error(
        this.tr('error.generateDimsInvalid', { min: GEN_MIN_DIM, max: GEN_MAX_DIM })
      );
    }

    const jobId = `job-${Date.now()}`;
    this.activeJobId = jobId;
    this.cancelRequested = false;
    this.isCancelling = false;
    this.isProcessing = true;
    this.lastTaskActualDevice = null;
    this.lastTaskFallbackReason = null;
    this.progress = {
      job_id: jobId,
      filename: 'gen',
      index: 0,
      total: 1,
      percent: 0,
      stage: 'preparing',
    };
    this.notify();

    try {
      const reply = await this.client.request('studio.generate', {
        prompt,
        model_id: this.generateModelId,
        width: dims.width,
        height: dims.height,
        output_format: this.outputFormat,
        job_id: jobId,
      });
      if (this.cancelRequested) {
        await this.refreshFiles(true);
        if (this.activeFilename) {
          await this.loadPreview(this.activeFilename, true);
        } else {
          this.clearPreviewCache();
        }
        this.toast(this.tr('toast.jobCancelled'));
        return null;
      }
      const { meta } = decodeEnvelope<StudioGenerateResult>(reply.payload);
      if (meta.actual_device !== undefined) {
        this.lastTaskActualDevice = meta.actual_device ?? null;
      }
      if (meta.fallback_reason !== undefined) {
        this.lastTaskFallbackReason = meta.fallback_reason ?? null;
      }
      this.syncUndoMeta(meta);
      if (this.selectionMode === 'selecting') {
        this.selectionMode = 'none';
        this.selectedOrder = [];
      }
      this.invalidatePreview(meta.file.filename);
      this.clearVersionThumbCache(meta.file.filename);
      this.activeFilename = meta.file.filename;
      this.canvasZoomMode = 'auto';
      await this.refreshFiles(true);
      await this.loadPreview(meta.file.filename, true);
      if (this.loupeEnabled && this.canUseLoupe) {
        await this.ensureLoupeVersionsLoaded();
      }
      this.lastAppliedToolSnapshot.set(
        'generate_image',
        this.getToolParamSnapshot('generate_image')
      );
      this.toast(this.tr('toast.generated', { filename: meta.file.filename }));
      if (meta.fallback_reason) {
        this.toast(this.tr('toast.gpuFallbackTask', { reason: meta.fallback_reason }), true);
      }
      return meta.file;
    } catch (err) {
      if (this.isCancellationError(err)) {
        try {
          await this.refreshFiles(true);
          if (this.activeFilename) {
            await this.loadPreview(this.activeFilename, true);
          } else {
            this.clearPreviewCache();
          }
        } catch {
          // Ignore refresh error while recovering from cancellation
        }
        this.toast(this.tr('toast.jobCancelled'));
        return null;
      }
      throw err;
    } finally {
      this.isProcessing = false;
      this.isCancelling = false;
      this.cancelRequested = false;
      this.activeJobId = null;
      this.progress = null;
      this.notify();
    }
  }

  public async applyActiveTool(): Promise<void> {
    await this.processCurrent();
  }

  public async processCurrent(): Promise<void> {
    if (this.tool === 'generate_image') {
      await this.generateImage();
      return;
    }
    if (!this.activeFilename) return;
    await this.runProcess([this.activeFilename], false);
  }

  public async processSelected(): Promise<void> {
    if (this.selectedOrder.length === 0) return;
    await this.runProcess([...this.selectedOrder], true);
  }

  public async applyFormatNow(): Promise<void> {
    if (!this.canApplyFormatNow || !this.activeFilename) return;
    await this.runProcess([this.activeFilename], false, 'convert');
  }

  private async runProcess(
    filenames: string[],
    forBatch = false,
    toolOverride?: StudioProcessMeta['tool']
  ): Promise<void> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    if (!toolOverride && this.tool === 'generate_image') {
      await this.generateImage();
      return;
    }
    if (filenames.length === 0) return;

    const toolToRun: StudioProcessMeta['tool'] =
      toolOverride ?? (this.tool === 'generate_image' ? 'convert' : this.tool);
    if (toolToRun === 'color_correction' && !this.hasColorAdjustments()) {
      throw new Error(this.tr('error.colorAdjustRequired'));
    }
    if (toolToRun === 'presets' && !this.selectedPresetId) {
      throw new Error(this.tr('error.presetSelectRequired'));
    }
    if (toolToRun === 'ai_edit') {
      if (!this.aiEditPrompt.trim()) {
        throw new Error(this.tr('error.promptRequired'));
      }
      for (const fname of filenames) {
        if (!this.isMaskActiveAndNonEmpty(fname)) {
          throw new Error(this.tr('error.aiEditMaskRequired'));
        }
      }
    }
    if (toolToRun === 'image_extend' && this.getParsedExtendPx() === null) {
      throw new Error(
        this.tr('error.extendSizeInvalid', { min: EXTEND_MIN_PX, max: EXTEND_MAX_PX })
      );
    }
    const baseParams = toolOverride === 'convert' ? {} : this.buildProcessParams(forBatch);
    const jobId = `job-${Date.now()}`;

    const maskPayloads = filenames.map((fname) => this.getMaskPayloadForFile(fname, toolToRun));
    const hasAnyMask = maskPayloads.some((m) => Boolean(m && m.byteLength > 0));
    const runPerFileWithMasks =
      filenames.length > 1 && toolToRun !== 'convert' && isMaskAwareTool(toolToRun) && hasAnyMask;

    this.activeJobId = jobId;
    this.cancelRequested = false;
    this.isCancelling = false;
    this.isProcessing = true;
    this.lastTaskActualDevice = null;
    this.lastTaskFallbackReason = null;
    this.progress = {
      job_id: jobId,
      filename: filenames[0],
      index: 0,
      total: filenames.length,
      percent: 0,
      stage: 'starting',
    };
    this.notify();

    try {
      const processedFiles: StudioFileEntry[] = [];
      let latestCanUndo: boolean | undefined;
      let latestLastUndoTool: string | null | undefined;
      let latestLastUndoFilenames: string[] | undefined;
      let latestTotalVersions: number | undefined;
      let latestActualDevice: string | null | undefined;
      let latestFallbackReason: string | null | undefined;

      if (runPerFileWithMasks) {
        for (let i = 0; i < filenames.length; i += 1) {
          if (this.cancelRequested) break;
          const fname = filenames[i];
          const maskBytes = maskPayloads[i];
          const hasMask = Boolean(maskBytes && maskBytes.byteLength > 0);
          const itemJobId = `${jobId}-${i}`;
          this.activeJobId = itemJobId;
          this.progress = {
            job_id: itemJobId,
            filename: fname,
            index: i,
            total: filenames.length,
            percent: Math.round((i / filenames.length) * 100),
            stage: 'starting',
          };
          this.notify();

          const itemMeta: StudioProcessMeta = {
            filenames: [fname],
            tool: toolToRun,
            params: baseParams,
            output_format: this.outputFormat,
            job_id: itemJobId,
            has_mask: hasMask,
            mask_mime: hasMask ? 'image/png' : null,
          };
          const reply = await this.client.request(
            'studio.process',
            itemMeta,
            hasMask && maskBytes ? maskBytes : new Uint8Array(0)
          );
          const { meta } = decodeEnvelope<StudioProcessResult>(reply.payload);
          processedFiles.push(...meta.processed_files);
          if (typeof meta.can_undo === 'boolean') latestCanUndo = meta.can_undo;
          if (meta.last_undo_tool !== undefined) latestLastUndoTool = meta.last_undo_tool;
          if (Array.isArray(meta.last_undo_filenames)) {
            latestLastUndoFilenames = meta.last_undo_filenames;
          }
          if (typeof meta.total_output_versions === 'number') {
            latestTotalVersions = meta.total_output_versions;
          }
          if (meta.actual_device !== undefined && meta.actual_device !== null) {
            latestActualDevice = meta.actual_device;
          }
          if (meta.fallback_reason) {
            latestFallbackReason = meta.fallback_reason;
          }
        }
      } else {
        const singleMask = filenames.length === 1 ? maskPayloads[0] : undefined;
        const hasMask = Boolean(singleMask && singleMask.byteLength > 0);
        const payloadMeta: StudioProcessMeta = {
          filenames,
          tool: toolToRun,
          params: baseParams,
          output_format: this.outputFormat,
          job_id: jobId,
          has_mask: hasMask,
          mask_mime: hasMask ? 'image/png' : null,
        };
        const reply = await this.client.request(
          'studio.process',
          payloadMeta,
          hasMask && singleMask ? singleMask : new Uint8Array(0)
        );
        const { meta } = decodeEnvelope<StudioProcessResult>(reply.payload);
        processedFiles.push(...meta.processed_files);
        if (typeof meta.can_undo === 'boolean') latestCanUndo = meta.can_undo;
        if (meta.last_undo_tool !== undefined) latestLastUndoTool = meta.last_undo_tool;
        if (Array.isArray(meta.last_undo_filenames)) {
          latestLastUndoFilenames = meta.last_undo_filenames;
        }
        if (typeof meta.total_output_versions === 'number') {
          latestTotalVersions = meta.total_output_versions;
        }
        if (meta.actual_device !== undefined) {
          latestActualDevice = meta.actual_device;
        }
        if (meta.fallback_reason !== undefined) {
          latestFallbackReason = meta.fallback_reason;
        }
      }

      if (this.cancelRequested) {
        await this.refreshFiles(true);
        if (this.activeFilename) {
          await this.loadPreview(this.activeFilename, true);
        } else {
          this.clearPreviewCache();
        }
        this.toast(this.tr('toast.jobCancelled'));
        return;
      }

      for (const f of processedFiles) {
        this.invalidatePreview(f.filename);
        this.clearVersionThumbCache(f.filename);
      }
      if (latestActualDevice !== undefined) {
        this.lastTaskActualDevice = latestActualDevice ?? null;
      }
      if (latestFallbackReason !== undefined) {
        this.lastTaskFallbackReason = latestFallbackReason ?? null;
      }
      this.syncUndoMeta({
        can_undo: latestCanUndo,
        last_undo_tool: latestLastUndoTool,
        last_undo_filenames: latestLastUndoFilenames,
      });
      if (typeof latestTotalVersions === 'number') {
        this.totalOutputVersions = latestTotalVersions;
      }
      if (toolToRun === 'color_correction') {
        this.colorAdjustments = createDefaultColorAdjustments();
      } else if (toolToRun === 'presets') {
        this.presetPreviewActive = false;
      }
      await this.refreshFiles(true);
      if (this.activeFilename) {
        await this.loadPreview(this.activeFilename, true);
        if (this.loupeEnabled && this.canUseLoupe) {
          await this.ensureLoupeVersionsLoaded();
        }
      } else {
        this.clearPreviewCache();
      }
      if (this.selectionMode === 'selecting' && this.selectedOrder.length > 1) {
        await this.preloadSelectedPreviews();
      }
      if (toolToRun !== 'convert') {
        this.lastAppliedToolSnapshot.set(
          toolToRun as StudioTool,
          this.getToolParamSnapshot(toolToRun as StudioTool)
        );
      }
      this.toast(
        toolToRun === 'convert'
          ? this.tr('toast.converted', {
              count: processedFiles.length,
              format: this.outputFormat.toUpperCase(),
            })
          : this.tr('toast.processed', {
              count: processedFiles.length,
              tool: toolToRun,
            })
      );
      if (this.lastTaskFallbackReason) {
        this.toast(
          this.tr('toast.gpuFallbackTask', { reason: this.lastTaskFallbackReason }),
          true
        );
      }
    } catch (err) {
      if (this.isCancellationError(err)) {
        try {
          await this.refreshFiles(true);
          if (this.activeFilename) {
            await this.loadPreview(this.activeFilename, true);
          } else {
            this.clearPreviewCache();
          }
        } catch {
          // Ignore refresh error while recovering from cancellation
        }
        this.toast(this.tr('toast.jobCancelled'));
        return;
      }
      throw err;
    } finally {
      this.isProcessing = false;
      this.isCancelling = false;
      this.cancelRequested = false;
      this.activeJobId = null;
      this.progress = null;
      this.notify();
    }
  }

  public resetToolParameters(tool: StudioTool = this.tool): void {
    switch (tool) {
      case 'upscale':
        this.upscaleScale = 2;
        break;
      case 'remove_bg':
        this.removeBgMode = 'transparent';
        this.removeBgColor = '#0a84ff';
        break;
      case 'blur_bg':
        this.blurLevel = 40;
        break;
      case 'crop': {
        this.cropMode = 'keep_aspect';
        this.cropAspectPreset = null;
        this.cropRect = null;
        this.cropCustomMoved = false;
        const src = this.getActiveSourceDimensions();
        if (src) {
          const dims = computeMaxCropPixelDimensions(src.width, src.height, 'keep_aspect');
          this.cropWidth = String(dims.width);
          this.cropHeight = String(dims.height);
        } else {
          this.cropWidth = '';
          this.cropHeight = '';
        }
        break;
      }
      case 'resize': {
        this.resizeMode = 'keep_aspect';
        const src = this.getActiveSourceDimensions();
        if (src) {
          this.resizeWidth = String(src.width);
          this.resizeHeight = String(src.height);
        } else {
          this.resizeWidth = '1024';
          this.resizeHeight = '';
        }
        break;
      }
      case 'color_correction':
        this.colorAdjustments = createDefaultColorAdjustments();
        break;
      case 'presets':
        this.selectedPresetId = null;
        this.presetIntensity = 100;
        this.presetPreviewActive = false;
        break;
      case 'generate_image':
        this.generatePrompt = '';
        this.generateModelId = 'sd_turbo';
        this.generateSizeMode = 'keep_aspect';
        this.generateWidth = '512';
        this.generateHeight = '512';
        this.generateAspectRatio = 1;
        break;
      case 'ai_edit':
        this.aiEditPrompt = '';
        this.aiEditModelId = 'sd_15_inpaint';
        break;
      case 'image_extend':
        this.extendDirection = 'right';
        this.extendPx = '256';
        this.extendModelId = 'sd_15_inpaint';
        this.extendPrompt = '';
        break;
      case 'enhance':
      case 'magic_eraser':
      case 'watermark_remover':
        break;
    }
    this.lastAppliedToolSnapshot.delete(tool);
    this.notify();
  }

  public async resetActiveTool(): Promise<void> {
    if (this.isBusy) return;
    const tool = this.tool;
    const undoMatch = this.canUndoLastToolAction(tool, this.activeFilename);
    const dirty = this.hasToolDirtyState(tool);
    const matchesLastApplied =
      this.lastAppliedToolSnapshot.get(tool) === this.getToolParamSnapshot(tool);

    if (undoMatch && (!dirty || matchesLastApplied)) {
      if (tool === 'presets') {
        this.presetPreviewActive = false;
      }
      this.lastAppliedToolSnapshot.delete(tool);
      await this.undoLastAction({
        tool,
        filename: tool === 'generate_image' ? null : this.activeFilename,
      });
      return;
    }

    if (dirty) {
      this.resetToolParameters(tool);
    }
  }

  public async restoreSingle(filename: string): Promise<void> {
    if (!this.client || !this.client.isConnected()) return;
    const reply = await this.client.request('studio.restore', {
      filename,
      restore_all: false,
    });
    const { meta } = decodeEnvelope<StudioRestoreResult>(reply.payload);
    this.invalidatePreview(filename);
    this.clearVersionThumbCache(filename);
    this.syncUndoMeta(meta);
    if (typeof meta.total_output_versions === 'number') {
      this.totalOutputVersions = meta.total_output_versions;
    }
    await this.refreshFiles(true);
    if (this.activeFilename === filename) {
      await this.loadPreview(filename, true);
    } else if (this.activeFilename) {
      await this.loadPreview(this.activeFilename);
    } else {
      this.clearPreviewCache();
    }
    if (meta.restored_count > 0) {
      this.toast(this.tr('toast.restoredSingle', { filename }));
    }
  }

  public async restoreAll(): Promise<void> {
    if (!this.client || !this.client.isConnected()) return;
    const reply = await this.client.request('studio.restore', {
      filename: null,
      restore_all: true,
    });
    const { meta } = decodeEnvelope<StudioRestoreResult>(reply.payload);
    this.clearPreviewCache();
    this.clearVersionThumbCache();
    this.syncUndoMeta(meta);
    if (typeof meta.total_output_versions === 'number') {
      this.totalOutputVersions = meta.total_output_versions;
    }
    await this.refreshFiles(true);
    if (this.activeFilename) {
      await this.loadPreview(this.activeFilename, true);
    }
    this.toast(this.tr('toast.restoredAll', { count: meta.restored_count }));
  }

  public async fetchOutputFileBlob(
    filename: string
  ): Promise<{ filename: string; blob: Blob }> {
    return this.fetchVersionBlob(filename, 'output');
  }

  public async fetchVersionBlob(
    filename: string,
    variant: 'original' | 'output',
    versionId?: string
  ): Promise<{ filename: string; blob: Blob }> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const reply = await this.client.request('studio.get_image', {
      filename,
      variant,
      version_id: versionId ?? null,
      for_download: true,
    });
    const { meta, binary } = decodeEnvelope<StudioGetImageResult>(reply.payload);
    if (variant === 'output') {
      if (!meta.is_processed || meta.output_length <= 0 || !meta.output_mime) {
        throw new Error(this.tr('error.noProcessedOutput', { filename }));
      }
      const slice = sliceToUint8Array(binary, meta.output_offset, meta.output_length);
      return {
        filename: meta.output_filename || filename,
        blob: uint8ArrayToBlob(slice, meta.output_mime),
      };
    }
    if (meta.original_length <= 0) {
      throw new Error(this.tr('error.originalBytesUnavailable', { filename }));
    }
    const slice = sliceToUint8Array(binary, meta.original_offset, meta.original_length);
    return {
      filename: meta.filename || filename,
      blob: uint8ArrayToBlob(slice, meta.original_mime),
    };
  }

  public async takeVersionIntoWork(filename: string, versionId: string): Promise<void> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const file = this.files.find((f) => f.filename === filename);
    if (!file) return;
    if (this.selectionMode === 'selecting') {
      this.selectionMode = 'none';
      this.selectedOrder = [];
    }
    const changed = this.activeFilename !== filename;
    if (changed) {
      this.canvasZoomMode = 'auto';
    }
    this.activeFilename = filename;

    const reply = await this.client.request('studio.select_version', {
      filename,
      version_id: versionId,
    });
    const { meta, binary } = decodeEnvelope<StudioSelectVersionResult>(reply.payload);
    this.replaceFileEntry(meta.file, binary);
    this.syncUndoMeta(meta);
    this.totalOutputVersions = meta.total_output_versions;
    this.invalidatePreview(filename);
    this.syncTransformDefaultsForActiveFile(true);
    this.syncLoupeVersionsForActiveFile(true);
    this.notify();
    await this.loadPreview(filename, true);
    if (this.loupeEnabled && this.canUseLoupe) {
      await this.ensureLoupeVersionsLoaded();
    }
  }

  public async deleteVersion(filename: string, versionId: string): Promise<void> {
    if (versionId === 'original') {
      throw new Error(this.tr('error.cannotDeleteOriginal'));
    }
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const reply = await this.client.request('studio.delete_version', {
      filename,
      version_id: versionId,
    });
    const { meta, binary } = decodeEnvelope<StudioDeleteVersionResult>(reply.payload);
    this.clearVersionThumbCache(filename);
    this.invalidatePreview(filename);
    this.replaceFileEntry(meta.file, binary);
    this.syncUndoMeta(meta);
    this.totalOutputVersions = meta.total_output_versions;
    this.syncTransformDefaultsForActiveFile(true);
    this.syncLoupeVersionsForActiveFile(true);
    this.notify();
    if (this.activeFilename === filename) {
      await this.loadPreview(filename, true);
      if (this.loupeEnabled && this.canUseLoupe) {
        await this.ensureLoupeVersionsLoaded();
      }
    }
    this.toast(
      this.tr('toast.versionDeleted', {
        version: meta.deleted_version_id,
        filename,
      })
    );
  }

  public async undoLastAction(expected?: {
    tool?: string | null;
    filename?: string | null;
  }): Promise<void> {
    if (!this.client || !this.client.isConnected() || this.isBusy || !this.canUndo) {
      return;
    }
    this.isProcessing = true;
    this.notify();
    try {
      const undoPayload =
        expected && (expected.tool || expected.filename)
          ? {
              tool: expected.tool ?? null,
              filename: expected.filename ?? null,
            }
          : {};
      const reply = await this.client.request('studio.undo', undoPayload);
      const { meta, binary } = decodeEnvelope<StudioUndoResult>(reply.payload);
      if (meta.removed.length === 0 && !meta.undone_tool && expected?.tool) {
        this.syncUndoMeta(meta);
        this.toast(this.tr('toast.undoneNoMatch', { tool: expected.tool }));
        return;
      }
      for (const item of meta.removed) {
        this.invalidatePreview(item.filename);
        this.clearVersionThumbCache(item.filename);
      }
      this.applyFileListEntries(
        meta.files,
        binary,
        meta.total_output_versions,
        meta.can_undo,
        meta.last_undo_tool,
        meta.last_undo_filenames
      );
      this.syncTransformDefaultsForActiveFile(true);
      this.syncLoupeVersionsForActiveFile(true);
      this.notify();
      if (this.activeFilename) {
        await this.loadPreview(this.activeFilename, true);
        if (this.loupeEnabled && this.canUseLoupe) {
          await this.ensureLoupeVersionsLoaded();
        }
      } else {
        this.clearPreviewCache();
      }
      this.toast(
        this.tr('toast.undone', {
          tool: meta.undone_tool,
          count: meta.removed.length,
        })
      );
    } finally {
      this.isProcessing = false;
      this.progress = null;
      this.notify();
    }
  }

  public async fetchAllOutputZip(): Promise<{ filename: string; blob: Blob; fileCount: number }> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const reply = await this.client.request('studio.download_zip', null);
    const { meta, binary } = decodeEnvelope<StudioDownloadZipResult>(reply.payload);
    return {
      filename: meta.filename || 'ai-photo-studio-output.zip',
      blob: uint8ArrayToBlob(binary, 'application/zip'),
      fileCount: meta.file_count,
    };
  }

  public async openProjectFolder(): Promise<StudioOpenFolderResult> {
    if (!this.client || !this.client.isConnected()) {
      throw new Error(this.tr('error.workerNotConnected'));
    }
    const reply = await this.client.request('studio.open_folder', null);
    const { meta } = decodeEnvelope<StudioOpenFolderResult>(reply.payload);
    const targetPath = meta.path || this.workingDir;
    if (meta.opened) {
      this.toast(this.tr('toast.folderOpened', { path: targetPath }));
    } else {
      const copied = targetPath ? await this.copyToClipboardHook(targetPath) : false;
      if (copied) {
        this.toast(this.tr('toast.folderCopied', { path: targetPath }));
      } else {
        this.toast(this.tr('toast.folderPath', { path: targetPath }));
      }
    }
    return meta;
  }
}
