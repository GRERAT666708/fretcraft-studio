/**
 * Client-side Guitar Audio Preprocessor
 * Supports 3 scene presets:
 *  - solo:  Guitar Bandpass only (preserves full acoustic/electric timbre)
 *  - vocal: Bandpass + Stereo Center Vocal Suppression (mid/side band-split)
 *  - band:  Bandpass + Vocal Suppression + STFT HPSS (suppresses drums/transients)
 */

import { resampleToMono } from './video-audio-extractor.js';

export const PREPROCESS_PRESETS = {
  solo: {
    id: 'solo',
    label: '纯吉他 / 指弹',
    description: '适用于独奏、指弹或教学视频，完整保留原声泛音',
    bandpass: true,
    vocalRemoval: false,
    hpss: false,
  },
  vocal: {
    id: 'vocal',
    label: '吉他弹唱（抑人声）',
    description: '对立体声居中人声频段做相减衰减，保留吉他低音与伴奏',
    bandpass: true,
    vocalRemoval: true,
    hpss: false,
  },
  band: {
    id: 'band',
    label: '完整乐队 / MV',
    description: '叠加人声抑制与谐波-打击乐分离（HPSS），弱化鼓组和贝斯干扰',
    bandpass: true,
    vocalRemoval: true,
    hpss: true,
  },
};

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Compute Biquad filter coefficients (Butterworth 2nd order HPF or LPF)
 */
function makeBiquadCoeffs(type, cutoffHz, sampleRate, Q = 0.7071) {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Q);

  let b0, b1, b2, a0, a1, a2;
  if (type === 'highpass') {
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else {
    // lowpass
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  }
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

function applyBiquad(samples, coeffs) {
  const out = new Float32Array(samples.length);
  const { b0, b1, b2, a1, a2 } = coeffs;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * Stereo center-channel vocal attenuation while preserving low guitar body (<280Hz)
 */
function suppressCenterVocal(audioBuffer) {
  const len = audioBuffer.length;
  const sr = audioBuffer.sampleRate;
  const L = audioBuffer.getChannelData(0);
  const R = audioBuffer.getChannelData(1);

  const mid = new Float32Array(len);
  const side = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    mid[i] = 0.5 * (L[i] + R[i]);
    side[i] = 0.5 * (L[i] - R[i]);
  }

  // Keep mono bass (< 280 Hz) so bass guitar strings & acoustic body survive,
  // suppress center mid-range (280 Hz - 3800 Hz) where lead vocals live.
  const lowMid = applyBiquad(mid, makeBiquadCoeffs('lowpass', 280, sr));
  const highMid = applyBiquad(mid, makeBiquadCoeffs('highpass', 3800, sr));

  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    // Blend intact low-end + strongly emphasized side guitar + gentle residual mid
    out[i] = lowMid[i] * 0.8 + side[i] * 1.15 + highMid[i] * 0.35 + mid[i] * 0.12;
  }
  return out;
}

/**
 * In-place radix-2 Cooley-Tukey FFT
 */
export function fftRadix2(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * curRe - im[i + j + half] * curIm;
        const vIm = re[i + j + half] * curIm + im[i + j + half] * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function quickMedian(arr, len) {
  // Small fixed array (len <= 11): insertion sort on scratch slice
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
 * Lightweight Harmonic-Percussive Source Separation (HPSS)
 * Retains horizontal harmonic partials (guitar) and suppresses vertical broadband transients (drums).
 */
async function harmonicEnhanceHPSS(samples, onProgress = () => {}) {
  const N = 1024;
  const hop = 256;
  const halfBins = (N >> 1) + 1;
  const numFrames = Math.max(1, Math.floor((samples.length - N) / hop) + 1);
  if (numFrames < 10) return samples;

  // Precompute Hann window
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
  }

  // Forward STFT
  const specRe = new Array(numFrames);
  const specIm = new Array(numFrames);
  const mag = new Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    const offset = f * hop;
    for (let i = 0; i < N; i++) {
      re[i] = (samples[offset + i] || 0) * win[i];
    }
    fftRadix2(re, im, false);
    specRe[f] = re;
    specIm[f] = im;
    const m = new Float32Array(halfBins);
    for (let k = 0; k < halfBins; k++) {
      m[k] = Math.hypot(re[k], im[k]);
    }
    mag[f] = m;
    if (f % 120 === 0) {
      onProgress(20 + (f / numFrames) * 35);
      await yieldToMain();
    }
  }

  // Median filtering: harmonic along time (radius 4 -> 9 frames), percussive along freq (radius 4 -> 9 bins)
  const radT = 4;
  const radF = 4;
  const scratchT = new Float32Array(radT * 2 + 1);
  const scratchF = new Float32Array(radF * 2 + 1);
  const out = new Float32Array(samples.length);
  const norm = new Float32Array(samples.length);

  for (let f = 0; f < numFrames; f++) {
    const re = specRe[f];
    const im = specIm[f];
    const curMag = mag[f];

    for (let k = 0; k < halfBins; k++) {
      // Time-axis median (harmonic)
      let ct = 0;
      for (let dt = -radT; dt <= radT; dt++) {
        const fi = Math.max(0, Math.min(numFrames - 1, f + dt));
        scratchT[ct++] = mag[fi][k];
      }
      const H = quickMedian(scratchT, ct);

      // Freq-axis median (percussive)
      let cf = 0;
      for (let df = -radF; df <= radF; df++) {
        const ki = Math.max(0, Math.min(halfBins - 1, k + df));
        scratchF[cf++] = curMag[ki];
      }
      const P = quickMedian(scratchF, cf);

      // Soft Wiener mask favoring harmonics
      const h2 = H * H;
      const p2 = P * P;
      const mask = h2 / (h2 + p2 + 1e-10);
      // Keep mild floor (0.15) so guitar pick attacks remain intelligible
      const gain = 0.15 + 0.85 * mask;
      re[k] *= gain;
      im[k] *= gain;
      if (k > 0 && k < halfBins - 1) {
        re[N - k] = re[k];
        im[N - k] = -im[k];
      }
    }

    fftRadix2(re, im, true);
    const offset = f * hop;
    for (let i = 0; i < N; i++) {
      const idx = offset + i;
      if (idx < out.length) {
        out[idx] += re[i] * win[i];
        norm[idx] += win[i] * win[i];
      }
    }

    if (f % 100 === 0) {
      onProgress(55 + (f / numFrames) * 40);
      await yieldToMain();
    }
  }

  for (let i = 0; i < out.length; i++) {
    if (norm[i] > 1e-6) out[i] /= norm[i];
  }
  return out;
}

/**
 * Full preprocessing pipeline -> returns 22050Hz mono Float32Array ready for transcription.
 * @param {AudioBuffer} audioBuffer
 * @param {{ bandpass?: boolean, vocalRemoval?: boolean, hpss?: boolean }} options
 * @param {(pct: number, stage: string) => void} [onProgress]
 */
export async function preprocessForTranscription(audioBuffer, options = {}, onProgress = () => {}) {
  const { bandpass = true, vocalRemoval = false, hpss = false } = options;

  let mono22k;
  if (vocalRemoval && audioBuffer.numberOfChannels >= 2) {
    onProgress(10, '正在执行立体声人声抑制...');
    await yieldToMain();
    const vocalReduced = suppressCenterVocal(audioBuffer);
    mono22k = await resampleToMono(
      { samples: vocalReduced, sampleRate: audioBuffer.sampleRate },
      22050
    );
  } else {
    onProgress(10, '正在重采样至 22.05 kHz 单声道...');
    mono22k = await resampleToMono(audioBuffer, 22050);
  }

  let processed = mono22k;

  if (bandpass) {
    onProgress(22, '正在应用吉他频段滤波 (75Hz–4.6kHz)...');
    await yieldToMain();
    processed = applyBiquad(processed, makeBiquadCoeffs('highpass', 75, 22050));
    processed = applyBiquad(processed, makeBiquadCoeffs('lowpass', 4600, 22050));
  }

  if (hpss) {
    onProgress(30, '正在执行 HPSS 谐波增强与鼓声抑制...');
    processed = await harmonicEnhanceHPSS(processed, (p) => {
      onProgress(Math.round(p), '正在执行 HPSS 谐波增强与鼓声抑制...');
    });
  }

  // Peak normalize safely to 0.92
  let maxAbs = 0;
  for (let i = 0; i < processed.length; i++) {
    const a = Math.abs(processed[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-5) {
    const scale = 0.92 / maxAbs;
    for (let i = 0; i < processed.length; i++) {
      processed[i] *= scale;
    }
  }

  onProgress(100, '音频预处理完成');
  return {
    samples: processed,
    sampleRate: 22050,
    appliedVocalRemoval: Boolean(vocalRemoval && audioBuffer.numberOfChannels >= 2),
    appliedHpss: Boolean(hpss),
    appliedBandpass: Boolean(bandpass),
  };
}
