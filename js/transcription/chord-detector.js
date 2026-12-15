/**
 * Chord Recognition (Pitch-Class Chroma + Viterbi Smoothing)
 * & Guitar Chord Voicing Database (Standard + Barre + Capo Transposition)
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_ALIASES = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };

const CHORD_TEMPLATES = [
  { suffix: '', intervals: [0, 4, 7], prior: 1.0 },
  { suffix: 'm', intervals: [0, 3, 7], prior: 1.0 },
  { suffix: '7', intervals: [0, 4, 7, 10], prior: 0.92 },
  { suffix: 'maj7', intervals: [0, 4, 7, 11], prior: 0.88 },
  { suffix: 'm7', intervals: [0, 3, 7, 10], prior: 0.91 },
  { suffix: 'sus2', intervals: [0, 2, 7], prior: 0.85 },
  { suffix: 'sus4', intervals: [0, 5, 7], prior: 0.86 },
  { suffix: '5', intervals: [0, 7], prior: 0.78 },
  { suffix: 'dim', intervals: [0, 3, 6], prior: 0.8 },
  { suffix: 'add9', intervals: [0, 2, 4, 7], prior: 0.84 },
];

// Build full candidate vocabulary (12 roots * 10 qualities = 120 chords)
const ALL_CHORD_CANDIDATES = [];
for (let r = 0; r < 12; r++) {
  for (const tmpl of CHORD_TEMPLATES) {
    const vec = new Float32Array(12);
    for (const iv of tmpl.intervals) {
      vec[(r + iv) % 12] = iv === 0 ? 1.35 : iv === 7 ? 1.05 : 1.0;
    }
    const norm = Math.hypot(...vec);
    for (let i = 0; i < 12; i++) vec[i] /= norm;
    ALL_CHORD_CANDIDATES.push({
      name: `${NOTE_NAMES[r]}${tmpl.suffix}`,
      root: r,
      suffix: tmpl.suffix,
      intervals: tmpl.intervals,
      prior: tmpl.prior,
      vec,
    });
  }
}

/**
 * Guitar chord voicing dictionary (frets ordered low-E6 -> high-E1, -1 = muted)
 */
export const CHORD_VOICINGS = {
  C: { frets: [-1, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0], barre: null, easy: true },
  Cm: { frets: [-1, 3, 5, 5, 4, 3], fingers: [0, 1, 3, 4, 2, 1], barre: { fret: 3, from: 1, to: 5 }, easy: false },
  C7: { frets: [-1, 3, 2, 3, 1, 0], fingers: [0, 3, 2, 4, 1, 0], barre: null, easy: true },
  Cmaj7: { frets: [-1, 3, 2, 0, 0, 0], fingers: [0, 3, 2, 0, 0, 0], barre: null, easy: true },
  Cm7: { frets: [-1, 3, 5, 3, 4, 3], fingers: [0, 1, 3, 1, 2, 1], barre: { fret: 3, from: 1, to: 5 }, easy: false },
  Csus2: { frets: [-1, 3, 0, 0, 1, 3], fingers: [0, 2, 0, 0, 1, 3], barre: null, easy: true },
  Csus4: { frets: [-1, 3, 3, 0, 1, 1], fingers: [0, 3, 4, 0, 1, 1], barre: null, easy: false },
  Cadd9: { frets: [-1, 3, 2, 0, 3, 0], fingers: [0, 2, 1, 0, 3, 0], barre: null, easy: true },

  D: { frets: [-1, -1, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2], barre: null, easy: true },
  Dm: { frets: [-1, -1, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1], barre: null, easy: true },
  D7: { frets: [-1, -1, 0, 2, 1, 2], fingers: [0, 0, 0, 2, 1, 3], barre: null, easy: true },
  Dmaj7: { frets: [-1, -1, 0, 2, 2, 2], fingers: [0, 0, 0, 1, 2, 3], barre: null, easy: true },
  Dm7: { frets: [-1, -1, 0, 2, 1, 1], fingers: [0, 0, 0, 2, 1, 1], barre: null, easy: true },
  Dsus2: { frets: [-1, -1, 0, 2, 3, 0], fingers: [0, 0, 0, 1, 2, 0], barre: null, easy: true },
  Dsus4: { frets: [-1, -1, 0, 2, 3, 3], fingers: [0, 0, 0, 1, 2, 3], barre: null, easy: true },

  E: { frets: [0, 2, 2, 1, 0, 0], fingers: [0, 2, 3, 1, 0, 0], barre: null, easy: true },
  Em: { frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0], barre: null, easy: true },
  E7: { frets: [0, 2, 0, 1, 0, 0], fingers: [0, 2, 0, 1, 0, 0], barre: null, easy: true },
  Emaj7: { frets: [0, 2, 1, 1, 0, 0], fingers: [0, 3, 1, 2, 0, 0], barre: null, easy: true },
  Em7: { frets: [0, 2, 2, 0, 3, 0], fingers: [0, 1, 2, 0, 3, 0], barre: null, easy: true },
  Esus4: { frets: [0, 2, 2, 2, 0, 0], fingers: [0, 1, 2, 3, 0, 0], barre: null, easy: true },

  F: { frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1], barre: { fret: 1, from: 0, to: 5 }, easy: false },
  F_easy: { frets: [-1, -1, 3, 2, 1, 0], fingers: [0, 0, 3, 2, 1, 0], barre: null, easy: true },
  Fm: { frets: [1, 3, 3, 1, 1, 1], fingers: [1, 3, 4, 1, 1, 1], barre: { fret: 1, from: 0, to: 5 }, easy: false },
  F7: { frets: [1, 3, 1, 2, 1, 1], fingers: [1, 3, 1, 2, 1, 1], barre: { fret: 1, from: 0, to: 5 }, easy: false },
  Fmaj7: { frets: [-1, -1, 3, 2, 1, 0], fingers: [0, 0, 3, 2, 1, 0], barre: null, easy: true },

  G: { frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3], barre: null, easy: true },
  Gm: { frets: [3, 5, 5, 3, 3, 3], fingers: [1, 3, 4, 1, 1, 1], barre: { fret: 3, from: 0, to: 5 }, easy: false },
  G7: { frets: [3, 2, 0, 0, 0, 1], fingers: [3, 2, 0, 0, 0, 1], barre: null, easy: true },
  Gmaj7: { frets: [3, 2, 0, 0, 0, 2], fingers: [2, 1, 0, 0, 0, 3], barre: null, easy: true },
  Gsus4: { frets: [3, 3, 0, 0, 1, 3], fingers: [2, 3, 0, 0, 1, 4], barre: null, easy: false },

  A: { frets: [-1, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 2, 3, 0], barre: null, easy: true },
  Am: { frets: [-1, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0], barre: null, easy: true },
  A7: { frets: [-1, 0, 2, 0, 2, 0], fingers: [0, 0, 2, 0, 3, 0], barre: null, easy: true },
  Amaj7: { frets: [-1, 0, 2, 1, 2, 0], fingers: [0, 0, 2, 1, 3, 0], barre: null, easy: true },
  Am7: { frets: [-1, 0, 2, 0, 1, 0], fingers: [0, 0, 2, 0, 1, 0], barre: null, easy: true },
  Asus2: { frets: [-1, 0, 2, 2, 0, 0], fingers: [0, 0, 1, 2, 0, 0], barre: null, easy: true },
  Asus4: { frets: [-1, 0, 2, 2, 3, 0], fingers: [0, 0, 1, 2, 3, 0], barre: null, easy: true },

  B: { frets: [-1, 2, 4, 4, 4, 2], fingers: [0, 1, 2, 3, 4, 1], barre: { fret: 2, from: 1, to: 5 }, easy: false },
  Bm: { frets: [-1, 2, 4, 4, 3, 2], fingers: [0, 1, 3, 4, 2, 1], barre: { fret: 2, from: 1, to: 5 }, easy: false },
  Bm_easy: { frets: [-1, 2, 0, 2, 3, 2], fingers: [0, 1, 0, 2, 4, 3], barre: null, easy: true },
  B7: { frets: [-1, 2, 1, 2, 0, 2], fingers: [0, 2, 1, 3, 0, 4], barre: null, easy: true },
  Bm7: { frets: [-1, 2, 0, 2, 0, 2], fingers: [0, 1, 0, 2, 0, 3], barre: null, easy: true },
};

/**
 * Parse a chord symbol like "F#m7" into { rootIdx, rootName, suffix }
 */
export function parseChordSymbol(symbol) {
  if (!symbol || symbol === 'N.C.') return null;
  const match = /^([A-G][#b]?)(.*)$/.exec(symbol.trim());
  if (!match) return null;
  const normRoot = FLAT_ALIASES[match[1]] || match[1];
  const rootIdx = NOTE_NAMES.indexOf(normRoot);
  if (rootIdx < 0) return null;
  return { rootIdx, rootName: normRoot, suffix: match[2] || '' };
}

/**
 * Transpose a chord symbol by semitones (e.g. -capo to display chord shape relative to capo)
 */
export function transposeChordSymbol(symbol, semitones) {
  const parsed = parseChordSymbol(symbol);
  if (!parsed) return symbol;
  const newRoot = ((parsed.rootIdx + semitones) % 12 + 12) % 12;
  return `${NOTE_NAMES[newRoot]}${parsed.suffix}`;
}

/**
 * Resolve a playable guitar chord voicing (generates movable E-shape or A-shape barre dynamically if not in open dict)
 */
export function getChordVoicing(symbol, { preferEasy = false } = {}) {
  if (!symbol || symbol === 'N.C.') return null;
  if (preferEasy && CHORD_VOICINGS[`${symbol}_easy`]) {
    return { name: symbol, ...CHORD_VOICINGS[`${symbol}_easy`] };
  }
  if (CHORD_VOICINGS[symbol]) {
    return { name: symbol, ...CHORD_VOICINGS[symbol] };
  }

  const parsed = parseChordSymbol(symbol);
  if (!parsed) return null;
  const { rootIdx, suffix } = parsed;

  // Power chord (5)
  if (suffix === '5') {
    const f6 = (rootIdx - 4 + 12) % 12;
    if (f6 <= 7) {
      return { name: symbol, frets: [f6, f6 + 2, f6 + 2, -1, -1, -1], fingers: [1, 3, 4, 0, 0, 0], barre: null, easy: f6 <= 5 };
    }
    const f5 = (rootIdx - 9 + 12) % 12;
    return { name: symbol, frets: [-1, f5, f5 + 2, f5 + 2, -1, -1], fingers: [0, 1, 3, 4, 0, 0], barre: null, easy: f5 <= 5 };
  }

  // Generate movable E-shape (root on 6th string E=4) or A-shape (root on 5th string A=9) barre chord
  const eShift = (rootIdx - 4 + 12) % 12;
  const aShift = (rootIdx - 9 + 12) % 12;
  const useE = eShift <= aShift && eShift <= 8;

  if (useE && eShift > 0) {
    const base =
      suffix === 'm' ? [0, 2, 2, 0, 0, 0] :
      suffix === '7' ? [0, 2, 0, 1, 0, 0] :
      suffix === 'm7' ? [0, 2, 0, 0, 0, 0] :
      suffix === 'maj7' ? [0, 2, 1, 1, 0, 0] :
      suffix === 'sus4' ? [0, 2, 2, 2, 0, 0] :
      [0, 2, 2, 1, 0, 0];
    return {
      name: symbol,
      frets: base.map((f) => f + eShift),
      fingers: [1, 3, 4, 2, 1, 1],
      barre: { fret: eShift, from: 0, to: 5 },
      easy: false,
    };
  }

  const shift = aShift > 0 ? aShift : 1;
  const baseA =
    suffix === 'm' ? [-1, 0, 2, 2, 1, 0] :
    suffix === '7' ? [-1, 0, 2, 0, 2, 0] :
    suffix === 'm7' ? [-1, 0, 2, 0, 1, 0] :
    suffix === 'maj7' ? [-1, 0, 2, 1, 2, 0] :
    suffix === 'dim' ? [-1, 0, 1, 2, 1, -1] :
    [-1, 0, 2, 2, 2, 0];
  return {
    name: symbol,
    frets: baseA.map((f) => (f < 0 ? -1 : f + shift)),
    fingers: [0, 1, 3, 4, 2, 1],
    barre: { fret: shift, from: 1, to: 5 },
    easy: false,
  };
}

/**
 * Score a set of notes against all 120 chord templates.
 * @param {Array<{ midi: number, duration?: number, velocity?: number }>} notes
 */
export function identifyChordFromNotes(notes) {
  if (!notes || notes.length === 0) return { name: 'N.C.', confidence: 0, root: -1, suffix: '' };

  const chroma = new Float32Array(12);
  let lowestMidi = Infinity;
  let lowestPc = -1;

  for (const n of notes) {
    const pc = ((Math.round(n.midi) % 12) + 12) % 12;
    const durW = Math.min(1.8, Math.max(0.25, n.duration || 0.4));
    const velW = n.velocity || 0.75;
    const bassBoost = n.midi < 54 ? 1.45 : 1.0;
    chroma[pc] += durW * velW * bassBoost;
    if (n.midi < lowestMidi) {
      lowestMidi = n.midi;
      lowestPc = pc;
    }
  }

  const chromaNorm = Math.hypot(...chroma);
  if (chromaNorm < 1e-5) return { name: 'N.C.', confidence: 0, root: -1, suffix: '' };

  let best = null;
  let bestScore = -1;
  for (const cand of ALL_CHORD_CANDIDATES) {
    let dot = 0;
    for (let i = 0; i < 12; i++) dot += (chroma[i] / chromaNorm) * cand.vec[i];
    const bassBonus = cand.root === lowestPc ? 0.14 : 0;
    const score = (dot + bassBonus) * cand.prior;
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return {
    name: best.name,
    root: best.root,
    suffix: best.suffix,
    intervals: best.intervals,
    confidence: Math.min(1, bestScore),
  };
}

/**
 * Detect smooth chord progression across quantized measures using Viterbi smoothing.
 * Supports 1 chord per measure or 2 chords (beat 1 & beat 3) when strong harmonic change exists.
 */
export function detectChordsForMeasures(measures) {
  if (!measures || !measures.length) return [];

  // Build per-measure chroma scores for all candidates
  const nM = measures.length;
  const numCands = ALL_CHORD_CANDIDATES.length;
  const emissions = new Array(nM);

  for (let m = 0; m < nM; m++) {
    const mNotes = measures[m].notes || [];
    const scores = new Float32Array(numCands);
    if (!mNotes.length) {
      scores.fill(-1);
      emissions[m] = scores;
      continue;
    }
    const chroma = new Float32Array(12);
    let lowestMidi = Infinity;
    let lowestPc = -1;
    for (const n of mNotes) {
      const pc = ((Math.round(n.midi) % 12) + 12) % 12;
      const w = (n.velocity || 0.75) * Math.min(1.8, n.duration || 0.4) * (n.midi < 54 ? 1.5 : 1.0);
      chroma[pc] += w;
      if (n.midi < lowestMidi) {
        lowestMidi = n.midi;
        lowestPc = pc;
      }
    }
    const norm = Math.hypot(...chroma) || 1;
    for (let c = 0; c < numCands; c++) {
      const cand = ALL_CHORD_CANDIDATES[c];
      let dot = 0;
      for (let i = 0; i < 12; i++) dot += (chroma[i] / norm) * cand.vec[i];
      const bassBonus = cand.root === lowestPc ? 0.16 : 0;
      scores[c] = (dot + bassBonus) * cand.prior;
    }
    emissions[m] = scores;
  }

  // Viterbi DP across measures with mild harmonic continuity preference
  const dp = Array.from({ length: nM }, () => new Float32Array(numCands));
  const back = Array.from({ length: nM }, () => new Int16Array(numCands));

  for (let c = 0; c < numCands; c++) dp[0][c] = emissions[0][c];

  for (let m = 1; m < nM; m++) {
    for (let c = 0; c < numCands; c++) {
      let bestPrev = 0;
      let bestVal = -Infinity;
      const curRoot = ALL_CHORD_CANDIDATES[c].root;
      for (let p = 0; p < numCands; p++) {
        let trans = 0;
        if (p === c) {
          trans = 0.04; // slight preference to stay on same chord if ambiguous
        } else {
          const interval = (curRoot - ALL_CHORD_CANDIDATES[p].root + 12) % 12;
          // Fifth / Fourth / Relative major-minor progressions get tiny harmonic bonus
          if (interval === 5 || interval === 7 || interval === 3 || interval === 9) {
            trans = 0.025;
          }
        }
        const val = dp[m - 1][p] + trans + emissions[m][c];
        if (val > bestVal) {
          bestVal = val;
          bestPrev = p;
        }
      }
      dp[m][c] = bestVal;
      back[m][c] = bestPrev;
    }
  }

  const chosen = new Array(nM);
  let bestLast = 0;
  for (let c = 1; c < numCands; c++) {
    if (dp[nM - 1][c] > dp[nM - 1][bestLast]) bestLast = c;
  }
  chosen[nM - 1] = bestLast;
  for (let m = nM - 2; m >= 0; m--) {
    chosen[m] = back[m + 1][chosen[m + 1]];
  }

  // Attach chord(s) to each measure; check for clear mid-measure split on beat 3 in 4/4
  const chordTimeline = [];
  for (let m = 0; m < nM; m++) {
    const measure = measures[m];
    const mNotes = measure.notes || [];
    if (!mNotes.length) {
      measure.chords = [];
      continue;
    }

    const wholeCand = ALL_CHORD_CANDIDATES[chosen[m]];
    const halfStep = Math.floor(measure.stepsPerMeasure / 2);
    const firstHalf = mNotes.filter((n) => n.stepInMeasure < halfStep);
    const secondHalf = mNotes.filter((n) => n.stepInMeasure >= halfStep);

    let splitAccepted = false;
    if (firstHalf.length >= 2 && secondHalf.length >= 2) {
      const c1 = identifyChordFromNotes(firstHalf);
      const c2 = identifyChordFromNotes(secondHalf);
      if (
        c1.name !== c2.name &&
        c1.confidence > 0.84 &&
        c2.confidence > 0.84 &&
        (c1.confidence + c2.confidence) / 2 > emissions[m][chosen[m]] + 0.1
      ) {
        measure.chords = [
          { name: c1.name, root: c1.root, suffix: c1.suffix, step: 0, confidence: c1.confidence },
          { name: c2.name, root: c2.root, suffix: c2.suffix, step: halfStep, confidence: c2.confidence },
        ];
        splitAccepted = true;
      }
    }

    if (!splitAccepted) {
      measure.chords = [
        {
          name: wholeCand.name,
          root: wholeCand.root,
          suffix: wholeCand.suffix,
          step: 0,
          confidence: Math.min(1, Math.max(0.3, emissions[m][chosen[m]])),
        },
      ];
    }

    for (const ch of measure.chords) {
      chordTimeline.push({ measureIndex: m, ...ch });
    }
  }

  return chordTimeline;
}
