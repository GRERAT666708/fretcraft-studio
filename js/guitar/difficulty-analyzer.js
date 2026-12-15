/**
 * Multi-Dimensional Guitar Difficulty Analyzer
 * Evaluates a fretted guitar transcription across 5 technical axes (0–100 each),
 * assigns overall & per-measure tiers (入门 / 中等 / 大师), identifies specific bottlenecks,
 * and computes Smart Capo recommendations to reduce barre-chord difficulty.
 */

import { transposeChordSymbol, getChordVoicing } from '../transcription/chord-detector.js';

export const DIFFICULTY_TIERS = {
  beginner: {
    id: 'beginner',
    label: '入门级',
    enLabel: 'Beginner',
    color: '#22c55e',
    range: [0, 35],
    desc: '开放把位为主，少量换把，适合吉他初学者（1~6个月）',
  },
  intermediate: {
    id: 'intermediate',
    label: '中等级',
    enLabel: 'Intermediate',
    color: '#f59e0b',
    range: [36, 66],
    desc: '包含中把位指法、交替低音/分解复音与基础横按，适合进阶演奏者',
  },
  master: {
    id: 'master',
    label: '大师级',
    enLabel: 'Master',
    color: '#f43f5e',
    range: [67, 100],
    desc: '高把位、密集十六分音符、大跨度/连续横按与复杂复音技巧，极具挑战性',
  },
};

export function scoreToTier(score) {
  if (score < 36) return DIFFICULTY_TIERS.beginner;
  if (score < 67) return DIFFICULTY_TIERS.intermediate;
  return DIFFICULTY_TIERS.master;
}

function clamp100(v) {
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * Evaluate overall and per-measure difficulty for a fretted tab.
 * @param {{ notes: Array, slices: Array, measures: Array, bpm: number }} tabData
 */
export function analyzeDifficulty(tabData) {
  const { notes = [], slices = [], measures = [], bpm = 108 } = tabData;

  if (!notes.length) {
    return {
      overallScore: 0,
      tier: DIFFICULTY_TIERS.beginner,
      axes: {
        stretchAndBarre: 0,
        positionShift: 0,
        polyphony: 0,
        rhythmTempo: 0,
        techniques: 0,
      },
      stats: {
        noteCount: 0,
        maxFret: 0,
        maxSpan: 0,
        barreCount: 0,
        avgPolyphony: 0,
        maxPolyphony: 0,
        notesPerSecond: 0,
        techniqueCount: 0,
      },
      measureRatings: [],
      hotspots: [],
      capoAdvice: null,
    };
  }

  const totalDur = Math.max(
    1,
    (notes[notes.length - 1].endTime || notes[notes.length - 1].startTime + 0.5) - notes[0].startTime
  );

  // 1. Stretch & Barre metrics
  let maxSpan = 0;
  let wideSpanSlices = 0;
  let barreCount = 0;
  let maxFret = 0;
  let highFretNotes = 0;
  let veryHighFretNotes = 0;
  let totalPoly = 0;
  let maxPoly = 0;
  let polySlices = 0;

  for (const s of slices) {
    if (s.span > maxSpan) maxSpan = s.span;
    if (s.span >= 4) wideSpanSlices++;
    if (s.needsBarre) barreCount++;
    const p = s.notes.length;
    totalPoly += p;
    if (p > maxPoly) maxPoly = p;
    if (p >= 3) polySlices++;
  }

  let techniqueCount = 0;
  let sixteenthStepCount = 0;
  for (const n of notes) {
    if (n.fret > maxFret) maxFret = n.fret;
    if (n.fret >= 7) highFretNotes++;
    if (n.fret >= 12) veryHighFretNotes++;
    if (n.technique) techniqueCount++;
    if (n.stepInMeasure != null && n.stepInMeasure % 2 === 1) sixteenthStepCount++;
  }

  // Hand shift speed across consecutive slices
  let rapidShifts = 0;
  let shiftVelocitySum = 0;
  let shiftSamples = 0;
  for (let i = 1; i < slices.length; i++) {
    const dist = Math.abs(slices[i].handPos - slices[i - 1].handPos);
    const dt = Math.max(0.08, slices[i].startTime - slices[i - 1].startTime);
    if (dist >= 3) {
      const vel = dist / dt;
      shiftVelocitySum += vel;
      shiftSamples++;
      if (vel > 10 || (dist >= 5 && dt < 0.45)) rapidShifts++;
    }
  }

  const nSlices = Math.max(1, slices.length);
  const barreRatio = barreCount / nSlices;
  const wideSpanRatio = wideSpanSlices / nSlices;
  const highFretRatio = highFretNotes / notes.length;
  const veryHighRatio = veryHighFretNotes / notes.length;
  const avgPoly = totalPoly / nSlices;
  const polyRatio = polySlices / nSlices;
  const notesPerSec = notes.length / totalDur;
  const sixteenthRatio = sixteenthStepCount / notes.length;
  const techRatio = techniqueCount / notes.length;

  // Compute 5 normalized axes (0-100)
  const stretchAndBarre = clamp100(
    (maxSpan >= 5 ? 38 : maxSpan === 4 ? 24 : maxSpan === 3 ? 12 : 4) +
    wideSpanRatio * 65 +
    Math.min(40, barreCount * 10 + barreRatio * 90)
  );

  const avgShiftVel = shiftSamples ? shiftVelocitySum / shiftSamples : 0;
  const positionShift = clamp100(
    (maxFret >= 12 ? 32 : maxFret >= 7 ? 18 : maxFret >= 5 ? 9 : 2) +
    highFretRatio * 55 +
    veryHighRatio * 45 +
    Math.min(35, rapidShifts * 6 + avgShiftVel * 1.1)
  );

  const polyphony = clamp100(
    Math.max(0, (avgPoly - 1) * 32) +
    (maxPoly >= 5 ? 28 : maxPoly >= 4 ? 20 : maxPoly >= 3 ? 12 : maxPoly >= 2 ? 6 : 0) +
    polyRatio * 55
  );

  const rhythmTempo = clamp100(
    Math.max(0, (bpm - 72) * 0.52) +
    Math.min(48, notesPerSec * 7.8) +
    sixteenthRatio * 68
  );

  const techniques = clamp100(
    Math.min(45, techniqueCount * 7) +
    techRatio * 140 +
    (notes.some((n) => n.technique === 'b') ? 16 : 0)
  );

  // Weighted overall difficulty score
  const overallScore = clamp100(
    stretchAndBarre * 0.24 +
    positionShift * 0.22 +
    polyphony * 0.18 +
    rhythmTempo * 0.22 +
    techniques * 0.14
  );

  const tier = scoreToTier(overallScore);

  // Per-measure difficulty ratings & diagnostic tags
  const measureRatings = measures.map((m) => {
    const mNotes = notes.filter((n) => n.measureIndex === m.index);
    const mSlices = slices.filter((s) => s.notes.some((n) => n.measureIndex === m.index));
    if (!mNotes.length) {
      return {
        measureIndex: m.index,
        score: 0,
        tier: DIFFICULTY_TIERS.beginner,
        tags: ['休止'],
      };
    }

    const mMaxFret = Math.max(...mNotes.map((n) => n.fret));
    const mMaxSpan = mSlices.length ? Math.max(...mSlices.map((s) => s.span)) : 0;
    const mBarre = mSlices.some((s) => s.needsBarre);
    const m16 = mNotes.filter((n) => n.stepInMeasure % 2 === 1).length;
    const mMaxPoly = mSlices.length ? Math.max(...mSlices.map((s) => s.notes.length)) : 1;
    const mTech = mNotes.filter((n) => n.technique).length;
    const mDur = Math.max(0.5, m.endTime - m.startTime);
    const mNps = mNotes.length / mDur;

    // Position jumps inside this measure
    let mJump = 0;
    for (let i = 1; i < mSlices.length; i++) {
      mJump = Math.max(mJump, Math.abs(mSlices[i].handPos - mSlices[i - 1].handPos));
    }

    const mScore = clamp100(
      (mBarre ? 24 : 0) +
      (mMaxSpan >= 4 ? 18 : mMaxSpan === 3 ? 8 : 0) +
      (mMaxFret >= 12 ? 26 : mMaxFret >= 7 ? 14 : mMaxFret >= 5 ? 6 : 0) +
      (mJump >= 5 ? 16 : mJump >= 3 ? 7 : 0) +
      Math.min(28, mNps * 4.5 + m16 * 3.8) +
      (mMaxPoly >= 4 ? 14 : mMaxPoly >= 3 ? 8 : 0) +
      Math.min(18, mTech * 6)
    );

    const tags = [];
    if (mBarre) tags.push('大横按');
    if (mMaxFret >= 10) tags.push(`高把位 ${mMaxFret}品`);
    else if (mMaxFret >= 7) tags.push(`中把位 ${mMaxFret}品`);
    if (mMaxSpan >= 4) tags.push(`跨度 ${mMaxSpan}品`);
    if (mJump >= 5) tags.push('快速换把');
    if (m16 >= 4 || mNps >= 5.2) tags.push('密集十六分');
    if (mMaxPoly >= 4) tags.push('密集复音');
    if (mTech >= 2) tags.push('推弦/连奏技巧');
    if (!tags.length) tags.push('开放把位平顺');

    return {
      measureIndex: m.index,
      score: mScore,
      tier: scoreToTier(mScore),
      tags,
    };
  });

  // Top hotspot measures for quick practice jump
  const hotspots = [...measureRatings]
    .filter((r) => r.score >= 38)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  // Smart Capo recommendation based on unique detected chords
  const chordNames = [];
  for (const m of measures) {
    for (const ch of m.chords || []) {
      if (ch.name && ch.name !== 'N.C.') chordNames.push(ch.name);
    }
  }
  const capoAdvice = recommendBestCapo(chordNames);

  return {
    overallScore,
    tier,
    axes: {
      stretchAndBarre,
      positionShift,
      polyphony,
      rhythmTempo,
      techniques,
    },
    stats: {
      noteCount: notes.length,
      maxFret,
      maxSpan,
      barreCount,
      avgPolyphony: Number(avgPoly.toFixed(2)),
      maxPolyphony: maxPoly,
      notesPerSecond: Number(notesPerSec.toFixed(2)),
      techniqueCount,
    },
    measureRatings,
    hotspots,
    capoAdvice,
  };
}

/**
 * Evaluate Capo 0..7 to find which capo minimizes barre chords in the chord progression.
 */
export function recommendBestCapo(chordNames) {
  if (!chordNames || !chordNames.length) return null;
  const uniqueChords = Array.from(new Set(chordNames));

  function evaluateCapo(capo) {
    let barreCount = 0;
    let easyCount = 0;
    const shapes = [];
    for (const ch of uniqueChords) {
      const shapeName = transposeChordSymbol(ch, -capo);
      const voicing = getChordVoicing(shapeName);
      shapes.push(shapeName);
      if (voicing && voicing.easy) easyCount++;
      else barreCount++;
    }
    return { capo, barreCount, easyCount, shapes };
  }

  const base = evaluateCapo(0);
  let best = base;
  for (let c = 1; c <= 7; c++) {
    const res = evaluateCapo(c);
    // Prefer fewer barre chords, and among ties prefer lower capo
    if (res.barreCount < best.barreCount || (res.barreCount === best.barreCount && res.easyCount > best.easyCount && c <= 5)) {
      best = res;
    }
  }

  if (best.capo === 0) {
    return {
      recommendedCapo: 0,
      message: '原调（不夹变调夹）已是开放和弦最友好的指型，可直接练习。',
      barreSaved: 0,
    };
  }

  return {
    recommendedCapo: best.capo,
    barreSaved: base.barreCount - best.barreCount,
    message: `建议变调夹夹在 ${best.capo} 品：可将指型转为 ${best.shapes.slice(0, 4).join(' / ')}，减少 ${base.barreCount - best.barreCount} 个横按和弦。`,
  };
}
