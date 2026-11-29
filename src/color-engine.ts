export type ColorCorrectionKey =
  | 'brightness'
  | 'contrast'
  | 'saturation'
  | 'vibrance'
  | 'temperature'
  | 'tint'
  | 'red'
  | 'green'
  | 'blue'
  | 'sharpness';

export interface ColorCorrectionAdjustments {
  brightness: number;
  contrast: number;
  saturation: number;
  vibrance: number;
  temperature: number;
  tint: number;
  red: number;
  green: number;
  blue: number;
  sharpness: number;
}

export interface ColorSliderDef {
  key: ColorCorrectionKey;
  label: string;
  ukLabel: string;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  group: 'tone' | 'color' | 'rgb' | 'detail';
}

export const COLOR_SLIDER_DEFS: ReadonlyArray<ColorSliderDef> = [
  {
    key: 'brightness',
    label: 'Brightness',
    ukLabel: 'Яскравість',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'tone',
  },
  {
    key: 'contrast',
    label: 'Contrast',
    ukLabel: 'Контраст',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'tone',
  },
  {
    key: 'saturation',
    label: 'Saturation',
    ukLabel: 'Насиченість',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'color',
  },
  {
    key: 'vibrance',
    label: 'Vibrance',
    ukLabel: 'Жвавість',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'color',
  },
  {
    key: 'temperature',
    label: 'Temperature',
    ukLabel: 'Температура',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'color',
  },
  {
    key: 'tint',
    label: 'Tint',
    ukLabel: 'Відтінок',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'color',
  },
  {
    key: 'red',
    label: 'Red',
    ukLabel: 'Червоний (R)',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'rgb',
  },
  {
    key: 'green',
    label: 'Green',
    ukLabel: 'Зелений (G)',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'rgb',
  },
  {
    key: 'blue',
    label: 'Blue',
    ukLabel: 'Синій (B)',
    min: -100,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'rgb',
  },
  {
    key: 'sharpness',
    label: 'Sharpness',
    ukLabel: 'Різкість',
    min: 0,
    max: 100,
    defaultValue: 0,
    step: 1,
    group: 'detail',
  },
] as const;

export function createDefaultColorAdjustments(): ColorCorrectionAdjustments {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    vibrance: 0,
    temperature: 0,
    tint: 0,
    red: 0,
    green: 0,
    blue: 0,
    sharpness: 0,
  };
}

export function clampColorAdjustment(key: ColorCorrectionKey, raw: number): number {
  const def = COLOR_SLIDER_DEFS.find((d) => d.key === key);
  const min = def?.min ?? -100;
  const max = def?.max ?? 100;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

export function hasAnyColorAdjustments(adj: Readonly<ColorCorrectionAdjustments>): boolean {
  return (
    Math.abs(adj.brightness) > 1e-6 ||
    Math.abs(adj.contrast) > 1e-6 ||
    Math.abs(adj.saturation) > 1e-6 ||
    Math.abs(adj.vibrance) > 1e-6 ||
    Math.abs(adj.temperature) > 1e-6 ||
    Math.abs(adj.tint) > 1e-6 ||
    Math.abs(adj.red) > 1e-6 ||
    Math.abs(adj.green) > 1e-6 ||
    Math.abs(adj.blue) > 1e-6 ||
    Math.abs(adj.sharpness) > 1e-6
  );
}

export type PresetId =
  | 'sepia'
  | 'monochrome'
  | 'old_photo'
  | 'vintage_film'
  | 'cinematic'
  | 'golden_hour'
  | 'cool_arctic'
  | 'vivid_pop'
  | 'matte_pastel'
  | 'noir'
  | 'bleach_bypass'
  | 'cyberpunk'
  | 'cross_process'
  | 'warm_portrait';

export type PresetOptionDef =
  | {
      kind: 'range';
      key: string;
      label: string;
      min: number;
      max: number;
      step: number;
      defaultValue: number;
    }
  | {
      kind: 'enum';
      key: string;
      label: string;
      choices: ReadonlyArray<{ value: string; label: string }>;
      defaultValue: string;
    };

export interface PresetDefinition {
  id: PresetId;
  name: string;
  description: string;
  swatchColors: readonly [string, string, string];
  options: ReadonlyArray<PresetOptionDef>;
}

export const CURATED_PRESETS: ReadonlyArray<PresetDefinition> = [
  {
    id: 'sepia',
    name: 'Sepia',
    description: 'Класичний теплий тон сепії',
    swatchColors: ['#8c5b32', '#c89b6a', '#f2dcb8'],
    options: [
      { kind: 'range', key: 'warmth', label: 'Warmth', min: 0, max: 100, step: 1, defaultValue: 50 },
      { kind: 'range', key: 'fade', label: 'Fade', min: 0, max: 100, step: 1, defaultValue: 15 },
    ],
  },
  {
    id: 'monochrome',
    name: 'Monochrome',
    description: 'Чорно-білий режим із кольоровими фільтрами',
    swatchColors: ['#181b20', '#7e848d', '#edf0f4'],
    options: [
      { kind: 'range', key: 'contrast', label: 'Contrast', min: -50, max: 50, step: 1, defaultValue: 15 },
      {
        kind: 'enum',
        key: 'channel_filter',
        label: 'Channel Filter',
        choices: [
          { value: 'neutral', label: 'Neutral' },
          { value: 'red', label: 'Red' },
          { value: 'green', label: 'Green' },
          { value: 'blue', label: 'Blue' },
        ],
        defaultValue: 'neutral',
      },
    ],
  },
  {
    id: 'old_photo',
    name: 'Old Photo',
    description: 'Ефект старого архівного фото з пожовтінням та зерном',
    swatchColors: ['#4a3520', '#9f7f4e', '#e7cf98'],
    options: [
      { kind: 'range', key: 'grain', label: 'Grain', min: 0, max: 100, step: 1, defaultValue: 40 },
      { kind: 'range', key: 'vignette', label: 'Vignette', min: 0, max: 100, step: 1, defaultValue: 45 },
      { kind: 'range', key: 'yellowing', label: 'Yellowing', min: 0, max: 100, step: 1, defaultValue: 55 },
    ],
  },
  {
    id: 'vintage_film',
    name: 'Vintage Film',
    description: 'Аналогова плівка з м’якими тінями та делікатним зерном',
    swatchColors: ['#2e4742', '#9c8669', '#eadcc4'],
    options: [
      { kind: 'range', key: 'matte', label: 'Matte', min: 0, max: 100, step: 1, defaultValue: 35 },
      { kind: 'range', key: 'grain', label: 'Grain', min: 0, max: 100, step: 1, defaultValue: 25 },
    ],
  },
  {
    id: 'cinematic',
    name: 'Cinematic',
    description: 'Кіношний грейдинг Teal Shadows & Orange Highlights',
    swatchColors: ['#0f4f5c', '#5c7c7a', '#eb8d44'],
    options: [
      { kind: 'range', key: 'teal_shadows', label: 'Teal Shadows', min: 0, max: 100, step: 1, defaultValue: 55 },
      { kind: 'range', key: 'orange_highlights', label: 'Orange Highlights', min: 0, max: 100, step: 1, defaultValue: 55 },
    ],
  },
  {
    id: 'golden_hour',
    name: 'Golden Hour',
    description: 'Тепле вечірнє сонце і м’яке світіння світлих зон',
    swatchColors: ['#7d3c16', '#de8a31', '#ffe099'],
    options: [
      { kind: 'range', key: 'sun_glow', label: 'Sun Glow', min: 0, max: 100, step: 1, defaultValue: 50 },
      { kind: 'range', key: 'warmth', label: 'Warmth', min: 0, max: 100, step: 1, defaultValue: 60 },
    ],
  },
  {
    id: 'cool_arctic',
    name: 'Cool Arctic',
    description: 'Кришталева прохолода з морозним тоном та чіткістю',
    swatchColors: ['#183f61', '#5ca2cf', '#d7f0ff'],
    options: [
      { kind: 'range', key: 'frost_tint', label: 'Frost Tint', min: 0, max: 100, step: 1, defaultValue: 50 },
      { kind: 'range', key: 'crispness', label: 'Crispness', min: 0, max: 100, step: 1, defaultValue: 35 },
    ],
  },
  {
    id: 'vivid_pop',
    name: 'Vivid Pop',
    description: 'Енергійний буст кольору та локальної деталізації',
    swatchColors: ['#e02d73', '#279eff', '#ffd23f'],
    options: [
      { kind: 'range', key: 'color_boost', label: 'Color Boost', min: 0, max: 100, step: 1, defaultValue: 60 },
      { kind: 'range', key: 'clarity', label: 'Clarity', min: 0, max: 100, step: 1, defaultValue: 40 },
    ],
  },
  {
    id: 'matte_pastel',
    name: 'Matte Pastel',
    description: 'Матова пастельна легкість із м’яким контрастом',
    swatchColors: ['#8c7d96', '#d8b7c6', '#f7ece9'],
    options: [
      { kind: 'range', key: 'fade', label: 'Fade', min: 0, max: 100, step: 1, defaultValue: 50 },
      { kind: 'range', key: 'softness', label: 'Softness', min: 0, max: 100, step: 1, defaultValue: 30 },
    ],
  },
  {
    id: 'noir',
    name: 'Noir',
    description: 'Драматичний висококонтрастний Ч/Б з глибокими тінями',
    swatchColors: ['#070709', '#3f4148', '#d9dde4'],
    options: [
      { kind: 'range', key: 'shadow_depth', label: 'Shadow Depth', min: 0, max: 100, step: 1, defaultValue: 60 },
      { kind: 'range', key: 'vignette', label: 'Vignette', min: 0, max: 100, step: 1, defaultValue: 55 },
    ],
  },
  {
    id: 'bleach_bypass',
    name: 'Bleach Bypass',
    description: 'Сріблястий кіноконтраст зі зниженою насиченістю',
    swatchColors: ['#292d34', '#7e868d', '#d3d8db'],
    options: [
      { kind: 'range', key: 'silver_contrast', label: 'Silver Contrast', min: 0, max: 100, step: 1, defaultValue: 60 },
      { kind: 'range', key: 'desaturation', label: 'Desaturation', min: 0, max: 100, step: 1, defaultValue: 55 },
    ],
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk',
    description: 'Неонова нічна палітра Cyan Shadows & Magenta Highlights',
    swatchColors: ['#092e4d', '#00d9e8', '#ff2e97'],
    options: [
      { kind: 'range', key: 'magenta_shift', label: 'Magenta Shift', min: 0, max: 100, step: 1, defaultValue: 55 },
      { kind: 'range', key: 'cyan_shadows', label: 'Cyan Shadows', min: 0, max: 100, step: 1, defaultValue: 55 },
    ],
  },
  {
    id: 'cross_process',
    name: 'Cross Process',
    description: 'Експериментальний зсув кривих RGB як при крос-проявці',
    swatchColors: ['#1b4f52', '#70b36b', '#f2cf5b'],
    options: [
      { kind: 'range', key: 'color_shift', label: 'Color Shift', min: 0, max: 100, step: 1, defaultValue: 50 },
      { kind: 'range', key: 'contrast', label: 'Contrast', min: 0, max: 100, step: 1, defaultValue: 35 },
    ],
  },
  {
    id: 'warm_portrait',
    name: 'Warm Portrait',
    description: 'Делікатне пом’якшення шкіри і теплий портретний баланс',
    swatchColors: ['#7c4a38', '#d49a7b', '#fce1cf'],
    options: [
      { kind: 'range', key: 'skin_softness', label: 'Skin Softness', min: 0, max: 100, step: 1, defaultValue: 35 },
      { kind: 'range', key: 'warmth', label: 'Warmth', min: 0, max: 100, step: 1, defaultValue: 45 },
    ],
  },
] as const;

export function getPresetDefinition(presetId: string | null | undefined): PresetDefinition | null {
  if (!presetId) return null;
  return CURATED_PRESETS.find((p) => p.id === presetId) ?? null;
}

export function createDefaultPresetOptions(presetId: PresetId): Record<string, number | string> {
  const def = getPresetDefinition(presetId);
  if (!def) return {};
  const out: Record<string, number | string> = {};
  for (const opt of def.options) {
    out[opt.key] = opt.defaultValue;
  }
  return out;
}

export function normalizePresetOptions(
  presetId: PresetId,
  rawOptions: Record<string, number | string> | undefined | null
): Record<string, number | string> {
  const def = getPresetDefinition(presetId);
  if (!def) return {};
  const out: Record<string, number | string> = {};
  for (const opt of def.options) {
    const rawVal = rawOptions?.[opt.key];
    if (opt.kind === 'range') {
      const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
      if (Number.isFinite(num)) {
        out[opt.key] = Math.max(opt.min, Math.min(opt.max, Math.round(num)));
      } else {
        out[opt.key] = opt.defaultValue;
      }
    } else {
      const str = typeof rawVal === 'string' ? rawVal.trim().toLowerCase() : '';
      const valid = opt.choices.some((c) => c.value === str);
      out[opt.key] = valid ? str : opt.defaultValue;
    }
  }
  return out;
}

export interface RgbaImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function clampByte(v: number): number {
  const rounded = Math.round(clamp01(v) * 255);
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
}

function deterministicGrainAt(x: number, y: number): number {
  let n = (Math.imul(x >>> 0, 374761393) + Math.imul(y >>> 0, 668265263)) ^ 0x5bf03635;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = (n ^ (n >>> 16)) >>> 0;
  return (n / 4294967295) * 2 - 1;
}

function buildGaussianKernel(sigma: number): { radius: number; weights: Float32Array } {
  const radius = Math.max(1, Math.min(18, Math.ceil(sigma * 2.5)));
  const size = radius * 2 + 1;
  const weights = new Float32Array(size);
  const denom = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / denom);
    weights[i + radius] = w;
    sum += w;
  }
  if (sum > 0) {
    for (let i = 0; i < size; i += 1) {
      weights[i] /= sum;
    }
  }
  return { radius, weights };
}

function gaussianBlurRgbFloat32(
  src: Float32Array,
  width: number,
  height: number,
  sigma: number
): Float32Array {
  if (sigma <= 0.05 || width <= 0 || height <= 0) {
    return src.slice();
  }
  const { radius, weights } = buildGaussianKernel(sigma);
  const len = width * height * 3;
  const tmp = new Float32Array(len);
  const dst = new Float32Array(len);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = Math.max(0, Math.min(width - 1, x + k));
        const w = weights[k + radius];
        const idx = rowOff + sx * 3;
        accR += src[idx] * w;
        accG += src[idx + 1] * w;
        accB += src[idx + 2] * w;
      }
      const outIdx = rowOff + x * 3;
      tmp[outIdx] = accR;
      tmp[outIdx + 1] = accG;
      tmp[outIdx + 2] = accB;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = Math.max(0, Math.min(height - 1, y + k));
        const w = weights[k + radius];
        const idx = (sy * width + x) * 3;
        accR += tmp[idx] * w;
        accG += tmp[idx + 1] * w;
        accB += tmp[idx + 2] * w;
      }
      const outIdx = rowOff + x * 3;
      dst[outIdx] = accR;
      dst[outIdx + 1] = accG;
      dst[outIdx + 2] = accB;
    }
  }

  return dst;
}

export function applyColorCorrectionToBuffer(
  srcRgba: Uint8ClampedArray,
  dstRgba: Uint8ClampedArray,
  width: number,
  height: number,
  adjustments: Readonly<ColorCorrectionAdjustments>,
  previewScale = 1
): void {
  const pixelCount = Math.max(0, Math.floor(width) * Math.floor(height));
  if (pixelCount === 0 || srcRgba.length < pixelCount * 4 || dstRgba.length < pixelCount * 4) {
    return;
  }

  const adj: ColorCorrectionAdjustments = {
    brightness: clampColorAdjustment('brightness', adjustments.brightness),
    contrast: clampColorAdjustment('contrast', adjustments.contrast),
    saturation: clampColorAdjustment('saturation', adjustments.saturation),
    vibrance: clampColorAdjustment('vibrance', adjustments.vibrance),
    temperature: clampColorAdjustment('temperature', adjustments.temperature),
    tint: clampColorAdjustment('tint', adjustments.tint),
    red: clampColorAdjustment('red', adjustments.red),
    green: clampColorAdjustment('green', adjustments.green),
    blue: clampColorAdjustment('blue', adjustments.blue),
    sharpness: clampColorAdjustment('sharpness', adjustments.sharpness),
  };

  if (!hasAnyColorAdjustments(adj)) {
    dstRgba.set(srcRgba.subarray(0, pixelCount * 4));
    return;
  }

  const temp = adj.temperature / 100;
  const tint = adj.tint / 100;
  const hasWb = temp !== 0 || tint !== 0;
  const rWb = 1 + 0.22 * temp + 0.1 * tint;
  const gWb = 1 + 0.04 * temp - 0.18 * tint;
  const bWb = 1 - 0.24 * temp + 0.1 * tint;

  const rGain = 1 + adj.red / 100;
  const gGain = 1 + adj.green / 100;
  const bGain = 1 + adj.blue / 100;
  const hasRgb = rGain !== 1 || gGain !== 1 || bGain !== 1;

  const bri = adj.brightness / 100;
  const con = adj.contrast / 100;
  const cFactor = con < 0 ? 1 + con : 1 + con * 1.5;

  const sat = adj.saturation / 100;
  const vib = adj.vibrance / 100;
  const sharp = adj.sharpness / 100;
  const needsBlur = sharp > 0;

  const rgbBuf = needsBlur ? new Float32Array(pixelCount * 3) : null;

  for (let i = 0; i < pixelCount; i += 1) {
    const o4 = i * 4;
    let r = srcRgba[o4] / 255;
    let g = srcRgba[o4 + 1] / 255;
    let b = srcRgba[o4 + 2] / 255;

    // 1. White Balance
    if (hasWb) {
      r = clamp01(r * rWb);
      g = clamp01(g * gWb);
      b = clamp01(b * bWb);
    }

    // 2. RGB Channel Gains
    if (hasRgb) {
      r = clamp01(r * rGain);
      g = clamp01(g * gGain);
      b = clamp01(b * bGain);
    }

    // 3. Brightness & Contrast
    if (bri !== 0) {
      const delta = bri * 0.35;
      r = clamp01(r + delta);
      g = clamp01(g + delta);
      b = clamp01(b + delta);
    }
    if (con !== 0) {
      r = clamp01((r - 0.5) * cFactor + 0.5);
      g = clamp01((g - 0.5) * cFactor + 0.5);
      b = clamp01((b - 0.5) * cFactor + 0.5);
    }

    // 4. Saturation & Vibrance
    if (sat !== 0) {
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const sFac = 1 + sat;
      r = clamp01(lum + (r - lum) * sFac);
      g = clamp01(lum + (g - lum) * sFac);
      b = clamp01(lum + (b - lum) * sFac);
    }
    if (vib !== 0) {
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const boost = 1 + vib * (1 - (mx - mn));
      r = clamp01(lum + (r - lum) * boost);
      g = clamp01(lum + (g - lum) * boost);
      b = clamp01(lum + (b - lum) * boost);
    }

    if (rgbBuf) {
      const o3 = i * 3;
      rgbBuf[o3] = r;
      rgbBuf[o3 + 1] = g;
      rgbBuf[o3 + 2] = b;
    } else {
      dstRgba[o4] = clampByte(r);
      dstRgba[o4 + 1] = clampByte(g);
      dstRgba[o4 + 2] = clampByte(b);
      dstRgba[o4 + 3] = srcRgba[o4 + 3];
    }
  }

  if (rgbBuf) {
    const scale = Number.isFinite(previewScale) && previewScale > 0 ? previewScale : 1;
    const sigma = Math.max(0.6, 1.1 * scale);
    const blurred = gaussianBlurRgbFloat32(rgbBuf, width, height, sigma);
    const amount = sharp * 1.6;
    for (let i = 0; i < pixelCount; i += 1) {
      const o3 = i * 3;
      const o4 = i * 4;
      const r = rgbBuf[o3] + amount * (rgbBuf[o3] - blurred[o3]);
      const g = rgbBuf[o3 + 1] + amount * (rgbBuf[o3 + 1] - blurred[o3 + 1]);
      const b = rgbBuf[o3 + 2] + amount * (rgbBuf[o3 + 2] - blurred[o3 + 2]);
      dstRgba[o4] = clampByte(r);
      dstRgba[o4 + 1] = clampByte(g);
      dstRgba[o4 + 2] = clampByte(b);
      dstRgba[o4 + 3] = srcRgba[o4 + 3];
    }
  }
}

export function applyPresetToBuffer(
  srcRgba: Uint8ClampedArray,
  dstRgba: Uint8ClampedArray,
  width: number,
  height: number,
  presetId: PresetId,
  intensityRaw: number,
  rawOptions?: Record<string, number | string> | null,
  previewScale = 1
): void {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const pixelCount = w * h;
  if (pixelCount === 0 || srcRgba.length < pixelCount * 4 || dstRgba.length < pixelCount * 4) {
    return;
  }

  const intensity = Number.isFinite(intensityRaw)
    ? Math.max(0, Math.min(100, intensityRaw))
    : 100;
  if (intensity <= 0) {
    dstRgba.set(srcRgba.subarray(0, pixelCount * 4));
    return;
  }

  const opts = normalizePresetOptions(presetId, rawOptions);
  const scale = Number.isFinite(previewScale) && previewScale > 0 ? previewScale : 1;
  const t = intensity / 100;

  const styled = new Float32Array(pixelCount * 3);

  const numOpt = (k: string): number => Number(opts[k] ?? 0);
  const vignetteAt = (x: number, y: number): number => {
    const nx = w > 1 ? (2 * x) / (w - 1) - 1 : 0;
    const ny = h > 1 ? (2 * y) / (h - 1) - 1 : 0;
    return clamp01((nx * nx + ny * ny - 0.25) / 1.45);
  };

  if (presetId === 'sepia') {
    const warmth = numOpt('warmth') / 100;
    const fade = numOpt('fade') / 100;
    const lift = 0.16 * fade;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const sr = clamp01(0.393 * r + 0.769 * g + 0.189 * b);
      const sg = clamp01(0.349 * r + 0.686 * g + 0.168 * b);
      const sb = clamp01(0.272 * r + 0.534 * g + 0.131 * b);
      let or = clamp01(sr * (1 + 0.16 * (warmth - 0.5)) + 0.06 * warmth);
      let og = clamp01(sg * (1 + 0.04 * (warmth - 0.5)) + 0.02 * warmth);
      let ob = clamp01(sb * (1 - 0.22 * warmth));
      if (fade > 0) {
        or = clamp01(or * (1 - lift) + lift * 0.92);
        og = clamp01(og * (1 - lift) + lift * 0.92);
        ob = clamp01(ob * (1 - lift) + lift * 0.92);
      }
      styled[o3] = or;
      styled[o3 + 1] = og;
      styled[o3 + 2] = ob;
    }
  } else if (presetId === 'monochrome') {
    const con = numOpt('contrast') / 100;
    const ch = String(opts.channel_filter ?? 'neutral');
    const weights: Record<string, [number, number, number]> = {
      neutral: [0.2126, 0.7152, 0.0722],
      red: [0.62, 0.3, 0.08],
      green: [0.15, 0.75, 0.1],
      blue: [0.1, 0.25, 0.65],
    };
    const [wr, wg, wb] = weights[ch] ?? weights.neutral;
    const cFac = 1 + con * 1.4;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      let mono = clamp01(wr * r + wg * g + wb * b);
      mono = clamp01((mono - 0.5) * cFac + 0.5);
      styled[o3] = mono;
      styled[o3 + 1] = mono;
      styled[o3 + 2] = mono;
    }
  } else if (presetId === 'old_photo') {
    const grainAmt = numOpt('grain') / 100;
    const vigAmt = numOpt('vignette') / 100;
    const yellowAmt = numOpt('yellowing') / 100;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const o4 = i * 4;
        const o3 = i * 3;
        const r = srcRgba[o4] / 255;
        const g = srcRgba[o4 + 1] / 255;
        const b = srcRgba[o4 + 2] / 255;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const dr = lum + (r - lum) * 0.25;
        const dg = lum + (g - lum) * 0.25;
        const db = lum + (b - lum) * 0.25;
        let ar = clamp01(dr * (1 + 0.18 * yellowAmt) + 0.09 * yellowAmt);
        let ag = clamp01(dg * (1 + 0.08 * yellowAmt) + 0.05 * yellowAmt);
        let ab = clamp01(db * (1 - 0.36 * yellowAmt) + 0.01 * yellowAmt);
        ar = clamp01((ar - 0.5) * 0.88 + 0.54);
        ag = clamp01((ag - 0.5) * 0.88 + 0.54);
        ab = clamp01((ab - 0.5) * 0.88 + 0.54);
        if (grainAmt > 0) {
          const gn = deterministicGrainAt(x, y) * (0.12 * grainAmt);
          ar = clamp01(ar + gn);
          ag = clamp01(ag + gn);
          ab = clamp01(ab + gn);
        }
        if (vigAmt > 0) {
          const vig = vignetteAt(x, y) * (0.68 * vigAmt);
          ar = clamp01(ar * (1 - vig));
          ag = clamp01(ag * (1 - vig));
          ab = clamp01(ab * (1 - vig));
        }
        styled[o3] = ar;
        styled[o3 + 1] = ag;
        styled[o3 + 2] = ab;
      }
    }
  } else if (presetId === 'vintage_film') {
    const matte = numOpt('matte') / 100;
    const grainAmt = numOpt('grain') / 100;
    const lift = 0.14 * matte;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const o4 = i * 4;
        const o3 = i * 3;
        const r = srcRgba[o4] / 255;
        const g = srcRgba[o4 + 1] / 255;
        const b = srcRgba[o4 + 2] / 255;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let fr = clamp01(((lum + (r - lum) * 0.82) - 0.5) * 1.12 + 0.5);
        let fg = clamp01(((lum + (g - lum) * 0.82) - 0.5) * 1.12 + 0.5);
        let fb = clamp01(((lum + (b - lum) * 0.82) - 0.5) * 1.12 + 0.5);
        const shadowW = clamp01(1 - lum);
        const highW = clamp01(lum);
        fr = clamp01(fr + 0.05 * highW - 0.02 * shadowW);
        fg = clamp01(fg + 0.025 * shadowW + 0.02 * highW);
        fb = clamp01(fb + 0.04 * shadowW - 0.05 * highW);
        if (matte > 0) {
          fr = clamp01(fr * (1 - lift) + lift);
          fg = clamp01(fg * (1 - lift) + lift);
          fb = clamp01(fb * (1 - lift) + lift);
        }
        if (grainAmt > 0) {
          const gn = deterministicGrainAt(x, y) * (0.09 * grainAmt);
          fr = clamp01(fr + gn);
          fg = clamp01(fg + gn);
          fb = clamp01(fb + gn);
        }
        styled[o3] = fr;
        styled[o3 + 1] = fg;
        styled[o3 + 2] = fb;
      }
    }
  } else if (presetId === 'cinematic') {
    const teal = numOpt('teal_shadows') / 100;
    const orange = numOpt('orange_highlights') / 100;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const cr = clamp01((r - 0.5) * 1.18 + 0.5);
      const cg = clamp01((g - 0.5) * 1.18 + 0.5);
      const cb = clamp01((b - 0.5) * 1.18 + 0.5);
      const shW = Math.pow(clamp01(1 - lum), 1.35);
      const hiW = Math.pow(clamp01(lum), 1.25);
      styled[o3] = clamp01(cr - 0.16 * teal * shW + 0.24 * orange * hiW);
      styled[o3 + 1] = clamp01(cg + 0.08 * teal * shW + 0.09 * orange * hiW);
      styled[o3 + 2] = clamp01(cb + 0.22 * teal * shW - 0.2 * orange * hiW);
    }
  } else if (presetId === 'golden_hour') {
    const glow = numOpt('sun_glow') / 100;
    const warmth = numOpt('warmth') / 100;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      styled[o3] = clamp01(r * (1 + 0.22 * warmth) + 0.05 * warmth);
      styled[o3 + 1] = clamp01(g * (1 + 0.08 * warmth) + 0.02 * warmth);
      styled[o3 + 2] = clamp01(b * (1 - 0.24 * warmth));
    }
    if (glow > 0) {
      const sigma = Math.max(0.8, 4.0 * scale);
      const blurred = gaussianBlurRgbFloat32(styled, w, h, sigma);
      const mix = 0.42 * glow;
      for (let i = 0; i < pixelCount; i += 1) {
        const o3 = i * 3;
        const br = clamp01((blurred[o3] - 0.35) / 0.65);
        const bg = clamp01((blurred[o3 + 1] - 0.35) / 0.65) * 0.85;
        const bb = clamp01((blurred[o3 + 2] - 0.35) / 0.65) * 0.55;
        styled[o3] = clamp01(styled[o3] + br * mix);
        styled[o3 + 1] = clamp01(styled[o3 + 1] + bg * mix);
        styled[o3 + 2] = clamp01(styled[o3 + 2] + bb * mix);
      }
    }
  } else if (presetId === 'cool_arctic') {
    const frost = numOpt('frost_tint') / 100;
    const crisp = numOpt('crispness') / 100;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      styled[o3] = clamp01(r * (1 - 0.22 * frost));
      styled[o3 + 1] = clamp01(g * (1 + 0.03 * frost) + 0.02 * frost);
      styled[o3 + 2] = clamp01(b * (1 + 0.26 * frost) + 0.06 * frost);
    }
    if (crisp > 0) {
      const sigma = Math.max(0.6, 1.1 * scale);
      const blurred = gaussianBlurRgbFloat32(styled, w, h, sigma);
      const amount = 1.25 * crisp;
      const cFac = 1 + 0.16 * crisp;
      for (let i = 0; i < pixelCount * 3; i += 1) {
        const s = clamp01(styled[i] + amount * (styled[i] - blurred[i]));
        styled[i] = clamp01((s - 0.5) * cFac + 0.5);
      }
    }
  } else if (presetId === 'vivid_pop') {
    const boost = numOpt('color_boost') / 100;
    const clarity = numOpt('clarity') / 100;
    const cFac = 1 + 0.18 * boost;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const pixSat = Math.max(r, g, b) - Math.min(r, g, b);
      const satFac = 1 + 0.65 * boost + 0.35 * boost * (1 - pixSat);
      const vr = clamp01(lum + (r - lum) * satFac);
      const vg = clamp01(lum + (g - lum) * satFac);
      const vb = clamp01(lum + (b - lum) * satFac);
      styled[o3] = clamp01((vr - 0.5) * cFac + 0.5);
      styled[o3 + 1] = clamp01((vg - 0.5) * cFac + 0.5);
      styled[o3 + 2] = clamp01((vb - 0.5) * cFac + 0.5);
    }
    if (clarity > 0) {
      const sigma = Math.max(0.7, 2.2 * scale);
      const blurred = gaussianBlurRgbFloat32(styled, w, h, sigma);
      const amount = 0.9 * clarity;
      for (let i = 0; i < pixelCount * 3; i += 1) {
        styled[i] = clamp01(styled[i] + amount * (styled[i] - blurred[i]));
      }
    }
  } else if (presetId === 'matte_pastel') {
    const fade = numOpt('fade') / 100;
    const softness = numOpt('softness') / 100;
    const satFac = 0.76 - 0.16 * fade;
    const cFac = 0.92 - 0.18 * fade;
    const lift = 0.14 * fade;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const pr = lum + (r - lum) * satFac;
      const pg = lum + (g - lum) * satFac;
      const pb = lum + (b - lum) * satFac;
      styled[o3] = clamp01((pr - 0.5) * cFac + 0.5 + lift);
      styled[o3 + 1] = clamp01((pg - 0.5) * cFac + 0.5 + lift);
      styled[o3 + 2] = clamp01((pb - 0.5) * cFac + 0.5 + lift);
    }
    if (softness > 0) {
      const sigma = Math.max(0.7, 2.4 * scale);
      const blurred = gaussianBlurRgbFloat32(styled, w, h, sigma);
      const mix = 0.35 * softness;
      for (let i = 0; i < pixelCount * 3; i += 1) {
        styled[i] = clamp01(styled[i] * (1 - mix) + blurred[i] * mix);
      }
    }
  } else if (presetId === 'noir') {
    const shDepth = numOpt('shadow_depth') / 100;
    const vigAmt = numOpt('vignette') / 100;
    const gamma = 1 + 0.75 * shDepth;
    const cFac = 1.25 + 0.65 * shDepth;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        const o4 = i * 4;
        const o3 = i * 3;
        const r = srcRgba[o4] / 255;
        const g = srcRgba[o4 + 1] / 255;
        const b = srcRgba[o4 + 2] / 255;
        let mono = clamp01(0.299 * r + 0.587 * g + 0.114 * b);
        mono = Math.pow(mono, gamma);
        mono = clamp01((mono - 0.5) * cFac + 0.5);
        if (vigAmt > 0) {
          mono = clamp01(mono * (1 - vignetteAt(x, y) * (0.78 * vigAmt)));
        }
        styled[o3] = mono;
        styled[o3 + 1] = mono;
        styled[o3 + 2] = mono;
      }
    }
  } else if (presetId === 'bleach_bypass') {
    const silver = numOpt('silver_contrast') / 100;
    const desat = numOpt('desaturation') / 100;
    const hiFac = 1.3 + 0.8 * silver;
    const satKeep = 1 - 0.8 * desat;
    const mix = 0.35 + 0.55 * silver;
    const blendOverlay = (baseVal: number, monoHi: number): number => {
      const ov = baseVal < 0.5 ? 2 * baseVal * monoHi : 1 - 2 * (1 - baseVal) * (1 - monoHi);
      return clamp01(baseVal * (1 - mix) + ov * mix);
    };
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const monoHi = clamp01((lum - 0.5) * hiFac + 0.5);
      const br = lum + (r - lum) * satKeep;
      const bg = lum + (g - lum) * satKeep;
      const bb = lum + (b - lum) * satKeep;
      styled[o3] = blendOverlay(br, monoHi);
      styled[o3 + 1] = blendOverlay(bg, monoHi);
      styled[o3 + 2] = blendOverlay(bb, monoHi);
    }
  } else if (presetId === 'cyberpunk') {
    const magenta = numOpt('magenta_shift') / 100;
    const cyan = numOpt('cyan_shadows') / 100;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const cr = clamp01((r - 0.5) * 1.24 + 0.5);
      const cg = clamp01((g - 0.5) * 1.24 + 0.5);
      const cb = clamp01((b - 0.5) * 1.24 + 0.5);
      const shW = Math.pow(clamp01(1 - lum), 1.3);
      const hiW = Math.pow(clamp01(lum), 0.85);
      styled[o3] = clamp01(cr - 0.14 * cyan * shW + 0.3 * magenta * hiW);
      styled[o3 + 1] = clamp01(cg + 0.18 * cyan * shW - 0.18 * magenta * hiW);
      styled[o3 + 2] = clamp01(cb + 0.28 * cyan * shW + 0.24 * magenta * hiW);
    }
  } else if (presetId === 'cross_process') {
    const shift = numOpt('color_shift') / 100;
    const con = numOpt('contrast') / 100;
    const cFac = 1 + 0.65 * con;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      const r = srcRgba[o4] / 255;
      const g = srcRgba[o4 + 1] / 255;
      const b = srcRgba[o4 + 2] / 255;
      const cr = clamp01(r + shift * (0.16 * r * (1 - r) * 4 + 0.1 * (r - 0.45)));
      const cg = clamp01(g + shift * (0.14 * Math.sin(g * Math.PI) - 0.04 * (1 - g)));
      const cb = clamp01(b + shift * (0.18 * (1 - b) - 0.16 * b * b));
      styled[o3] = clamp01((cr - 0.5) * cFac + 0.5);
      styled[o3 + 1] = clamp01((cg - 0.5) * cFac + 0.5);
      styled[o3 + 2] = clamp01((cb - 0.5) * cFac + 0.5);
    }
  } else if (presetId === 'warm_portrait') {
    const soft = numOpt('skin_softness') / 100;
    const warmth = numOpt('warmth') / 100;
    for (let i = 0; i < pixelCount; i += 1) {
      const o4 = i * 4;
      const o3 = i * 3;
      styled[o3] = srcRgba[o4] / 255;
      styled[o3 + 1] = srcRgba[o4 + 1] / 255;
      styled[o3 + 2] = srcRgba[o4 + 2] / 255;
    }
    if (soft > 0) {
      const sigma = Math.max(0.7, 2.2 * scale);
      const blurred = gaussianBlurRgbFloat32(styled, w, h, sigma);
      const mix = 0.42 * soft;
      for (let i = 0; i < pixelCount * 3; i += 1) {
        styled[i] = styled[i] * (1 - mix) + blurred[i] * mix;
      }
    }
    for (let i = 0; i < pixelCount; i += 1) {
      const o3 = i * 3;
      styled[o3] = clamp01(styled[o3] * (1 + 0.12 * warmth) + 0.03 * warmth);
      styled[o3 + 1] = clamp01(styled[o3 + 1] * (1 + 0.04 * warmth) + 0.015 * warmth);
      styled[o3 + 2] = clamp01(styled[o3 + 2] * (1 - 0.14 * warmth));
    }
  }

  for (let i = 0; i < pixelCount; i += 1) {
    const o4 = i * 4;
    const o3 = i * 3;
    const r0 = srcRgba[o4] / 255;
    const g0 = srcRgba[o4 + 1] / 255;
    const b0 = srcRgba[o4 + 2] / 255;
    dstRgba[o4] = clampByte(r0 * (1 - t) + styled[o3] * t);
    dstRgba[o4 + 1] = clampByte(g0 * (1 - t) + styled[o3 + 1] * t);
    dstRgba[o4 + 2] = clampByte(b0 * (1 - t) + styled[o3 + 2] * t);
    dstRgba[o4 + 3] = srcRgba[o4 + 3];
  }
}

export function renderLivePreviewImageData(
  source: RgbaImageDataLike,
  destination: RgbaImageDataLike,
  config:
    | { mode: 'color_correction'; adjustments: ColorCorrectionAdjustments; previewScale?: number }
    | {
        mode: 'presets';
        presetId: PresetId;
        intensity: number;
        options?: Record<string, number | string> | null;
        previewScale?: number;
      }
): void {
  if (source.width !== destination.width || source.height !== destination.height) {
    throw new Error('Source and destination ImageData dimensions must match.');
  }
  if (config.mode === 'color_correction') {
    applyColorCorrectionToBuffer(
      source.data,
      destination.data,
      source.width,
      source.height,
      config.adjustments,
      config.previewScale ?? 1
    );
    return;
  }
  applyPresetToBuffer(
    source.data,
    destination.data,
    source.width,
    source.height,
    config.presetId,
    config.intensity,
    config.options,
    config.previewScale ?? 1
  );
}
