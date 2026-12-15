/**
 * Beat Tracker, BPM Estimator & Measure Quantizer
 * Estimates tempo via onset autocorrelation with perceptual prior, aligns downbeats,
 * and quantizes continuous note events onto a structured 16th-note musical grid.
 */

export const TIME_SIGNATURES = {
  '4/4': { label: '4/4 拍', beatsPerMeasure: 4, stepsPerBeat: 4, stepsPerMeasure: 16 },
  '3/4': { label: '3/4 拍', beatsPerMeasure: 3, stepsPerBeat: 4, stepsPerMeasure: 12 },
  '6/8': { label: '6/8 拍', beatsPerMeasure: 6, stepsPerBeat: 2, stepsPerMeasure: 12 },
};

/**
 * Estimate BPM from transcribed note onsets (64..176 BPM).
 * @param {Array<{ startTime: number, velocity?: number }>} notes
 * @param {number} durationSec
 * @returns {number} Integer BPM
 */
export function estimateBPM(notes, durationSec = 10) {
  if (!notes || notes.length < 4) return 108;

  // Build 10ms resolution onset impulse envelope
  const dt = 0.01;
  const maxT = Math.max(durationSec, notes[notes.length - 1].startTime + 0.5);
  const len = Math.min(36000, Math.ceil(maxT / dt));
  const env = new Float32Array(len);

  for (const n of notes) {
    const idx = Math.round(n.startTime / dt);
    if (idx >= 0 && idx < len) {
      env[idx] += n.velocity || 0.75;
      if (idx > 0) env[idx - 1] += (n.velocity || 0.75) * 0.4;
      if (idx + 1 < len) env[idx + 1] += (n.velocity || 0.75) * 0.4;
    }
  }

  let bestBpm = 108;
  let bestScore = -1;

  for (let bpm = 64; bpm <= 172; bpm += 1) {
    const beatLag = Math.round(60 / bpm / dt);
    const halfLag = Math.round(beatLag / 2);
    const barLag = beatLag * 2;
    if (beatLag <= 4 || beatLag >= len) continue;

    let corrBeat = 0;
    let corrHalf = 0;
    let corrBar = 0;
    for (let i = 0; i < len - beatLag; i++) {
      if (env[i] === 0) continue;
      corrBeat += env[i] * env[i + beatLag];
      if (i + halfLag < len) corrHalf += env[i] * env[i + halfLag];
      if (i + barLag < len) corrBar += env[i] * env[i + barLag];
    }

    // Gaussian perceptual tempo prior peaking at ~112 BPM (sigma = 36)
    const prior = Math.exp(-0.5 * Math.pow((bpm - 112) / 36, 2));
    const score = (corrBeat * 1.0 + corrHalf * 0.35 + corrBar * 0.45) * (0.45 + 0.55 * prior);
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  return bestBpm;
}

/**
 * Find downbeat time offset that maximizes onset alignment with the beat grid.
 */
function estimatePhaseOffset(notes, bpm) {
  if (!notes || !notes.length) return 0;
  const firstTime = notes[0].startTime;
  const stepSec = 60 / bpm / 4; // 16th-note grid
  const beatSec = 60 / bpm;

  // Test candidate offsets around first note onset modulo one beat
  let bestOffset = Math.max(0, firstTime % beatSec);
  let bestScore = -1;

  const numCandidates = 40;
  for (let c = 0; c < numCandidates; c++) {
    const offset = (c / numCandidates) * beatSec;
    let score = 0;
    for (const n of notes) {
      const rel = n.startTime - offset;
      if (rel < -stepSec) continue;
      const distStep = Math.abs(rel - Math.round(rel / stepSec) * stepSec);
      const distBeat = Math.abs(rel - Math.round(rel / beatSec) * beatSec);
      const w = n.velocity || 0.7;
      if (distBeat < 0.045) score += w * 2.2;
      else if (distStep < 0.035) score += w * 1.0;
    }
    if (score > bestScore) {
      bestScore = score;
      bestOffset = offset;
    }
  }

  // Prefer starting near the very first note if within 0.25s
  if (firstTime < beatSec && Math.abs(bestOffset - firstTime) < 0.08) {
    return firstTime;
  }
  return bestOffset;
}

/**
 * Quantize raw notes into beats & measures.
 * Supports optional clipStartSec / clipEndSec so range-trimmed transcriptions
 * start at Measure #1 while preserving exact timestamps in the original media timeline.
 * @param {Array} rawNotes
 * @param {number} durationSec
 * @param {{ bpm?: number|null, timeSignature?: string, clipStartSec?: number, clipEndSec?: number }} [options]
 */
export function quantizeToMeasures(rawNotes, durationSec, options = {}) {
  const tsKey = TIME_SIGNATURES[options.timeSignature] ? options.timeSignature : '4/4';
  const ts = TIME_SIGNATURES[tsKey];
  const clipStartSec = Math.max(0, options.clipStartSec || 0);
  const clipEndSec = options.clipEndSec && options.clipEndSec > clipStartSec ? options.clipEndSec : durationSec;
  const clipDuration = Math.max(0.5, clipEndSec - clipStartSec);

  // Shift notes to clip-relative time for accurate BPM & phase estimation
  const relNotes = rawNotes.map((n) => ({
    ...n,
    _relStart: Math.max(0, n.startTime - clipStartSec),
  }));

  const detectedBpm = estimateBPM(
    relNotes.map((n) => ({ startTime: n._relStart, velocity: n.velocity })),
    clipDuration
  );
  const bpm = options.bpm && options.bpm >= 40 && options.bpm <= 240 ? Math.round(options.bpm) : detectedBpm;

  const beatSec = 60 / bpm;
  const stepSec = beatSec / ts.stepsPerBeat;
  const measureSec = beatSec * ts.beatsPerMeasure;

  const phaseOffset = estimatePhaseOffset(
    relNotes.map((n) => ({ startTime: n._relStart, velocity: n.velocity })),
    bpm
  );
  const firstRelTime = relNotes.length ? relNotes[0]._relStart : 0;
  // Anchor measure 0 so the first note falls on or near beat 1 of measure 0
  const relOrigin =
    firstRelTime > 0.05
      ? Math.max(0, firstRelTime - ((firstRelTime - phaseOffset + measureSec) % beatSec))
      : phaseOffset;
  const gridOrigin = clipStartSec + relOrigin;

  const quantizedNotes = rawNotes.map((n, idx) => {
    const relStart = Math.max(0, n.startTime - gridOrigin);
    const totalStep = Math.max(0, Math.round(relStart / stepSec));
    const measureIndex = Math.floor(totalStep / ts.stepsPerMeasure);
    const stepInMeasure = totalStep % ts.stepsPerMeasure;
    const durationSteps = Math.max(1, Math.min(ts.stepsPerMeasure, Math.round((n.duration || stepSec) / stepSec)));
    const qStartTime = gridOrigin + totalStep * stepSec;
    const qDuration = Math.max(stepSec * 0.8, durationSteps * stepSec);

    return {
      id: `n_${idx}`,
      midi: n.midi,
      rawStartTime: n.startTime,
      startTime: qStartTime,
      duration: qDuration,
      endTime: qStartTime + qDuration,
      velocity: n.velocity || 0.78,
      maxBendSemitones: n.maxBendSemitones || 0,
      totalStep,
      measureIndex,
      stepInMeasure,
      durationSteps,
    };
  });

  // Deduplicate exact same (totalStep, midi) collisions after quantization
  const seen = new Map();
  const deduped = [];
  for (const qn of quantizedNotes) {
    const key = `${qn.totalStep}:${qn.midi}`;
    const existing = seen.get(key);
    if (existing) {
      if (qn.velocity > existing.velocity) existing.velocity = qn.velocity;
      if (qn.durationSteps > existing.durationSteps) {
        existing.durationSteps = qn.durationSteps;
        existing.duration = qn.duration;
        existing.endTime = qn.endTime;
      }
      continue;
    }
    seen.set(key, qn);
    deduped.push(qn);
  }

  deduped.sort((a, b) => a.totalStep - b.totalStep || a.midi - b.midi);

  const maxMeasure = deduped.length
    ? Math.max(1, deduped[deduped.length - 1].measureIndex + 1)
    : Math.max(1, Math.ceil(clipDuration / measureSec));

  const measures = [];
  for (let m = 0; m < maxMeasure; m++) {
    const mNotes = deduped.filter((n) => n.measureIndex === m);
    measures.push({
      index: m,
      startTime: gridOrigin + m * measureSec,
      endTime: gridOrigin + (m + 1) * measureSec,
      stepsPerMeasure: ts.stepsPerMeasure,
      beatsPerMeasure: ts.beatsPerMeasure,
      stepsPerBeat: ts.stepsPerBeat,
      notes: mNotes,
      chords: [],
    });
  }

  return {
    bpm,
    detectedBpm,
    timeSignature: tsKey,
    beatsPerMeasure: ts.beatsPerMeasure,
    stepsPerBeat: ts.stepsPerBeat,
    stepsPerMeasure: ts.stepsPerMeasure,
    stepSec,
    beatSec,
    measureSec,
    gridOrigin,
    clipStartSec,
    clipEndSec,
    notes: deduped,
    measures,
  };
}
