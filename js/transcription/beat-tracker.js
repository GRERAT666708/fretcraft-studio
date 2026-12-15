/**
 * Beat Tracker, Strum Coalescer & Anti-Drift Measure Quantizer (v3)
 * - Coalesces naturally strummed chords (notes within 52ms across strings) into unified beats
 * - Estimates BPM via onset autocorrelation with perceptual prior
 * - Quantizes with gentle per-measure phase tracking to prevent cumulative beat drift
 */

export const TIME_SIGNATURES = {
  '4/4': { label: '4/4 拍', beatsPerMeasure: 4, stepsPerBeat: 4, stepsPerMeasure: 16 },
  '3/4': { label: '3/4 拍', beatsPerMeasure: 3, stepsPerBeat: 4, stepsPerMeasure: 12 },
  '6/8': { label: '6/8 拍', beatsPerMeasure: 6, stepsPerBeat: 2, stepsPerMeasure: 12 },
};

/**
 * Coalesce notes strummed across multiple strings within 52ms into a single onset cluster
 * so real guitar strums don't fragment across adjacent 16th-note columns.
 */
export function coalesceStrummedNotes(rawNotes, maxStrumWindowSec = 0.052) {
  if (!rawNotes || rawNotes.length < 2) return rawNotes || [];
  const sorted = [...rawNotes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  const result = [];
  let cluster = [sorted[0]];

  const flushCluster = () => {
    if (cluster.length === 1) {
      result.push({ ...cluster[0] });
      return;
    }
    // Check if distinct pitches -> align to cluster anchor onset
    const pitches = new Set(cluster.map((n) => n.midi));
    if (pitches.size === cluster.length) {
      const anchor = cluster[0].startTime;
      for (const n of cluster) {
        result.push({
          ...n,
          rawStartTime: n.startTime,
          startTime: anchor,
        });
      }
    } else {
      for (const n of cluster) result.push({ ...n });
    }
  };

  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const head = cluster[0];
    const samePitchInCluster = cluster.some((x) => x.midi === cur.midi);
    if (!samePitchInCluster && cur.startTime - head.startTime <= maxStrumWindowSec && cluster.length < 6) {
      cluster.push(cur);
    } else {
      flushCluster();
      cluster = [cur];
    }
  }
  flushCluster();
  return result;
}

export function estimateBPM(notes, durationSec = 10) {
  if (!notes || notes.length < 4) return 108;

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

    const prior = Math.exp(-0.5 * Math.pow((bpm - 112) / 36, 2));
    const score = (corrBeat * 1.0 + corrHalf * 0.35 + corrBar * 0.45) * (0.45 + 0.55 * prior);
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  return bestBpm;
}

function estimatePhaseOffset(notes, bpm) {
  if (!notes || !notes.length) return 0;
  const firstTime = notes[0].startTime;
  const stepSec = 60 / bpm / 4;
  const beatSec = 60 / bpm;

  let bestOffset = Math.max(0, firstTime % beatSec);
  let bestScore = -1;

  const numCandidates = 48;
  for (let c = 0; c < numCandidates; c++) {
    const offset = (c / numCandidates) * beatSec;
    let score = 0;
    for (const n of notes) {
      const rel = n.startTime - offset;
      if (rel < -stepSec) continue;
      const distStep = Math.abs(rel - Math.round(rel / stepSec) * stepSec);
      const distBeat = Math.abs(rel - Math.round(rel / beatSec) * beatSec);
      const w = n.velocity || 0.7;
      if (distBeat < 0.045) score += w * 2.4;
      else if (distStep < 0.035) score += w * 1.0;
    }
    if (score > bestScore) {
      bestScore = score;
      bestOffset = offset;
    }
  }

  if (firstTime < beatSec && Math.abs(bestOffset - firstTime) < 0.08) {
    return firstTime;
  }
  return bestOffset;
}

/**
 * Quantize raw notes into beats & measures with strum coalescing & gentle local phase drift correction.
 */
export function quantizeToMeasures(rawNotes, durationSec, options = {}) {
  const tsKey = TIME_SIGNATURES[options.timeSignature] ? options.timeSignature : '4/4';
  const ts = TIME_SIGNATURES[tsKey];
  const clipStartSec = Math.max(0, options.clipStartSec || 0);
  const clipEndSec = options.clipEndSec && options.clipEndSec > clipStartSec ? options.clipEndSec : durationSec;
  const clipDuration = Math.max(0.5, clipEndSec - clipStartSec);

  // Coalesce naturally strummed guitar chords before grid snapping
  const coalesced = coalesceStrummedNotes(rawNotes, 0.052);

  const relNotes = coalesced.map((n) => ({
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
  const relOrigin =
    firstRelTime > 0.05
      ? Math.max(0, firstRelTime - ((firstRelTime - phaseOffset + measureSec) % beatSec))
      : phaseOffset;
  const gridOrigin = clipStartSec + relOrigin;

  // Gently track local phase drift so human tempo rubato doesn't shift later bars off-beat
  let runningDrift = 0;
  const quantizedNotes = coalesced.map((n, idx) => {
    const adjStart = n.startTime - runningDrift;
    const relStart = Math.max(0, adjStart - gridOrigin);
    const exactStep = relStart / stepSec;
    const totalStep = Math.max(0, Math.round(exactStep));
    const errSec = (exactStep - totalStep) * stepSec;
    // Gently pull drift by 12% on strong beat hits (bounded within +/- 65ms)
    if (totalStep % ts.stepsPerBeat === 0 && Math.abs(errSec) < stepSec * 0.42) {
      runningDrift = Math.max(-0.065, Math.min(0.065, runningDrift + errSec * 0.12));
    }

    const measureIndex = Math.floor(totalStep / ts.stepsPerMeasure);
    const stepInMeasure = totalStep % ts.stepsPerMeasure;
    const durationSteps = Math.max(1, Math.min(ts.stepsPerMeasure, Math.round((n.duration || stepSec) / stepSec)));
    const qStartTime = gridOrigin + totalStep * stepSec;
    const qDuration = Math.max(stepSec * 0.85, durationSteps * stepSec);

    return {
      id: `n_${idx}`,
      midi: n.midi,
      rawStartTime: n.rawStartTime ?? n.startTime,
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

  // Deduplicate exact same (totalStep, midi) collisions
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
