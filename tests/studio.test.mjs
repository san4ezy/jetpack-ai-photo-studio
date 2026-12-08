import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decodeEnvelope,
  DEV_STUDIO_APP_ID,
  formatClientErrorDiagnostics,
  isSupportedImageFilename,
  resolveConfiguredEnvMode,
  resolveEffectiveEnvMode,
  resolveEnvironmentPlan,
  resolveOptionalAppIdOverride,
  resolveStudioAppId,
  sliceToUint8Array,
  STUDIO_APP_ID,
  SUPPORTED_IMAGE_EXTENSIONS,
} from '/tmp/ai-photo-studio-test/codec.js';
import {
  ALL_OUTPUT_FORMATS,
  clampCropRect,
  computeAnchoredZoomScroll,
  computeCenteredCropRect,
  computeContainedImageRect,
  computeDualLoupeLayout,
  computeFitCanvasScale,
  computeInitialCanvasScale,
  computeMaxCropPixelDimensions,
  computeMinimapPanScroll,
  computeMinimapViewportRect,
  computeNormalizedVisibleWindow,
  CROP_ASPECT_PRESETS,
  encodeGrayscalePng,
  EXTEND_DIRECTIONS,
  EXTEND_MAX_PX,
  EXTEND_MIN_PX,
  GEN_MAX_DIM,
  GEN_MIN_DIM,
  GENERATE_MODELS,
  INPAINT_GEN_MODELS,
  isMaskAwareTool,
  LOUPE_MAGNIFICATION,
  normalizeImageFormat,
  resolveDefaultLoupeVersions,
  resolveViewfinderImageState,
  StudioController,
} from '/tmp/ai-photo-studio-test/studio-controller.js';
import {
  applyColorCorrectionToBuffer,
  applyPresetToBuffer,
  COLOR_SLIDER_DEFS,
  createDefaultColorAdjustments,
  createDefaultPresetOptions,
  CURATED_PRESETS,
  renderLivePreviewImageData,
} from '/tmp/ai-photo-studio-test/color-engine.js';

function encodeEnvelope(meta, binary = new Uint8Array()) {
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + metaBytes.byteLength + binary.byteLength);
  new DataView(out.buffer).setUint32(0, metaBytes.byteLength, true);
  out.set(metaBytes, 4);
  out.set(binary, 4 + metaBytes.byteLength);
  return out;
}

function buildEntryState(filename, versionsList = [], activeVersionId = 'original', extra = {}) {
  const stem = filename.replace(/\.[^.]+$/, '');
  const origExt = filename.split('.').pop().toLowerCase();
  const baseWidth = extra.width ?? 640;
  const baseHeight = extra.height ?? 480;
  const origVer = {
    version_id: 'original',
    version_num: 0,
    label: 'Оригінал',
    filename,
    extension: origExt,
    mime_type: extra.mime_type ?? 'image/png',
    size_bytes: extra.size_bytes ?? 1200,
    width: baseWidth,
    height: baseHeight,
    modified_ms: 1700000000000,
    is_original: true,
    is_active_work: activeVersionId === 'original',
    can_delete: false,
    dpi_x: extra.dpi_x ?? null,
    dpi_y: extra.dpi_y ?? null,
    color_mode: extra.color_mode ?? null,
  };
  const outVers = versionsList.map((v) => ({
    ...v,
    is_original: false,
    is_active_work: v.version_id === activeVersionId,
    can_delete: true,
  }));
  const activeOut = outVers.find((v) => v.version_id === activeVersionId) ?? null;
  const isProcessed = activeOut !== null;
  return {
    filename,
    stem,
    extension: origExt,
    mime_type: origVer.mime_type,
    size_bytes: origVer.size_bytes,
    width: origVer.width,
    height: origVer.height,
    modified_ms: 1700000000000,
    is_processed: isProcessed,
    output_filename: activeOut ? activeOut.filename : null,
    output_mime_type: activeOut ? activeOut.mime_type : null,
    output_size_bytes: activeOut ? activeOut.size_bytes : null,
    output_width: activeOut ? activeOut.width : null,
    output_height: activeOut ? activeOut.height : null,
    thumb_offset: 0,
    thumb_length: 4,
    thumb_mime: 'image/webp',
    dpi_x: extra.dpi_x ?? null,
    dpi_y: extra.dpi_y ?? null,
    color_mode: extra.color_mode ?? null,
    output_dpi_x: activeOut ? activeOut.dpi_x ?? null : null,
    output_dpi_y: activeOut ? activeOut.dpi_y ?? null : null,
    output_color_mode: activeOut ? activeOut.color_mode ?? null : null,
    active_version_id: isProcessed ? activeOut.version_id : 'original',
    version_count: 1 + outVers.length,
    has_outputs: outVers.length > 0,
    versions: [origVer, ...outVers],
  };
}

function makeFileEntry(filename, isProcessed = false) {
  const stem = filename.replace(/\.[^.]+$/, '');
  const ext = filename.split('.').pop().toLowerCase();
  if (!isProcessed) {
    return buildEntryState(filename, [], 'original');
  }
  const v1 = {
    version_id: 'v001',
    version_num: 1,
    label: 'v001',
    filename: `${stem}-v001.${ext}`,
    extension: ext,
    mime_type: 'image/png',
    size_bytes: 1500,
    width: 1280,
    height: 960,
    modified_ms: 1700000001000,
    dpi_x: null,
    dpi_y: null,
    color_mode: null,
    bytes: new Uint8Array([40, 50, 60, 70]),
  };
  return buildEntryState(filename, [v1], 'v001');
}

class MockStudioClient {
  constructor(initialFiles = []) {
    this._states = new Map();
    for (const f of initialFiles) {
      const outs = (f.versions ?? [])
        .filter((v) => !v.is_original)
        .map((v, idx) => ({
          ...v,
          bytes: v.bytes ?? new Uint8Array([40 + idx, 50, 60, 70]),
        }));
      this._states.set(f.filename, {
        extra: {
          width: f.width,
          height: f.height,
          size_bytes: f.size_bytes,
          mime_type: f.mime_type,
          dpi_x: f.dpi_x ?? null,
          dpi_y: f.dpi_y ?? null,
          color_mode: f.color_mode ?? null,
        },
        versions: outs,
        activeVersionId: f.active_version_id ?? (f.is_processed ? 'v001' : 'original'),
        nextNum: outs.reduce((m, v) => Math.max(m, v.version_num), 0) + 1,
      });
    }
    this.undoStack = [];
    this.calls = [];
    this.listeners = new Map();
    this._genCounter = 0;
    this.accelerator = 'mps';
    this.onnxProviders = ['CoreMLExecutionProvider', 'CPUExecutionProvider'];
    this.deviceDiagnostics = null;
    this.nextProcessTelemetry = null;
    this.nextGenerateTelemetry = null;
    this.openFolderResult = { opened: true, path: '/tmp/app_home', message: null };
    const allFmts = ['png', 'jpg', 'webp', 'avif', 'tiff', 'gif', 'ico', 'bmp', 'heic', 'heif'];
    this.toolSupportedFormats = {
      upscale: [...allFmts],
      enhance: [...allFmts],
      remove_bg: [...allFmts],
      blur_bg: [...allFmts],
      crop: [...allFmts],
      resize: [...allFmts],
      convert: [...allFmts],
      magic_eraser: [...allFmts],
      watermark_remover: [...allFmts],
      color_correction: [...allFmts],
      presets: [...allFmts],
      ai_edit: [...allFmts],
      image_extend: [...allFmts],
    };
  }

  get files() {
    return Array.from(this._states.entries()).map(([filename, st]) =>
      buildEntryState(filename, st.versions, st.activeVersionId, st.extra)
    );
  }

  set files(nextList) {
    // Allow test overrides that mutate file properties (e.g. output_width/height)
    for (const f of nextList) {
      const st = this._states.get(f.filename);
      if (st && f.is_processed && st.versions.length > 0) {
        const activeOut =
          st.versions.find((v) => v.version_id === st.activeVersionId) ??
          st.versions[st.versions.length - 1];
        if (activeOut) {
          if (f.output_width) activeOut.width = f.output_width;
          if (f.output_height) activeOut.height = f.output_height;
        }
      }
    }
  }

  _totalOutputVersions() {
    let total = 0;
    for (const st of this._states.values()) {
      total += st.versions.length;
    }
    return total;
  }

  _processedCount() {
    let count = 0;
    for (const st of this._states.values()) {
      if (st.versions.length > 0) count += 1;
    }
    return count;
  }

  _lastUndoMeta() {
    const top = this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1] : null;
    return {
      can_undo: Boolean(top),
      last_undo_tool: top ? top.tool : null,
      last_undo_filenames: top ? Array.from(new Set(top.items.map((it) => it.filename))) : [],
    };
  }

  isConnected() {
    return true;
  }
  onStream(opcode, cb) {
    if (!this.listeners.has(opcode)) this.listeners.set(opcode, new Set());
    this.listeners.get(opcode).add(cb);
    return () => this.listeners.get(opcode)?.delete(cb);
  }
  emit(opcode, meta, binary) {
    const payload = encodeEnvelope(meta, binary);
    for (const cb of this.listeners.get(opcode) || []) {
      cb(payload);
    }
  }
  async request(opcode, meta, binary) {
    this.calls.push({ opcode, meta, binary });
    if (opcode === 'studio.get_status') {
      return {
        opcode: 'studio.get_status.ok',
        correlationId: 10,
        payload: encodeEnvelope({
          working_dir: '/tmp/app_home',
          accelerator: this.accelerator,
          onnx_providers: this.onnxProviders,
          device_diagnostics: this.deviceDiagnostics,
        }),
      };
    }
    if (opcode === 'studio.list_files') {
      const thumbBlob = new Uint8Array([1, 2, 3, 4]);
      const entries = this.files.map((f) => ({ ...f, thumb_offset: 0, thumb_length: 4 }));
      return {
        opcode: 'studio.list_files.ok',
        correlationId: 1,
        payload: encodeEnvelope(
          {
            working_dir: '/tmp/app_home',
            processed_count: this._processedCount(),
            total_output_versions: this._totalOutputVersions(),
            ...this._lastUndoMeta(),
            accelerator: this.accelerator,
            onnx_providers: this.onnxProviders,
            device_diagnostics: this.deviceDiagnostics,
            tool_supported_formats: this.toolSupportedFormats,
            files: entries,
          },
          thumbBlob
        ),
      };
    }
    if (opcode === 'studio.upload_files') {
      const entry = makeFileEntry(meta.filename, false);
      this._states.set(meta.filename, {
        extra: {
          width: entry.width,
          height: entry.height,
          size_bytes: entry.size_bytes,
          mime_type: entry.mime_type,
        },
        versions: [],
        activeVersionId: 'original',
        nextNum: 1,
      });
      return {
        opcode: 'studio.upload_files.ok',
        correlationId: 2,
        payload: encodeEnvelope({ file: entry, working_dir: '/tmp/app_home' }, new Uint8Array([1, 2, 3, 4])),
      };
    }
    if (opcode === 'studio.get_image') {
      const orig = new Uint8Array([10, 20, 30]);
      const st = this._states.get(meta.filename);
      const entry = this.files.find((f) => f.filename === meta.filename);
      let targetVer = null;
      if (st) {
        if (meta.version_id) {
          if (meta.version_id !== 'original') {
            targetVer = st.versions.find((v) => v.version_id === meta.version_id) ?? null;
          }
        } else if (st.activeVersionId !== 'original') {
          targetVer = st.versions.find((v) => v.version_id === st.activeVersionId) ?? null;
        }
      }
      const out = targetVer ? targetVer.bytes ?? new Uint8Array([40, 50, 60, 70]) : new Uint8Array();
      return {
        opcode: 'studio.get_image.ok',
        correlationId: 3,
        payload: encodeEnvelope(
          {
            filename: meta.filename,
            is_processed: Boolean(targetVer),
            output_version_id: targetVer ? targetVer.version_id : null,
            original_mime: 'image/png',
            original_offset: 0,
            original_length: orig.byteLength,
            output_filename: targetVer ? targetVer.filename : null,
            output_mime: targetVer ? targetVer.mime_type : null,
            output_offset: orig.byteLength,
            output_length: out.byteLength,
          },
          new Uint8Array([...orig, ...out])
        ),
      };
    }
    if (opcode === 'studio.get_version_thumbnails') {
      const st = this._states.get(meta.filename);
      const thumbs = [];
      const chunks = [];
      let offset = 0;
      const pushThumb = (vid, b) => {
        thumbs.push({
          version_id: vid,
          thumb_offset: offset,
          thumb_length: b.byteLength,
          thumb_mime: 'image/webp',
        });
        chunks.push(b);
        offset += b.byteLength;
      };
      pushThumb('original', new Uint8Array([1, 1, 1]));
      if (st) {
        st.versions.forEach((v, i) => pushThumb(v.version_id, new Uint8Array([2 + i, 2, 2, 2])));
      }
      const merged = new Uint8Array(offset);
      let pos = 0;
      for (const c of chunks) {
        merged.set(c, pos);
        pos += c.byteLength;
      }
      return {
        opcode: 'studio.get_version_thumbnails.ok',
        correlationId: 31,
        payload: encodeEnvelope({ filename: meta.filename, thumbnails: thumbs }, merged),
      };
    }
    if (opcode === 'studio.select_version') {
      const st = this._states.get(meta.filename);
      if (!st) throw new Error(`Missing file ${meta.filename}`);
      st.activeVersionId = meta.version_id;
      const entry = buildEntryState(meta.filename, st.versions, st.activeVersionId, st.extra);
      return {
        opcode: 'studio.select_version.ok',
        correlationId: 32,
        payload: encodeEnvelope(
          {
            file: entry,
            processed_count: this._processedCount(),
            total_output_versions: this._totalOutputVersions(),
            ...this._lastUndoMeta(),
          },
          new Uint8Array([1, 2, 3, 4])
        ),
      };
    }
    if (opcode === 'studio.delete_version') {
      const st = this._states.get(meta.filename);
      if (!st) throw new Error(`Missing file ${meta.filename}`);
      if (meta.version_id === 'original') throw new Error('Cannot delete original');
      st.versions = st.versions.filter((v) => v.version_id !== meta.version_id);
      if (st.activeVersionId === meta.version_id) {
        st.activeVersionId = st.versions.length > 0 ? st.versions[st.versions.length - 1].version_id : 'original';
      }
      this.undoStack = this.undoStack
        .map((act) => ({
          ...act,
          items: act.items.filter(
            (it) => !(it.filename === meta.filename && it.versionId === meta.version_id)
          ),
        }))
        .filter((act) => act.items.length > 0);
      const entry = buildEntryState(meta.filename, st.versions, st.activeVersionId, st.extra);
      return {
        opcode: 'studio.delete_version.ok',
        correlationId: 33,
        payload: encodeEnvelope(
          {
            file: entry,
            deleted_version_id: meta.version_id,
            processed_count: this._processedCount(),
            total_output_versions: this._totalOutputVersions(),
            ...this._lastUndoMeta(),
          },
          new Uint8Array([1, 2, 3, 4])
        ),
      };
    }
    if (opcode === 'studio.generate') {
      this._genCounter += 1;
      const ext = meta.output_format && meta.output_format !== 'auto' ? meta.output_format : 'png';
      const slug = (meta.prompt || 'image')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 20) || 'image';
      const filename = `gen-${slug}-a1b2c${this._genCounter}.${ext}`;
      const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      this._states.set(filename, {
        extra: {
          width: meta.width ?? 512,
          height: meta.height ?? 512,
          size_bytes: 2048,
          mime_type: mime,
        },
        versions: [],
        activeVersionId: 'original',
        nextNum: 1,
      });
      this.undoStack.push({
        tool: 'generate_image',
        items: [{ filename, versionId: 'original', prevActive: 'original', isNewOriginal: true }],
      });
      const entry = buildEntryState(filename, [], 'original', {
        width: meta.width ?? 512,
        height: meta.height ?? 512,
        size_bytes: 2048,
        mime_type: mime,
      });
      return {
        opcode: 'studio.generate.ok',
        correlationId: 35,
        payload: encodeEnvelope(
          {
            job_id: meta.job_id,
            file: entry,
            working_dir: '/tmp/app_home',
            ...this._lastUndoMeta(),
            ...(this.nextGenerateTelemetry ?? {}),
          },
          new Uint8Array([1, 2, 3, 4])
        ),
      };
    }
    if (opcode === 'studio.cancel') {
      this.cancelledJobs = this.cancelledJobs || [];
      this.cancelledJobs.push(meta.job_id);
      if (this.onCancelJob) {
        this.onCancelJob(meta.job_id);
      }
      return {
        opcode: 'studio.cancel.ok',
        correlationId: 36,
        payload: encodeEnvelope({
          job_id: meta.job_id,
          cancelled: true,
          cleaned_files: 1,
        }),
      };
    }
    if (opcode === 'studio.process') {
      if (this.onProcessStart) {
        await this.onProcessStart(meta);
      }
      const undoItems = [];
      const processed = [];
      for (const fname of meta.filenames) {
        const st = this._states.get(fname);
        if (!st) continue;
        const num = st.nextNum++;
        const vid = `v${String(num).padStart(3, '0')}`;
        const stem = fname.replace(/\.[^.]+$/, '');
        const ext = meta.output_format && meta.output_format !== 'auto'
          ? meta.output_format
          : fname.split('.').pop().toLowerCase();
        const prevActive = st.activeVersionId;
        st.versions.push({
          version_id: vid,
          version_num: num,
          label: vid,
          filename: `${stem}-${vid}.${ext}`,
          extension: ext,
          mime_type: ext === 'webp' ? 'image/webp' : ext === 'jpg' ? 'image/jpeg' : 'image/png',
          size_bytes: 1500 + (num - 1) * 100,
          width: 1280 + (num - 1) * 10,
          height: 960 + (num - 1) * 10,
          modified_ms: 1700000000000 + num * 1000,
          dpi_x: st.extra.dpi_x ?? null,
          dpi_y: st.extra.dpi_y ?? null,
          color_mode: st.extra.color_mode ?? null,
          bytes: new Uint8Array([40 + num, 50, 60, 70]),
        });
        st.activeVersionId = vid;
        undoItems.push({ filename: fname, versionId: vid, prevActive });
        processed.push(buildEntryState(fname, st.versions, st.activeVersionId, st.extra));
      }
      if (undoItems.length > 0) {
        this.undoStack.push({ tool: meta.tool, items: undoItems });
      }
      return {
        opcode: 'studio.process.ok',
        correlationId: 4,
        payload: encodeEnvelope({
          job_id: meta.job_id,
          processed_files: processed,
          processed_count: this._processedCount(),
          total_output_versions: this._totalOutputVersions(),
          ...this._lastUndoMeta(),
          ...(this.nextProcessTelemetry ?? {}),
        }),
      };
    }
    if (opcode === 'studio.undo') {
      const top = this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1] : null;
      if (!top) throw new Error('Nothing to undo');
      const expectedTool = meta?.tool ?? null;
      const expectedFilename = meta?.filename ?? null;
      const mismatchTool = expectedTool && top.tool !== expectedTool;
      const mismatchFile = expectedFilename && !top.items.some((it) => it.filename === expectedFilename);
      if (mismatchTool || mismatchFile) {
        const entries = this.files.map((f) => ({ ...f, thumb_offset: 0, thumb_length: 4 }));
        return {
          opcode: 'studio.undo.ok',
          correlationId: 34,
          payload: encodeEnvelope(
            {
              undone_tool: '',
              removed: [],
              files: entries,
              processed_count: this._processedCount(),
              total_output_versions: this._totalOutputVersions(),
              ...this._lastUndoMeta(),
            },
            new Uint8Array([1, 2, 3, 4])
          ),
        };
      }
      const act = this.undoStack.pop();
      const removed = [];
      for (const it of act.items) {
        if (it.isNewOriginal) {
          this._states.delete(it.filename);
          removed.push({ filename: it.filename, version_id: 'original' });
          continue;
        }
        const st = this._states.get(it.filename);
        if (!st) continue;
        st.versions = st.versions.filter((v) => v.version_id !== it.versionId);
        st.activeVersionId = st.versions.some((v) => v.version_id === it.prevActive) || it.prevActive === 'original'
          ? it.prevActive
          : st.versions.length > 0
            ? st.versions[st.versions.length - 1].version_id
            : 'original';
        removed.push({ filename: it.filename, version_id: it.versionId });
      }
      const entries = this.files.map((f) => ({ ...f, thumb_offset: 0, thumb_length: 4 }));
      return {
        opcode: 'studio.undo.ok',
        correlationId: 34,
        payload: encodeEnvelope(
          {
            undone_tool: act.tool,
            removed,
            files: entries,
            processed_count: this._processedCount(),
            total_output_versions: this._totalOutputVersions(),
            ...this._lastUndoMeta(),
          },
          new Uint8Array([1, 2, 3, 4])
        ),
      };
    }
    if (opcode === 'studio.restore') {
      if (meta.restore_all) {
        let count = 0;
        for (const st of this._states.values()) {
          if (st.versions.length > 0) count += 1;
          st.versions = [];
          st.activeVersionId = 'original';
        }
        this.undoStack = [];
        return {
          opcode: 'studio.restore.ok',
          correlationId: 5,
          payload: encodeEnvelope({
            restored_count: count,
            processed_count: 0,
            total_output_versions: 0,
            ...this._lastUndoMeta(),
          }),
        };
      }
      const st = this._states.get(meta.filename);
      const had = st && st.versions.length > 0 ? 1 : 0;
      if (st) {
        st.versions = [];
        st.activeVersionId = 'original';
      }
      this.undoStack = this.undoStack
        .map((act) => ({
          ...act,
          items: act.items.filter((it) => it.filename !== meta.filename),
        }))
        .filter((act) => act.items.length > 0);
      return {
        opcode: 'studio.restore.ok',
        correlationId: 5,
        payload: encodeEnvelope({
          restored_count: had,
          processed_count: this._processedCount(),
          total_output_versions: this._totalOutputVersions(),
          ...this._lastUndoMeta(),
        }),
      };
    }
    if (opcode === 'studio.download_zip') {
      const zipBytes = new Uint8Array([80, 75, 3, 4]);
      return {
        opcode: 'studio.download_zip.ok',
        correlationId: 6,
        payload: encodeEnvelope(
          {
            filename: 'ai-photo-studio-output.zip',
            file_count: this._totalOutputVersions(),
            total_bytes: zipBytes.byteLength,
          },
          zipBytes
        ),
      };
    }
    if (opcode === 'studio.open_folder') {
      return {
        opcode: 'studio.open_folder.ok',
        correlationId: 7,
        payload: encodeEnvelope(this.openFolderResult),
      };
    }
    throw new Error(`Unexpected opcode ${opcode}`);
  }
}

test('zero-copy envelope decoding and filename filtering', () => {
  assert.equal(isSupportedImageFilename('photo.JPG'), true);
  assert.equal(isSupportedImageFilename('render.webp'), true);
  assert.equal(isSupportedImageFilename('.DS_Store'), false);
  assert.equal(isSupportedImageFilename('readme.txt'), false);

  const raw = new Uint8Array([9, 8, 7, 6, 5]);
  const env = encodeEnvelope({ ok: true, size: 5 }, raw);
  const { meta, binary } = decodeEnvelope(env);
  assert.deepEqual(meta, { ok: true, size: 5 });
  assert.deepEqual(Array.from(sliceToUint8Array(binary, 1, 3)), [8, 7, 6]);
});

test('three-state selection toggle cycles Select -> Select All -> Reset and controls Process All', async () => {
  const client = new MockStudioClient([
    makeFileEntry('one.png', false),
    makeFileEntry('two.jpg', false),
  ]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.equal(ctrl.getSelectionButtonLabel(), 'Select');
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.canProcessAll, false);
  assert.equal(ctrl.canDownloadAll, false);
  assert.equal(ctrl.canRestoreAll, false);

  // 1. Click Select -> becomes Select All, nothing selected yet
  ctrl.cycleSelectionMode();
  assert.equal(ctrl.selectionMode, 'selecting');
  assert.equal(ctrl.getSelectionButtonLabel(), 'Select All');
  assert.equal(ctrl.canProcessAll, false);

  // 2. Click Select All -> selects all files, becomes Reset
  ctrl.cycleSelectionMode();
  assert.equal(ctrl.selectedOrder.length, 2);
  assert.equal(ctrl.getSelectionButtonLabel(), 'Reset');
  assert.equal(ctrl.canProcessAll, true);

  // 3. Process All -> processes both files, activates Download All and Restore All
  ctrl.setTool('blur_bg');
  ctrl.blurLevel = 75;
  await ctrl.processSelected();
  assert.equal(ctrl.processedCount, 2);
  assert.equal(ctrl.canDownloadAll, true);
  assert.equal(ctrl.canRestoreAll, true);

  // 4. Download All ZIP & Restore All
  const zip = await ctrl.fetchAllOutputZip();
  assert.equal(zip.filename, 'ai-photo-studio-output.zip');
  assert.equal(zip.fileCount, 2);

  await ctrl.restoreAll();
  assert.equal(ctrl.processedCount, 0);
  assert.equal(ctrl.canDownloadAll, false);
  assert.equal(ctrl.canRestoreAll, false);

  // 5. Click Reset -> clears selection and returns to Select
  ctrl.cycleSelectionMode();
  assert.equal(ctrl.selectionMode, 'none');
  assert.equal(ctrl.selectedOrder.length, 0);
  assert.equal(ctrl.getSelectionButtonLabel(), 'Select');
});

test('uploadFiles skips non-image files and transfers Uint8Array binary payload', async () => {
  const client = new MockStudioClient([]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);

  const count = await ctrl.uploadFiles([
    { name: 'notes.txt', bytes: new Uint8Array([1, 2]) },
    { name: 'portrait.png', bytes: new Uint8Array([137, 80, 78, 71]) },
  ]);

  assert.equal(count, 1);
  assert.equal(ctrl.files.length, 1);
  assert.equal(ctrl.activeFilename, 'portrait.png');
  const uploadCall = client.calls.find((c) => c.opcode === 'studio.upload_files');
  assert.ok(uploadCall);
  assert.deepEqual(uploadCall.meta, { filename: 'portrait.png', overwrite: true });
  assert.deepEqual(Array.from(uploadCall.binary), [137, 80, 78, 71]);
});

test('computeInitialCanvasScale keeps small images at 1:1 and fits oversized images', () => {
  // Smaller than viewport -> 100% original size
  assert.equal(computeInitialCanvasScale(400, 300, 800, 600), 1);
  assert.equal(computeInitialCanvasScale(800, 600, 800, 600), 1);

  // Larger than viewport -> scaled down to fit
  const fitW = computeInitialCanvasScale(1600, 800, 800, 600);
  assert.equal(fitW, 0.5);

  const fitH = computeInitialCanvasScale(800, 1200, 800, 600);
  assert.equal(fitH, 0.5);
});

test('projectViewMode, zoom controls, and version actions work as specified', async () => {
  const entry = {
    ...makeFileEntry('hero.png', true),
    dpi_x: 300,
    dpi_y: 300,
    color_mode: 'RGBA',
    output_dpi_x: 300,
    output_dpi_y: 300,
    output_color_mode: 'RGBA',
  };
  const client = new MockStudioClient([entry]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.equal(ctrl.projectViewMode, 'grid');
  ctrl.toggleProjectViewMode();
  assert.equal(ctrl.projectViewMode, 'list');

  // Versions for processed file: Original + Processed
  const versions = ctrl.getFileVersions(ctrl.files[0]);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].canDelete, false);
  assert.equal(versions[1].canDelete, true);
  assert.equal(versions[0].dpiX, 300);

  // Zoom controls
  assert.equal(ctrl.canvasZoomMode, 'auto');
  ctrl.zoomIn(1);
  assert.equal(ctrl.canvasZoomMode, 'manual');
  assert.equal(ctrl.canvasZoom, 1.25);
  ctrl.zoomOut();
  assert.equal(ctrl.canvasZoom, 1);
  ctrl.resetZoom();
  assert.equal(ctrl.canvasZoomMode, 'auto');

  // Fetch original & output blobs
  const origBlob = await ctrl.fetchVersionBlob('hero.png', 'original');
  assert.equal(origBlob.filename, 'hero.png');
  const outBlob = await ctrl.fetchVersionBlob('hero.png', 'output', 'v001');
  assert.equal(outBlob.filename, 'hero-v001.png');

  // Take original into work switches active base without deleting intermediate v001
  await ctrl.takeVersionIntoWork('hero.png', 'original');
  assert.equal(ctrl.files[0].is_processed, false);
  assert.equal(ctrl.files[0].active_version_id, 'original');
  assert.equal(ctrl.files[0].has_outputs, true);
  assert.equal(ctrl.getVersionCount(ctrl.files[0]), 2);
  assert.equal(ctrl.processedCount, 1);

  // Fit-to-workspace expands small images & 100% restores 1:1
  assert.equal(computeFitCanvasScale(400, 300, 800, 600), 2);
  ctrl.fitToWorkspace(400, 300, 800, 600);
  assert.equal(ctrl.canvasZoomMode, 'manual');
  assert.equal(ctrl.canvasZoom, 2);
  ctrl.setZoomExact(1);
  assert.equal(ctrl.canvasZoom, 1);

  // Open project folder RPC
  const folderRes = await ctrl.openProjectFolder();
  assert.equal(folderRes.opened, true);
  assert.equal(folderRes.path, '/tmp/app_home');
  assert.ok(client.calls.some((c) => c.opcode === 'studio.open_folder'));
});

test('Crop tool auto-clamps aspect presets to source image, couples inputs in all ratio modes, and sends exact crop rect for single vs ratio for batch', async () => {
  assert.equal(CROP_ASPECT_PRESETS.length, 6);
  const wideFile = { ...makeFileEntry('wide.png', false), width: 1080, height: 540 };
  const client = new MockStudioClient([wideFile, makeFileEntry('two.jpg', false)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();
  ctrl.setTool('crop');

  // Default Keep aspect populates full source dimensions (1080x540) and couples edits within bounds
  assert.equal(ctrl.cropMode, 'keep_aspect');
  assert.equal(ctrl.cropWidth, '1080');
  assert.equal(ctrl.cropHeight, '540');
  ctrl.setCropWidthInput('540');
  assert.equal(ctrl.cropHeight, '270');
  ctrl.setCropHeightInput('100');
  assert.equal(ctrl.cropWidth, '200');
  ctrl.setCropWidthInput('9999');
  assert.equal(ctrl.cropWidth, '1080');
  assert.equal(ctrl.cropHeight, '540');

  // Preset 1:1 on 1080x540 auto-populates max centered square 540x540 (never 1080x1080!)
  assert.deepEqual(computeMaxCropPixelDimensions(1080, 540, '1:1'), { width: 540, height: 540 });
  ctrl.applyCropPreset('1:1');
  assert.equal(ctrl.cropMode, '1:1');
  assert.equal(ctrl.cropAspectPreset, '1:1');
  assert.equal(ctrl.cropWidth, '540');
  assert.equal(ctrl.cropHeight, '540');

  // Editing one side in preset 1:1 updates the companion side and shrinks the crop overlay
  ctrl.setCropWidthInput('270');
  assert.equal(ctrl.cropWidth, '270');
  assert.equal(ctrl.cropHeight, '270');
  const shrunk = ctrl.getEffectiveCropRect(1080, 540);
  assert.ok(Math.abs(shrunk.w - 0.25) < 1e-6);
  assert.ok(Math.abs(shrunk.h - 0.5) < 1e-6);
  assert.ok(Math.abs(shrunk.x - 0.375) < 1e-6);
  assert.ok(Math.abs(shrunk.y - 0.25) < 1e-6);

  // Moving the crop frame updates single-file processCurrent params, while batch processSelected uses ratio with null coords
  const clamped = clampCropRect({ x: -0.5, y: 0.9, w: 0.25, h: 0.5 });
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 0.5);
  ctrl.setCropPosition(0.1, 0.2, 1080, 540, false);

  await ctrl.processCurrent();
  const singleProc = client.calls.filter((c) => c.opcode === 'studio.process').at(-1);
  assert.equal(singleProc.meta.tool, 'crop');
  assert.equal(singleProc.meta.params.crop_mode, 'ratio');
  assert.ok(Math.abs(singleProc.meta.params.crop_x - 0.1) < 1e-6);
  assert.ok(Math.abs(singleProc.meta.params.crop_y - 0.2) < 1e-6);
  assert.ok(Math.abs(singleProc.meta.params.crop_w - 0.25) < 1e-6);
  assert.ok(Math.abs(singleProc.meta.params.crop_h - 0.5) < 1e-6);

  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All
  await ctrl.processSelected();
  const batchProc = client.calls.filter((c) => c.opcode === 'studio.process').at(-1);
  assert.equal(batchProc.meta.tool, 'crop');
  assert.equal(batchProc.meta.params.crop_mode, 'ratio');
  assert.equal(batchProc.meta.params.crop_x, null);
  assert.equal(batchProc.meta.params.crop_y, null);
  assert.equal(batchProc.meta.params.crop_w, null);
  assert.equal(batchProc.meta.params.crop_h, null);

  // Crop: Custom allows independent W and H within source bounds
  ctrl.setCropMode('custom');
  assert.equal(ctrl.cropMode, 'custom');
  assert.equal(ctrl.cropAspectPreset, null);
  ctrl.setCropWidthInput('400');
  ctrl.setCropHeightInput('300');
  assert.equal(ctrl.cropWidth, '400');
  assert.equal(ctrl.cropHeight, '300');
  assert.equal(ctrl.buildProcessParams(true).crop_mode, 'custom');
});

test('Resize tool supports Keep aspect (proportional contain) and Custom (independent stretch) and re-syncs after processing', async () => {
  const client = new MockStudioClient([makeFileEntry('one.png', false)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();
  ctrl.setTool('resize');

  // Keep aspect auto-populates active image dims (640x480) and scales proportionally (including upscale > 640)
  assert.equal(ctrl.resizeMode, 'keep_aspect');
  assert.equal(ctrl.resizeWidth, '640');
  assert.equal(ctrl.resizeHeight, '480');
  ctrl.setResizeWidthInput('1280');
  assert.equal(ctrl.resizeHeight, '960');
  ctrl.setResizeHeightInput('240');
  assert.equal(ctrl.resizeWidth, '320');
  assert.deepEqual(ctrl.buildProcessParams(), {
    width: 320,
    height: 240,
    keep_aspect: true,
    fit_mode: 'contain',
    crop_x: null,
    crop_y: null,
    crop_w: null,
    crop_h: null,
  });

  // Custom mode edits both dimensions independently and sends fit_mode='stretch'
  ctrl.setResizeMode('custom');
  assert.equal(ctrl.resizeMode, 'custom');
  ctrl.setResizeWidthInput('500');
  ctrl.setResizeHeightInput('900');
  assert.equal(ctrl.resizeWidth, '500');
  assert.equal(ctrl.resizeHeight, '900');
  assert.deepEqual(ctrl.buildProcessParams(), {
    width: 500,
    height: 900,
    keep_aspect: false,
    fit_mode: 'stretch',
    crop_x: null,
    crop_y: null,
    crop_w: null,
    crop_h: null,
  });

  // After processing (mock returns output 1280x960), transform defaults sync to new dimensions for next step
  await ctrl.processCurrent();
  assert.equal(ctrl.resizeWidth, '1280');
  assert.equal(ctrl.resizeHeight, '960');
  assert.equal(ctrl.cropWidth, '1280');
  assert.equal(ctrl.cropHeight, '960');

  ctrl.setOutputFormat('webp');
  assert.equal(ctrl.outputFormat, 'webp');
});

test('openProjectFolder copies path to clipboard with Cmd+Shift+G hint when sandbox blocks OS open', async () => {
  const client = new MockStudioClient([makeFileEntry('one.png', false)]);
  client.openFolderResult = {
    opened: false,
    path: '/Users/demo/Library/Application Support/JetPack/appdata/dev.codingbro.ai-photo-studio',
    message: 'LaunchServices error -54',
  };

  const copiedTexts = [];
  const notifications = [];
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
    copyToClipboard: async (text) => {
      copiedTexts.push(text);
      return true;
    },
    onNotify: (message, isError = false) => notifications.push({ message, isError }),
  });
  ctrl.setClient(client);

  const res = await ctrl.openProjectFolder();
  assert.equal(res.opened, false);
  assert.deepEqual(copiedTexts, [client.openFolderResult.path]);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].isError, false);
  assert.ok(notifications[0].message.includes('Cmd+Shift+G'));
  assert.ok(notifications[0].message.includes(client.openFolderResult.path));
});

test('minimap geometry aligns centered, edge, high-zoom min-size, single-axis, and letterboxed viewports', () => {
  // 1. User sees the exact center of a 2000x1600 image in an 800x600 viewport (content offset = -600, -500)
  const centeredWindow = computeNormalizedVisibleWindow(
    { left: 100, top: 50, width: 800, height: 600 },
    { left: 100 - 600, top: 50 - 500, width: 2000, height: 1600 }
  );
  assert.ok(Math.abs(centeredWindow.x0 - 0.3) < 1e-6);
  assert.ok(Math.abs(centeredWindow.x1 - 0.7) < 1e-6);
  assert.ok(Math.abs(centeredWindow.y0 - 0.3125) < 1e-6);
  assert.ok(Math.abs(centeredWindow.y1 - 0.6875) < 1e-6);

  const miniBox = { left: 3, top: 3, width: 120, height: 96 };
  const centeredRect = computeMinimapViewportRect(centeredWindow, miniBox, 10);
  const rectCenterX = centeredRect.left + centeredRect.width / 2;
  const miniCenterX = miniBox.left + miniBox.width / 2;
  assert.ok(Math.abs(rectCenterX - miniCenterX) < 1e-6);
  assert.ok(Math.abs(centeredRect.width - 48) < 1e-6);

  // 2. High zoom (raw width < 10px) stays centered rather than shifting right, and clamps cleanly at right edge
  const tinyCenterWin = computeNormalizedVisibleWindow(
    { left: 0, top: 0, width: 200, height: 200 },
    { left: -2400, top: -2400, width: 5000, height: 5000 }
  );
  const tinyRect = computeMinimapViewportRect(tinyCenterWin, { left: 3, top: 3, width: 100, height: 100 }, 10);
  assert.equal(tinyRect.width, 10);
  assert.ok(Math.abs((tinyRect.left + tinyRect.width / 2) - 53) < 1e-6);

  const tinyRightEdgeWin = computeNormalizedVisibleWindow(
    { left: 0, top: 0, width: 200, height: 200 },
    { left: -4800, top: -4800, width: 5000, height: 5000 }
  );
  const rightEdgeRect = computeMinimapViewportRect(tinyRightEdgeWin, { left: 3, top: 3, width: 100, height: 100 }, 10);
  assert.equal(rightEdgeRect.width, 10);
  assert.equal(rightEdgeRect.left + rightEdgeRect.width, 103);

  // 3. Single-axis vertical overflow with horizontally centered frame
  const verticalOnlyWin = computeNormalizedVisibleWindow(
    { left: 0, top: 0, width: 800, height: 600 },
    { left: 150, top: -300, width: 500, height: 1200 }
  );
  assert.equal(verticalOnlyWin.x0, 0);
  assert.equal(verticalOnlyWin.x1, 1);
  assert.equal(verticalOnlyWin.y0, 0.25);
  assert.equal(verticalOnlyWin.y1, 0.75);

  // 4. Letterboxed minimap thumbnail (narrow 200x2000 image in 36x92 container)
  const contained = computeContainedImageRect(36, 92, 200, 2000);
  assert.ok(Math.abs(contained.width - 9.2) < 1e-6);
  assert.equal(contained.height, 92);
  assert.ok(Math.abs(contained.left - (36 - 9.2) / 2) < 1e-6);
});

test('minimap pan and focal zoom scroll keep viewed area synchronized', () => {
  // Clicking center of minimap centers viewport scroll
  const centerPan = computeMinimapPanScroll({
    pointerXInImage: 60,
    pointerYInImage: 45,
    minimapImageWidth: 120,
    minimapImageHeight: 90,
    contentWidth: 2000,
    contentHeight: 1500,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(centerPan.scrollLeft, 600);
  assert.equal(centerPan.scrollTop, 450);

  // Zooming in from center keeps image center at viewport center
  const zoomInCenter = computeAnchoredZoomScroll({
    anchor: { imageX: 0.5, imageY: 0.5, viewportX: 0.5, viewportY: 0.5 },
    newContentWidth: 3000,
    newContentHeight: 2250,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(zoomInCenter.scrollLeft, 1100);
  assert.equal(zoomInCenter.scrollTop, 825);

  // Zooming out from center also keeps center rather than clamping to right edge
  const zoomOutCenter = computeAnchoredZoomScroll({
    anchor: { imageX: 0.5, imageY: 0.5, viewportX: 0.5, viewportY: 0.5 },
    newContentWidth: 1600,
    newContentHeight: 1200,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(zoomOutCenter.scrollLeft, 400);
  assert.equal(zoomOutCenter.scrollTop, 300);

  // Wheel zoom anchored at pointer (viewport 25%, image 30%) preserves point under cursor
  const wheelAnchored = computeAnchoredZoomScroll({
    anchor: { imageX: 0.3, imageY: 0.4, viewportX: 0.25, viewportY: 0.5 },
    newContentWidth: 2000,
    newContentHeight: 1500,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(wheelAnchored.scrollLeft, 400);
  assert.equal(wheelAnchored.scrollTop, 300);
});

test('resolveViewfinderImageState and StudioController always track latest processed image across re-process and restore', async () => {
  const client = new MockStudioClient([makeFileEntry('photo.png', false)]);
  let urlSeq = 0;
  const ctrl = new StudioController({
    createObjectUrl: (bytes, mime) => `blob:${++urlSeq}:${mime}:${bytes.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Before processing: uses original
  let vf = resolveViewfinderImageState(ctrl.activeFile, ctrl.getActivePreview());
  assert.equal(vf?.variant, 'original');
  assert.equal(vf?.naturalWidth, 640);
  assert.equal(vf?.naturalHeight, 480);
  const origUrl = vf?.imageUrl;

  // After processing: uses outputUrl and output dimensions
  await ctrl.processCurrent();
  vf = resolveViewfinderImageState(ctrl.activeFile, ctrl.getActivePreview());
  assert.equal(vf?.variant, 'output');
  assert.equal(vf?.naturalWidth, 1280);
  assert.equal(vf?.naturalHeight, 960);
  const firstOutUrl = vf?.imageUrl;
  assert.notEqual(firstOutUrl, origUrl);

  // Simulate re-processing with new output dimensions (e.g. Crop/Resize after Upscale)
  const prevRequest = client.request.bind(client);
  client.request = async (opcode, meta, binary) => {
    const res = await prevRequest(opcode, meta, binary);
    if (opcode === 'studio.process') {
      client.files = client.files.map((f) =>
        f.filename === 'photo.png'
          ? { ...f, is_processed: true, output_width: 900, output_height: 900 }
          : f
      );
    }
    return res;
  };
  await ctrl.processCurrent();
  vf = resolveViewfinderImageState(ctrl.activeFile, ctrl.getActivePreview());
  assert.equal(vf?.variant, 'output');
  assert.equal(vf?.naturalWidth, 900);
  assert.equal(vf?.naturalHeight, 900);
  assert.notEqual(vf?.imageUrl, firstOutUrl);

  // Restore reverts viewfinder back to original image and dimensions
  client.request = prevRequest;
  await ctrl.restoreSingle('photo.png');
  vf = resolveViewfinderImageState(ctrl.activeFile, ctrl.getActivePreview());
  assert.equal(vf?.variant, 'original');
  assert.equal(vf?.naturalWidth, 640);
  assert.equal(vf?.naturalHeight, 480);
});

test('infinite versions preserve history, support lazy thumbnails, non-destructive switching, and arbitrary deletion', async () => {
  const client = new MockStudioClient([makeFileEntry('shot.png', false)]);
  let urlSeq = 0;
  const ctrl = new StudioController({
    createObjectUrl: (bytes, mime) => `blob:${++urlSeq}:${mime}:${bytes.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Sequential processing builds v001, v002, v003
  await ctrl.processCurrent();
  await ctrl.processCurrent();
  await ctrl.processCurrent();

  assert.equal(ctrl.getVersionCount(ctrl.files[0]), 4);
  assert.equal(ctrl.totalOutputVersions, 3);
  assert.equal(ctrl.files[0].active_version_id, 'v003');
  assert.deepEqual(
    ctrl.getFileVersions(ctrl.files[0]).map((v) => v.id),
    ['original', 'v001', 'v002', 'v003']
  );

  // Lazy load per-version thumbnails
  const thumbs = await ctrl.loadVersionThumbnails('shot.png');
  assert.equal(thumbs.size, 4);
  assert.ok(ctrl.getVersionThumbUrl('shot.png', 'original'));
  assert.ok(ctrl.getVersionThumbUrl('shot.png', 'v002'));

  // Non-destructive switch to v001 updates viewfinder & resize/crop source dimensions
  ctrl.setTool('resize');
  await ctrl.takeVersionIntoWork('shot.png', 'v001');
  assert.equal(ctrl.files[0].active_version_id, 'v001');
  assert.equal(ctrl.resizeWidth, '1280');
  assert.equal(ctrl.resizeHeight, '960');
  assert.equal(resolveViewfinderImageState(ctrl.activeFile, ctrl.getActivePreview())?.variant, 'output');

  // Switch to original updates viewfinder to single original and resyncs dims without deleting v001..v003
  await ctrl.takeVersionIntoWork('shot.png', 'original');
  assert.equal(ctrl.files[0].active_version_id, 'original');
  assert.equal(ctrl.files[0].is_processed, false);
  assert.equal(ctrl.files[0].has_outputs, true);
  assert.equal(ctrl.getVersionCount(ctrl.files[0]), 4);
  assert.equal(ctrl.resizeWidth, '640');
  assert.equal(ctrl.resizeHeight, '480');
  assert.equal(resolveViewfinderImageState(ctrl.activeFile, ctrl.getActivePreview())?.variant, 'original');

  // Download specific inactive version v002 even while original is active
  const v2Blob = await ctrl.fetchVersionBlob('shot.png', 'output', 'v002');
  assert.equal(v2Blob.filename, 'shot-v002.png');

  // Deleting original is rejected; deleting active v002 falls back cleanly
  await assert.rejects(() => ctrl.deleteVersion('shot.png', 'original'));
  await ctrl.takeVersionIntoWork('shot.png', 'v002');
  await ctrl.deleteVersion('shot.png', 'v002');
  assert.deepEqual(
    ctrl.getFileVersions(ctrl.files[0]).map((v) => v.id),
    ['original', 'v001', 'v003']
  );
  assert.equal(ctrl.files[0].active_version_id, 'v003');
  assert.equal(ctrl.totalOutputVersions, 2);
});

test('undoLastAction reverts single and batch operations step by step', async () => {
  const client = new MockStudioClient([
    makeFileEntry('a.png', false),
    makeFileEntry('b.jpg', false),
  ]);
  const ctrl = new StudioController({
    createObjectUrl: (bytes, mime) => `mock://${mime}/${bytes.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.equal(ctrl.canUndoAction, false);

  // Step 1: single-file process on a.png -> v001
  await ctrl.processCurrent();
  assert.equal(ctrl.canUndoAction, true);
  assert.equal(ctrl.totalOutputVersions, 1);

  // Step 2: batch process on both a.png (v002) and b.jpg (v001)
  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All
  await ctrl.processSelected();
  assert.equal(ctrl.totalOutputVersions, 3);
  assert.equal(ctrl.files.find((f) => f.filename === 'a.png')?.active_version_id, 'v002');
  assert.equal(ctrl.files.find((f) => f.filename === 'b.jpg')?.active_version_id, 'v001');

  // Undo batch step -> removes a.png v002 and b.jpg v001, restores a.png active_version_id to v001
  await ctrl.undoLastAction();
  assert.equal(ctrl.totalOutputVersions, 1);
  assert.equal(ctrl.canUndoAction, true);
  assert.equal(ctrl.files.find((f) => f.filename === 'a.png')?.active_version_id, 'v001');
  assert.equal(ctrl.files.find((f) => f.filename === 'b.jpg')?.has_outputs, false);

  // Undo first step -> removes a.png v001, stack becomes empty
  await ctrl.undoLastAction();
  assert.equal(ctrl.totalOutputVersions, 0);
  assert.equal(ctrl.processedCount, 0);
  assert.equal(ctrl.canUndoAction, false);
  assert.equal(ctrl.files.find((f) => f.filename === 'a.png')?.active_version_id, 'original');
});

test('resolveStudioAppId resolves hosted /apps/<id>/ path, query override, and default fallback', () => {
  assert.equal(
    resolveStudioAppId('/apps/tmp.dev.codingbro.ai-photo-studio/', ''),
    'tmp.dev.codingbro.ai-photo-studio'
  );
  assert.equal(
    resolveStudioAppId('/apps/dev.codingbro.ai-photo-studio/index.html', ''),
    'dev.codingbro.ai-photo-studio'
  );
  assert.equal(
    resolveStudioAppId('/apps/dev.codingbro.ai-photo-studio/', '?app_id=custom.app'),
    'custom.app'
  );
  assert.equal(
    resolveStudioAppId('/', '?appId=query.override.app'),
    'query.override.app'
  );
  assert.equal(resolveStudioAppId('/', ''), STUDIO_APP_ID);
  assert.equal(resolveStudioAppId('/', '', 'fallback.app'), 'fallback.app');
});

test('resolveDefaultLoupeVersions selects predecessor/active pair, original/latest fallback, and null for single version', () => {
  const singleVersions = [{ id: 'original', isActiveWork: true }];
  assert.deepEqual(
    resolveDefaultLoupeVersions({ active_version_id: 'original', is_processed: false }, singleVersions),
    { prevVersionId: null, nextVersionId: null }
  );

  const multiVersions = [
    { id: 'original', isActiveWork: false },
    { id: 'v001', isActiveWork: false },
    { id: 'v002', isActiveWork: false },
    { id: 'v003', isActiveWork: true },
  ];
  assert.deepEqual(
    resolveDefaultLoupeVersions({ active_version_id: 'v003', is_processed: true }, multiVersions),
    { prevVersionId: 'v002', nextVersionId: 'v003' }
  );

  assert.deepEqual(
    resolveDefaultLoupeVersions({ active_version_id: 'v001', is_processed: true }, multiVersions),
    { prevVersionId: 'original', nextVersionId: 'v001' }
  );

  // When Original is active in work but outputs exist, compare Original against latest output
  assert.deepEqual(
    resolveDefaultLoupeVersions({ active_version_id: 'original', is_processed: false }, multiVersions),
    { prevVersionId: 'original', nextVersionId: 'v003' }
  );
});

test('computeDualLoupeLayout computes 2x magnification, identical normalized center, aspect preservation, and stage edge clamp/flip', () => {
  assert.equal(LOUPE_MAGNIFICATION, 2);

  // 1. Center hover on 500x400 frame inside 1000x700 stage
  const center = computeDualLoupeLayout({
    pointerClientX: 350,
    pointerClientY: 300,
    frameRect: { left: 100, top: 100, width: 500, height: 400 },
    stageRect: { left: 0, top: 0, width: 1000, height: 700 },
    prevSize: { naturalWidth: 500, naturalHeight: 400 },
    nextSize: { naturalWidth: 1000, naturalHeight: 800 },
    lensSize: 160,
    overlayWidth: 346,
    overlayHeight: 198,
  });
  assert.ok(Math.abs(center.normX - 0.5) < 1e-6);
  assert.ok(Math.abs(center.normY - 0.5) < 1e-6);
  assert.equal(center.prev.imageWidth, 1000);
  assert.equal(center.prev.imageHeight, 800);
  assert.equal(center.next.imageWidth, 1000);
  assert.equal(center.next.imageHeight, 800);
  assert.equal(center.prev.translateX, 80 - 500);
  assert.equal(center.prev.translateY, 80 - 400);
  assert.equal(center.next.translateX, 80 - 500);
  assert.equal(center.next.translateY, 80 - 400);
  assert.equal(center.overlayLeft, 368);
  assert.equal(center.overlayTop, 318);

  // 2. Different aspect ratios (prev 1080x540 vs next 540x540 in 540x540 frame) preserve aspect via contain
  const diffAspect = computeDualLoupeLayout({
    pointerClientX: 270,
    pointerClientY: 135,
    frameRect: { left: 0, top: 0, width: 540, height: 540 },
    stageRect: { left: 0, top: 0, width: 1000, height: 700 },
    prevSize: { naturalWidth: 1080, naturalHeight: 540 },
    nextSize: { naturalWidth: 540, naturalHeight: 540 },
    lensSize: 160,
  });
  assert.equal(diffAspect.prev.imageWidth, 1080);
  assert.equal(diffAspect.prev.imageHeight, 540);
  assert.equal(diffAspect.next.imageWidth, 1080);
  assert.equal(diffAspect.next.imageHeight, 1080);
  assert.ok(Math.abs(diffAspect.prev.translateX - (80 - 0.5 * 1080)) < 1e-6);
  assert.ok(Math.abs(diffAspect.prev.translateY - (80 - 0.25 * 540)) < 1e-6);
  assert.ok(Math.abs(diffAspect.next.translateY - (80 - 0.25 * 1080)) < 1e-6);

  // 3. Near bottom-right corner flips left/up and clamps inside stageRect
  const edge = computeDualLoupeLayout({
    pointerClientX: 780,
    pointerClientY: 590,
    frameRect: { left: 100, top: 50, width: 700, height: 550 },
    stageRect: { left: 0, top: 0, width: 800, height: 600 },
    prevSize: { naturalWidth: 700, naturalHeight: 550 },
    nextSize: { naturalWidth: 700, naturalHeight: 550 },
    overlayWidth: 346,
    overlayHeight: 198,
    cursorOffset: 18,
    stagePadding: 10,
  });
  assert.ok(edge.overlayLeft >= 10);
  assert.ok(edge.overlayLeft + 346 <= 790);
  assert.ok(edge.overlayTop >= 10);
  assert.ok(edge.overlayTop + 198 <= 590);
  assert.equal(edge.overlayLeft, 780 - 18 - 346);
  assert.equal(edge.overlayTop, 590 - 18 - 198);
});

test('StudioController dual loupe state, lazy version loading, cascade disable, and cache revocation', async () => {
  const client = new MockStudioClient([
    makeFileEntry('one.png', false),
    makeFileEntry('two.jpg', false),
  ]);
  let urlSeq = 0;
  const revokedUrls = [];
  const ctrl = new StudioController({
    createObjectUrl: (bytes, mime) => `blob:${++urlSeq}:${mime}:${bytes.byteLength}`,
    revokeObjectUrl: (url) => revokedUrls.push(url),
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Single-version file cannot use loupe
  assert.equal(ctrl.canUseLoupe, false);
  assert.equal(ctrl.loupePrevVersionId, null);
  assert.equal(ctrl.loupeNextVersionId, null);

  // Build v001, v002, v003 on one.png
  await ctrl.processCurrent();
  await ctrl.processCurrent();
  await ctrl.processCurrent();

  assert.equal(ctrl.canUseLoupe, true);
  assert.equal(ctrl.loupePrevVersionId, 'v002');
  assert.equal(ctrl.loupeNextVersionId, 'v003');

  // Enabling loupe reuses activePreview for v003 and fetches only v002 via studio.get_image
  const getImgCountBefore = client.calls.filter((c) => c.opcode === 'studio.get_image').length;
  ctrl.setLoupeEnabled(true);
  await ctrl.ensureLoupeVersionsLoaded();
  const getImgAfter = client.calls.filter((c) => c.opcode === 'studio.get_image');
  assert.equal(getImgAfter.length - getImgCountBefore, 1);
  assert.equal(getImgAfter.at(-1).meta.version_id, 'v002');

  const v2Url = ctrl.getVersionImageUrl('one.png', 'v002');
  const v3Url = ctrl.getVersionImageUrl('one.png', 'v003');
  assert.ok(v2Url);
  assert.ok(v3Url);
  assert.equal(v3Url, ctrl.getActivePreview()?.outputUrl);

  // Second ensureLoupeVersionsLoaded hits cache (no extra RPC)
  await ctrl.ensureLoupeVersionsLoaded();
  assert.equal(client.calls.filter((c) => c.opcode === 'studio.get_image').length, getImgAfter.length);

  // Switching selector manually updates pair without changing active_version_id ('v003')
  ctrl.setLoupePrevVersion('original');
  assert.equal(ctrl.loupePrevVersionId, 'original');
  assert.equal(ctrl.activeFile?.active_version_id, 'v003');
  assert.equal(ctrl.getVersionImageUrl('one.png', 'original'), ctrl.getActivePreview()?.originalUrl);

  // Multi-selection cascade (>=2 files) disables canUseLoupe while preserving loupeEnabled
  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All (2 files)
  assert.equal(ctrl.canUseLoupe, false);
  assert.equal(ctrl.loupeEnabled, true);
  ctrl.cycleSelectionMode(); // Reset back to single
  assert.equal(ctrl.canUseLoupe, true);

  // Deleting v002 revokes cached v002 ObjectURL and resyncs loupe pair to ['v001', 'v003']
  await ctrl.deleteVersion('one.png', 'v002');
  assert.ok(revokedUrls.includes(v2Url));
  assert.equal(ctrl.loupePrevVersionId, 'v001');
  assert.equal(ctrl.loupeNextVersionId, 'v003');
  await ctrl.ensureLoupeVersionsLoaded();
  const v1Url = ctrl.getVersionImageUrl('one.png', 'v001');
  assert.ok(v1Url);

  // Undo & dispose clean up cached version URLs cleanly
  await ctrl.undoLastAction();
  assert.ok(revokedUrls.includes(v1Url));
  await ctrl.ensureLoupeVersionsLoaded();
  ctrl.dispose();
});

test('StudioController canApplyFormatNow and applyFormatNow handle auto, matching jpeg/jpg, bmp->png, multi-select, and undo', async () => {
  assert.equal(normalizeImageFormat('JPEG'), 'jpg');
  assert.equal(normalizeImageFormat('.PNG'), 'png');
  assert.equal(normalizeImageFormat('photo-v001.webp'), 'webp');

  const client = new MockStudioClient([
    makeFileEntry('photo.jpeg', false),
    makeFileEntry('diagram.bmp', false),
  ]);
  const ctrl = new StudioController();
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Active file is photo.jpeg, default outputFormat is 'auto' -> disabled
  assert.equal(ctrl.activeFile?.filename, 'photo.jpeg');
  assert.equal(ctrl.getActiveVersionFormat(), 'jpg');
  assert.equal(ctrl.outputFormat, 'auto');
  assert.equal(ctrl.canApplyFormatNow, false);

  // Selecting JPG on .jpeg active version -> normalized match -> disabled
  ctrl.setOutputFormat('jpg');
  assert.equal(ctrl.canApplyFormatNow, false);

  // Selecting PNG on .jpeg active version -> enabled
  ctrl.setOutputFormat('png');
  assert.equal(ctrl.canApplyFormatNow, true);

  // Multi-selection active: Apply now stays scoped to activeFile only and preserves active tool
  ctrl.setTool('crop');
  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All (photo.jpeg, diagram.bmp)
  assert.equal(ctrl.selectedOrder.length, 2);
  assert.equal(ctrl.canApplyFormatNow, true);

  await ctrl.applyFormatNow();

  const processCalls = client.calls.filter((c) => c.opcode === 'studio.process');
  assert.equal(processCalls.length, 1);
  assert.equal(processCalls[0].meta.tool, 'convert');
  assert.deepEqual(processCalls[0].meta.filenames, ['photo.jpeg']);
  assert.equal(processCalls[0].meta.output_format, 'png');
  assert.equal(ctrl.tool, 'crop');

  // After conversion, active version of photo.jpeg is v001 (.png), so PNG is now disabled while WEBP is enabled
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');
  assert.equal(ctrl.activeFile?.output_filename, 'photo-v001.png');
  assert.equal(ctrl.getActiveVersionFormat(), 'png');
  assert.equal(ctrl.canApplyFormatNow, false);

  ctrl.setOutputFormat('webp');
  assert.equal(ctrl.canApplyFormatNow, true);

  // Switching to diagram.bmp with PNG selected -> enabled (.bmp != .png)
  ctrl.cycleSelectionMode(); // Reset selection
  ctrl.selectSingleFile('diagram.bmp');
  ctrl.setOutputFormat('png');
  assert.equal(ctrl.getActiveVersionFormat(), 'bmp');
  assert.equal(ctrl.canApplyFormatNow, true);

  // Undo reverts the convert action on photo.jpeg back to original (.jpeg)
  assert.equal(ctrl.canUndoAction, true);
  await ctrl.undoLastAction();
  ctrl.selectSingleFile('photo.jpeg');
  assert.equal(ctrl.activeFile?.active_version_id, 'original');
  assert.equal(ctrl.getActiveVersionFormat(), 'jpg');
  ctrl.setOutputFormat('png');
  assert.equal(ctrl.canApplyFormatNow, true);

  ctrl.dispose();
});

test('expanded format extensions, normalizeImageFormat aliases, and canApplyFormatNow work across all 10 formats', async () => {
  assert.equal(SUPPORTED_IMAGE_EXTENSIONS.length, 12);
  assert.equal(ALL_OUTPUT_FORMATS.length, 10);

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    assert.equal(isSupportedImageFilename(`sample${ext}`), true);
    assert.equal(isSupportedImageFilename(`SAMPLE${ext.toUpperCase()}`), true);
  }
  assert.equal(normalizeImageFormat('TIF'), 'tiff');
  assert.equal(normalizeImageFormat('.tif'), 'tiff');
  assert.equal(normalizeImageFormat('JPEG'), 'jpg');
  assert.equal(normalizeImageFormat('photo.HEIC'), 'heic');

  const client = new MockStudioClient([
    makeFileEntry('scan.tif', false),
    makeFileEntry('hero.heic', false),
    makeFileEntry('anim.gif', false),
    makeFileEntry('app.ico', false),
    makeFileEntry('modern.avif', false),
    makeFileEntry('phone.heif', false),
  ]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // .tif normalizes to 'tiff', so selecting tiff keeps Apply now disabled, whereas avif enables it
  assert.equal(ctrl.getActiveVersionFormat(), 'tiff');
  ctrl.setOutputFormat('tiff');
  assert.equal(ctrl.canApplyFormatNow, false);
  ctrl.setOutputFormat('avif');
  assert.equal(ctrl.canApplyFormatNow, true);

  await ctrl.applyFormatNow();
  assert.equal(ctrl.activeFile?.output_filename, 'scan-v001.avif');
  assert.equal(ctrl.getActiveVersionFormat(), 'avif');
  assert.equal(ctrl.canApplyFormatNow, false);

  ctrl.selectSingleFile('hero.heic');
  ctrl.setOutputFormat('ico');
  assert.equal(ctrl.canApplyFormatNow, true);

  ctrl.dispose();
});

test('loadPreview and ensureLoupeVersionsLoaded request for_download: false while fetchVersionBlob requests for_download: true', async () => {
  const client = new MockStudioClient([makeFileEntry('photo.heic', true)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  const previewCall = client.calls.find((c) => c.opcode === 'studio.get_image');
  assert.ok(previewCall);
  assert.equal(previewCall.meta.for_download, false);

  ctrl.setLoupeEnabled(true);
  await ctrl.ensureLoupeVersionsLoaded();
  const loupeCall = client.calls.filter((c) => c.opcode === 'studio.get_image').at(-1);
  assert.equal(loupeCall.meta.for_download, false);

  await ctrl.fetchVersionBlob('photo.heic', 'original');
  const downloadCall = client.calls.filter((c) => c.opcode === 'studio.get_image').at(-1);
  assert.equal(downloadCall.meta.for_download, true);

  await ctrl.fetchVersionBlob('photo.heic', 'output', 'v001');
  const downloadOutCall = client.calls.filter((c) => c.opcode === 'studio.get_image').at(-1);
  assert.equal(downloadOutCall.meta.for_download, true);

  ctrl.dispose();
});

test('getUnsupportedToolFormatInfo blocks Process and Process All on incompatible formats while keeping Apply now enabled', async () => {
  const client = new MockStudioClient([
    makeFileEntry('mobile.heic', false),
    makeFileEntry('desktop.png', false),
  ]);
  client.toolSupportedFormats = {
    upscale: ['png', 'jpg', 'webp'],
    enhance: ['png', 'jpg', 'webp', 'tiff', 'bmp', 'avif', 'gif', 'ico', 'heic', 'heif'],
    remove_bg: ['png', 'jpg', 'webp'],
    blur_bg: ['png', 'jpg', 'webp'],
    crop: ['png', 'jpg', 'webp', 'tiff', 'bmp', 'avif', 'gif', 'ico', 'heic', 'heif'],
    resize: ['png', 'jpg', 'webp', 'tiff', 'bmp', 'avif', 'gif', 'ico', 'heic', 'heif'],
    convert: ['png', 'jpg', 'webp', 'avif', 'tiff', 'gif', 'ico', 'bmp', 'heic', 'heif'],
  };

  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Active file is mobile.heic, active tool is 'upscale' (only png, jpg, webp) -> blocked!
  const info = ctrl.getUnsupportedToolFormatInfo();
  assert.deepEqual(info, {
    tool: 'upscale',
    activeFormat: 'heic',
    supportedFormats: ['png', 'jpg', 'webp'],
  });
  assert.equal(ctrl.canProcessCurrent, false);

  // Switching to a tool that supports HEIC ('crop') unblocks canProcessCurrent
  ctrl.setTool('crop');
  assert.equal(ctrl.getUnsupportedToolFormatInfo(), null);
  assert.equal(ctrl.canProcessCurrent, true);

  // Back to 'upscale': even in Select All (mobile.heic + desktop.png), canProcessAll is blocked
  ctrl.setTool('upscale');
  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All
  assert.equal(ctrl.canProcessAll, false);

  // Convert mobile.heic -> PNG via Apply now (which stays enabled!)
  ctrl.setOutputFormat('png');
  assert.equal(ctrl.canApplyFormatNow, true);
  await ctrl.applyFormatNow();

  // Now mobile.heic active version is v001 (.png), so both single Process and Process All unblock
  assert.equal(ctrl.getUnsupportedToolFormatInfo(), null);
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.canProcessAll, true);

  ctrl.dispose();
});

test('secondary control panel tabs and compact badges reflect current options', async () => {
  const f1 = buildEntryState('photo.jpg', [
    {
      version_id: 'v001',
      version_num: 1,
      label: 'v001',
      filename: 'photo-v001.jpg',
      extension: 'jpg',
      mime_type: 'image/jpeg',
      size_bytes: 1400,
      width: 640,
      height: 480,
      modified_ms: 1700000001000,
    },
  ], 'v001');
  const client = new MockStudioClient([f1]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.equal(ctrl.activeSecondaryTab, 'file_type');
  assert.equal(ctrl.loupeEnabled, false);
  assert.equal(ctrl.getSecondaryTabFileTypeBadge(), 'Auto');
  assert.equal(ctrl.getSecondaryTabLoupeBadge(), null);
  assert.equal(ctrl.getSecondaryTabMaskBadge(), null);

  ctrl.setSecondaryTab('loupe');
  assert.equal(ctrl.activeSecondaryTab, 'loupe');
  assert.equal(ctrl.loupeEnabled, true);
  assert.equal(ctrl.getSecondaryTabLoupeBadge(), '2x');
  ctrl.setOutputFormat('jpg');
  assert.equal(ctrl.getSecondaryTabFileTypeBadge(), '.JPG');

  ctrl.setLoupeMagnification(4);
  assert.equal(ctrl.getSecondaryTabLoupeBadge(), '4x');
  ctrl.setLoupeMagnification(8);
  assert.equal(ctrl.getSecondaryTabLoupeBadge(), '8x');

  // Switching to file_type or mask deactivates Loupe automatically
  ctrl.setSecondaryTab('file_type');
  assert.equal(ctrl.loupeEnabled, false);
  assert.equal(ctrl.getSecondaryTabLoupeBadge(), null);

  ctrl.setSecondaryTab('mask');
  assert.equal(ctrl.activeSecondaryTab, 'mask');
  assert.equal(ctrl.loupeEnabled, false);
  assert.equal(ctrl.isMaskOverlayVisible(), true);
  assert.equal(ctrl.isMaskPaintingEnabled(), true);
  assert.equal(ctrl.getSecondaryTabMaskBadge(), 'ON');

  // Temporarily hiding mask hides overlay & turns OFF badge cleanly
  ctrl.toggleMaskHidden();
  assert.equal(ctrl.isMaskHidden(), true);
  assert.equal(ctrl.isMaskOverlayVisible(), false);
  assert.equal(ctrl.getSecondaryTabMaskBadge(), null);
  ctrl.toggleMaskHidden();
  assert.equal(ctrl.isMaskHidden(), false);
  assert.equal(ctrl.getSecondaryTabMaskBadge(), 'ON');

  ctrl.dispose();
});

test('computeDualLoupeLayout scales proportionally for 2x, 4x, and 8x magnification', () => {
  for (const mag of [2, 4, 8]) {
    const layout = computeDualLoupeLayout({
      pointerClientX: 250,
      pointerClientY: 200,
      frameRect: { left: 0, top: 0, width: 500, height: 400 },
      stageRect: { left: 0, top: 0, width: 1000, height: 700 },
      prevSize: { naturalWidth: 500, naturalHeight: 400 },
      nextSize: { naturalWidth: 500, naturalHeight: 400 },
      magnification: mag,
      lensSize: 160,
    });
    assert.equal(layout.prev.imageWidth, 500 * mag);
    assert.equal(layout.prev.imageHeight, 400 * mag);
    assert.equal(layout.next.imageWidth, 500 * mag);
    assert.equal(layout.next.imageHeight, 400 * mag);
    // Cursor at center (0.5, 0.5) should align zoom center inside 160px lens
    assert.equal(layout.prev.translateX, 80 - 0.5 * layout.prev.imageWidth);
    assert.equal(layout.prev.translateY, 80 - 0.5 * layout.prev.imageHeight);
  }
});

test('per-file mask hides/restores without loss, clears permanently, preserves across files, and resamples on version dimension change', async () => {
  const f1 = makeFileEntry('a.png', false);
  const f2 = makeFileEntry('b.png', false);
  const client = new MockStudioClient([f1, f2]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Paint a 4x4 mask on a.png
  const alphaA = new Uint8Array(4 * 4);
  alphaA[0] = 255;
  alphaA[5] = 255;
  ctrl.setMaskEnabled(true, 'a.png');
  ctrl.setFileMaskData('a.png', {
    width: 4,
    height: 4,
    alphaBuffer: alphaA,
  });

  const pngBytes = ctrl.getMaskState('a.png')?.maskPngBytes;
  assert.ok(pngBytes instanceof Uint8Array);
  assert.deepEqual(Array.from(pngBytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(ctrl.isMaskActiveAndNonEmpty('a.png'), true);

  // Switch to b.png (independent mask state) and back to a.png
  ctrl.selectSingleFile('b.png');
  assert.equal(ctrl.isMaskEnabled(), false);
  assert.equal(ctrl.hasMaskContent(), false);

  ctrl.selectSingleFile('a.png');
  assert.equal(ctrl.isMaskEnabled(), true);
  assert.equal(ctrl.hasMaskContent(), true);

  // Toggling mask OFF hides it without losing painted data; toggling ON restores it
  ctrl.setMaskEnabled(false, 'a.png');
  assert.equal(ctrl.isMaskEnabled('a.png'), false);
  assert.equal(ctrl.hasMaskContent('a.png'), true);
  assert.equal(ctrl.isMaskActiveAndNonEmpty('a.png'), false);
  ctrl.setMaskEnabled(true, 'a.png');
  assert.equal(ctrl.isMaskEnabled('a.png'), true);
  assert.equal(ctrl.isMaskActiveAndNonEmpty('a.png'), true);

  // Running a tool (upscale 2x) produces new dimensions; mask stays enabled & resamples proportionally
  ctrl.setTool('upscale');
  ctrl.upscaleScale = 2;
  await ctrl.processCurrent();
  const afterState = ctrl.getMaskState('a.png');
  assert.equal(afterState?.enabled, true);
  assert.equal(afterState?.hasContent, true);
  assert.equal(afterState?.width, 1280);
  assert.equal(afterState?.height, 960);

  // Explicit clearMask erases permanently
  ctrl.clearMask('a.png');
  assert.equal(ctrl.hasMaskContent('a.png'), false);
  assert.equal(ctrl.isMaskActiveAndNonEmpty('a.png'), false);
  assert.equal(ctrl.getMaskState('a.png')?.maskPngBytes ?? null, null);

  // Also sanity check encodeGrayscalePng directly
  const directPng = encodeGrayscalePng(new Uint8Array([0, 255, 255, 0]), 2, 2);
  assert.deepEqual(Array.from(directPng.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);

  ctrl.dispose();
});

test('magic_eraser blocks without active non-empty mask and both new tools transmit zero-copy mask PNG in studio.process', async () => {
  assert.equal(isMaskAwareTool('magic_eraser'), true);
  assert.equal(isMaskAwareTool('watermark_remover'), true);
  assert.equal(isMaskAwareTool('crop'), false);

  const f1 = makeFileEntry('scene1.png', false);
  const f2 = makeFileEntry('scene2.png', false);
  const client = new MockStudioClient([f1, f2]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Select magic_eraser without mask -> blocked & guidance indicates required_missing
  ctrl.setTool('magic_eraser');
  assert.equal(ctrl.canProcessCurrent, false);
  assert.equal(ctrl.getToolMaskGuidanceInfo().status, 'required_missing');

  // Enable mask with empty buffer -> still blocked
  ctrl.setMaskEnabled(true, 'scene1.png');
  assert.equal(ctrl.canProcessCurrent, false);

  // Draw mask on scene1.png -> unblocked!
  const mask1 = new Uint8Array([255, 0, 255, 0]);
  ctrl.setFileMaskData('scene1.png', { width: 2, height: 2, alphaBuffer: mask1, enabled: true });
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.getToolMaskGuidanceInfo().status, 'active');

  // Batch Select All: scene2 has no mask -> canProcessAll is false for magic_eraser
  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All
  assert.equal(ctrl.canProcessAll, false);

  // Add mask for scene2 -> canProcessAll becomes true and sends each file's mask separately
  const mask2 = new Uint8Array([0, 255, 0, 255]);
  ctrl.setFileMaskData('scene2.png', { width: 2, height: 2, alphaBuffer: mask2, enabled: true });
  assert.equal(ctrl.canProcessAll, true);

  client.calls.length = 0;
  await ctrl.processSelected();
  const procCalls = client.calls.filter((c) => c.opcode === 'studio.process');
  assert.equal(procCalls.length, 2);
  assert.equal(procCalls[0].meta.tool, 'magic_eraser');
  assert.equal(procCalls[0].meta.has_mask, true);
  assert.equal(procCalls[0].meta.mask_mime, 'image/png');
  assert.ok(procCalls[0].binary instanceof Uint8Array && procCalls[0].binary.byteLength > 0);
  assert.equal(procCalls[1].meta.has_mask, true);
  assert.ok(procCalls[1].binary instanceof Uint8Array && procCalls[1].binary.byteLength > 0);
  assert.notDeepEqual(Array.from(procCalls[0].binary), Array.from(procCalls[1].binary));

  // Switch to watermark_remover on scene1 (mask still active -> sends mask)
  ctrl.setTool('watermark_remover');
  ctrl.selectSingleFile('scene1.png');
  client.calls.length = 0;
  await ctrl.processCurrent();
  let wmCall = client.calls.find((c) => c.opcode === 'studio.process');
  assert.equal(wmCall?.meta.tool, 'watermark_remover');
  assert.equal(wmCall?.meta.has_mask, true);
  assert.equal(wmCall?.meta.mask_mime, 'image/png');
  assert.ok(wmCall?.binary instanceof Uint8Array && wmCall.binary.byteLength > 0);

  // Disable mask on scene1 -> watermark_remover runs in auto mode with empty binary
  ctrl.setMaskEnabled(false, 'scene1.png');
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.getToolMaskGuidanceInfo().status, 'auto');
  client.calls.length = 0;
  await ctrl.processCurrent();
  wmCall = client.calls.find((c) => c.opcode === 'studio.process');
  assert.equal(wmCall?.meta.tool, 'watermark_remover');
  assert.equal(wmCall?.meta.has_mask, false);
  assert.equal(wmCall?.meta.mask_mime ?? null, null);
  assert.equal(wmCall?.binary?.byteLength ?? 0, 0);

  ctrl.dispose();
});

test('color-engine applies all 10 color adjustments and all 14 curated presets with alpha preservation and intensity=0 identity', () => {
  assert.equal(COLOR_SLIDER_DEFS.length, 10);
  assert.equal(CURATED_PRESETS.length, 14);

  const w = 12;
  const h = 10;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      src[o] = (x * 21 + 20) % 255;
      src[o + 1] = (y * 23 + 35) % 255;
      src[o + 2] = ((x + y) * 14 + 50) % 255;
      // Mix alpha values: 0 at (0,0), 128 at (1,0), 255 elsewhere
      src[o + 3] = x === 0 && y === 0 ? 0 : x === 1 && y === 0 ? 128 : 255;
    }
  }
  // Sharp vertical contrast edge in middle
  for (let y = 3; y < 7; y += 1) {
    for (let x = 4; x < 8; x += 1) {
      const o = (y * w + x) * 4;
      src[o] = x < 6 ? 220 : 25;
      src[o + 1] = x < 6 ? 40 : 90;
      src[o + 2] = x < 6 ? 40 : 230;
    }
  }

  // 1. Neutral all-0 color adjustment produces byte-identical copy
  const dst = new Uint8ClampedArray(src.length);
  const neutral = createDefaultColorAdjustments();
  applyColorCorrectionToBuffer(src, dst, w, h, neutral, 1);
  assert.deepEqual(Array.from(dst), Array.from(src));

  // 2. Active color adjustment mutates RGB cleanly and preserves alpha bytes
  const graded = {
    ...neutral,
    brightness: 25,
    contrast: 30,
    saturation: 20,
    red: 30,
    sharpness: 65,
  };
  applyColorCorrectionToBuffer(src, dst, w, h, graded, 0.5);
  assert.equal(dst[3], 0);
  assert.equal(dst[7], 128);
  assert.equal(dst[11], 255);
  assert.notDeepEqual(Array.from(dst), Array.from(src));

  // 3. All 14 presets execute cleanly, preserve alpha, and respect intensity=0 identity
  for (const preset of CURATED_PRESETS) {
    const zeroOut = new Uint8ClampedArray(src.length);
    applyPresetToBuffer(src, zeroOut, w, h, preset.id, 0, createDefaultPresetOptions(preset.id), 1);
    assert.deepEqual(Array.from(zeroOut), Array.from(src), `${preset.id} intensity=0 must match source`);

    const activeOut = new Uint8ClampedArray(src.length);
    applyPresetToBuffer(src, activeOut, w, h, preset.id, 90, createDefaultPresetOptions(preset.id), 1);
    assert.equal(activeOut[3], 0, `${preset.id} alpha=0 preserved`);
    assert.equal(activeOut[7], 128, `${preset.id} alpha=128 preserved`);
    assert.equal(activeOut[11], 255, `${preset.id} alpha=255 preserved`);
  }

  // 4. Deterministic grain repeatability on old_photo
  const oldA = new Uint8ClampedArray(src.length);
  const oldB = new Uint8ClampedArray(src.length);
  applyPresetToBuffer(src, oldA, w, h, 'old_photo', 100, { grain: 85, vignette: 50, yellowing: 60 }, 1);
  applyPresetToBuffer(src, oldB, w, h, 'old_photo', 100, { grain: 85, vignette: 50, yellowing: 60 }, 1);
  assert.deepEqual(Array.from(oldA), Array.from(oldB));

  // 5. Monochrome channel_filter changes red vs blue brightness via renderLivePreviewImageData
  const monoRed = new Uint8ClampedArray(src.length);
  const monoBlue = new Uint8ClampedArray(src.length);
  renderLivePreviewImageData(
    { width: w, height: h, data: src },
    { width: w, height: h, data: monoRed },
    { mode: 'presets', presetId: 'monochrome', intensity: 100, options: { contrast: 0, channel_filter: 'red' } }
  );
  renderLivePreviewImageData(
    { width: w, height: h, data: src },
    { width: w, height: h, data: monoBlue },
    { mode: 'presets', presetId: 'monochrome', intensity: 100, options: { contrast: 0, channel_filter: 'blue' } }
  );
  const redPix = (4 * w + 4) * 4;
  const bluePix = (4 * w + 7) * 4;
  assert.ok(monoRed[redPix] > monoBlue[redPix]);
  assert.ok(monoBlue[bluePix] > monoRed[bluePix]);
});

test('StudioController color_correction blocks neutral Apply, allows live drag without RPC, commits once on Apply, and resets sliders', async () => {
  const client = new MockStudioClient([
    makeFileEntry('portrait.png', false),
    makeFileEntry('street.png', false),
  ]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  ctrl.setTool('color_correction');
  assert.equal(ctrl.hasColorAdjustments(), false);
  assert.equal(ctrl.canApplyColorCorrection, false);
  assert.equal(ctrl.canProcessCurrent, false);
  assert.equal(ctrl.shouldRenderLivePreview(), false);

  await assert.rejects(() => ctrl.processCurrent(), /Adjust at least one color correction slider before applying\./);

  // Simulate dragging multiple sliders rapidly: zero studio.process RPCs fired
  client.calls.length = 0;
  ctrl.setColorAdjustment('brightness', 18);
  ctrl.setColorAdjustment('contrast', 24);
  ctrl.setColorAdjustment('red', 12);
  ctrl.setColorAdjustment('sharpness', 45);
  assert.equal(ctrl.hasColorAdjustments(), true);
  assert.equal(ctrl.canApplyColorCorrection, true);
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.shouldRenderLivePreview(), true);
  assert.equal(client.calls.filter((c) => c.opcode === 'studio.process').length, 0);

  // Batch Select All respects color adjustments readiness too
  ctrl.cycleSelectionMode();
  ctrl.cycleSelectionMode(); // Select All
  assert.equal(ctrl.canProcessAll, true);
  assert.equal(ctrl.shouldRenderLivePreview(), false); // disabled during 2+ cascade
  ctrl.cycleSelectionMode(); // Reset selection
  assert.equal(ctrl.shouldRenderLivePreview(), true);

  // Explicit Reset zeroes sliders without committing version
  ctrl.resetColorCorrection();
  assert.equal(ctrl.hasColorAdjustments(), false);
  assert.equal(ctrl.canApplyColorCorrection, false);
  assert.equal(ctrl.canProcessCurrent, false);

  // Adjust again and click Apply -> single version committed + sliders auto-reset to 0
  ctrl.setColorAdjustment('temperature', 30);
  ctrl.setColorAdjustment('vibrance', 40);
  await ctrl.processCurrent();

  const procCalls = client.calls.filter((c) => c.opcode === 'studio.process');
  assert.equal(procCalls.length, 1);
  assert.equal(procCalls[0].meta.tool, 'color_correction');
  assert.equal(procCalls[0].meta.params.temperature, 30);
  assert.equal(procCalls[0].meta.params.vibrance, 40);
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');
  assert.equal(ctrl.hasColorAdjustments(), false);
  assert.equal(ctrl.shouldRenderLivePreview(), false);

  ctrl.dispose();
});

test('StudioController presets isolate specific options per preset, toggle live preview cleanly, reset preview after Apply, and stack versions sequentially', async () => {
  const client = new MockStudioClient([makeFileEntry('scene.png', false)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  ctrl.setTool('presets');
  assert.equal(ctrl.selectedPresetId, null);
  assert.equal(ctrl.canApplyPreset, false);
  assert.equal(ctrl.canProcessCurrent, false);
  assert.equal(ctrl.shouldRenderLivePreview(), false);
  assert.deepEqual(ctrl.getSelectedPresetOptions(), {});

  await assert.rejects(() => ctrl.processCurrent(), /Select a preset before applying\./);

  // 1. Select sepia -> preview auto-activates, options contain ONLY sepia keys
  ctrl.selectPreset('sepia');
  assert.equal(ctrl.presetPreviewActive, true);
  assert.equal(ctrl.canApplyPreset, true);
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.shouldRenderLivePreview(), true);
  ctrl.setPresetOption('warmth', 80);
  assert.deepEqual(Object.keys(ctrl.getSelectedPresetOptions()).sort(), ['fade', 'warmth']);
  assert.equal(ctrl.getSelectedPresetOptions().warmth, 80);

  // 2. Switch to monochrome -> options strictly isolated (no warmth/fade leaked)
  ctrl.selectPreset('monochrome');
  assert.deepEqual(Object.keys(ctrl.getSelectedPresetOptions()).sort(), ['channel_filter', 'contrast']);
  ctrl.setPresetOption('channel_filter', 'red');

  // Switch back to sepia -> previously customized sepia options remain intact
  ctrl.selectPreset('sepia');
  assert.equal(ctrl.getSelectedPresetOptions().warmth, 80);
  assert.deepEqual(Object.keys(ctrl.buildProcessParams().preset_options).sort(), ['fade', 'warmth']);

  // 3. Apply sepia -> creates v001 and turns off presetPreviewActive to prevent double preview
  await ctrl.processCurrent();
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');
  assert.equal(ctrl.presetPreviewActive, false);
  assert.equal(ctrl.shouldRenderLivePreview(), false);

  // 4. togglePresetPreview manually turns preview back on/off; changing intensity auto-enables preview
  ctrl.togglePresetPreview();
  assert.equal(ctrl.presetPreviewActive, true);
  assert.equal(ctrl.shouldRenderLivePreview(), true);
  ctrl.togglePresetPreview();
  assert.equal(ctrl.presetPreviewActive, false);

  ctrl.setPresetIntensity(0);
  assert.equal(ctrl.presetPreviewActive, true);
  assert.equal(ctrl.shouldRenderLivePreview(), false); // intensity 0 renders no overlay diff
  ctrl.setPresetIntensity(75);
  assert.equal(ctrl.shouldRenderLivePreview(), true);

  // 5. Select noir and Apply sequentially over v001 -> creates v002
  ctrl.selectPreset('noir');
  ctrl.setPresetOption('vignette', 70);
  const noirParams = ctrl.buildProcessParams();
  assert.equal(noirParams.preset_id, 'noir');
  assert.equal(noirParams.preset_intensity, 75);
  assert.deepEqual(Object.keys(noirParams.preset_options).sort(), ['shadow_depth', 'vignette']);

  await ctrl.processCurrent();
  assert.equal(ctrl.activeFile?.active_version_id, 'v002');
  assert.equal(ctrl.activeFile?.versions.length, 3); // original, v001, v002
  assert.equal(ctrl.presetPreviewActive, false);

  ctrl.dispose();
});

test('resolveOptionalAppIdOverride and StudioController.setWorkerRunning track worker lifecycle', () => {
  assert.equal(DEV_STUDIO_APP_ID, 'com.dev.ai-photo-studio');
  assert.equal(STUDIO_APP_ID, 'dev.codingbro.ai-photo-studio');
  assert.equal(resolveOptionalAppIdOverride('/', ''), null);
  assert.equal(resolveOptionalAppIdOverride('/apps/com.dev.ai-photo-studio/', ''), 'com.dev.ai-photo-studio');
  assert.equal(resolveOptionalAppIdOverride('/', '?appId=com.dev.custom-test'), 'com.dev.custom-test');

  const client = new MockStudioClient([makeFileEntry('a.png', false)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  assert.equal(ctrl.isWorkerRunning, true);
  assert.equal(ctrl.workerStopReason, null);

  ctrl.setWorkerRunning(false, 'idle_timeout');
  assert.equal(ctrl.isWorkerRunning, false);
  assert.equal(ctrl.workerStopReason, 'idle_timeout');
  assert.equal(ctrl.isProcessing, false);

  ctrl.setWorkerRunning(true);
  assert.equal(ctrl.isWorkerRunning, true);
  assert.equal(ctrl.workerStopReason, null);

  ctrl.dispose();
});

test('StudioController i18n translator hook formats Ukrainian notifications and createI18n switches en/uk cleanly', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { createI18n, resolveLanguage } = await import('/tmp/ai-photo-studio-test/i18n-core.js');

  const en = JSON.parse(readFileSync(resolve('locales/en.json'), 'utf8'));
  const uk = JSON.parse(readFileSync(resolve('locales/uk.json'), 'utf8'));
  assert.equal(resolveLanguage({ preferredLanguage: 'uk-UA', supportedLocales: ['en', 'uk'], fallbackLocale: 'en' }), 'uk');
  assert.equal(resolveLanguage({ preferredLanguage: 'fr', supportedLocales: ['en', 'uk'], fallbackLocale: 'en' }), 'en');

  const i18n = createI18n({
    catalogs: { en, uk },
    defaultLocale: 'en',
    initialLocale: 'uk',
  });
  assert.equal(i18n.t('progress.stage.downloading_model'), 'Завантаження ваг AI-моделі');
  i18n.setLocale('en');
  assert.equal(i18n.t('progress.stage.downloading_model'), 'Downloading AI model weights');
  i18n.setLocale('uk');

  const notices = [];
  const client = new MockStudioClient([makeFileEntry('photo.png', false)]);
  client.openFolderResult = {
    opened: false,
    path: '/tmp/studio-home',
    message: 'LaunchServices error -54',
  };

  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
    copyToClipboard: async () => true,
    onNotify: (msg, isError) => notices.push({ msg, isError }),
    t: (key, params) => i18n.t(key, params),
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  ctrl.setTool('color_correction');
  await assert.rejects(() => ctrl.processCurrent(), /Змініть принаймні один параметр корекції кольору/);
  ctrl.setTool('presets');
  await assert.rejects(() => ctrl.processCurrent(), /Оберіть пресет перед застосуванням/);

  await ctrl.openProjectFolder();
  assert.match(notices[0].msg, /Шлях скопійовано.*\/tmp\/studio-home.*Cmd\+Shift\+G/);
  assert.equal(notices[0].isError, false);

  ctrl.dispose();
});

test('formatClientErrorDiagnostics preserves code and nested err.cause chain without masking DAEMON_NOT_RUNNING', () => {
  const rootCause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9470'), {
    code: 'ECONNREFUSED',
  });
  const fetchErr = new TypeError('Failed to fetch http://127.0.0.1:9470/health', {
    cause: rootCause,
  });
  const clientErr = Object.assign(
    new Error('JetPack daemon is not running or unreachable', { cause: fetchErr }),
    {
      code: 'DAEMON_NOT_RUNNING',
      downloadUrl: 'https://github.com/jetpack-desktop/releases/releases/latest',
    }
  );

  const diag = formatClientErrorDiagnostics(clientErr);
  assert.equal(diag.code, 'DAEMON_NOT_RUNNING');
  assert.equal(diag.downloadUrl, 'https://github.com/jetpack-desktop/releases/releases/latest');
  assert.equal(diag.causes.length, 2);
  assert.equal(diag.causes[0].name, 'TypeError');
  assert.equal(diag.causes[1].code, 'ECONNREFUSED');
  assert.match(diag.summary, /\[DAEMON_NOT_RUNNING\]/);
  assert.match(diag.summary, /Failed to fetch/);
  assert.match(diag.summary, /ECONNREFUSED/);

  // Circular cause reference terminates safely
  const circular = new Error('outer');
  circular.cause = circular;
  const circDiag = formatClientErrorDiagnostics(circular);
  assert.equal(circDiag.causes.length, 0);
  assert.equal(circDiag.summary, 'outer');

  // Non-Error cause string is captured cleanly
  const strCauseErr = Object.assign(new Error('Probe timed out', { cause: 'AbortError: timeout' }), {
    code: 'DAEMON_NOT_RUNNING',
  });
  const strDiag = formatClientErrorDiagnostics(strCauseErr);
  assert.equal(strDiag.causes.length, 1);
  assert.equal(strDiag.causes[0].message, 'AbortError: timeout');
});

test('resolveEnvironmentPlan resolves localhost DevEnv vs Vercel ProdEnv and /apps overrides cleanly', () => {
  assert.equal(resolveConfiguredEnvMode('dev'), 'dev');
  assert.equal(resolveConfiguredEnvMode('development'), 'dev');
  assert.equal(resolveConfiguredEnvMode('prod'), 'prod');
  assert.equal(resolveConfiguredEnvMode('production'), 'prod');
  assert.equal(resolveConfiguredEnvMode(''), 'auto');
  assert.equal(resolveEffectiveEnvMode('auto', true, false), 'dev');
  assert.equal(resolveEffectiveEnvMode('auto', false, true), 'prod');

  // Local `npm run dev` (.env.development)
  const localDev = resolveEnvironmentPlan({
    viteJetPackEnv: 'dev',
    viteDev: true,
    viteProd: false,
    configuredEnvAppId: 'com.dev.ai-photo-studio',
    urlAppId: null,
  });
  assert.equal(localDev.env, 'dev');
  assert.equal(localDev.effectiveEnv, 'dev');
  assert.equal(localDev.devAppId, 'com.dev.ai-photo-studio');
  assert.equal(localDev.prodAppId, 'dev.codingbro.ai-photo-studio');
  assert.equal(localDev.resolvedAppId, 'com.dev.ai-photo-studio');

  // Production Vercel build (`https://jetpack-ai-photo-studio.vercel.app`, .env.production)
  const vercelProd = resolveEnvironmentPlan({
    viteJetPackEnv: 'prod',
    viteDev: false,
    viteProd: true,
    configuredEnvAppId: 'dev.codingbro.ai-photo-studio',
    urlAppId: null,
  });
  assert.equal(vercelProd.env, 'prod');
  assert.equal(vercelProd.effectiveEnv, 'prod');
  assert.equal(vercelProd.resolvedAppId, 'dev.codingbro.ai-photo-studio');

  // Production build without explicit VITE_JETPACK_ENV falls back cleanly to ProdEnv
  const autoProd = resolveEnvironmentPlan({
    viteJetPackEnv: '',
    viteDev: false,
    viteProd: true,
    configuredEnvAppId: '',
    urlAppId: null,
  });
  assert.equal(autoProd.env, 'auto');
  assert.equal(autoProd.effectiveEnv, 'prod');
  assert.equal(autoProd.resolvedAppId, 'dev.codingbro.ai-photo-studio');

  // Daemon-hosted `/apps/dev.codingbro.ai-photo-studio/` or `?app_id=` override
  const urlOverride = resolveEnvironmentPlan({
    viteJetPackEnv: 'dev',
    viteDev: true,
    viteProd: false,
    configuredEnvAppId: 'com.dev.ai-photo-studio',
    urlAppId: resolveOptionalAppIdOverride('/apps/dev.codingbro.ai-photo-studio/', ''),
  });
  assert.equal(urlOverride.resolvedAppId, 'dev.codingbro.ai-photo-studio');
});

test('generate_image works with empty project folder, validates size modes, calls studio.generate, and supports undo', async () => {
  const client = new MockStudioClient([]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.equal(GENERATE_MODELS.length, 2);
  assert.equal(GENERATE_MODELS[0].id, 'sd_turbo');
  assert.equal(GENERATE_MODELS[1].id, 'sd_15');
  assert.equal(ctrl.files.length, 0);

  ctrl.setTool('generate_image');
  assert.equal(ctrl.canGenerateImage, false);
  assert.equal(ctrl.canProcessCurrent, false);
  assert.equal(ctrl.canProcessAll, false);

  // Dimension keep_aspect & custom recalculation + bounds clamping
  ctrl.setGenerateWidthInput('768');
  assert.equal(ctrl.generateHeight, '768'); // 1:1 default aspect ratio
  ctrl.setGenerateSizeMode('custom');
  ctrl.setGenerateHeightInput('384'); // 2:1 aspect ratio
  ctrl.setGenerateSizeMode('keep_aspect');
  ctrl.setGenerateWidthInput('1024');
  assert.equal(ctrl.generateHeight, '512');

  ctrl.setGenerateWidthInput('99999');
  ctrl.normalizeGenerateDimensions();
  assert.equal(ctrl.generateWidth, String(GEN_MAX_DIM));
  assert.equal(ctrl.generateHeight, '2048');
  ctrl.setGenerateWidthInput('10');
  ctrl.normalizeGenerateDimensions();
  assert.equal(ctrl.generateWidth, '128');
  assert.equal(ctrl.generateHeight, String(GEN_MIN_DIM));

  ctrl.setGenerateSizeMode('custom');
  ctrl.setGenerateWidthInput('10');
  ctrl.setGenerateHeightInput('10');
  ctrl.normalizeGenerateDimensions();
  assert.equal(ctrl.generateWidth, String(GEN_MIN_DIM));
  assert.equal(ctrl.generateHeight, String(GEN_MIN_DIM));
  ctrl.setGenerateWidthInput('768');
  ctrl.setGenerateHeightInput('512');
  ctrl.setGenerateModelId('sd_15');
  ctrl.setGeneratePrompt('Golden sunset over Carpathian ridge');
  assert.equal(ctrl.canGenerateImage, true);
  assert.equal(ctrl.canProcessCurrent, true);
  assert.equal(ctrl.canProcessAll, false);

  const created = await ctrl.generateImage();
  assert.ok(created);
  assert.match(created.filename, /^gen-golden-sunset/);
  assert.equal(ctrl.files.length, 1);
  assert.equal(ctrl.activeFilename, created.filename);
  assert.equal(ctrl.activeFile?.version_count, 1);
  assert.equal(ctrl.activeFile?.active_version_id, 'original');
  assert.equal(ctrl.canUndo, true);

  const genCall = client.calls.find((c) => c.opcode === 'studio.generate');
  assert.ok(genCall);
  assert.equal(genCall.meta.model_id, 'sd_15');
  assert.equal(genCall.meta.prompt, 'Golden sunset over Carpathian ridge');
  assert.equal(genCall.meta.width, 768);
  assert.equal(genCall.meta.height, 512);

  // Undo deletes generated root original cleanly
  await ctrl.undoLastAction();
  assert.equal(ctrl.files.length, 0);
  assert.equal(ctrl.activeFilename, null);

  ctrl.dispose();
});

test('ai_edit requires BOTH non-empty active mask and non-empty prompt and sends binary mask payload', async () => {
  const client = new MockStudioClient([makeFileEntry('portrait.png', false)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.equal(INPAINT_GEN_MODELS.length, 2);
  assert.equal(INPAINT_GEN_MODELS[0].id, 'sd_15_inpaint');
  assert.equal(INPAINT_GEN_MODELS[1].id, 'dreamshaper_8_inpaint');
  assert.equal(isMaskAwareTool('ai_edit'), true);
  assert.equal(ctrl.isManualMaskAllowed('ai_edit'), true);

  ctrl.setTool('ai_edit');
  assert.equal(ctrl.getToolMaskGuidanceInfo('ai_edit').status, 'required_missing');
  assert.equal(ctrl.canApplyAiEdit, false);
  assert.equal(ctrl.canProcessCurrent, false);

  // Prompt without mask -> still blocked
  ctrl.setAiEditPrompt('red silk scarf');
  ctrl.setAiEditModelId('dreamshaper_8_inpaint');
  assert.equal(ctrl.canApplyAiEdit, false);
  await assert.rejects(() => ctrl.processCurrent());

  // Add non-empty active mask -> now allowed
  const maskPng = encodeGrayscalePng(new Uint8Array(640 * 480).fill(255), 640, 480);
  ctrl.setFileMaskData('portrait.png', {
    width: 640,
    height: 480,
    maskPngBytes: maskPng,
    hasContent: true,
    enabled: true,
  });
  assert.equal(ctrl.getToolMaskGuidanceInfo('ai_edit').status, 'active');
  assert.equal(ctrl.canApplyAiEdit, true);
  assert.equal(ctrl.canProcessCurrent, true);

  // Clear prompt -> blocked again
  ctrl.setAiEditPrompt('   ');
  assert.equal(ctrl.canApplyAiEdit, false);

  // Valid execution
  ctrl.setAiEditPrompt('red silk scarf');
  assert.deepEqual(ctrl.buildProcessParams(), {
    prompt: 'red silk scarf',
    model_id: 'dreamshaper_8_inpaint',
  });
  await ctrl.processCurrent();

  const procCall = client.calls.filter((c) => c.opcode === 'studio.process').pop();
  assert.ok(procCall);
  assert.equal(procCall.meta.tool, 'ai_edit');
  assert.equal(procCall.meta.has_mask, true);
  assert.equal(procCall.meta.params.prompt, 'red silk scarf');
  assert.equal(procCall.meta.params.model_id, 'dreamshaper_8_inpaint');
  assert.ok(procCall.binary instanceof Uint8Array && procCall.binary.byteLength > 0);
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');

  ctrl.dispose();
});

test('image_extend locks manual masks, computes directional dimensions, allows empty prompt, and omits manual mask payload', async () => {
  const client = new MockStudioClient([makeFileEntry('landscape.png', false)]);
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  assert.deepEqual([...EXTEND_DIRECTIONS], ['left', 'right', 'up', 'down']);
  assert.equal(isMaskAwareTool('image_extend'), false);
  assert.equal(ctrl.isManualMaskAllowed('image_extend'), false);

  // Seed stored mask data for landscape.png before switching to image_extend
  const maskPng = encodeGrayscalePng(new Uint8Array(640 * 480).fill(200), 640, 480);
  ctrl.setFileMaskData('landscape.png', {
    width: 640,
    height: 480,
    maskPngBytes: maskPng,
    hasContent: true,
    enabled: true,
  });
  assert.equal(ctrl.getSecondaryTabMaskBadge(), 'ON');

  // Switch to image_extend -> manual mask UI badge hidden and toggleMask/clearMask locked out,
  // while stored mask remains preserved for mask-aware tools
  ctrl.setTool('image_extend');
  assert.equal(ctrl.isManualMaskAllowed(), false);
  assert.equal(ctrl.getSecondaryTabMaskBadge(), null);
  ctrl.toggleMask();
  ctrl.clearMask();
  assert.equal(ctrl.isMaskEnabled('landscape.png'), true);
  assert.equal(ctrl.hasMaskContent('landscape.png'), true);

  // Single-direction exclusivity + extend_px validation & target dimension computation
  ctrl.setExtendPxInput('9999');
  ctrl.normalizeExtendPxInput();
  assert.equal(ctrl.extendPx, String(EXTEND_MAX_PX));
  ctrl.setExtendPxInput('2');
  ctrl.normalizeExtendPxInput();
  assert.equal(ctrl.extendPx, String(EXTEND_MIN_PX));
  ctrl.setExtendPxInput('128');

  ctrl.setExtendDirection('left');
  assert.deepEqual(ctrl.getExtendTargetDimensions(), {
    origWidth: 640,
    origHeight: 480,
    width: 768,
    height: 480,
    extendPx: 128,
  });

  ctrl.setExtendDirection('up');
  assert.deepEqual(ctrl.getExtendTargetDimensions(), {
    origWidth: 640,
    origHeight: 480,
    width: 640,
    height: 608,
    extendPx: 128,
  });

  // Optional empty prompt is allowed
  ctrl.setExtendPrompt('  ');
  ctrl.setExtendModelId('sd_15_inpaint');
  assert.equal(ctrl.canApplyImageExtend, true);
  assert.equal(ctrl.canProcessCurrent, true);
  assert.deepEqual(ctrl.buildProcessParams(), {
    extend_direction: 'up',
    extend_px: 128,
    model_id: 'sd_15_inpaint',
    prompt: null,
  });

  await ctrl.processCurrent();
  const extCall = client.calls.filter((c) => c.opcode === 'studio.process').pop();
  assert.ok(extCall);
  assert.equal(extCall.meta.tool, 'image_extend');
  assert.equal(extCall.meta.has_mask, false);
  assert.equal(extCall.binary.byteLength, 0);

  // Switching back to ai_edit restores manual mask availability with preserved mask content
  ctrl.setTool('ai_edit');
  assert.equal(ctrl.isManualMaskAllowed(), true);
  assert.equal(ctrl.getSecondaryTabMaskBadge(), 'ON');
  assert.equal(ctrl.hasMaskContent('landscape.png'), true);

  ctrl.dispose();
});

test('multi-stroke disconnected mask re-encodes combined PNG, persists across tabs, and supports Hide/Show with Mask applied badge', async () => {
  const f1 = buildEntryState('scene.png', [], 'original', { width: 8, height: 8 });
  const client = new MockStudioClient([f1]);
  let encodeCalls = 0;
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
    encodeMaskPng: (alpha, w, h) => {
      encodeCalls += 1;
      return encodeGrayscalePng(alpha, w, h);
    },
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Stroke 1 in top-left corner of 8x8 mask
  ctrl.setSecondaryTab('mask');
  const buf1 = new Uint8Array(8 * 8);
  buf1[0] = 255;
  buf1[1] = 255;
  ctrl.setFileMaskData('scene.png', { width: 8, height: 8, alphaBuffer: buf1, enabled: true });
  const pngAfterStroke1 = ctrl.getMaskState('scene.png')?.maskPngBytes;
  assert.ok(pngAfterStroke1 instanceof Uint8Array);
  assert.equal(encodeCalls, 1);

  // Stroke 2 in disconnected bottom-right corner without explicit maskPngBytes -> invalidates cache & re-encodes both strokes
  const buf2 = new Uint8Array(buf1);
  buf2[8 * 8 - 1] = 255;
  buf2[8 * 8 - 2] = 255;
  ctrl.setFileMaskData('scene.png', { width: 8, height: 8, alphaBuffer: buf2, enabled: true });
  const pngAfterStroke2 = ctrl.getMaskState('scene.png')?.maskPngBytes;
  assert.ok(pngAfterStroke2 instanceof Uint8Array);
  assert.equal(encodeCalls, 2);
  assert.notEqual(
    Buffer.from(pngAfterStroke1).toString('hex'),
    Buffer.from(pngAfterStroke2).toString('hex')
  );

  // Close Mask tab -> overlay & painting disable, yet mask remains active and willToolApplyMask() reports red badge for mask-aware tools
  ctrl.setSecondaryTab('file_type');
  assert.equal(ctrl.isMaskOverlayVisible(), false);
  assert.equal(ctrl.isMaskPaintingEnabled(), false);
  assert.equal(ctrl.hasMaskContent('scene.png'), true);

  ctrl.setTool('magic_eraser');
  assert.equal(ctrl.willToolApplyMask(), true);
  ctrl.setTool('watermark_remover');
  assert.equal(ctrl.willToolApplyMask(), true);
  ctrl.setTool('ai_edit');
  assert.equal(ctrl.willToolApplyMask(), true);
  ctrl.setTool('upscale');
  assert.equal(ctrl.willToolApplyMask(), false);
  ctrl.setTool('image_extend');
  assert.equal(ctrl.willToolApplyMask(), false);

  // Hide temporarily disables overlay & badge without erasing strokes, and Show restores both strokes
  ctrl.setTool('watermark_remover');
  ctrl.setSecondaryTab('mask');
  ctrl.toggleMaskHidden();
  assert.equal(ctrl.isMaskHidden(), true);
  assert.equal(ctrl.hasMaskContent('scene.png'), true);
  assert.equal(ctrl.isMaskOverlayVisible(), false);
  assert.equal(ctrl.willToolApplyMask(), false);

  ctrl.toggleMaskHidden();
  assert.equal(ctrl.isMaskHidden(), false);
  assert.equal(ctrl.isMaskOverlayVisible(), true);
  assert.equal(ctrl.willToolApplyMask(), true);
  assert.equal(ctrl.getMaskState('scene.png')?.alphaBuffer?.[0], 255);
  assert.equal(ctrl.getMaskState('scene.png')?.alphaBuffer?.[8 * 8 - 1], 255);

  // Apply with visible combined mask -> transmits exact combined two-region PNG
  await ctrl.applyActiveTool();
  const wmWithMaskCall = client.calls.filter((c) => c.opcode === 'studio.process').pop();
  assert.equal(wmWithMaskCall.meta.has_mask, true);
  assert.equal(
    Buffer.from(wmWithMaskCall.binary).toString('hex'),
    Buffer.from(pngAfterStroke2).toString('hex')
  );

  // Hide again and Apply -> mask is excluded from backend processing while strokes remain intact
  ctrl.toggleMaskHidden();
  assert.equal(ctrl.isMaskHidden(), true);
  assert.equal(ctrl.willToolApplyMask(), false);
  await ctrl.applyActiveTool();
  const wmNoMaskCall = client.calls.filter((c) => c.opcode === 'studio.process').pop();
  assert.equal(wmNoMaskCall.meta.has_mask, false);
  assert.equal(wmNoMaskCall.binary.byteLength, 0);
  const preservedAlpha = ctrl.getMaskState('scene.png')?.alphaBuffer;
  assert.ok(preservedAlpha);
  assert.equal(preservedAlpha[0], 255);
  assert.equal(preservedAlpha[preservedAlpha.byteLength - 1], 255);

  ctrl.dispose();
});

test('tool-scoped Reset reverts dirty settings first or undoes only matching top tool action, without affecting unrelated history', async () => {
  const f1 = makeFileEntry('edit.png', false);
  const client = new MockStudioClient([f1]);
  const notices = [];
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
    onNotify: (msg, isError) => notices.push({ msg, isError: Boolean(isError) }),
  });
  ctrl.setClient(client);
  await ctrl.refreshFiles();

  // Apply upscale 4x -> creates v001 with lastUndoTool = 'upscale'
  ctrl.setTool('upscale');
  ctrl.upscaleScale = 4;
  await ctrl.applyActiveTool();
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');
  assert.equal(ctrl.lastUndoTool, 'upscale');
  assert.deepEqual(ctrl.lastUndoFilenames, ['edit.png']);

  // Switching to color_correction: upscale v001 is NOT undoable from color_correction!
  ctrl.setTool('color_correction');
  assert.equal(ctrl.canResetActiveTool(), false);
  await ctrl.resetActiveTool();
  assert.equal(client.calls.filter((c) => c.opcode === 'studio.undo').length, 0);
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');

  // Dirty color sliders -> Reset resets parameters cleanly without RPC undo
  ctrl.setColorAdjustment('brightness', 30);
  ctrl.setColorAdjustment('contrast', 20);
  assert.equal(ctrl.canResetActiveTool(), true);
  await ctrl.resetActiveTool();
  assert.equal(ctrl.colorAdjustments.brightness, 0);
  assert.equal(ctrl.colorAdjustments.contrast, 0);
  assert.equal(client.calls.filter((c) => c.opcode === 'studio.undo').length, 0);

  // Apply color_correction -> creates v002 with lastUndoTool = 'color_correction'
  ctrl.setColorAdjustment('saturation', 25);
  await ctrl.applyActiveTool();
  assert.equal(ctrl.activeFile?.active_version_id, 'v002');
  assert.equal(ctrl.lastUndoTool, 'color_correction');

  // Reset on clean color_correction matches snapshot/top-of-stack and reverts v002 back to v001 (NOT v001 upscale)
  ctrl.resetColorCorrection();
  assert.equal(ctrl.canResetActiveTool(), true);
  await ctrl.resetActiveTool();
  assert.equal(client.calls.filter((c) => c.opcode === 'studio.undo').length, 1);
  assert.equal(ctrl.activeFile?.active_version_id, 'v001');
  assert.equal(ctrl.lastUndoTool, 'upscale');

  // Now switch back to upscale with default 2x -> Reset reverts v001 upscale back to original
  ctrl.setTool('upscale');
  ctrl.upscaleScale = 2;
  assert.equal(ctrl.canResetActiveTool(), true);
  await ctrl.resetActiveTool();
  assert.equal(ctrl.activeFile?.active_version_id, 'original');
  assert.equal(ctrl.canUndo, false);

  ctrl.dispose();
});

test('preloader states and cancelActiveJob send studio.cancel cleanly', async () => {
  const f1 = makeFileEntry('slow.png', false);
  const client = new MockStudioClient([f1]);
  const notices = [];
  const ctrl = new StudioController({
    createObjectUrl: (b, m) => `mock://${m}/${b.byteLength}`,
    revokeObjectUrl: () => {},
    onNotify: (msg, isError) => notices.push({ msg, isError: Boolean(isError) }),
  });

  // Opening project state keeps preloader visible and empty drop hint suppressed
  ctrl.setProjectOpening(true);
  assert.equal(ctrl.shouldShowProjectPreloader, true);
  assert.equal(ctrl.shouldShowEmptyDropHint, false);

  // Empty workspace after initial load finishes shows empty drop hint once preloader closes
  const emptyClient = new MockStudioClient([]);
  ctrl.setClient(emptyClient);
  await ctrl.refreshFiles();
  ctrl.setProjectOpening(false);
  assert.equal(ctrl.shouldShowProjectPreloader, false);
  assert.equal(ctrl.shouldShowEmptyDropHint, true);

  // Non-empty workspace hides empty drop hint when preloader is closed
  ctrl.setClient(client);
  await ctrl.refreshFiles();
  assert.equal(ctrl.shouldShowEmptyDropHint, false);

  // Simulate long-running studio.process cancelled mid-flight via cancelActiveJob()
  let rejectProcess;
  client.onProcessStart = () =>
    new Promise((_resolve, reject) => {
      rejectProcess = reject;
    });
  client.onCancelJob = () => {
    rejectProcess?.(new Error('Job cancelled by user'));
  };

  ctrl.setTool('enhance');
  const pendingProcess = ctrl.applyActiveTool();
  assert.equal(ctrl.isProcessing, true);
  assert.equal(ctrl.canCancelJob, true);
  assert.ok(ctrl.activeJobId);

  const cancelled = await ctrl.cancelActiveJob();
  assert.equal(cancelled, true);
  await pendingProcess;

  const cancelCall = client.calls.find((c) => c.opcode === 'studio.cancel');
  assert.ok(cancelCall);
  assert.ok(notices.some((n) => n.msg.includes('Processing cancelled') && !n.isError));
  assert.equal(ctrl.isProcessing, false);
  assert.equal(ctrl.isCancelling, false);
  assert.equal(ctrl.canCancelJob, false);

  ctrl.dispose();
});

test('HTML/CSS/main.ts preserve all 012-ui-improvements UI contracts', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf-8');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf-8');
  const mainTs = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf-8');

  // Removed legacy buttons
  for (const legacyId of [
    'id="btn-process"',
    'id="btn-undo"',
    'id="btn-loupe-toggle"',
    'id="loupe-mag-label"',
    'id="btn-mask-toggle"',
  ]) {
    assert.equal(html.includes(legacyId), false, `Expected ${legacyId} to be removed from index.html`);
  }

  // Required new elements & default Grid state
  assert.ok(html.includes('id="btn-scroll-active"'));
  assert.ok(html.includes('id="btn-view-grid" class="btn btn-ghost btn-icon-sm active"'));
  assert.ok(html.includes('id="file-list" class="file-list view-grid"'));
  assert.ok(html.includes('id="project-preloader" class="project-preloader"'));
  assert.ok(html.includes('id="btn-mask-hide"'));
  assert.ok(html.includes('id="mask-hidden-note"'));
  assert.ok(html.includes('id="btn-progress-cancel"'));
  assert.ok(html.includes('id="btn-process-all"'));

  // Shared tool panel footer + active (i) icon with 3s tooltip + Mask applied badge + Go to Mask / Adjust Mask + green Apply + horizontal scroll shell
  assert.ok(mainTs.includes('class="tool-panel-footer"'));
  assert.ok(mainTs.includes('id="btn-tool-info"'));
  assert.ok(mainTs.includes('class="tool-info-icon"'));
  assert.equal(mainTs.includes('class="btn btn-ghost btn-tool-info"'), false);
  assert.ok(mainTs.includes('showToolInfoTooltipTemporarily'));
  assert.ok(mainTs.includes('}, 3000);'));
  assert.ok(mainTs.includes('id="tool-info-tooltip"'));
  assert.ok(mainTs.includes('id="tool-mask-applied-badge"'));
  assert.ok(mainTs.includes('id="btn-tool-mask-action"'));
  assert.ok(mainTs.includes('id="btn-tool-reset"'));
  assert.ok(mainTs.includes('id="btn-tool-apply"'));
  assert.ok(mainTs.includes('id="btn-tool-apply" type="button" class="btn btn-apply-green btn-tool-footer"'));

  const infoIdx = mainTs.indexOf('id="btn-tool-info"');
  const badgeIdx = mainTs.indexOf('id="tool-mask-applied-badge"');
  const maskActionIdx = mainTs.indexOf('id="btn-tool-mask-action"');
  assert.ok(infoIdx > 0 && badgeIdx > infoIdx && maskActionIdx > badgeIdx, 'Expected (i) first, then Mask applied badge, then mask action button in footer');

  for (const removedMarker of [
    'tool-mask-badge',
    'ai-edit-mask-banner',
    'btn-quick-open-mask',
    'btn-ai-edit-mask-action',
    'magicActiveBadge',
    'watermarkZoneBadge',
    'watermarkAutoBadge',
  ]) {
    assert.equal(mainTs.includes(removedMarker), false, `Expected ${removedMarker} to be removed from main.ts`);
  }

  // AI badges on AI-powered tool tabs only
  for (const aiTool of [
    'upscale',
    'enhance',
    'remove_bg',
    'blur_bg',
    'magic_eraser',
    'watermark_remover',
    'generate_image',
    'ai_edit',
    'image_extend',
  ]) {
    const match = html.match(new RegExp(`<button[^>]*data-tool="${aiTool}"[^>]*>[\\s\\S]*?<\\/button>`));
    assert.ok(match, `Expected tab button for ${aiTool}`);
    assert.ok(match[0].includes('has-ai-badge'), `Expected has-ai-badge class on ${aiTool}`);
    assert.ok(
      match[0].includes('<span class="tool-tab-ai-badge" aria-hidden="true">AI</span>'),
      `Expected AI badge on ${aiTool}`
    );
  }
  for (const nonAiTool of ['crop', 'resize', 'color_correction', 'presets']) {
    const match = html.match(new RegExp(`<button[^>]*data-tool="${nonAiTool}"[^>]*>[\\s\\S]*?<\\/button>`));
    assert.ok(match, `Expected tab button for ${nonAiTool}`);
    assert.equal(match[0].includes('has-ai-badge'), false, `Did not expect has-ai-badge class on ${nonAiTool}`);
    assert.equal(match[0].includes('tool-tab-ai-badge'), false, `Did not expect AI badge on ${nonAiTool}`);
  }

  assert.ok(mainTs.includes('attachHorizontalScrollShell'));
  assert.ok(mainTs.includes('trackEl.scrollLeft += ev.deltaY'));
  assert.ok(css.includes('.hscroll-shell'));
  assert.ok(css.includes('.tool-mask-applied-badge'));
  assert.ok(css.includes('.tool-info-icon'));
  assert.ok(css.includes('.tool-info-tooltip'));
  assert.ok(css.includes('.tool-tab-ai-badge'));
  assert.ok(css.includes('.btn-apply-green'));
  assert.ok(css.includes('.btn-tool-footer'));
  assert.ok(css.includes('.project-preloader'));
});

test('StudioController surfaces startup CPU diagnostic warning once, stores deviceDiagnostics, and supports fetchStatus()', async () => {
  const notices = [];
  const ctrl = new StudioController({
    onNotify: (msg, isError) => notices.push({ msg, isError: Boolean(isError) }),
  });

  const client = new MockStudioClient([makeFileEntry('sample.png', false)]);
  client.accelerator = 'cpu';
  client.onnxProviders = ['DmlExecutionProvider', 'CPUExecutionProvider'];
  client.deviceDiagnostics = {
    accelerator: 'cpu',
    torch_version: '2.15.0',
    torch_cuda_version: null,
    cuda_available: false,
    mps_available: false,
    gpu_name: 'NVIDIA GeForce RTX 3070 Laptop GPU',
    onnx_available_providers: ['DmlExecutionProvider', 'CPUExecutionProvider'],
    onnx_selected_providers: ['DmlExecutionProvider', 'CPUExecutionProvider'],
    jetpack_compute_backend: 'cuda',
    jetpack_gpu_name: 'NVIDIA GeForce RTX 3070 Laptop GPU',
    jetpack_gpu_is_discrete: true,
    fallback_reason: 'torch compiled without CUDA (CPU-only PyTorch wheel installed)',
  };

  ctrl.setClient(client);
  await ctrl.refreshFiles(true);

  assert.equal(ctrl.accelerator, 'cpu');
  assert.equal(ctrl.deviceDiagnostics?.gpu_name, 'NVIDIA GeForce RTX 3070 Laptop GPU');
  assert.equal(
    ctrl.deviceDiagnostics?.fallback_reason,
    'torch compiled without CUDA (CPU-only PyTorch wheel installed)'
  );
  assert.equal(notices.filter((n) => n.isError && n.msg.includes('torch compiled without CUDA')).length, 1);

  // Subsequent refreshFiles or fetchStatus with same fallback_reason must not spam duplicate toasts
  await ctrl.refreshFiles(true);
  const statusRes = await ctrl.fetchStatus();
  assert.equal(statusRes?.accelerator, 'cpu');
  assert.equal(notices.filter((n) => n.isError && n.msg.includes('torch compiled without CUDA')).length, 1);

  // Switching to active CUDA GPU diagnostics clears warning key without emitting error toast
  client.accelerator = 'cuda';
  client.deviceDiagnostics = {
    accelerator: 'cuda',
    torch_version: '2.15.0+cu132',
    torch_cuda_version: '13.2',
    cuda_available: true,
    mps_available: false,
    gpu_name: 'NVIDIA GeForce RTX 3070 Laptop GPU',
    onnx_available_providers: ['CUDAExecutionProvider', 'DmlExecutionProvider', 'CPUExecutionProvider'],
    onnx_selected_providers: ['CUDAExecutionProvider', 'DmlExecutionProvider', 'CPUExecutionProvider'],
    jetpack_compute_backend: 'cuda',
    jetpack_gpu_name: 'NVIDIA GeForce RTX 3070 Laptop GPU',
    jetpack_gpu_is_discrete: true,
    fallback_reason: null,
  };
  await ctrl.fetchStatus();
  assert.equal(ctrl.accelerator, 'cuda');
  assert.equal(ctrl.deviceDiagnostics?.fallback_reason, null);
  assert.equal(notices.filter((n) => n.isError).length, 1);

  ctrl.dispose();
});

test('StudioController captures task-level actual_device and fallback_reason across process, generate, and progress stream', async () => {
  const notices = [];
  const ctrl = new StudioController({
    onNotify: (msg, isError) => notices.push({ msg, isError: Boolean(isError) }),
  });

  const client = new MockStudioClient([makeFileEntry('photo.png', false)]);
  client.accelerator = 'cuda';
  client.onnxProviders = ['CUDAExecutionProvider', 'CPUExecutionProvider'];
  client.deviceDiagnostics = {
    accelerator: 'cuda',
    torch_version: '2.15.0+cu132',
    torch_cuda_version: '13.2',
    cuda_available: true,
    mps_available: false,
    gpu_name: 'NVIDIA GeForce RTX 3070 Laptop GPU',
    onnx_available_providers: ['CUDAExecutionProvider', 'CPUExecutionProvider'],
    onnx_selected_providers: ['CUDAExecutionProvider', 'CPUExecutionProvider'],
    jetpack_compute_backend: 'cuda',
    jetpack_gpu_name: 'NVIDIA GeForce RTX 3070 Laptop GPU',
    jetpack_gpu_is_discrete: true,
    fallback_reason: null,
  };
  client.nextProcessTelemetry = {
    actual_device: 'cpu',
    fallback_reason: 'VRAM out-of-memory fallback from cuda (spandrel_infer:upscale_x2): CUDA out of memory',
  };

  ctrl.setClient(client);
  await ctrl.refreshFiles(true);
  ctrl.selectSingleFile('photo.png');
  ctrl.setTool('upscale');
  await ctrl.applyActiveTool();

  assert.equal(ctrl.lastTaskActualDevice, 'cpu');
  assert.ok(ctrl.lastTaskFallbackReason?.includes('VRAM out-of-memory fallback'));
  assert.ok(
    notices.some(
      (n) => n.isError && n.msg.includes('Task fell back to CPU') && n.msg.includes('VRAM out-of-memory fallback')
    )
  );

  // Verify progress stream updates live telemetry and generateImage also captures fallback telemetry
  notices.length = 0;
  client.emit('studio.process.progress', {
    job_id: 'job-live',
    filename: 'gen',
    index: 0,
    total: 1,
    percent: 45,
    stage: 'gpu_fallback',
    actual_device: 'cpu',
    fallback_reason: 'CUDA/driver error on cuda (diffusers_t2i:sd_turbo); fell back to CPU',
  });
  assert.equal(ctrl.lastTaskActualDevice, 'cpu');
  assert.ok(ctrl.lastTaskFallbackReason?.includes('CUDA/driver error'));

  client.nextGenerateTelemetry = {
    actual_device: 'cpu',
    fallback_reason: 'VRAM out-of-memory fallback from cuda (diffusers_t2i:sd_turbo)',
  };
  ctrl.setTool('generate_image');
  ctrl.setGeneratePrompt('sunset forest');
  await ctrl.applyActiveTool();

  assert.equal(ctrl.lastTaskActualDevice, 'cpu');
  assert.ok(ctrl.lastTaskFallbackReason?.includes('diffusers_t2i:sd_turbo'));
  assert.ok(
    notices.some((n) => n.isError && n.msg.includes('diffusers_t2i:sd_turbo'))
  );

  // Stopping worker clears diagnostics and task fallback telemetry
  ctrl.setWorkerRunning(false, 'terminated');
  assert.equal(ctrl.deviceDiagnostics, null);
  assert.equal(ctrl.lastTaskActualDevice, null);
  assert.equal(ctrl.lastTaskFallbackReason, null);

  ctrl.dispose();
});

test('HTML, CSS, main.ts, and locales wire device status badge and GPU/CPU diagnostic keys', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf-8');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf-8');
  const mainTs = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf-8');
  const enJson = JSON.parse(readFileSync(new URL('../locales/en.json', import.meta.url), 'utf-8'));
  const ukJson = JSON.parse(readFileSync(new URL('../locales/uk.json', import.meta.url), 'utf-8'));

  assert.ok(html.includes('id="device-status-badge"'));
  assert.ok(css.includes('.device-status-badge.is-gpu'));
  assert.ok(css.includes('.device-status-badge.is-warning'));
  assert.ok(mainTs.includes("document.getElementById('device-status-badge')"));
  assert.ok(mainTs.includes('controller.lastTaskFallbackReason'));
  assert.ok(mainTs.includes('controller.deviceDiagnostics.fallback_reason'));

  for (const key of [
    'progress.stage.gpu_fallback',
    'status.acceleratorCpuTooltip',
    'status.acceleratorCpuWarning',
    'status.acceleratorGpuReady',
    'status.acceleratorGpuTooltip',
    'toast.cpuStartupWarning',
    'toast.gpuFallbackTask',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(enJson, key), `Missing ${key} in en.json`);
    assert.ok(Object.prototype.hasOwnProperty.call(ukJson, key), `Missing ${key} in uk.json`);
  }
});

