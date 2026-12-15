/**
 * Pure-JS Polyphonic Multi-Pitch DSP Transcription Engine (Zero-ML Fallback & Fast Mode)
 * Uses 4096-pt FFT + harmonic-sum guitar pitch filterbank + spectral-flux onset tracking.
 */

import { fftRadix2 } from '../audio/preprocessor.js';
import { cleanGuitarNoteEvents, detectMusicalKey } from './basic-pitch-engine.js';

const SAMPLE_RATE = 22050;
const FFT_SIZE = 4096;
const HOP_SIZE = 512; // ~23.2 ms per frame
const MIN_MIDI = 38;
const MAX_MIDI = 84;

function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Pure-JS polyphonic pitch detection on 22050Hz mono Float32Array
 * @param {Float32Array} samples22k
 * @param {object} [options]
 * @param {(pct: number, stage: string) => void} [onProgress]
 */
export async function transcribeWithDSP(samples22k, options = {}, onProgress = () => {}) {
  const { minMidi = MIN_MIDI, maxMidi = MAX_MIDI, sensitivity = 0.55 } = options;
  const numFrames = Math.max(1, Math.floor((samples22k.length - FFT_SIZE) / HOP_SIZE) + 1);
  const numPitches = maxMidi - minMidi + 1;
  const binHz = SAMPLE_RATE / FFT_SIZE;

  const win = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }

  // Precompute harmonic bin indices for each guitar MIDI pitch
  const harmonicBins = [];
  for (let m = minMidi; m <= maxMidi; m++) {
    const f0 = midiToFreq(m);
    const bins = [];
    for (let h = 1; h <= 4; h++) {
      const idx = Math.round((f0 * h) / binHz);
      if (idx > 1 && idx < FFT_SIZE / 2 - 2) {
        bins.push({ idx, weight: 1 / Math.pow(h, 0.72) });
      }
    }
    harmonicBins.push(bins);
  }

  const salience = new Array(numFrames);
  let globalMax = 1e-6;

  for (let f = 0; f < numFrames; f++) {
    const re = new Float32Array(FFT_SIZE);
    const im = new Float32Array(FFT_SIZE);
    const offset = f * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = (samples22k[offset + i] || 0) * win[i];
    }
    fftRadix2(re, im, false);

    const mag = new Float32Array(FFT_SIZE / 2);
    for (let k = 0; k < FFT_SIZE / 2; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
    }

    const row = new Float32Array(numPitches);
    for (let p = 0; p < numPitches; p++) {
      const bins = harmonicBins[p];
      let sum = 0;
      let f0Energy = 0;
      for (let b = 0; b < bins.length; b++) {
        const { idx, weight } = bins[b];
        const peak = Math.max(mag[idx - 1], mag[idx], mag[idx + 1]);
        if (b === 0) f0Energy = peak;
        sum += peak * weight;
      }
      // Require actual fundamental energy to reject pure overtone ghosts
      const score = f0Energy > 0.001 ? sum * Math.min(1, f0Energy / (sum * 0.16 + 1e-6)) : 0;
      row[p] = score;
      if (score > globalMax) globalMax = score;
    }
    salience[f] = row;

    if (f % 40 === 0) {
      onProgress(10 + Math.round((f / numFrames) * 70), '正在使用纯 DSP 极速引擎分析频谱...');
      await yieldToMain();
    }
  }

  // Normalize salience to [0, 1]
  for (let f = 0; f < numFrames; f++) {
    const row = salience[f];
    for (let p = 0; p < numPitches; p++) {
      row[p] /= globalMax;
    }
  }

  // Onset & sustain tracking per pitch
  const activeThresh = Math.max(0.08, 0.24 - sensitivity * 0.14);
  const onsetDeltaThresh = activeThresh * 0.52;
  const frameSec = HOP_SIZE / SAMPLE_RATE;
  const notes = [];

  for (let p = 0; p < numPitches; p++) {
    const midi = minMidi + p;
    let inNote = false;
    let startF = 0;
    let peakVal = 0;

    for (let f = 1; f < numFrames; f++) {
      const val = salience[f][p];
      const prev = salience[f - 1][p];
      const isLocalPitchPeak =
        (p === 0 || val >= salience[f][p - 1]) &&
        (p === numPitches - 1 || val >= salience[f][p + 1]);

      if (!inNote) {
        if (val > activeThresh && val - prev > onsetDeltaThresh && isLocalPitchPeak) {
          inNote = true;
          startF = f;
          peakVal = val;
        }
      } else {
        if (val > peakVal) peakVal = val;
        // Re-attack or release
        const reAttack = val - prev > onsetDeltaThresh * 1.4 && f - startF >= 4 && isLocalPitchPeak;
        const ended = val < activeThresh * 0.45 || f === numFrames - 1;
        if (reAttack || ended) {
          const endF = reAttack ? f : f;
          if (endF - startF >= 3) {
            notes.push({
              midi,
              startTime: startF * frameSec,
              endTime: endF * frameSec,
              duration: (endF - startF) * frameSec,
              velocity: Math.min(1, Math.max(0.3, peakVal * 1.35)),
              maxBendSemitones: 0,
            });
          }
          if (reAttack) {
            startF = f;
            peakVal = val;
          } else {
            inNote = false;
          }
        }
      }
    }
  }

  notes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  // Limit simultaneous polyphony to strongest 6 notes per 50ms slice
  const cleaned = [];
  for (let i = 0; i < notes.length; i++) {
    const cur = notes[i];
    const concurrent = cleaned.filter((x) => Math.abs(x.startTime - cur.startTime) < 0.05);
    if (concurrent.length < 6) {
      cleaned.push(cur);
    } else {
      const weakest = concurrent.reduce((w, x) => (x.velocity < w.velocity ? x : w), concurrent[0]);
      if (cur.velocity > weakest.velocity) {
        const idx = cleaned.indexOf(weakest);
        if (idx >= 0) cleaned.splice(idx, 1);
        cleaned.push(cur);
      }
    }
  }

  cleaned.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  const refined = cleanGuitarNoteEvents(cleaned);
  const detectedKey = detectMusicalKey(refined);
  onProgress(100, `DSP 极速扒谱完成（${detectedKey.label} · ${refined.length} 个音符）`);

  return {
    engine: 'dsp',
    notes: refined,
    detectedKey,
    frameCount: numFrames,
  };
}
