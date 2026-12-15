/**
 * Local Spotify Basic Pitch (TensorFlow.js) Polyphonic Transcription Engine (High-Accuracy v3)
 * Enhancements for Guitar Accuracy:
 * - Clean neural onset peak decoding (eliminates ringing-string over-segmentation)
 * - Same-pitch minimum inter-onset refractory window (85ms)
 * - Multi-harmonic overtone ghost suppression (+12, +19, +24 semitones)
 * - Semitone fret-buzz bleed cluster pruning
 * - Krumhansl-Schmuckler musical key detection & soft out-of-key ghost filtering
 */

const SAMPLE_RATE = 22050;
const AUDIO_N_SAMPLES = 43844;
const FFT_HOP = 256;
const FRAMES_PER_WINDOW = 172;
const OVERLAP_FRAMES = 30;
const HALF_OVERLAP_FRAMES = 15;
const KEPT_FRAMES_PER_WINDOW = FRAMES_PER_WINDOW - OVERLAP_FRAMES; // 142
const OVERLAP_SAMPLES = OVERLAP_FRAMES * FFT_HOP; // 7680
const HALF_OVERLAP_SAMPLES = HALF_OVERLAP_FRAMES * FFT_HOP; // 3840
const HOP_SAMPLES = AUDIO_N_SAMPLES - OVERLAP_SAMPLES; // 36164

const MIDI_OFFSET = 21; // A0
const NUM_PITCH_BINS = 88;
const CONTOUR_BINS_PER_SEMITONE = 3;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// Krumhansl-Schmuckler tonal hierarchy profiles
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJOR_SCALE_PCS = new Set([0, 2, 4, 5, 7, 9, 11]);
const MINOR_SCALE_PCS = new Set([0, 2, 3, 5, 7, 8, 10, 11]); // includes harmonic minor leading tone

let cachedModel = null;
let modelLoadPromise = null;

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function isBasicPitchRuntimeAvailable() {
  return typeof window !== 'undefined' && typeof window.tf !== 'undefined';
}

export async function loadBasicPitchModel(modelUrl = './models/basic-pitch/model.json') {
  if (cachedModel) return cachedModel;
  if (!isBasicPitchRuntimeAvailable()) {
    throw new Error('TensorFlow.js 运行时未加载');
  }
  if (!modelLoadPromise) {
    modelLoadPromise = (async () => {
      const tf = window.tf;
      try {
        await tf.ready();
      } catch {
        await tf.setBackend('cpu');
        await tf.ready();
      }
      const model = await tf.loadGraphModel(modelUrl);
      cachedModel = model;
      return model;
    })().catch((err) => {
      modelLoadPromise = null;
      throw err;
    });
  }
  return modelLoadPromise;
}

function unwrappedFrameToSec(frameIdx) {
  const winIdx = Math.floor(frameIdx / KEPT_FRAMES_PER_WINDOW);
  const rem = frameIdx - winIdx * KEPT_FRAMES_PER_WINDOW;
  return (winIdx * HOP_SAMPLES + rem * FFT_HOP) / SAMPLE_RATE;
}

/**
 * Detect the song's musical key (Major / Minor) via Krumhansl-Schmuckler pitch-class correlation.
 */
export function detectMusicalKey(notes) {
  if (!notes || notes.length < 4) {
    return { root: 0, mode: 'major', label: 'C 大调', scalePcs: MAJOR_SCALE_PCS, confidence: 0 };
  }

  const hist = new Float32Array(12);
  for (const n of notes) {
    const pc = ((Math.round(n.midi) % 12) + 12) % 12;
    const w = (n.velocity || 0.75) * Math.min(1.8, Math.max(0.2, n.duration || 0.35));
    hist[pc] += w;
  }

  const meanH = hist.reduce((a, b) => a + b, 0) / 12;
  let best = { root: 0, mode: 'major', score: -Infinity };

  for (let root = 0; root < 12; root++) {
    for (const mode of ['major', 'minor']) {
      const prof = mode === 'major' ? KS_MAJOR : KS_MINOR;
      const meanP = prof.reduce((a, b) => a + b, 0) / 12;
      let num = 0, denH = 0, denP = 0;
      for (let i = 0; i < 12; i++) {
        const dh = hist[(root + i) % 12] - meanH;
        const dp = prof[i] - meanP;
        num += dh * dp;
        denH += dh * dh;
        denP += dp * dp;
      }
      const corr = denH > 0 && denP > 0 ? num / Math.sqrt(denH * denP) : 0;
      if (corr > best.score) {
        best = { root, mode, score: corr };
      }
    }
  }

  const baseSet = best.mode === 'major' ? MAJOR_SCALE_PCS : MINOR_SCALE_PCS;
  const scalePcs = new Set(Array.from(baseSet, (iv) => (best.root + iv) % 12));
  return {
    root: best.root,
    mode: best.mode,
    label: `${NOTE_NAMES[best.root]} ${best.mode === 'major' ? '大调' : '小调'}`,
    scalePcs,
    confidence: Math.max(0, Math.min(1, best.score)),
  };
}

/**
 * Guitar-specific post-processing filter stack (shared between Basic Pitch and DSP engines):
 * 1. Same-pitch refractory dedup (85ms)
 * 2. Harmonic overtone ghost suppression (+12, +19, +24 semitones)
 * 3. Semitone fret-buzz bleed pruning
 * 4. Soft out-of-key ultra-weak ghost note removal
 */
export function cleanGuitarNoteEvents(notes) {
  if (!notes || !notes.length) return [];

  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  // 1. Same-pitch refractory window (85ms): prevents vibrating-string double triggers
  const deduped = [];
  for (const note of sorted) {
    const prev = deduped.findLast((x) => x.midi === note.midi);
    if (prev && note.startTime - prev.startTime < 0.085) {
      if (note.velocity > prev.velocity) {
        prev.velocity = note.velocity;
        prev.endTime = Math.max(prev.endTime, note.endTime);
        prev.duration = prev.endTime - prev.startTime;
      }
      continue;
    }
    deduped.push({ ...note });
  }

  // 2. Multi-harmonic overtone ghost suppression (+12 octave, +19 3rd harmonic, +24 4th harmonic)
  const noOvertones = deduped.filter((n) => {
    const isOvertoneGhost = deduped.some((other) => {
      if (other === n) return false;
      const diff = n.midi - other.midi;
      const dt = Math.abs(other.startTime - n.startTime);
      if (dt > 0.06) return false;
      if (diff === 12) {
        return other.velocity > n.velocity * 1.24 && n.velocity < 0.84;
      }
      if (diff === 19 || diff === 24 || diff === 28) {
        return other.velocity > n.velocity * 1.15 && n.velocity < 0.86;
      }
      return false;
    });
    return !isOvertoneGhost;
  });

  // 3. Semitone bleed cluster pruning (within 48ms & 1 semitone apart)
  const noSemitoneBleed = noOvertones.filter((n) => {
    const hasStrongerNeighbor = noOvertones.some(
      (other) =>
        other !== n &&
        Math.abs(other.startTime - n.startTime) <= 0.048 &&
        Math.abs(other.midi - n.midi) === 1 &&
        other.velocity > n.velocity * 1.24
    );
    return !hasStrongerNeighbor;
  });

  // 4. Musical key estimation + gentle pruning of ultra-weak short out-of-key ghost blips
  const key = detectMusicalKey(noSemitoneBleed);
  if (key.confidence >= 0.58) {
    return noSemitoneBleed.filter((n) => {
      const pc = ((Math.round(n.midi) % 12) + 12) % 12;
      if (key.scalePcs.has(pc)) return true;
      // Keep strong or sustained chromatic/accidental notes; drop faint short ghost blips
      return n.velocity >= 0.54 || n.duration >= 0.22;
    });
  }

  return noSemitoneBleed;
}

export async function transcribeWithBasicPitch(samples22k, options = {}, onProgress = () => {}) {
  const {
    modelUrl = './models/basic-pitch/model.json',
    onsetThreshold = 0.5,
    frameThreshold = 0.3,
    minNoteLenFrames = 5,
    minMidi = 38,
    maxMidi = 88,
    inferOnsets = false,
  } = options;

  onProgress(5, '正在加载本地 Basic Pitch 神经网络模型...');
  const model = await loadBasicPitchModel(modelUrl);
  const tf = window.tf;

  const paddedLen = samples22k.length + HALF_OVERLAP_SAMPLES;
  const numWindows = Math.max(1, Math.ceil((paddedLen - OVERLAP_SAMPLES) / HOP_SAMPLES));
  const totalPadded = Math.max(AUDIO_N_SAMPLES, (numWindows - 1) * HOP_SAMPLES + AUDIO_N_SAMPLES);
  const padded = new Float32Array(totalPadded);
  padded.set(samples22k, HALF_OVERLAP_SAMPLES);

  const expectedTotalFrames = Math.ceil((samples22k.length / SAMPLE_RATE) * (SAMPLE_RATE / FFT_HOP)) + 4;
  const allFrames = [];
  const allOnsets = [];
  const allContours = [];

  for (let w = 0; w < numWindows; w++) {
    const start = w * HOP_SAMPLES;
    const slice = padded.subarray(start, start + AUDIO_N_SAMPLES);

    const inputTensor = tf.tensor3d(slice, [1, AUDIO_N_SAMPLES, 1], 'float32');
    // Resolve exact output tensor names from model.outputs so note (Identity_1) & onset (Identity_2) NEVER swap!
    const modelOutNames = (model.outputs || []).map((o) => o.name);
    const contourName = modelOutNames.find((n) => n === 'Identity:0' || n === 'Identity' || n.includes('contour'));
    const noteName = modelOutNames.find((n) => n === 'Identity_1:0' || n === 'Identity_1' || n.includes('note'));
    const onsetName = modelOutNames.find((n) => n === 'Identity_2:0' || n === 'Identity_2' || n.includes('onset'));

    let contourT, noteT, onsetT;
    let outList;
    if (contourName && noteName && onsetName) {
      const res = await model.executeAsync(inputTensor, [contourName, noteName, onsetName]);
      outList = Array.isArray(res) ? res : [res];
      [contourT, noteT, onsetT] = outList;
    } else {
      const res = await model.executeAsync(inputTensor);
      outList = Array.isArray(res) ? res : [res];
      contourT = outList.find((t) => t.shape[t.shape.length - 1] === 264) || outList[0];
      const rem = outList.filter((t) => t !== contourT);
      // Sustained `note` frames always have higher mean activation than sparse `onset` spikes
      const [d0, d1] = await Promise.all([rem[0].data(), rem[1].data()]);
      let s0 = 0, s1 = 0;
      for (let k = 0; k < d0.length; k++) { s0 += d0[k]; s1 += d1[k]; }
      if (s0 >= s1) {
        noteT = rem[0];
        onsetT = rem[1];
      } else {
        noteT = rem[1];
        onsetT = rem[0];
      }
    }
    inputTensor.dispose();

    let [contourData, noteData, onsetData] = await Promise.all([
      contourT.data(),
      noteT.data(),
      onsetT.data(),
    ]);
    outList.forEach((t) => t.dispose());

    // Final mathematical invariant guard: note activation density must exceed sparse onset impulses
    let noteSum = 0, onsetSum = 0;
    for (let k = 0; k < noteData.length; k++) {
      noteSum += noteData[k];
      onsetSum += onsetData[k];
    }
    if (onsetSum > noteSum * 1.35) {
      const tmp = noteData;
      noteData = onsetData;
      onsetData = tmp;
    }

    const startF = HALF_OVERLAP_FRAMES;
    const endF = FRAMES_PER_WINDOW - HALF_OVERLAP_FRAMES;
    for (let f = startF; f < endF; f++) {
      if (allFrames.length >= expectedTotalFrames) break;
      const nOff = f * NUM_PITCH_BINS;
      const cOff = f * (NUM_PITCH_BINS * CONTOUR_BINS_PER_SEMITONE);
      allFrames.push(noteData.slice(nOff, nOff + NUM_PITCH_BINS));
      allOnsets.push(onsetData.slice(nOff, nOff + NUM_PITCH_BINS));
      allContours.push(contourData.slice(cOff, cOff + NUM_PITCH_BINS * CONTOUR_BINS_PER_SEMITONE));
    }

    const pct = 10 + Math.round(((w + 1) / numWindows) * 78);
    onProgress(pct, `正在进行 AI 复音扒谱推理 (${w + 1}/${numWindows})...`);
    await yieldToMain();
  }

  onProgress(92, '正在解码音符并执行泛音/串扰去噪...');
  await yieldToMain();

  const notes = outputToNotesPoly(allFrames, allOnsets, allContours, {
    onsetThreshold,
    frameThreshold,
    minNoteLenFrames,
    minMidi,
    maxMidi,
    inferOnsets,
  });

  const detectedKey = detectMusicalKey(notes);
  onProgress(100, `AI 扒谱完成（${detectedKey.label} · ${notes.length} 个精准音符）`);
  return {
    engine: 'basic-pitch',
    notes,
    detectedKey,
    frameCount: allFrames.length,
  };
}

function buildGentleInferredOnsets(frames, onsets, nDiff = 2) {
  const numFrames = frames.length;
  const inferred = new Array(numFrames);
  let maxDiff = 1e-6;
  let maxOnset = 1e-6;

  const diffs = new Array(numFrames);
  for (let t = 0; t < numFrames; t++) {
    const row = new Float32Array(NUM_PITCH_BINS);
    const oRow = onsets[t];
    for (let p = 0; p < NUM_PITCH_BINS; p++) {
      if (oRow[p] > maxOnset) maxOnset = oRow[p];
      let minPrevDiff = Infinity;
      for (let d = 1; d <= nDiff; d++) {
        const prev = t - d >= 0 ? frames[t - d][p] : 0;
        const delta = frames[t][p] - prev;
        if (delta < minPrevDiff) minPrevDiff = delta;
      }
      const val = minPrevDiff > 0 ? minPrevDiff : 0;
      row[p] = val;
      if (val > maxDiff) maxDiff = val;
    }
    diffs[t] = row;
  }

  const scale = maxOnset / maxDiff;
  for (let t = 0; t < numFrames; t++) {
    const out = new Float32Array(NUM_PITCH_BINS);
    const oRow = onsets[t];
    const dRow = diffs[t];
    for (let p = 0; p < NUM_PITCH_BINS; p++) {
      // Gentle 0.42 weight avoids re-triggering ringing string harmonics
      out[p] = Math.max(oRow[p], dRow[p] * scale * 0.42);
    }
    inferred[t] = out;
  }
  return inferred;
}

export function outputToNotesPoly(frames, onsets, contours, options = {}) {
  const {
    onsetThreshold = 0.5,
    frameThreshold = 0.3,
    minNoteLenFrames = 5,
    minMidi = 38,
    maxMidi = 88,
    inferOnsets = false,
    energyTol = 7,
  } = options;

  const numFrames = frames.length;
  if (numFrames < 2) return [];

  const minPitchBin = Math.max(0, minMidi - MIDI_OFFSET);
  const maxPitchBin = Math.min(NUM_PITCH_BINS - 1, maxMidi - MIDI_OFFSET);

  const remaining = frames.map((row) => new Float32Array(row));
  const effOnsets = inferOnsets ? buildGentleInferredOnsets(frames, onsets) : onsets;

  // Find strict local onset peaks across a +/- 2 frame neighborhood (reduces duplicate peaks)
  const onsetPeaks = [];
  for (let t = 1; t < numFrames - 1; t++) {
    const prev = effOnsets[t - 1];
    const cur = effOnsets[t];
    const next = effOnsets[t + 1];
    const prev2 = t >= 2 ? effOnsets[t - 2] : null;
    const next2 = t + 2 < numFrames ? effOnsets[t + 2] : null;
    for (let p = minPitchBin; p <= maxPitchBin; p++) {
      const val = cur[p];
      if (
        val >= onsetThreshold &&
        val >= prev[p] &&
        val > next[p] &&
        (!prev2 || val >= prev2[p]) &&
        (!next2 || val >= next2[p])
      ) {
        onsetPeaks.push({ t, p, strength: val });
      }
    }
  }

  onsetPeaks.sort((a, b) => b.t - a.t || b.strength - a.strength);

  const rawNotes = [];

  for (const peak of onsetPeaks) {
    const { t: noteStart, p: freqIdx, strength } = peak;
    if (noteStart >= numFrames - 1) continue;

    // Sustain-continuation gate: reject false onset bleed on strings that are ALREADY ringing steadily
    // (when another string is plucked, broadband transients slightly excite the onset head on sustaining notes)
    if (noteStart >= 3) {
      let minBefore = 1.0;
      const bFrom = Math.max(0, noteStart - 4);
      for (let bt = bFrom; bt < noteStart; bt++) {
        if (frames[bt][freqIdx] < minBefore) minBefore = frames[bt][freqIdx];
      }
      let peakAfter = 0;
      const aTo = Math.min(numFrames - 1, noteStart + 3);
      for (let at = noteStart; at <= aTo; at++) {
        if (frames[at][freqIdx] > peakAfter) peakAfter = frames[at][freqIdx];
      }
      const alreadyRinging = minBefore >= Math.max(0.42, frameThreshold * 1.45);
      const noFreshJump = peakAfter - minBefore < 0.14;
      if (alreadyRinging && noFreshJump && strength < 0.86) {
        continue;
      }
    }

    // Require actual pitch activation near the onset to reject pure percussive pick clicks
    const onsetEnergy = Math.max(
      remaining[noteStart][freqIdx],
      remaining[Math.min(numFrames - 1, noteStart + 1)][freqIdx],
      remaining[Math.min(numFrames - 1, noteStart + 2)][freqIdx]
    );
    if (onsetEnergy < frameThreshold * 0.88) continue;

    let i = noteStart + 1;
    let k = 0;
    while (i < numFrames - 1 && k < energyTol) {
      if (remaining[i][freqIdx] < frameThreshold) {
        k++;
      } else {
        k = 0;
      }
      i++;
    }
    i -= k;

    if (i - noteStart < minNoteLenFrames) continue;

    let ampSum = 0;
    let maxAmp = 0;
    for (let f = noteStart; f < i; f++) {
      const a = remaining[f][freqIdx];
      ampSum += a;
      if (a > maxAmp) maxAmp = a;
      remaining[f][freqIdx] = 0;
      if (freqIdx > 0 && remaining[f][freqIdx - 1] < a * 0.72) {
        remaining[f][freqIdx - 1] = 0;
      }
      if (freqIdx < NUM_PITCH_BINS - 1 && remaining[f][freqIdx + 1] < a * 0.72) {
        remaining[f][freqIdx + 1] = 0;
      }
    }

    const avgAmp = ampSum / Math.max(1, i - noteStart);
    if (maxAmp < frameThreshold * 1.15) continue;

    rawNotes.push({
      startFrame: noteStart,
      endFrame: i,
      midi: freqIdx + MIDI_OFFSET,
      velocity: Math.min(1, Math.max(0.28, (avgAmp * 0.7 + strength * 0.5) * 1.1)),
    });
  }

  const timedNotes = rawNotes.map((n) => {
    const maxBendSemitones = contours
      ? estimateMaxPitchBendSemitones(contours, n.startFrame, n.endFrame, n.midi)
      : 0;
    const startTime = unwrappedFrameToSec(n.startFrame);
    const endTime = unwrappedFrameToSec(n.endFrame);
    return {
      midi: n.midi,
      startTime,
      endTime,
      duration: Math.max(0.06, endTime - startTime),
      velocity: n.velocity,
      maxBendSemitones,
    };
  });

  return cleanGuitarNoteEvents(timedNotes);
}

function estimateMaxPitchBendSemitones(contours, startFrame, endFrame, midi) {
  if (!contours || !contours.length) return 0;
  const centerBin = (midi - MIDI_OFFSET) * CONTOUR_BINS_PER_SEMITONE + 1;
  const searchRadius = 6;
  let maxDevBins = 0;

  const from = Math.min(contours.length - 1, startFrame + 1);
  const to = Math.min(contours.length, endFrame);
  for (let f = from; f < to; f++) {
    const row = contours[f];
    if (!row) continue;
    let bestBin = centerBin;
    let bestVal = 0;
    const lo = Math.max(0, centerBin - searchRadius);
    const hi = Math.min(row.length - 1, centerBin + searchRadius);
    for (let b = lo; b <= hi; b++) {
      if (row[b] > bestVal) {
        bestVal = row[b];
        bestBin = b;
      }
    }
    if (bestVal > 0.42) {
      const dev = bestBin - centerBin;
      if (dev > maxDevBins) maxDevBins = dev;
    }
  }
  return maxDevBins / CONTOUR_BINS_PER_SEMITONE;
}
