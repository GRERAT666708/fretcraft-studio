/**
 * Video & Audio Extraction Module
 * Uses native Web Audio API (AudioContext.decodeAudioData) to demux & decode
 * MP4/WebM/MOV/M4A/MP3/WAV/FLAC/OGG completely client-side with zero COOP/COEP headers.
 */

import { demuxAndDecodeIsoBmffAudio } from './mov-demuxer.js';

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', 'avi']);

/**
 * Tier-3 Fallback: If browser's <video> element can decode a container/codec that decodeAudioData()
 * rejected (e.g. ALAC in Safari MOV or exotic containers), capture its audio track via Web Audio.
 */
async function extractViaVideoElement(mediaUrl, audioCtx, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.src = mediaUrl;
    video.crossOrigin = 'anonymous';
    video.playsInline = true;
    video.preload = 'auto';
    video.muted = false;
    video.volume = 1.0;

    let settled = false;
    let processor = null;
    let sourceNode = null;
    let silentGain = null;
    const chunksL = [];
    const chunksR = [];
    let totalSamples = 0;

    const cleanup = () => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore
      }
      try {
        processor?.disconnect();
        sourceNode?.disconnect();
        silentGain?.disconnect();
      } catch {
        // ignore
      }
    };

    const fail = (msg) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (totalSamples < 512) {
        reject(new Error('视频未输出有效音频信号'));
        return;
      }
      const sr = audioCtx.sampleRate || 44100;
      const out = audioCtx.createBuffer(2, totalSamples, sr);
      const dstL = out.getChannelData(0);
      const dstR = out.getChannelData(1);
      let off = 0;
      for (let i = 0; i < chunksL.length; i++) {
        dstL.set(chunksL[i], off);
        dstR.set(chunksR[i], off);
        off += chunksL[i].length;
      }
      resolve(out);
    };

    const loadTimer = setTimeout(() => fail('视频元数据加载超时'), 8000);

    video.addEventListener('error', () => {
      clearTimeout(loadTimer);
      fail('浏览器视频解码器不支持该文件编码');
    });

    video.addEventListener('loadedmetadata', async () => {
      clearTimeout(loadTimer);
      const dur = video.duration;
      if (!Number.isFinite(dur) || dur <= 0 || dur > 240) {
        fail('该视频时长过长或无有效音轨');
        return;
      }

      try {
        if (audioCtx.state === 'suspended') await audioCtx.resume();
        sourceNode = audioCtx.createMediaElementSource(video);
        processor = audioCtx.createScriptProcessor(4096, 2, 2);
        silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;

        processor.onaudioprocess = (ev) => {
          if (settled || video.paused) return;
          const inL = ev.inputBuffer.getChannelData(0);
          const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
          chunksL.push(new Float32Array(inL));
          chunksR.push(new Float32Array(inR));
          totalSamples += inL.length;
          const pct = Math.min(96, 55 + (video.currentTime / Math.max(0.1, dur)) * 40);
          onProgress(pct, `正在通过兼容模式提取视频音轨 (${Math.round((video.currentTime / dur) * 100)}%)...`);
        };

        sourceNode.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(audioCtx.destination);

        video.addEventListener('ended', finish);
        // Play at up to 2x if browser allows, else 1x
        video.playbackRate = 1.0;
        await video.play();
      } catch (err) {
        fail(err?.message || '兼容模式提取失败');
      }
    });
  });
}

export function isVideoFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith('video/')) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
}

/**
 * Extract stereo/mono AudioBuffer from an uploaded video or audio File.
 * @param {File} file
 * @param {(pct: number, stage: string) => void} [onProgress]
 */
export async function extractAudioFromFile(file, onProgress = () => {}) {
  if (!file) throw new Error('未选择文件');
  const isVideo = isVideoFile(file);
  const mediaUrl = URL.createObjectURL(file);

  onProgress(10, isVideo ? '正在读取视频文件...' : '正在读取音频文件...');
  const arrayBuffer = await file.arrayBuffer();

  onProgress(45, isVideo ? '正在从视频中分离音轨...' : '正在解码音频流...');
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('当前浏览器不支持 Web Audio API，请使用最新版 Chrome / Edge / Safari / Firefox。');
  }

  const ctx = new AudioCtx();
  let audioBuffer = null;
  let lastErr = null;

  // Tier 1: Fast native Web Audio decodeAudioData
  try {
    audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } catch (err) {
    lastErr = err;
  }

  // Tier 2: Pure-JS QuickTime (.mov) / ISO-BMFF (.mp4/.m4v) audio track demuxer (AAC ADTS + QuickTime PCM)
  if (!audioBuffer) {
    try {
      onProgress(58, '正在解封装 QuickTime / MOV 音轨...');
      const demuxed = await demuxAndDecodeIsoBmffAudio(arrayBuffer, ctx);
      if (demuxed?.audioBuffer) {
        audioBuffer = demuxed.audioBuffer;
      }
    } catch (err) {
      lastErr = err;
    }
  }

  // Tier 3: Hidden <video> + Web Audio capture fallback (handles ALAC/exotic codecs playable by browser)
  if (!audioBuffer && isVideo) {
    try {
      onProgress(64, '正在启用兼容模式提取视频音轨...');
      audioBuffer = await extractViaVideoElement(mediaUrl, ctx, onProgress);
    } catch (err) {
      lastErr = err;
    }
  }

  await ctx.close().catch(() => {});

  if (!audioBuffer) {
    console.warn('All audio extraction tiers failed:', lastErr);
    throw new Error(
      `无法解码该文件的音轨（${file.name}）。如果该 MOV 使用了特殊编码（如杜比 AC-3 / HEVC 空间音频 / 无音轨录屏），建议在 Mac「快速查看/QuickTime」导出为仅音频（M4A）或转为 MP4/WAV 后再导入。`
    );
  }

  onProgress(100, '音轨分离完成');
  return {
    audioBuffer,
    duration: audioBuffer.duration,
    sampleRate: audioBuffer.sampleRate,
    numberOfChannels: audioBuffer.numberOfChannels,
    isVideo,
    mediaUrl,
    fileName: file.name,
  };
}

/**
 * Resample an AudioBuffer (or Float32Array + sampleRate) to mono Float32Array at targetSampleRate.
 * Uses OfflineAudioContext when available, with linear interpolation fallback.
 * @param {AudioBuffer | { samples: Float32Array, sampleRate: number }} input
 * @param {number} targetSampleRate
 * @returns {Promise<Float32Array>}
 */
export async function resampleToMono(input, targetSampleRate = 22050) {
  let monoInput;
  let srcRate;

  if (input && typeof input.getChannelData === 'function') {
    srcRate = input.sampleRate;
    const len = input.length;
    const ch = input.numberOfChannels;
    monoInput = new Float32Array(len);
    if (ch === 1) {
      monoInput.set(input.getChannelData(0));
    } else {
      const inv = 1 / ch;
      for (let c = 0; c < ch; c++) {
        const data = input.getChannelData(c);
        for (let i = 0; i < len; i++) {
          monoInput[i] += data[i] * inv;
        }
      }
    }
  } else if (input && input.samples instanceof Float32Array) {
    monoInput = input.samples;
    srcRate = input.sampleRate;
  } else {
    throw new Error('resampleToMono: 无效音频输入');
  }

  if (srcRate === targetSampleRate) {
    return new Float32Array(monoInput);
  }

  const targetLength = Math.max(1, Math.round((monoInput.length * targetSampleRate) / srcRate));
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;

  if (OfflineCtx && targetLength >= 16) {
    try {
      const offline = new OfflineCtx(1, targetLength, targetSampleRate);
      const srcBuf = offline.createBuffer(1, monoInput.length, srcRate);
      srcBuf.copyToChannel(monoInput, 0);
      const source = offline.createBufferSource();
      source.buffer = srcBuf;
      source.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      return new Float32Array(rendered.getChannelData(0));
    } catch {
      // Fallback to linear interpolation below
    }
  }

  const out = new Float32Array(targetLength);
  const ratio = srcRate / targetSampleRate;
  const maxIdx = monoInput.length - 1;
  for (let i = 0; i < targetLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = monoInput[Math.min(idx, maxIdx)];
    const s1 = monoInput[Math.min(idx + 1, maxIdx)];
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Encode an AudioBuffer (or mono Float32Array + sampleRate) into a standard 16-bit PCM WAV Blob.
 * @param {AudioBuffer | { samples: Float32Array, sampleRate: number }} input
 * @returns {Blob}
 */
export function encodeWavBlob(input) {
  let numChannels = 1;
  let sampleRate = 44100;
  let channels = [];
  let length = 0;

  if (input && typeof input.getChannelData === 'function') {
    numChannels = Math.min(2, input.numberOfChannels);
    sampleRate = input.sampleRate;
    length = input.length;
    for (let c = 0; c < numChannels; c++) {
      channels.push(input.getChannelData(c));
    }
  } else if (input && input.samples instanceof Float32Array) {
    numChannels = 1;
    sampleRate = input.sampleRate || 44100;
    length = input.samples.length;
    channels.push(input.samples);
  } else {
    throw new Error('encodeWavBlob: 无效音频输入');
  }

  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Extract a sub-range [startSec, endSec] from an AudioBuffer without re-decoding.
 * Returns a new AudioBuffer-compatible object (real AudioBuffer when Web Audio is available).
 * @param {AudioBuffer} audioBuffer
 * @param {number} startSec
 * @param {number} endSec
 * @returns {AudioBuffer}
 */
export function sliceAudioBuffer(audioBuffer, startSec, endSec) {
  const sr = audioBuffer.sampleRate;
  const totalLen = audioBuffer.length;
  const sIdx = Math.max(0, Math.min(totalLen - 1, Math.floor((startSec || 0) * sr)));
  const eIdx = Math.max(sIdx + 1, Math.min(totalLen, Math.ceil((endSec || audioBuffer.duration) * sr)));
  const sliceLen = eIdx - sIdx;
  const numCh = audioBuffer.numberOfChannels;

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (AudioCtx) {
    const ctx = new AudioCtx();
    const out = ctx.createBuffer(numCh, sliceLen, sr);
    for (let c = 0; c < numCh; c++) {
      out.copyToChannel(audioBuffer.getChannelData(c).subarray(sIdx, eIdx), c);
    }
    ctx.close().catch(() => {});
    return out;
  }

  // Fallback AudioBuffer-like object
  const channels = [];
  for (let c = 0; c < numCh; c++) {
    channels.push(audioBuffer.getChannelData(c).slice(sIdx, eIdx));
  }
  return {
    sampleRate: sr,
    length: sliceLen,
    duration: sliceLen / sr,
    numberOfChannels: numCh,
    getChannelData: (c) => channels[c],
  };
}

/**
 * Downsample waveform peaks for Canvas visualization.
 * @param {AudioBuffer} audioBuffer
 * @param {number} numBars
 * @returns {Float32Array} Normalized 0..1 peak envelope
 */
export function computeWaveformPeaks(audioBuffer, numBars = 600) {
  const len = audioBuffer.length;
  const ch = audioBuffer.numberOfChannels;
  const data0 = audioBuffer.getChannelData(0);
  const data1 = ch > 1 ? audioBuffer.getChannelData(1) : null;
  const peaks = new Float32Array(numBars);
  const step = Math.max(1, Math.floor(len / numBars));

  let maxPeak = 0.001;
  for (let b = 0; b < numBars; b++) {
    const start = Math.floor((b * len) / numBars);
    const end = Math.min(len, start + step);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    for (let i = start; i < end; i += stride) {
      const v = data1 ? Math.abs(0.5 * (data0[i] + data1[i])) : Math.abs(data0[i]);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  for (let b = 0; b < numBars; b++) {
    peaks[b] = peaks[b] / maxPeak;
  }
  return peaks;
}
