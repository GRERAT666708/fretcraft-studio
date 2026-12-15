/**
 * Built-in Zero-Download Offline 4-Stem Spectral Separation Engine
 * Separates stereo audio into 4 complementary Wiener-masked stems:
 *   - guitar (吉他 / 和声伴奏)
 *   - vocals (人声)
 *   - drums  (鼓组打击乐)
 *   - bass   (贝斯低频)
 *
 * Uses stereo STFT (N=1024, hop=256) with:
 *   1) 2D time-frequency median HPSS for percussive transient separation (drums)
 *   2) Center-coherent low-frequency harmonic band (<235 Hz) for bass
 *   3) Center-panned harmonic formant mask (230 Hz – 4.4 kHz) for lead vocals
 *   4) Complementary stereo + harmonic mid-high residual for guitar/accompaniment
 */

import { fftRadix2 } from './preprocessor.js';

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function quickMedian(arr, len) {
  for (let i = 1; i < len; i++) {
    const key = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = key;
  }
  return arr[len >> 1];
}

/**
 * Resample an AudioBuffer to target stereo sample rate (22050 Hz default for crisp & fast spectral separation)
 */
async function resampleToStereo(audioBuffer, targetRate = 22050) {
  const numFrames = Math.max(1, Math.round(audioBuffer.duration * targetRate));
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (OfflineCtx && Math.abs(audioBuffer.sampleRate - targetRate) > 10) {
    const offline = new OfflineCtx(2, numFrames, targetRate);
    const src = offline.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(offline.destination);
    src.start(0);
    return offline.startRendering();
  }

  // Already at target rate or no OfflineAudioContext
  const sr = audioBuffer.sampleRate;
  const len = audioBuffer.length;
  const out = createAudioBufferLike(2, len, sr);
  out.getChannelData(0).set(audioBuffer.getChannelData(0));
  out.getChannelData(1).set(audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : audioBuffer.getChannelData(0));
  return out;
}

export function createAudioBufferLike(channels, length, sampleRate) {
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (OfflineCtx) {
    const ctx = new OfflineCtx(channels, Math.max(1, length), sampleRate);
    return ctx.createBuffer(channels, Math.max(1, length), sampleRate);
  }
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  return {
    numberOfChannels: channels,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: (c) => data[c],
  };
}

/**
 * Separate an AudioBuffer into 4 stems (`guitar`, `vocals`, `drums`, `bass`) offline in pure JS.
 */
export async function separateStemsSpectral(audioBuffer, { onProgress = () => {} } = {}) {
  onProgress(5, '正在准备立体声 4 轨频谱分析...');
  const stereoBuf = await resampleToStereo(audioBuffer, 22050);
  const sr = stereoBuf.sampleRate;
  const len = stereoBuf.length;
  const L = stereoBuf.getChannelData(0);
  const R = stereoBuf.getChannelData(1);

  // Detect whether source is practically mono (common on acoustic phone recordings)
  let diffEnergy = 0;
  let sumEnergy = 0;
  const stride = Math.max(1, Math.floor(len / 8000));
  for (let i = 0; i < len; i += stride) {
    const d = L[i] - R[i];
    const s = L[i] + R[i];
    diffEnergy += d * d;
    sumEnergy += s * s;
  }
  const stereoRatio = sumEnergy > 1e-8 ? diffEnergy / sumEnergy : 0;
  const isNearMono = stereoRatio < 0.008;

  const N = 1024;
  const hop = 256;
  const halfBins = (N >> 1) + 1; // 513
  const numFrames = Math.max(1, Math.floor((len - N) / hop) + 1);

  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
  }

  // Forward STFT for Left & Right channels
  const reL = new Float32Array(numFrames * halfBins);
  const imL = new Float32Array(numFrames * halfBins);
  const reR = new Float32Array(numFrames * halfBins);
  const imR = new Float32Array(numFrames * halfBins);
  const magMono = new Float32Array(numFrames * halfBins);

  const tmpRe = new Float32Array(N);
  const tmpIm = new Float32Array(N);

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    const base = f * halfBins;

    // Left channel
    tmpIm.fill(0);
    for (let i = 0; i < N; i++) {
      tmpRe[i] = (start + i < len ? L[start + i] : 0) * win[i];
    }
    fftRadix2(tmpRe, tmpIm, false);
    for (let k = 0; k < halfBins; k++) {
      reL[base + k] = tmpRe[k];
      imL[base + k] = tmpIm[k];
    }

    // Right channel
    tmpIm.fill(0);
    for (let i = 0; i < N; i++) {
      tmpRe[i] = (start + i < len ? R[start + i] : 0) * win[i];
    }
    fftRadix2(tmpRe, tmpIm, false);
    for (let k = 0; k < halfBins; k++) {
      reR[base + k] = tmpRe[k];
      imR[base + k] = tmpIm[k];
      const mL = Math.hypot(reL[base + k], imL[base + k]);
      const mR = Math.hypot(tmpRe[k], tmpIm[k]);
      magMono[base + k] = 0.5 * (mL + mR);
    }

    if (f % 160 === 0) {
      onProgress(8 + (f / numFrames) * 28, '正在进行立体声 STFT 频谱分解...');
      await yieldToMain();
    }
  }

  // 2D Median HPSS on combined magnitude (kernel 9x9)
  const hMag = new Float32Array(numFrames * halfBins);
  const pMag = new Float32Array(numFrames * halfBins);
  const scratch = new Float32Array(9);
  const radius = 4;

  for (let f = 0; f < numFrames; f++) {
    const base = f * halfBins;
    for (let k = 0; k < halfBins; k++) {
      let c = 0;
      for (let df = -radius; df <= radius; df++) {
        const ff = Math.max(0, Math.min(numFrames - 1, f + df));
        scratch[c++] = magMono[ff * halfBins + k];
      }
      hMag[base + k] = quickMedian(scratch, c);

      c = 0;
      for (let dk = -radius; dk <= radius; dk++) {
        const kk = Math.max(0, Math.min(halfBins - 1, k + dk));
        scratch[c++] = magMono[base + kk];
      }
      pMag[base + k] = quickMedian(scratch, c);
    }
    if (f % 120 === 0) {
      onProgress(36 + (f / numFrames) * 30, '正在分离鼓组瞬态、贝斯与人声掩码...');
      await yieldToMain();
    }
  }

  // Precompute frequency-band curves per bin
  const hzPerBin = sr / N;
  const bassBandWeight = new Float32Array(halfBins);
  const vocalBandWeight = new Float32Array(halfBins);
  const guitarBandWeight = new Float32Array(halfBins);

  for (let k = 0; k < halfBins; k++) {
    const hz = k * hzPerBin;
    // Bass: strong below 175 Hz, smooth cosine roll-off to 285 Hz
    if (hz <= 165) bassBandWeight[k] = 1.0;
    else if (hz < 285) bassBandWeight[k] = 0.5 * (1 + Math.cos(((hz - 165) / 120) * Math.PI));
    else bassBandWeight[k] = 0.0;

    // Lead vocal core formants: 230 Hz – 4200 Hz
    if (hz < 180 || hz > 5400) vocalBandWeight[k] = 0.0;
    else if (hz < 300) vocalBandWeight[k] = (hz - 180) / 120;
    else if (hz <= 3400) vocalBandWeight[k] = 1.0;
    else vocalBandWeight[k] = Math.max(0, 1 - (hz - 3400) / 2000);

    // Guitar harmonic range: 82 Hz – 6500 Hz
    if (hz < 75) guitarBandWeight[k] = 0.12;
    else if (hz <= 5200) guitarBandWeight[k] = 1.0;
    else guitarBandWeight[k] = Math.max(0.25, 1 - (hz - 5200) / 5500);
  }

  // Overlap-add output accumulators for 4 stereo stems
  const stemNames = ['guitar', 'vocals', 'drums', 'bass'];
  const outL = {};
  const outR = {};
  for (const name of stemNames) {
    outL[name] = new Float32Array(len);
    outR[name] = new Float32Array(len);
  }
  const norm = new Float32Array(len);

  const invRe = new Float32Array(N);
  const invIm = new Float32Array(N);

  const maskBuf = {
    guitar: new Float32Array(halfBins),
    vocals: new Float32Array(halfBins),
    drums: new Float32Array(halfBins),
    bass: new Float32Array(halfBins),
  };

  for (let f = 0; f < numFrames; f++) {
    const base = f * halfBins;
    const start = f * hop;

    // Compute normalized 4-way Wiener soft masks per frequency bin
    for (let k = 0; k < halfBins; k++) {
      const h = hMag[base + k];
      const p = pMag[base + k];
      const h2 = h * h;
      const p2 = p * p;
      const hpDen = h2 + p2 + 1e-12;
      const harmFrac = h2 / hpDen;
      const percFrac = p2 / hpDen;

      // Stereo center similarity: 1.0 when L===R (dead-center vocal/bass), 0.0 when hard-panned/wide
      const lRe = reL[base + k];
      const lIm = imL[base + k];
      const rRe = reR[base + k];
      const rIm = imR[base + k];
      const midMag = Math.hypot(0.5 * (lRe + rRe), 0.5 * (lIm + rIm));
      const sideMag = Math.hypot(0.5 * (lRe - rRe), 0.5 * (lIm - rIm));
      const centerCoherence = isNearMono
        ? 0.35 // Don't over-destroy mono acoustic guitar
        : Math.pow(midMag / (midMag + sideMag * 1.45 + 1e-9), 1.6);

      // 1) Drums: vertical percussive energy (boosted slightly on kick/snare/hi-hat transients)
      const wDrum = Math.pow(percFrac, 1.35) * (k * hzPerBin < 140 ? 0.85 : 1.05);

      // 2) Bass: harmonic low-end with center preference
      const wBass = harmFrac * bassBandWeight[k] * (0.45 + 0.55 * centerCoherence);

      // 3) Vocals: center-panned harmonic mid-range (softened on near-mono recordings)
      const vocalPanFactor = isNearMono ? 0.22 : Math.pow(centerCoherence, 1.45);
      const wVocal = harmFrac * vocalBandWeight[k] * vocalPanFactor * (1 - bassBandWeight[k] * 0.8);

      // 4) Guitar / Harmonic Accompaniment: stereo-wide harmonic content + remaining tonal energy
      const sideBonus = isNearMono ? 0.85 : 0.32 + 0.95 * (1 - centerCoherence);
      const wGuitar = harmFrac * guitarBandWeight[k] * sideBonus + 0.04;

      const sumW = wDrum + wBass + wVocal + wGuitar + 1e-9;
      maskBuf.drums[k] = wDrum / sumW;
      maskBuf.bass[k] = wBass / sumW;
      maskBuf.vocals[k] = wVocal / sumW;
      maskBuf.guitar[k] = wGuitar / sumW;
    }

    // Reconstruct each stem (L and R) via iSTFT overlap-add
    for (const name of stemNames) {
      const m = maskBuf[name];

      // Left channel
      for (let k = 0; k < halfBins; k++) {
        const mk = m[k];
        invRe[k] = reL[base + k] * mk;
        invIm[k] = imL[base + k] * mk;
        if (k > 0 && k < halfBins - 1) {
          invRe[N - k] = invRe[k];
          invIm[N - k] = -invIm[k];
        }
      }
      fftRadix2(invRe, invIm, true);
      const oL = outL[name];
      for (let i = 0; i < N && start + i < len; i++) {
        oL[start + i] += invRe[i] * win[i];
      }

      // Right channel
      for (let k = 0; k < halfBins; k++) {
        const mk = m[k];
        invRe[k] = reR[base + k] * mk;
        invIm[k] = imR[base + k] * mk;
        if (k > 0 && k < halfBins - 1) {
          invRe[N - k] = invRe[k];
          invIm[N - k] = -invIm[k];
        }
      }
      fftRadix2(invRe, invIm, true);
      const oR = outR[name];
      for (let i = 0; i < N && start + i < len; i++) {
        oR[start + i] += invRe[i] * win[i];
      }
    }

    for (let i = 0; i < N && start + i < len; i++) {
      norm[start + i] += win[i] * win[i];
    }

    if (f % 100 === 0) {
      onProgress(66 + (f / numFrames) * 32, '正在重建 4 路高保真分轨音频...');
      await yieldToMain();
    }
  }

  // Normalize window overlap-add gain and pack into AudioBuffers
  const stems = {};
  for (const name of stemNames) {
    const buf = createAudioBufferLike(2, len, sr);
    const dstL = buf.getChannelData(0);
    const dstR = buf.getChannelData(1);
    const srcL = outL[name];
    const srcR = outR[name];
    for (let i = 0; i < len; i++) {
      const d = norm[i] > 1e-6 ? norm[i] : 1;
      dstL[i] = Math.max(-1, Math.min(1, srcL[i] / d));
      dstR[i] = Math.max(-1, Math.min(1, srcR[i] / d));
    }
    stems[name] = buf;
  }

  onProgress(100, '4 轨频谱分离完成');
  return {
    engine: 'spectral',
    engineLabel: isNearMono ? '内置 4 轨频谱分离 (单声道模式)' : '内置 4 轨立体声频谱分离',
    sampleRate: sr,
    duration: len / sr,
    stems,
  };
}

/**
 * Mix selected stems with custom gains into a single AudioBuffer (e.g. to feed into Basic Pitch)
 */
export function mixStemsToAudioBuffer(stems, gains = { guitar: 1, vocals: 0, drums: 0, bass: 0 }) {
  const ref = stems.guitar || stems.vocals || stems.drums || stems.bass;
  if (!ref) return null;
  const sr = ref.sampleRate;
  const len = ref.length;
  const ch = ref.numberOfChannels || 2;
  const out = createAudioBufferLike(ch, len, sr);

  for (let c = 0; c < ch; c++) {
    const dst = out.getChannelData(c);
    for (const [name, buf] of Object.entries(stems)) {
      const g = Number(gains[name] ?? 0);
      if (!buf || g <= 0.001) continue;
      const src = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1));
      const n = Math.min(len, src.length);
      for (let i = 0; i < n; i++) {
        dst[i] += src[i] * g;
      }
    }
    // Soft peak limit
    let peak = 0;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(dst[i]));
    if (peak > 0.98) {
      const scale = 0.96 / peak;
      for (let i = 0; i < len; i++) dst[i] *= scale;
    }
  }
  return out;
}
