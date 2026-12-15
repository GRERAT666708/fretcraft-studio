/**
 * FretCraft Studio — Local Song Library & Project Persistence
 * - IndexedDB storage for projects (tab + manual edits + optional compact 22kHz mono WAV audio)
 * - IndexedDB binary cache for on-demand AI ONNX models
 * - Lightweight .fretcraft.json export & import (tens of KB)
 * - URL hash (#fc=...) compressed tab sharing via native CompressionStream (with fallback)
 */

import { encodeWavBlob, resampleToMono } from '../audio/video-audio-extractor.js';

const DB_NAME = 'fretcraft_studio_db';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_MODELS = 'ai_models';
const PREF_KEY = 'fretcraft_studio_prefs_v1';

export const PROJECT_FORMAT_VERSION = 1;

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器环境不支持 IndexedDB 本地存储'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        const store = db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MODELS)) {
        db.createObjectStore(STORE_MODELS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本地曲库数据库失败'));
  });
}

export function loadUserPrefs() {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      saveAudioInLibrary: parsed.saveAudioInLibrary !== false, // default true
      ...parsed,
    };
  } catch {
    return { saveAudioInLibrary: true };
  }
}

export function saveUserPrefs(partial) {
  try {
    const next = { ...loadUserPrefs(), ...partial };
    localStorage.setItem(PREF_KEY, JSON.stringify(next));
    return next;
  } catch {
    return partial;
  }
}

export function generateProjectId() {
  return `fc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Create a compact 16-bit 22050Hz mono WAV blob for IndexedDB archival (~44 KB/sec -> ~2.6 MB/min)
 */
export async function createCompactAudioBlob(audioBuffer) {
  if (!audioBuffer) return null;
  const mono22k = await resampleToMono(audioBuffer, 22050);
  // Build a lightweight AudioBuffer-like wrapper accepted by encodeWavBlob
  const fakeBuf = {
    numberOfChannels: 1,
    sampleRate: 22050,
    length: mono22k.length,
    getChannelData: () => mono22k,
  };
  return encodeWavBlob(fakeBuf);
}

/**
 * Build a clean, JSON-serializable lightweight project snapshot (suitable for both IDB & .fretcraft.json)
 */
export function buildProjectPayload(state, { id = null, favorite = false, createdAt = null } = {}) {
  const now = Date.now();
  const activeArr = state.arrangements ? state.arrangements[state.activeTier] : null;
  const bpm = state.quantized?.bpm || activeArr?.bpm || 100;
  const duration = state.audioBuffer?.duration || state.duration || 0;
  const origDiff = state.originalDifficulty || activeArr?.difficulty || null;

  return {
    format: 'fretcraft-project',
    version: PROJECT_FORMAT_VERSION,
    id: id || state.projectId || generateProjectId(),
    title: (state.title || '未命名吉他谱').trim(),
    createdAt: createdAt || state.projectCreatedAt || now,
    updatedAt: now,
    favorite: Boolean(favorite),
    duration: Number(duration.toFixed(3)),
    bpm,
    timeSignature: state.timeSignature || '4/4',
    tuningId: state.tuningId || 'standard',
    capo: Number(state.capo || 0),
    bpmOverride: state.bpmOverride || null,
    activeTier: state.activeTier || 'master',
    preset: state.preset || 'solo',
    detectedKey: state.detectedKey || null,
    usedEngine: state.usedEngine || 'basic-pitch',
    transcribedRange: state.transcribedRange ? { ...state.transcribedRange } : null,
    difficultyScore: origDiff?.overallScore ?? activeArr?.difficulty?.overallScore ?? 0,
    difficultyTier: origDiff?.tier?.id || activeArr?.difficulty?.tier?.id || 'intermediate',
    difficultyLabel: origDiff?.tier?.label || activeArr?.difficulty?.tier?.label || '中等级',
    noteCount: activeArr?.notes?.length || state.rawNotes?.length || 0,
    rawNotes: (state.rawNotes || []).map((n) => ({
      midi: n.midi,
      startTime: Number((n.startTime || 0).toFixed(4)),
      duration: Number((n.duration || 0.2).toFixed(4)),
      velocity: Number((n.velocity ?? 0.78).toFixed(3)),
      bendSemitones: n.bendSemitones || 0,
    })),
    quantized: state.quantized ? JSON.parse(JSON.stringify(state.quantized)) : null,
    arrangements: state.arrangements ? JSON.parse(JSON.stringify(state.arrangements)) : null,
    originalDifficulty: origDiff ? JSON.parse(JSON.stringify(origDiff)) : null,
  };
}

/**
 * Validate and normalize an imported .fretcraft.json object
 */
export function parseProjectJson(text) {
  let obj;
  try {
    obj = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('工程文件 JSON 格式无效，请确认是合法的 .fretcraft.json 文件');
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('工程文件内容为空');
  }
  if (obj.format !== 'fretcraft-project' && !obj.arrangements && !obj.rawNotes) {
    throw new Error('这不是 FretCraft Studio 工程文件');
  }
  if (!obj.arrangements && (!Array.isArray(obj.rawNotes) || !obj.rawNotes.length)) {
    throw new Error('工程文件中未包含任何音符或吉他谱数据');
  }

  const now = Date.now();
  return {
    ...obj,
    format: 'fretcraft-project',
    version: obj.version || PROJECT_FORMAT_VERSION,
    id: generateProjectId(), // new local id on import to avoid silently overwriting
    title: (obj.title || '导入的吉他谱').trim(),
    createdAt: obj.createdAt || now,
    updatedAt: now,
    favorite: Boolean(obj.favorite),
    tuningId: obj.tuningId || 'standard',
    capo: Number(obj.capo || 0),
    timeSignature: obj.timeSignature || '4/4',
    activeTier: obj.activeTier || 'master',
    rawNotes: Array.isArray(obj.rawNotes) ? obj.rawNotes : [],
  };
}

export function exportProjectJsonBlob(state) {
  const payload = buildProjectPayload(state);
  const json = JSON.stringify(payload, null, 2);
  return new Blob([json], { type: 'application/json;charset=utf-8' });
}

/* ==========================================================================
   IndexedDB Song Library CRUD
   ========================================================================== */

export async function saveProjectToLibrary(state, { includeAudio = true, id = null, favorite = undefined } = {}) {
  const db = await openDatabase();
  const existing = id || state.projectId ? await getProjectById(id || state.projectId).catch(() => null) : null;

  const payload = buildProjectPayload(state, {
    id: id || state.projectId || existing?.id,
    favorite: favorite !== undefined ? favorite : existing?.favorite || false,
    createdAt: existing?.createdAt || state.projectCreatedAt,
  });

  let audioBlob = null;
  let audioByteLength = 0;

  if (includeAudio && state.audioBuffer) {
    // Reuse existing stored audio blob if same project & same duration to keep auto-save instant!
    if (
      existing?.audioBlob &&
      existing.hasAudio &&
      Math.abs((existing.duration || 0) - payload.duration) < 0.05 &&
      !state._audioDirty
    ) {
      audioBlob = existing.audioBlob;
      audioByteLength = existing.audioByteLength || audioBlob.size || 0;
    } else {
      audioBlob = await createCompactAudioBlob(state.audioBuffer);
      audioByteLength = audioBlob ? audioBlob.size : 0;
    }
  } else if (!includeAudio && existing?.audioBlob && existing.hasAudio && state._keepExistingAudio) {
    audioBlob = existing.audioBlob;
    audioByteLength = existing.audioByteLength || audioBlob.size || 0;
  }

  const record = {
    ...payload,
    hasAudio: Boolean(audioBlob),
    audioByteLength,
    audioBlob: audioBlob || null,
  };

  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('保存工程到曲库失败'));
  });
  db.close();
  return record;
}

export async function listLibraryProjects() {
  const db = await openDatabase();
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();

  // Strip heavy audioBlob in summary listing while keeping metadata
  return rows
    .map((r) => {
      const { audioBlob, arrangements, quantized, rawNotes, ...meta } = r;
      return {
        ...meta,
        audioByteLength: r.audioByteLength || audioBlob?.size || 0,
        hasAudio: Boolean(r.hasAudio && (r.audioByteLength > 0 || audioBlob)),
      };
    })
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
}

export async function getProjectById(id) {
  if (!id) return null;
  const db = await openDatabase();
  const row = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return row;
}

export async function updateProjectMeta(id, patch) {
  const existing = await getProjectById(id);
  if (!existing) return null;
  const next = {
    ...existing,
    ...patch,
    updatedAt: patch.touchTimestamp === false ? existing.updatedAt : Date.now(),
  };
  delete next.touchTimestamp;
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(next);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return next;
}

export async function deleteProjectById(id) {
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getStorageSummary() {
  let projectBytes = 0;
  let projectCount = 0;
  let modelBytes = 0;
  let modelCount = 0;
  try {
    const db = await openDatabase();
    const [projects, models] = await Promise.all([
      new Promise((res) => {
        const req = db.transaction(STORE_PROJECTS, 'readonly').objectStore(STORE_PROJECTS).getAll();
        req.onsuccess = () => res(req.result || []);
        req.onerror = () => res([]);
      }),
      new Promise((res) => {
        const req = db.transaction(STORE_MODELS, 'readonly').objectStore(STORE_MODELS).getAll();
        req.onsuccess = () => res(req.result || []);
        req.onerror = () => res([]);
      }),
    ]);
    db.close();
    projectCount = projects.length;
    for (const p of projects) {
      projectBytes += (p.audioByteLength || p.audioBlob?.size || 0) + 32000;
    }
    modelCount = models.length;
    for (const m of models) {
      modelBytes += m.byteLength || m.blob?.size || 0;
    }
  } catch {
    // ignore
  }

  let quota = null;
  let usage = null;
  if (navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      quota = est.quota || null;
      usage = est.usage || null;
    } catch {
      // ignore
    }
  }
  return { projectCount, projectBytes, modelCount, modelBytes, usage, quota };
}

/* ==========================================================================
   IndexedDB AI Model Cache (for On-Demand ONNX Stem Separation)
   ========================================================================== */

export async function getCachedModel(key) {
  try {
    const db = await openDatabase();
    const row = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_MODELS, 'readonly');
      const req = tx.objectStore(STORE_MODELS).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return row;
  } catch {
    return null;
  }
}

export async function putCachedModel(key, { name, blob }) {
  const db = await openDatabase();
  const record = {
    key,
    name: name || key,
    byteLength: blob.size || blob.byteLength || 0,
    updatedAt: Date.now(),
    blob,
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODELS, 'readwrite');
    tx.objectStore(STORE_MODELS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return record;
}

export async function clearCachedModels() {
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODELS, 'readwrite');
    tx.objectStore(STORE_MODELS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/* ==========================================================================
   Compact URL Hash Share Link (#fc=...)
   ========================================================================== */

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const binary = atob(norm + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function compressUtf8(str) {
  const rawBytes = new TextEncoder().encode(str);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(rawBytes);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return { compressed: true, bytes: new Uint8Array(buf) };
    } catch {
      // fall back to raw
    }
  }
  return { compressed: false, bytes: rawBytes };
}

async function decompressUtf8(bytes, compressed) {
  if (compressed && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new TextDecoder().decode(buf);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Encode active arrangement into a compact shareable URL hash token.
 * Compact tuple format keeps URLs well under browser limits for typical songs.
 */
export async function encodeShareToken(state) {
  const arr = state.arrangements?.[state.activeTier];
  if (!arr || !arr.notes?.length) {
    throw new Error('当前没有可分享的吉他谱音符');
  }

  // Cap at 420 notes for URL safety (larger songs should use .fretcraft.json)
  const truncated = arr.notes.length > 420;
  const notes = arr.notes.slice(0, 420);

  const compact = {
    v: 1,
    t: (state.title || '分享的吉他谱').slice(0, 60),
    tr: state.activeTier || 'master',
    tn: state.tuningId || 'standard',
    cp: Number(state.capo || 0),
    bpm: Math.round(arr.bpm || state.quantized?.bpm || 100),
    ts: state.timeSignature || '4/4',
    d: Number((state.audioBuffer?.duration || state.duration || 16).toFixed(2)),
    // Compact note tuples: [midi, startMs, durMs, string, fret, tech]
    n: notes.map((x) => [
      x.midi,
      Math.round((x.startTime || 0) * 1000),
      Math.round((x.duration || 0.25) * 1000),
      x.string ?? 0,
      x.fret ?? 0,
      x.technique || '',
    ]),
  };

  const { compressed, bytes } = await compressUtf8(JSON.stringify(compact));
  const prefix = compressed ? 'z1.' : 'r1.';
  const token = prefix + bytesToBase64Url(bytes);
  return { token, truncated, totalNotes: arr.notes.length };
}

export async function decodeShareToken(token) {
  if (!token || typeof token !== 'string') {
    throw new Error('分享链接参数缺失');
  }
  const clean = token.trim().replace(/^#?fc=/, '');
  let compressed = false;
  let b64 = clean;
  if (clean.startsWith('z1.')) {
    compressed = true;
    b64 = clean.slice(3);
  } else if (clean.startsWith('r1.')) {
    compressed = false;
    b64 = clean.slice(3);
  }
  const bytes = base64UrlToBytes(b64);
  const jsonStr = await decompressUtf8(bytes, compressed);
  const c = JSON.parse(jsonStr);
  if (!c || !Array.isArray(c.n) || !c.n.length) {
    throw new Error('分享链接中的谱面数据为空或已损坏');
  }

  const rawNotes = c.n.map((tuple, idx) => ({
    id: `sh_${idx}`,
    midi: tuple[0],
    startTime: tuple[1] / 1000,
    duration: Math.max(0.08, tuple[2] / 1000),
    velocity: 0.8,
    string: tuple[3],
    fret: tuple[4],
    technique: tuple[5] || '',
    bendSemitones: tuple[5] === 'b' ? 1 : 0,
  }));

  return {
    title: c.t || '分享的吉他谱',
    activeTier: c.tr || 'master',
    tuningId: c.tn || 'standard',
    capo: Number(c.cp || 0),
    bpmOverride: c.bpm || 100,
    timeSignature: c.ts || '4/4',
    duration: Math.max(c.d || 8, (rawNotes[rawNotes.length - 1]?.startTime || 4) + 1.5),
    rawNotes,
    isSharedLink: true,
  };
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
