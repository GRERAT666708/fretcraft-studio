/**
 * On-Demand Deep AI ONNX Stem Separation Engine (HTDemucs / Custom .onnx)
 * - Lazy-loads onnxruntime-web ONLY when the user opts into Deep AI Separation
 * - Works on static GitHub Pages without COOP/COEP headers (auto-switches WASM to 1 thread if !crossOriginIsolated, prefers WebGPU)
 * - Caches downloaded .onnx model weights in IndexedDB for offline reuse
 * - Supports user-imported local .onnx files (for users behind restricted networks)
 * - Gracefully falls back to built-in 4-stem spectral separation if network/WebGPU/WASM fails
 */

import { getCachedModel, putCachedModel, clearCachedModels, formatBytes } from '../storage/project-store.js';
import { separateStemsSpectral, createAudioBufferLike } from './stem-separator.js';
import { fftRadix2 } from './preprocessor.js';

export const ONNX_MODEL_KEY = 'htdemucs_embedded_v1';
export const DEFAULT_ONNX_MODEL_URL =
  'https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx';

const ORT_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.webgpu.min.js',
  'https://unpkg.com/onnxruntime-web@1.20.1/dist/ort.webgpu.min.js',
];

const ORT_WASM_PREFIX = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';

let ortLoadPromise = null;
let activeSession = null;
let activeSessionKey = null;

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Dynamically load onnxruntime-web script on demand (never loaded during page startup)
 */
async function ensureOrtRuntime(onProgress = () => {}) {
  if (typeof window !== 'undefined' && window.ort) return window.ort;
  if (ortLoadPromise) return ortLoadPromise;

  ortLoadPromise = (async () => {
    onProgress(4, '正在按需加载 ONNX Runtime Web 推理引擎...');
    let lastErr = null;
    for (const url of ORT_CDN_URLS) {
      try {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = url;
          s.async = true;
          s.crossOrigin = 'anonymous';
          s.onload = () => resolve();
          s.onerror = () => reject(new Error(`加载 ONNX Runtime 失败: ${url}`));
          document.head.appendChild(s);
        });
        if (window.ort) {
          window.ort.env.wasm.wasmPaths = ORT_WASM_PREFIX;
          // Static GitHub Pages has no COOP/COEP headers -> single-thread WASM avoids SharedArrayBuffer error
          window.ort.env.wasm.numThreads = window.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
          window.ort.env.wasm.proxy = false;
          return window.ort;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    ortLoadPromise = null;
    throw lastErr || new Error('无法加载 ONNX Runtime Web，请检查网络连接');
  })();

  return ortLoadPromise;
}

export async function getOnnxModelCacheStatus() {
  const cached = await getCachedModel(ONNX_MODEL_KEY);
  if (!cached) return { cached: false, name: null, byteLength: 0 };
  return {
    cached: true,
    name: cached.name || 'htdemucs_embedded.onnx',
    byteLength: cached.byteLength || cached.blob?.size || 0,
    updatedAt: cached.updatedAt,
  };
}

export async function importLocalOnnxModelFile(file) {
  if (!file || !file.name.toLowerCase().endsWith('.onnx')) {
    throw new Error('请选择有效的 .onnx 模型文件');
  }
  activeSession = null;
  activeSessionKey = null;
  const saved = await putCachedModel(ONNX_MODEL_KEY, {
    name: file.name,
    blob: file,
  });
  return saved;
}

export async function clearOnnxModelCache() {
  activeSession = null;
  activeSessionKey = null;
  await clearCachedModels();
}

/**
 * Download ONNX model with streaming progress and store persistently in IndexedDB
 */
async function fetchAndCacheModel(url = DEFAULT_ONNX_MODEL_URL, onProgress = () => {}) {
  onProgress(8, '正在连接开源模型源下载 HTDemucs ONNX 权重（首次下载后自动离线缓存）...');
  const resp = await fetch(url, { mode: 'cors' });
  if (!resp.ok) {
    throw new Error(`模型下载失败 (HTTP ${resp.status})，可改用「导入本地 .onnx」或使用内置 4 轨离线引擎`);
  }

  const total = Number(resp.headers.get('content-length') || 0);
  if (!resp.body || !resp.body.getReader) {
    const blob = await resp.blob();
    await putCachedModel(ONNX_MODEL_KEY, { name: 'htdemucs_embedded.onnx', blob });
    return blob;
  }

  const reader = resp.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    const frac = total > 0 ? received / total : 0.5;
    onProgress(
      8 + frac * 34,
      total > 0
        ? `正在下载 AI 模型 ${formatBytes(received)} / ${formatBytes(total)}（仅首次需下载）...`
        : `正在下载 AI 模型 ${formatBytes(received)}...`
    );
  }

  const blob = new Blob(chunks, { type: 'application/octet-stream' });
  onProgress(44, '正在写入浏览器 IndexedDB 模型缓存...');
  await putCachedModel(ONNX_MODEL_KEY, { name: 'htdemucs_embedded.onnx', blob });
  return blob;
}

/**
 * Resample AudioBuffer to stereo 44.1 kHz Float32 planar arrays
 */
async function toStereo44k(audioBuffer) {
  const targetRate = 44100;
  const numFrames = Math.max(1, Math.round(audioBuffer.duration * targetRate));
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (OfflineCtx && Math.abs(audioBuffer.sampleRate - targetRate) > 10) {
    const offline = new OfflineCtx(2, numFrames, targetRate);
    const src = offline.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return {
      left: rendered.getChannelData(0),
      right: rendered.getChannelData(1),
      length: rendered.length,
      sampleRate: targetRate,
    };
  }
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;
  return { left, right, length: audioBuffer.length, sampleRate: audioBuffer.sampleRate };
}

/**
 * Compute HTDemucs stereo complex spectrogram input [1, 4, 2048, 336] for a 343980-sample chunk
 */
function computeDemucsSpecTensor(chunkL, chunkR) {
  const N = 4096;
  const hop = 1024;
  const bins = 2048;
  const frames = 336;
  const out = new Float32Array(4 * bins * frames);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N));
  }
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const scale = 1 / Math.sqrt(N);

  for (let ch = 0; ch < 2; ch++) {
    const src = ch === 0 ? chunkL : chunkR;
    const chReOffset = (ch * 2) * bins * frames;
    const chImOffset = (ch * 2 + 1) * bins * frames;

    for (let f = 0; f < frames; f++) {
      const start = f * hop;
      im.fill(0);
      for (let i = 0; i < N; i++) {
        const idx = start + i - (N >> 1);
        const sample = idx >= 0 && idx < src.length ? src[idx] : 0;
        re[i] = sample * win[i];
      }
      fftRadix2(re, im, false);
      for (let k = 0; k < bins; k++) {
        out[chReOffset + k * frames + f] = re[k] * scale;
        out[chImOffset + k * frames + f] = im[k] * scale;
      }
    }
  }
  return out;
}

/**
 * Run On-Demand ONNX Deep Stem Separation with automatic graceful fallback to built-in spectral engine.
 */
export async function separateStemsOnnx(
  audioBuffer,
  { modelUrl = DEFAULT_ONNX_MODEL_URL, onProgress = () => {}, allowFallback = true } = {}
) {
  try {
    const ort = await ensureOrtRuntime(onProgress);

    let cached = await getCachedModel(ONNX_MODEL_KEY);
    let modelBlob = cached?.blob || null;
    if (!modelBlob) {
      modelBlob = await fetchAndCacheModel(modelUrl, onProgress);
      cached = await getCachedModel(ONNX_MODEL_KEY);
    } else {
      onProgress(40, `已命中本地缓存模型 (${cached.name || 'ONNX'})`);
    }

    if (!activeSession || activeSessionKey !== cached?.updatedAt) {
      onProgress(48, '正在初始化 ONNX 推理会话（优先 WebGPU / 兜底 WASM）...');
      const modelBytes = new Uint8Array(await modelBlob.arrayBuffer());
      const providers = navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
      try {
        activeSession = await ort.InferenceSession.create(modelBytes, {
          executionProviders: providers,
          graphOptimizationLevel: 'all',
        });
      } catch {
        activeSession = await ort.InferenceSession.create(modelBytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        });
      }
      activeSessionKey = cached?.updatedAt || Date.now();
    }

    onProgress(56, '正在重采样为 44.1kHz 立体声并切片推理...');
    const { left, right, length, sampleRate } = await toStereo44k(audioBuffer);

    const inputNames = activeSession.inputNames || [];
    const outputNames = activeSession.outputNames || [];

    // Standard HTDemucs segment length (7.8s @ 44.1kHz)
    const segLen = 343980;
    const overlap = Math.floor(segLen * 0.15);
    const step = segLen - overlap;
    const numChunks = Math.max(1, Math.ceil(Math.max(0, length - overlap) / step));

    // Demucs 4-stem output order: [drums, bass, other(guitar), vocals]
    const stemOrder = ['drums', 'bass', 'guitar', 'vocals'];
    const outL = {};
    const outR = {};
    for (const s of stemOrder) {
      outL[s] = new Float32Array(length);
      outR[s] = new Float32Array(length);
    }
    const weightAcc = new Float32Array(length);

    // Triangular crossfade window for seamless overlap-add
    const fadeWin = new Float32Array(segLen);
    for (let i = 0; i < segLen; i++) {
      if (i < overlap) fadeWin[i] = i / Math.max(1, overlap);
      else if (i >= segLen - overlap) fadeWin[i] = (segLen - 1 - i) / Math.max(1, overlap);
      else fadeWin[i] = 1;
    }

    for (let c = 0; c < numChunks; c++) {
      const start = c * step;
      const chunkL = new Float32Array(segLen);
      const chunkR = new Float32Array(segLen);
      const copyLen = Math.min(segLen, length - start);
      for (let i = 0; i < copyLen; i++) {
        chunkL[i] = left[start + i];
        chunkR[i] = right[start + i];
      }

      const mixPlanar = new Float32Array(2 * segLen);
      mixPlanar.set(chunkL, 0);
      mixPlanar.set(chunkR, segLen);

      const feeds = {};
      if (inputNames.length >= 2) {
        // Dual-input HTDemucs (mix waveform + complex spectrogram mag)
        const mixName = inputNames.find((n) => /mix|wav|audio|input/i.test(n)) || inputNames[0];
        const magName = inputNames.find((n) => n !== mixName) || inputNames[1];
        feeds[mixName] = new ort.Tensor('float32', mixPlanar, [1, 2, segLen]);
        const specData = computeDemucsSpecTensor(chunkL, chunkR);
        feeds[magName] = new ort.Tensor('float32', specData, [1, 4, 2048, 336]);
      } else {
        // Single-input embedded STFT/iSTFT ONNX model [1, 2, segLen]
        feeds[inputNames[0]] = new ort.Tensor('float32', mixPlanar, [1, 2, segLen]);
      }

      onProgress(
        58 + (c / numChunks) * 38,
        `ONNX 深度 AI 正在分离第 ${c + 1}/${numChunks} 段音轨...`
      );
      await yieldToMain();

      const results = await activeSession.run(feeds);
      // Locate time-domain 4-stem output tensor [1, 4, 2, segLen]
      const timeOutName =
        outputNames.find((n) => results[n]?.dims?.length === 4) ||
        outputNames.find((n) => /xt|out|stems|wav/i.test(n)) ||
        outputNames[0];
      const tensor = results[timeOutName];
      if (!tensor || !tensor.data) {
        throw new Error('ONNX 模型输出张量格式与 4 轨波形不兼容');
      }

      const data = tensor.data;
      const dims = tensor.dims;
      const outStemsCount = dims.length === 4 ? dims[1] : 4;
      const outSamples = dims[dims.length - 1];
      const validCopy = Math.min(copyLen, outSamples);

      for (let sIdx = 0; sIdx < Math.min(4, outStemsCount); sIdx++) {
        const sName = stemOrder[sIdx];
        const stemOffset = sIdx * 2 * outSamples;
        const dL = outL[sName];
        const dR = outR[sName];
        for (let i = 0; i < validCopy; i++) {
          const w = numChunks === 1 ? 1 : fadeWin[i];
          dL[start + i] += data[stemOffset + i] * w;
          dR[start + i] += data[stemOffset + outSamples + i] * w;
        }
      }
      for (let i = 0; i < validCopy; i++) {
        weightAcc[start + i] += numChunks === 1 ? 1 : fadeWin[i];
      }
    }

    const stems = {};
    for (const sName of stemOrder) {
      const buf = createAudioBufferLike(2, length, sampleRate);
      const dstL = buf.getChannelData(0);
      const dstR = buf.getChannelData(1);
      for (let i = 0; i < length; i++) {
        const d = weightAcc[i] > 1e-6 ? weightAcc[i] : 1;
        dstL[i] = Math.max(-1, Math.min(1, outL[sName][i] / d));
        dstR[i] = Math.max(-1, Math.min(1, outR[sName][i] / d));
      }
      stems[sName] = buf;
    }

    onProgress(100, 'ONNX 深度 AI 4 轨分离完成');
    return {
      engine: 'onnx',
      engineLabel: `ONNX 深度 AI (${cached?.name || 'HTDemucs'})`,
      sampleRate,
      duration: length / sampleRate,
      stems,
    };
  } catch (err) {
    console.warn('ONNX stem separation failed:', err);
    if (!allowFallback) throw err;
    onProgress(10, `ONNX 深度模型暂不可用（${err.message}），已自动回退到内置离线 4 轨频谱分离...`);
    const fallback = await separateStemsSpectral(audioBuffer, { onProgress });
    return {
      ...fallback,
      fallbackReason: err.message,
    };
  }
}
