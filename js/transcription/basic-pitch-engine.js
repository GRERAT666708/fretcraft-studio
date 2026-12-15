/**
 * Local Spotify Basic Pitch (TensorFlow.js) Polyphonic Transcription Engine
 * Runs 100% locally from ./vendor/tf.min.js and ./models/basic-pitch/model.json
 * Model verified signature:
 *   Input : input_2:0   [-1, 43844, 1]
 *   Output: Identity:0   (contour) [-1, 172, 264]
 *           Identity_1:0 (note)    [-1, 172, 88]
 *           Identity_2:0 (onset)   [-1, 172, 88]
 */

const SAMPLE_RATE = 22050;
const AUDIO_N_SAMPLES = 43844;
const FFT_HOP = 256;
const FRAMES_PER_WINDOW = 172;
const OVERLAP_FRAMES = 30;
const HALF_OVERLAP_FRAMES = 15; // 15 trimmed on each side -> 142 kept frames per window
const KEPT_FRAMES_PER_WINDOW = FRAMES_PER_WINDOW - OVERLAP_FRAMES; // 142
const OVERLAP_SAMPLES = OVERLAP_FRAMES * FFT_HOP; // 7680
const HALF_OVERLAP_SAMPLES = HALF_OVERLAP_FRAMES * FFT_HOP; // 3840
const HOP_SAMPLES = AUDIO_N_SAMPLES - OVERLAP_SAMPLES; // 36164

const MIDI_OFFSET = 21; // A0
const NUM_PITCH_BINS = 88;
const CONTOUR_BINS_PER_SEMITONE = 3;

let cachedModel = null;
let modelLoadPromise = null;

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function isBasicPitchRuntimeAvailable() {
  return typeof window !== 'undefined' && typeof window.tf !== 'undefined';
}

/**
 * Load and cache the local Basic Pitch TF.js GraphModel
 * @param {string} modelUrl
 */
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
        // Fallback to CPU backend if WebGL fails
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

/**
 * Drift-free conversion from unwrapped Basic Pitch frame index to seconds.
 */
function unwrappedFrameToSec(frameIdx) {
  const winIdx = Math.floor(frameIdx / KEPT_FRAMES_PER_WINDOW);
  const rem = frameIdx - winIdx * KEPT_FRAMES_PER_WINDOW;
  return (winIdx * HOP_SAMPLES + rem * FFT_HOP) / SAMPLE_RATE;
}

/**
 * Run Basic Pitch windowed neural inference on 22050Hz mono Float32Array.
 * @param {Float32Array} samples22k
 * @param {object} [options]
 * @param {(pct: number, stage: string) => void} [onProgress]
 */
export async function transcribeWithBasicPitch(samples22k, options = {}, onProgress = () => {}) {
  const {
    modelUrl = './models/basic-pitch/model.json',
    onsetThreshold = 0.45,
    frameThreshold = 0.28,
    minNoteLenFrames = 5,
    minMidi = 38, // D2 (Drop D lowest string)
    maxMidi = 88, // E6 (24th fret high E)
    inferOnsets = true,
  } = options;

  onProgress(5, '正在加载本地 Basic Pitch 神经网络模型...');
  const model = await loadBasicPitchModel(modelUrl);
  const tf = window.tf;

  // Pad front with HALF_OVERLAP_SAMPLES zeros so frame 15 aligns to t = 0
  const paddedLen = samples22k.length + HALF_OVERLAP_SAMPLES;
  const numWindows = Math.max(1, Math.ceil((paddedLen - OVERLAP_SAMPLES) / HOP_SAMPLES));
  const totalPadded = Math.max(
    AUDIO_N_SAMPLES,
    (numWindows - 1) * HOP_SAMPLES + AUDIO_N_SAMPLES
  );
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
    let outputs;
    try {
      outputs = await model.executeAsync(
        { 'input_2:0': inputTensor },
        ['Identity:0', 'Identity_1:0', 'Identity_2:0']
      );
    } catch {
      // Fallback generic execution & shape matching
      outputs = await model.executeAsync(inputTensor);
    }
    inputTensor.dispose();

    const outList = Array.isArray(outputs) ? outputs : [outputs];
    // Identify contour (last dim 264), note (Identity_1, dim 88), onset (Identity_2, dim 88)
    let contourT, noteT, onsetT;
    if (outList.length === 3 && outList[0].shape[2] === 264) {
      [contourT, noteT, onsetT] = outList;
    } else {
      contourT = outList.find((t) => t.shape[t.shape.length - 1] === 264) || outList[0];
      const rem = outList.filter((t) => t !== contourT);
      noteT = rem[0];
      onsetT = rem[1];
    }

    const [contourData, noteData, onsetData] = await Promise.all([
      contourT.data(),
      noteT.data(),
      onsetT.data(),
    ]);
    outList.forEach((t) => t.dispose());

    // Unwrap interior [15, 15 + 142) frames from this 172-frame window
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

  onProgress(92, '正在解码复音音符与弯音轨迹...');
  await yieldToMain();

  const notes = outputToNotesPoly(allFrames, allOnsets, allContours, {
    onsetThreshold,
    frameThreshold,
    minNoteLenFrames,
    minMidi,
    maxMidi,
    inferOnsets,
  });

  onProgress(100, `AI 扒谱完成，共识别 ${notes.length} 个音符`);
  return {
    engine: 'basic-pitch',
    notes,
    frameCount: allFrames.length,
  };
}

/**
 * Blend neural onset probabilities with local frame-activation rising edges
 * (matches Spotify basic-pitch getInferredOnsets logic).
 */
function buildInferredOnsets(frames, onsets, nDiff = 2) {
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
      out[p] = Math.max(oRow[p], dRow[p] * scale * 0.72);
    }
    inferred[t] = out;
  }
  return inferred;
}

/**
 * Convert Basic Pitch frame/onset/contour matrices into polyphonic note events
 * with pitch bend detection and guitar-range filtering.
 */
export function outputToNotesPoly(frames, onsets, contours, options = {}) {
  const {
    onsetThreshold = 0.45,
    frameThreshold = 0.28,
    minNoteLenFrames = 5,
    minMidi = 38,
    maxMidi = 88,
    inferOnsets = true,
    energyTol = 11,
  } = options;

  const numFrames = frames.length;
  if (numFrames < 2) return [];

  const minPitchBin = Math.max(0, minMidi - MIDI_OFFSET);
  const maxPitchBin = Math.min(NUM_PITCH_BINS - 1, maxMidi - MIDI_OFFSET);

  // Clone remaining energy so consumed notes do not double-trigger
  const remaining = frames.map((row) => new Float32Array(row));
  const effOnsets = inferOnsets ? buildInferredOnsets(frames, onsets) : onsets;

  // Find local onset maxima across time for each pitch bin
  const onsetPeaks = [];
  for (let t = 1; t < numFrames - 1; t++) {
    const prev = effOnsets[t - 1];
    const cur = effOnsets[t];
    const next = effOnsets[t + 1];
    for (let p = minPitchBin; p <= maxPitchBin; p++) {
      const val = cur[p];
      if (val >= onsetThreshold && val >= prev[p] && val > next[p]) {
        onsetPeaks.push({ t, p, strength: val });
      }
    }
  }

  // Sort reverse-time (Spotify Basic Pitch canonical greedy decoding order)
  onsetPeaks.sort((a, b) => b.t - a.t || b.strength - a.strength);

  const rawNotes = [];

  for (const peak of onsetPeaks) {
    const { t: noteStart, p: freqIdx } = peak;
    if (noteStart >= numFrames - 1) continue;

    let i = noteStart + 1;
    let k = 0; // consecutive low-energy frames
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

    // Compute average amplitude and zero out consumed activation (including +/-1 semitone bleed)
    let ampSum = 0;
    let maxAmp = 0;
    for (let f = noteStart; f < i; f++) {
      const a = remaining[f][freqIdx];
      ampSum += a;
      if (a > maxAmp) maxAmp = a;
      remaining[f][freqIdx] = 0;
      if (freqIdx > 0 && remaining[f][freqIdx - 1] < a * 0.65) {
        remaining[f][freqIdx - 1] = 0;
      }
      if (freqIdx < NUM_PITCH_BINS - 1 && remaining[f][freqIdx + 1] < a * 0.65) {
        remaining[f][freqIdx + 1] = 0;
      }
    }

    const avgAmp = ampSum / Math.max(1, i - noteStart);
    if (maxAmp < frameThreshold * 1.08) continue;

    rawNotes.push({
      startFrame: noteStart,
      endFrame: i,
      midi: freqIdx + MIDI_OFFSET,
      velocity: Math.min(1, Math.max(0.25, avgAmp * 1.25)),
    });
  }

  // Extract pitch bends from contours and map frames -> seconds
  const notes = rawNotes.map((n) => {
    const maxBendSemitones = contours
      ? estimateMaxPitchBendSemitones(contours, n.startFrame, n.endFrame, n.midi)
      : 0;
    const startTime = unwrappedFrameToSec(n.startFrame);
    const endTime = unwrappedFrameToSec(n.endFrame);
    return {
      midi: n.midi,
      startTime,
      endTime,
      duration: Math.max(0.05, endTime - startTime),
      velocity: n.velocity,
      maxBendSemitones,
    };
  });

  // Sort chronologically, then low-to-high pitch
  notes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  // Deduplicate near-simultaneous identical MIDI notes (< 45ms apart)
  const deduped = [];
  for (const note of notes) {
    const prev = deduped.findLast((x) => x.midi === note.midi);
    if (prev && note.startTime - prev.startTime < 0.045) {
      if (note.velocity > prev.velocity) {
        prev.velocity = note.velocity;
        prev.endTime = Math.max(prev.endTime, note.endTime);
        prev.duration = prev.endTime - prev.startTime;
      }
      continue;
    }
    deduped.push(note);
  }

  // Remove quiet octave-harmonic ghosts triggered simultaneously with strong fundamentals
  return suppressOctaveGhosts(deduped);
}

function estimateMaxPitchBendSemitones(contours, startFrame, endFrame, midi) {
  if (!contours || !contours.length) return 0;
  const centerBin = (midi - MIDI_OFFSET) * CONTOUR_BINS_PER_SEMITONE + 1;
  const searchRadius = 6; // +/- 2 semitones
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
    if (bestVal > 0.35) {
      const dev = bestBin - centerBin; // upward guitar bend is positive
      if (dev > maxDevBins) maxDevBins = dev;
    }
  }
  return maxDevBins / CONTOUR_BINS_PER_SEMITONE;
}

function suppressOctaveGhosts(notes) {
  return notes.filter((n) => {
    // Check if there's a much stronger note 12 or 19 semitones below at the exact same onset
    const hasStrongerFundamental = notes.some(
      (other) =>
        other !== n &&
        Math.abs(other.startTime - n.startTime) < 0.03 &&
        (n.midi - other.midi === 12 || n.midi - other.midi === 19) &&
        other.velocity > n.velocity * 1.48 &&
        n.velocity < 0.42
    );
    return !hasStrongerFundamental;
  });
}
